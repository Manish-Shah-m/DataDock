"use client";
import { Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useNodesState, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { toPng } from "html-to-image";
import { Download, KeyRound, Link2, Pencil, Plus, RefreshCw, Search, Trash2, Workflow } from "lucide-react";
import { useTheme } from "next-themes";
import * as React from "react";
import { useApp, useTarget } from "@/components/app-provider";
import { NoConnection } from "@/components/no-connection";
import { Alert, Badge, Button, EmptyState, Input, Menu, Modal, Field, Skeleton } from "@/components/ui";
import { ColumnDialog, DdlRunner, FkDialog, IndexDialog, NewTableDialog, useTypes, type DdlOp } from "@/components/schema/ddl-ui";
import { api, errMsg } from "@/lib/api";
import type { Conn, SchemaGraph, Structure } from "@/lib/types";
import { cn, download } from "@/lib/utils";

type TNode = Node<{ table: SchemaGraph["tables"][number]; dim: boolean; hit: boolean }, "table">;

function TableNode({ data, selected }: NodeProps<TNode>) {
  const t = data.table;
  const shown = t.columns.slice(0, 14);
  return (
    <div className={cn("w-[230px] overflow-hidden rounded-md border bg-surface text-[12px] shadow-sm transition-opacity", selected ? "border-accent ring-2 ring-accent/30" : "border-border-strong", data.dim && "opacity-30", data.hit && "ring-2 ring-warn")}>
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-faint" />
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-faint" />
      <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-2.5 py-1.5">
        <span className="mono truncate font-semibold">{t.name}</span>
        <span className="eyebrow !text-[9px]">{t.type === "collection" ? "coll" : t.type === "materialized" ? "mview" : t.type}</span>
      </div>
      <ul>
        {shown.map((c) => (
          <li key={c.name} className="flex items-center gap-1.5 border-b border-border px-2.5 py-[3px] last:border-0">
            {c.pk ? <KeyRound className="size-3 shrink-0 text-accent" /> : c.fk ? <Link2 className="size-3 shrink-0 text-muted" /> : <span className="size-3 shrink-0" />}
            <span className={cn("mono truncate", c.pk && "font-semibold")}>{c.name}</span>
            <span className="mono ml-auto max-w-[90px] truncate text-[10px] text-faint">{c.type.replace("character varying", "varchar").replace("timestamp with time zone", "timestamptz").replace("timestamp without time zone", "timestamp")}</span>
          </li>
        ))}
        {t.columns.length > shown.length ? <li className="px-2.5 py-1 text-[10.5px] text-faint">+{t.columns.length - shown.length} more</li> : null}
      </ul>
    </div>
  );
}
const nodeTypes = { table: TableNode };

function layout(graph: SchemaGraph, saved: Record<string, { x: number; y: number }>): Record<string, { x: number; y: number }> {
  const pos: Record<string, { x: number; y: number }> = {};
  const adj = new Map<string, Set<string>>();
  for (const r of graph.relationships) {
    if (!adj.has(r.from)) adj.set(r.from, new Set());
    if (!adj.has(r.to)) adj.set(r.to, new Set());
    adj.get(r.from)!.add(r.to);
    adj.get(r.to)!.add(r.from);
  }
  const ids = graph.tables.map((t) => t.id);
  const order: string[] = [];
  const seen = new Set<string>();
  for (const start of [...ids].sort((a, b) => (adj.get(b)?.size ?? 0) - (adj.get(a)?.size ?? 0))) {
    if (seen.has(start)) continue;
    const q = [start];
    seen.add(start);
    while (q.length) {
      const n = q.shift()!;
      order.push(n);
      for (const m of adj.get(n) ?? []) if (!seen.has(m)) { seen.add(m); q.push(m); }
    }
  }
  const cols = Math.max(1, Math.ceil(Math.sqrt(order.length * 1.4)));
  const colY = Array(cols).fill(0) as number[];
  order.forEach((id, i) => {
    const t = graph.tables.find((x) => x.id === id)!;
    const c = i % cols;
    const h = 34 + Math.min(t.columns.length, 14) * 22 + (t.columns.length > 14 ? 22 : 0);
    pos[id] = saved[id] ?? { x: c * 300, y: colY[c] };
    colY[c] += h + 50;
  });
  return pos;
}

function Designer({ conn }: { conn: Conn }) {
  const app = useApp();
  const t = useTarget();
  const { resolvedTheme } = useTheme();
  const rf = useReactFlow();
  const isMongo = conn.provider === "mongodb";
  const dbParam = t.database && t.database !== conn.databaseName ? t.database : undefined;
  const types = useTypes(conn.id);
  const [graph, setGraph] = React.useState<SchemaGraph | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<TNode>([]);
  const [q, setQ] = React.useState("");
  const [sel, setSel] = React.useState<string | null>(null);
  const [struct, setStruct] = React.useState<Structure | null>(null);
  const [op, setOp] = React.useState<{ op: DdlOp; title: string } | null>(null);
  const [dlg, setDlg] = React.useState<null | "table" | "addCol" | "alterCol" | "index" | "fk" | "mongoColl" | "mongoIdx">(null);
  const [alterCol, setAlterCol] = React.useState<Structure["columns"][number] | null>(null);
  const [mongoForm, setMongoForm] = React.useState({ name: "", field: "", dir: "1", unique: false });
  const wrap = React.useRef<HTMLDivElement>(null);
  const posKey = `dd.diagram.${conn.id}.${dbParam ?? ""}`;

  const load = React.useCallback(async () => {
    setGraph(null);
    setErr(null);
    try {
      const r = await api<{ graph: SchemaGraph }>(`/api/connections/${conn.id}/meta?kind=graph${dbParam ? `&database=${dbParam}` : ""}`);
      setGraph(r.graph);
    } catch (e) { setErr(errMsg(e)); }
  }, [conn.id, dbParam]);
  React.useEffect(() => { void load(); }, [load, app.refreshTick]);

  React.useEffect(() => {
    if (!graph) return;
    let saved: Record<string, { x: number; y: number }> = {};
    try { saved = JSON.parse(localStorage.getItem(posKey) ?? "{}"); } catch {}
    const pos = layout(graph, saved);
    setNodes(graph.tables.map((tb) => ({ id: tb.id, type: "table", position: pos[tb.id], data: { table: tb, dim: false, hit: false } })));
    const pre = t.table ? graph.tables.find((x) => x.name === t.table && (!t.schema || x.schema === t.schema)) : null;
    if (pre) setSel(pre.id);
    setTimeout(() => rf.fitView({ padding: 0.2, duration: 200 }), 50);
  }, [graph]); // eslint-disable-line react-hooks/exhaustive-deps

  const edges: Edge[] = React.useMemo(() => (graph?.relationships ?? []).filter((r) => graph!.tables.some((x) => x.id === r.from) && graph!.tables.some((x) => x.id === r.to)).map((r, i) => ({
    id: `${r.name}${i}`, source: r.from, target: r.to, type: "smoothstep", label: `${r.fromColumns.join(",")} → ${r.toColumns.join(",")}`,
    markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 }, style: { strokeWidth: 1.3 }, labelStyle: { fontSize: 10, fontFamily: "var(--font-geist-mono)" }, labelBgStyle: { fill: "var(--surface)" },
    animated: sel === r.from || sel === r.to,
  })), [graph, sel]);

  React.useEffect(() => {
    const s = q.trim().toLowerCase();
    setNodes((ns) => ns.map((n) => { const hit = !!s && (n.data.table.name.toLowerCase().includes(s) || n.data.table.columns.some((c) => c.name.toLowerCase().includes(s))); return n.data.dim === (!!s && !hit) && n.data.hit === hit ? n : { ...n, data: { ...n.data, dim: !!s && !hit, hit } }; }));
    if (s) { const hit = graph?.tables.find((x) => x.name.toLowerCase().includes(s) || x.columns.some((c) => c.name.toLowerCase().includes(s))); if (hit) rf.fitView({ nodes: [{ id: hit.id }], duration: 300, maxZoom: 1.1 }); }
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const selTable = graph?.tables.find((x) => x.id === sel) ?? null;
  React.useEffect(() => {
    setStruct(null);
    if (!selTable || isMongo || selTable.type !== "table") return;
    const p = new URLSearchParams({ kind: "structure", table: selTable.name });
    if (selTable.schema) p.set("schema", selTable.schema);
    if (dbParam) p.set("database", dbParam);
    api<{ structure: Structure }>(`/api/connections/${conn.id}/meta?${p}`).then((r) => setStruct(r.structure)).catch(() => {});
  }, [selTable?.id, conn.id, isMongo, dbParam, app.refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const savePositions = React.useCallback(() => {
    setNodes((ns) => {
      localStorage.setItem(posKey, JSON.stringify(Object.fromEntries(ns.map((n) => [n.id, n.position]))));
      return ns;
    });
  }, [posKey, setNodes]);

  async function exportPng() {
    const el = wrap.current?.querySelector(".react-flow__viewport") as HTMLElement | null;
    if (!el || !nodes.length) return;
    const b = rf.getNodesBounds(nodes);
    const w = Math.max(800, b.width + 80), h = Math.max(500, b.height + 80);
    const url = await toPng(el, { backgroundColor: resolvedTheme === "dark" ? "#111110" : "#f4f3ee", width: w, height: h, style: { width: `${w}px`, height: `${h}px`, transform: `translate(${-b.x + 40}px, ${-b.y + 40}px) scale(1)` } });
    const a = document.createElement("a"); a.href = url; a.download = `${conn.name}-schema.png`; a.click();
  }
  function exportMermaid() {
    if (!graph) return;
    const id = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "_");
    const lines = ["erDiagram", ...graph.relationships.map((r) => `  ${id(r.to)} ||--o{ ${id(r.from)} : "${r.name}"`), ...graph.tables.map((tb) => `  ${id(tb.id)} {\n${tb.columns.map((c) => `    ${id(c.type.split("(")[0].split(" ")[0]) || "type"} ${id(c.name)}${c.pk ? " PK" : c.fk ? " FK" : ""}`).join("\n")}\n  }`)];
    download(`${conn.name}-schema.mmd`, lines.join("\n"), "text/plain");
  }

  const can = app.role === "admin" && !conn.readOnly;
  const schemas = [...new Set((graph?.tables ?? []).map((x) => x.schema).filter(Boolean))] as string[];
  const ref = selTable ? { table: selTable.name, schema: selTable.schema } : null;
  const open = (o: DdlOp, title: string) => setOp({ op: o, title });

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
        <div className="relative w-56"><Search className="absolute left-2.5 top-2.5 size-3.5 text-faint" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tables & columns" className="pl-8" /></div>
        {graph ? <span className="text-xs text-muted">{graph.tables.length} {isMongo ? "collections" : "tables"} · {graph.relationships.length} relationships</span> : null}
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" onClick={() => { localStorage.removeItem(posKey); void load(); }}><RefreshCw /> Reset layout</Button>
          <Menu align="right" width="w-40" trigger={({ toggle }) => <Button size="sm" onClick={toggle}><Download /> Export</Button>} items={[{ label: "PNG image", onSelect: () => void exportPng() }, { label: "Mermaid ER", onSelect: exportMermaid }, { label: "JSON", onSelect: () => graph && download(`${conn.name}-schema.json`, JSON.stringify(graph, null, 2), "application/json") }]} />
          <Button size="sm" variant="primary" onClick={() => setDlg(isMongo ? "mongoColl" : "table")}><Plus /> {isMongo ? "New collection" : "New table"}</Button>
        </div>
      </div>
      {graph?.inferred ? <Alert tone="info" className="m-2 mb-0">MongoDB collections have no enforced schema. Fields shown are inferred from sampled documents, and no relationships are assumed.</Alert> : null}
      <div className="flex min-h-0 flex-1">
        <div ref={wrap} className="relative min-w-0 flex-1">
          {err ? <div className="p-5"><Alert tone="danger">{err}</Alert></div> : !graph ? <div className="p-5"><Skeleton className="h-64" /></div> : graph.tables.length === 0 ? <EmptyState icon={Workflow} title="Nothing to diagram yet" body="Create your first table or collection to see it here." /> : (
            <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onNodeDragStop={savePositions} onNodeClick={(_, n) => setSel(n.id)} onPaneClick={() => setSel(null)} minZoom={0.1} maxZoom={1.8} proOptions={{ hideAttribution: true }}>
              <Background gap={20} size={1} color="var(--border)" />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable className="!bg-surface" maskColor="rgba(0,0,0,0.12)" />
            </ReactFlow>
          )}
        </div>
        <aside className="hidden w-80 shrink-0 overflow-y-auto border-l border-border bg-surface lg:block">
          {!selTable ? <p className="p-5 text-[13px] text-muted">Select a {isMongo ? "collection" : "table"} to inspect it{isMongo ? "" : " and make controlled schema changes"}. Drag nodes to rearrange; scroll to zoom.</p> : (
            <div className="p-4">
              <div className="flex items-center gap-2"><h2 className="mono truncate font-semibold">{selTable.name}</h2><Badge>{selTable.type}</Badge></div>
              <p className="mb-3 text-xs text-muted">{selTable.columns.length} {isMongo ? "fields" : "columns"}</p>
              {!can ? <Alert tone="info" className="mb-3">{app.role !== "admin" ? "Schema changes need the admin role." : "Enable writes on this connection to change the schema."}</Alert> : null}
              {isMongo ? (
                <div className="space-y-2"><Button size="sm" disabled={!can} onClick={() => { setMongoForm({ name: "", field: "", dir: "1", unique: false }); setDlg("mongoIdx"); }}><Plus /> Create index</Button>
                  <Button size="sm" variant="danger" disabled={!can} onClick={() => open({ op: "dropCollection", name: selTable.name }, `Drop collection ${selTable.name}`)}><Trash2 /> Drop collection</Button></div>
              ) : selTable.type !== "table" ? <p className="text-xs text-muted">Views can’t be altered here.</p> : (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="xs" disabled={!can} onClick={() => setDlg("addCol")}><Plus /> Column</Button>
                    <Button size="xs" disabled={!can} onClick={() => setDlg("index")}><Plus /> Index</Button>
                    <Button size="xs" disabled={!can} onClick={() => setDlg("fk")}><Link2 /> Foreign key</Button>
                    <Button size="xs" variant="danger" disabled={!can} onClick={() => open({ op: "dropTable", table: selTable.name, schema: selTable.schema }, `Drop table ${selTable.name}`)}><Trash2 /> Drop</Button>
                  </div>
                  <section><h3 className="eyebrow mb-1.5">Columns</h3>
                    <ul className="divide-y divide-border rounded-md border border-border">
                      {(struct?.columns ?? selTable.columns.map((c) => ({ name: c.name, dataType: c.type, isPrimary: c.pk, nullable: c.nullable }))).map((c) => (
                        <li key={c.name} className="group flex items-center gap-1.5 px-2 py-1.5 text-xs">
                          {c.isPrimary ? <KeyRound className="size-3 text-accent" /> : <span className="size-3" />}<span className="mono font-medium">{c.name}</span><span className="mono truncate text-faint">{c.dataType}</span>
                          {struct && can ? <span className="ml-auto flex opacity-0 group-hover:opacity-100"><button aria-label="Modify column" className="p-1 text-muted hover:text-fg" onClick={() => { setAlterCol(struct.columns.find((x) => x.name === c.name) ?? null); setDlg("alterCol"); }}><Pencil className="size-3" /></button><button aria-label="Drop column" className="p-1 text-muted hover:text-danger" onClick={() => open({ op: "dropColumn", table: selTable.name, schema: selTable.schema, column: c.name }, `Drop column ${c.name}`)}><Trash2 className="size-3" /></button></span> : null}
                        </li>))}
                    </ul></section>
                  {struct ? <>
                    <section><h3 className="eyebrow mb-1.5">Indexes</h3>{struct.indexes.length === 0 ? <p className="text-xs text-muted">None</p> : <ul className="space-y-1">{struct.indexes.map((i) => <li key={i.name} className="group flex items-center gap-1.5 text-xs"><span className="mono truncate">{i.name}</span><span className="mono text-faint">({i.columns.join(", ")})</span>{i.unique ? <Badge>unique</Badge> : null}{!i.primary && can ? <button aria-label="Drop index" className="ml-auto p-1 text-muted opacity-0 hover:text-danger group-hover:opacity-100" onClick={() => open({ op: "dropIndex", table: selTable.name, schema: selTable.schema, name: i.name }, `Drop index ${i.name}`)}><Trash2 className="size-3" /></button> : null}</li>)}</ul>}</section>
                    <section><h3 className="eyebrow mb-1.5">Constraints</h3>{struct.constraints.length === 0 ? <p className="text-xs text-muted">None</p> : <ul className="space-y-1">{struct.constraints.map((c) => <li key={c.name} className="group flex items-center gap-1.5 text-xs"><Badge>{c.type}</Badge><span className="mono truncate">{c.name}</span>{c.type !== "PRIMARY KEY" && can ? <button aria-label="Drop constraint" className="ml-auto p-1 text-muted opacity-0 hover:text-danger group-hover:opacity-100" onClick={() => open({ op: "dropConstraint", table: selTable.name, schema: selTable.schema, name: c.name, kind: c.type === "FOREIGN KEY" ? "foreignKey" : "other" }, `Drop constraint ${c.name}`)}><Trash2 className="size-3" /></button> : null}</li>)}</ul>}</section>
                  </> : null}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      <NewTableDialog open={dlg === "table"} onClose={() => setDlg(null)} conn={conn} types={types} schemas={schemas} onOp={(o) => open(o, `Create table ${(o as unknown as { table: string }).table}`)} />
      <ColumnDialog open={dlg === "addCol" || dlg === "alterCol"} onClose={() => setDlg(null)} types={types} table={selTable?.name ?? ""} schema={selTable?.schema} existing={dlg === "alterCol" ? alterCol : null} onOp={(o) => open(o, o.op === "addColumn" ? "Add column" : "Modify column")} />
      <IndexDialog open={dlg === "index"} onClose={() => setDlg(null)} table={selTable?.name ?? ""} schema={selTable?.schema} columns={selTable?.columns.map((c) => c.name) ?? []} onOp={(o) => open(o, "Create index")} />
      <FkDialog open={dlg === "fk"} onClose={() => setDlg(null)} table={selTable?.name ?? ""} schema={selTable?.schema} columns={selTable?.columns.map((c) => c.name) ?? []} tables={(graph?.tables ?? []).filter((x) => x.type === "table").map((x) => ({ name: x.name, schema: x.schema, columns: x.columns.map((c) => c.name) }))} onOp={(o) => open(o, "Add foreign key")} />
      <Modal open={dlg === "mongoColl"} onClose={() => setDlg(null)} title="Create collection" footer={<><Button variant="ghost" onClick={() => setDlg(null)}>Cancel</Button><Button variant="primary" disabled={!mongoForm.name} onClick={() => { open({ op: "createCollection", name: mongoForm.name }, `Create collection ${mongoForm.name}`); setDlg(null); }}>Review</Button></>}><Field label="Collection name"><Input value={mongoForm.name} onChange={(e) => setMongoForm({ ...mongoForm, name: e.target.value })} className="mono" autoFocus /></Field></Modal>
      <Modal open={dlg === "mongoIdx"} onClose={() => setDlg(null)} title={`Create index on ${selTable?.name}`} footer={<><Button variant="ghost" onClick={() => setDlg(null)}>Cancel</Button><Button variant="primary" disabled={!mongoForm.field} onClick={() => { open({ op: "createIndex", collection: selTable!.name, keys: { [mongoForm.field]: Number(mongoForm.dir) }, unique: mongoForm.unique }, "Create index"); setDlg(null); }}>Review</Button></>}>
        <div className="grid grid-cols-2 gap-3"><Field label="Field"><Input value={mongoForm.field} onChange={(e) => setMongoForm({ ...mongoForm, field: e.target.value })} className="mono" list="fields" /><datalist id="fields">{selTable?.columns.map((c) => <option key={c.name} value={c.name} />)}</datalist></Field><Field label="Direction"><select className="h-8 rounded-md border border-border bg-surface px-2 text-[13px]" value={mongoForm.dir} onChange={(e) => setMongoForm({ ...mongoForm, dir: e.target.value })}><option value="1">Ascending</option><option value="-1">Descending</option></select></Field></div>
        <label className="mt-3 flex items-center gap-2 text-[13px]"><input type="checkbox" checked={mongoForm.unique} onChange={(e) => setMongoForm({ ...mongoForm, unique: e.target.checked })} className="accent-[var(--accent)]" /> Unique</label>
      </Modal>
      <DdlRunner conn={conn} op={op?.op ?? null} database={dbParam} title={op?.title ?? ""} onClose={() => setOp(null)} onDone={() => { void load(); app.bump(); }} />
    </div>
  );
}

export default function SchemaPage() {
  return <NoConnection>{(c) => <ReactFlowProvider><Designer key={c.id} conn={c} /></ReactFlowProvider>}</NoConnection>;
}
