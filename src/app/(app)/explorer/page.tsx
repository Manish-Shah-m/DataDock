"use client";
import { ChevronDown, Copy, Eye, FolderTree, KeyRound, Link2, RefreshCw, Search, SquareTerminal, Table2, Layers, Table as TableIcon, Workflow } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { targetHref, useApp, useTarget } from "@/components/app-provider";
import { NoConnection } from "@/components/no-connection";
import { Badge, Button, ContextMenu, EmptyState, IconButton, Input, Select, Skeleton, Tabs, type MenuItem } from "@/components/ui";
import { api, errMsg } from "@/lib/api";
import type { ColumnInfo, Conn, ObjectInfo, Structure } from "@/lib/types";
import { cn, copyText, fmtBytes, fmtNum } from "@/lib/utils";

function ObjIcon({ type }: { type: string }) {
  if (type === "view" || type === "materialized") return <Eye className="size-3.5 text-faint" />;
  if (type === "collection") return <Layers className="size-3.5 text-faint" />;
  return <TableIcon className="size-3.5 text-faint" />;
}

function Explorer({ conn }: { conn: Conn }) {
  const app = useApp();
  const router = useRouter();
  const t = useTarget();
  const [dbs, setDbs] = React.useState<string[]>([]);
  const database = t.database ?? conn.databaseName;
  const [objs, setObjs] = React.useState<ObjectInfo[] | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [q, setQ] = React.useState("");
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const [struct, setStruct] = React.useState<Structure | null>(null);
  const [sErr, setSErr] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<"columns" | "indexes" | "relations" | "stats">("columns");
  const [menu, setMenu] = React.useState<{ at: { x: number; y: number }; o: ObjectInfo } | null>(null);
  const isMongo = conn.provider === "mongodb";
  const dbParam = database && database !== conn.databaseName ? database : undefined;

  const load = React.useCallback(async () => {
    setObjs(null);
    setErr(null);
    try {
      const qs = dbParam ? `&database=${encodeURIComponent(dbParam)}` : "";
      const [d, o] = await Promise.all([api<{ databases: string[] }>(`/api/connections/${conn.id}/meta?kind=databases`), api<{ objects: ObjectInfo[] }>(`/api/connections/${conn.id}/meta?kind=objects${qs}`)]);
      setDbs(d.databases);
      setObjs(o.objects);
    } catch (e) {
      setErr(errMsg(e));
    }
  }, [conn.id, dbParam]);
  React.useEffect(() => {
    void load();
  }, [load, app.refreshTick, app.live.changeSeq]);

  const selected = t.table;
  const selSchema = t.schema;
  React.useEffect(() => {
    if (!selected) { setStruct(null); return; }
    setSErr(null);
    const p = new URLSearchParams({ kind: "structure", table: selected });
    if (selSchema) p.set("schema", selSchema);
    if (dbParam) p.set("database", dbParam);
    api<{ structure: Structure }>(`/api/connections/${conn.id}/meta?${p}`).then((r) => setStruct(r.structure)).catch((e) => { setStruct(null); setSErr(errMsg(e)); });
  }, [conn.id, selected, selSchema, dbParam, app.refreshTick]);

  const select = (o: ObjectInfo) => router.replace(targetHref("/explorer", { c: conn.id, db: dbParam, schema: o.schema, table: o.name }));
  const open = (o: ObjectInfo, path = "/data") => {
    app.pushRecent({ connectionId: conn.id, database: dbParam, schema: o.schema, name: o.name, type: o.type });
    router.push(targetHref(path, { c: conn.id, db: dbParam, schema: o.schema, table: o.name }));
  };
  const qual = (o: ObjectInfo) => (o.schema && o.schema !== "public" ? `${o.schema}.${o.name}` : o.name);

  const filtered = (objs ?? []).filter((o) => qual(o).toLowerCase().includes(q.toLowerCase()));
  const groups = new Map<string, ObjectInfo[]>();
  for (const o of filtered) {
    const k = isMongo || conn.provider !== "postgres" ? "" : (o.schema ?? "public");
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }

  const menuItems = (o: ObjectInfo): MenuItem[] => [
    { label: "Open records", icon: Table2, onSelect: () => open(o) },
    { label: "View structure", icon: FolderTree, onSelect: () => select(o) },
    { label: "Query in Studio", icon: SquareTerminal, onSelect: () => open(o, "/query") },
    { label: "Show in diagram", icon: Workflow, onSelect: () => open(o, "/schema") },
    { separator: true, label: "" },
    { label: "Copy name", icon: Copy, onSelect: () => void copyText(o.name).then(() => app.notify({ tone: "ok", title: "Copied", body: o.name })) },
    { label: "Refresh metadata", icon: RefreshCw, onSelect: () => void load() },
  ];

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="flex max-h-[45vh] shrink-0 flex-col border-b border-border md:max-h-none md:w-72 md:border-b-0 md:border-r">
        <div className="space-y-2 border-b border-border p-2.5">
          <div className="flex items-center gap-1.5">
            <Select value={database} onChange={(e) => router.replace(targetHref("/explorer", { c: conn.id, db: e.target.value === conn.databaseName ? undefined : e.target.value }))} aria-label="Database">
              {(dbs.length ? dbs : [database]).map((d) => <option key={d}>{d}</option>)}
            </Select>
            <IconButton label="Refresh metadata" onClick={() => void load()}><RefreshCw /></IconButton>
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 size-3.5 text-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={isMongo ? "Search collections" : "Search tables & views"} className="pl-8" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {err ? <p className="p-3 text-[13px] text-danger">{err}</p> : null}
          {!objs && !err ? Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="m-1.5 h-5" />) : null}
          {objs && filtered.length === 0 ? <p className="p-4 text-center text-[13px] text-muted">{objs.length === 0 ? `This database has no ${isMongo ? "collections" : "tables"}.` : "No matches."}</p> : null}
          {[...groups.entries()].map(([schema, items]) => (
            <div key={schema} className="mb-1">
              {schema ? (
                <button onClick={() => setCollapsed((c) => ({ ...c, [schema]: !c[schema] }))} className="flex w-full items-center gap-1 px-1.5 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-faint hover:text-fg">
                  <ChevronDown className={cn("size-3 transition-transform", collapsed[schema] && "-rotate-90")} /> {schema} <span className="font-normal">({items.length})</span>
                </button>
              ) : null}
              {!collapsed[schema] && items.map((o) => (
                <button
                  key={`${o.schema}.${o.name}`}
                  onClick={() => select(o)}
                  onDoubleClick={() => open(o)}
                  onContextMenu={(e) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, o }); }}
                  className={cn("flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[13px] hover:bg-surface-2", selected === o.name && (selSchema ?? o.schema) === o.schema && "bg-accent-soft text-accent")}
                >
                  <ObjIcon type={o.type} />
                  <span className="min-w-0 flex-1 truncate">{o.name}</span>
                  {o.rowEstimate !== null && o.rowEstimate !== undefined ? <span className="mono text-[10.5px] text-faint">{fmtNum(o.rowEstimate)}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="border-t border-border px-3 py-1.5 text-[11px] text-faint">{objs ? `${objs.length} object${objs.length === 1 ? "" : "s"} · right-click for actions` : "Loading…"}</div>
      </aside>

      <section className="min-w-0 flex-1 overflow-y-auto">
        {!selected ? (
          <EmptyState icon={FolderTree} title="Select a table or collection" body="Structure, columns, indexes, relationships and statistics are read live from the database." />
        ) : sErr ? (
          <div className="p-6 text-[13px] text-danger">{sErr}</div>
        ) : !struct ? (
          <div className="space-y-2 p-5"><Skeleton className="h-8 w-64" /><Skeleton className="h-40" /></div>
        ) : (
          <StructureView s={struct} tab={tab} setTab={setTab} onOpen={() => open({ name: struct.ref.name, schema: struct.ref.schema, type: struct.type })} onQuery={() => open({ name: struct.ref.name, schema: struct.ref.schema, type: struct.type }, "/query")} onRefresh={() => app.bump()} conn={conn} />
        )}
      </section>
      <ContextMenu at={menu?.at ?? null} items={menu ? menuItems(menu.o) : []} onClose={() => setMenu(null)} />
    </div>
  );
}

function StructureView({ s, tab, setTab, onOpen, onQuery, onRefresh, conn }: { s: Structure; tab: "columns" | "indexes" | "relations" | "stats"; setTab: (t: "columns" | "indexes" | "relations" | "stats") => void; onOpen: () => void; onQuery: () => void; onRefresh: () => void; conn: Conn }) {
  const app = useApp();
  const fkOf = (c: ColumnInfo) => s.foreignKeys.find((f) => f.columns.includes(c.name));
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="mono truncate text-base font-semibold">{s.ref.schema && s.ref.schema !== "public" ? `${s.ref.schema}.` : ""}{s.ref.name}</h2>
            <Badge>{s.type}</Badge>
            {!s.editable ? <Badge tone="warn">read-only</Badge> : null}
          </div>
          <p className="mt-0.5 text-xs text-muted">
            {s.columns.length} {conn.provider === "mongodb" ? "fields" : "columns"} · ~{fmtNum(Number(s.stats.rowEstimate ?? 0))} {conn.provider === "mongodb" ? "documents" : "rows"}
            {s.sampled ? ` · inferred from ${s.stats.sampledDocuments} sampled documents` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" onClick={() => void copyText(s.ref.name).then(() => app.notify({ tone: "ok", title: "Name copied" }))}><Copy /> Copy name</Button>
          <Button size="sm" onClick={onQuery}><SquareTerminal /> Query</Button>
          <Button size="sm" variant="primary" onClick={onOpen}><Table2 /> Open records</Button>
          <IconButton label="Refresh structure" onClick={onRefresh}><RefreshCw /></IconButton>
        </div>
      </div>
      <div className="px-5 pt-1">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: "columns", label: conn.provider === "mongodb" ? "Fields" : "Columns", count: s.columns.length },
          { value: "indexes", label: "Indexes", count: s.indexes.length },
          { value: "relations", label: "Constraints & relationships", count: s.constraints.length + s.foreignKeys.length },
          { value: "stats", label: "Statistics" },
        ]} />
      </div>
      <div className="p-5">
        {tab === "columns" ? (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[640px] text-[13px]">
              <thead><tr className="border-b border-border bg-surface-2 text-left text-[11px] uppercase tracking-wide text-faint">
                {["Name", "Type", "Nullable", "Default", "Keys"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
              </tr></thead>
              <tbody>
                {s.columns.map((c) => {
                  const fk = fkOf(c);
                  return (
                    <tr key={c.name} className="border-b border-border last:border-0">
                      <td className="mono px-3 py-2 font-medium">{c.name}{c.presence !== undefined && c.presence < 1 ? <span className="ml-1.5 font-sans text-[10.5px] text-faint">{Math.round(c.presence * 100)}% of docs</span> : null}</td>
                      <td className="mono px-3 py-2 text-xs text-muted">{c.dataType}</td>
                      <td className="px-3 py-2 text-xs">{c.nullable ? "yes" : <b>no</b>}</td>
                      <td className="mono max-w-56 truncate px-3 py-2 text-xs text-muted" title={c.default ?? ""}>{c.default ?? "—"}</td>
                      <td className="px-3 py-2"><div className="flex gap-1">
                        {c.isPrimary ? <Badge tone="accent"><KeyRound className="size-3" />PK</Badge> : null}
                        {fk ? <Badge><Link2 className="size-3" />{fk.refTable}.{fk.refColumns.join(",")}</Badge> : null}
                      </div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        {tab === "indexes" ? (
          s.indexes.length === 0 ? <p className="text-[13px] text-muted">No indexes.</p> : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-[13px]"><thead><tr className="border-b border-border bg-surface-2 text-left text-[11px] uppercase tracking-wide text-faint">{["Name", "Columns", "Type", "Flags"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
                <tbody>{s.indexes.map((i) => (
                  <tr key={i.name} className="border-b border-border last:border-0">
                    <td className="mono px-3 py-2 font-medium">{i.name}</td>
                    <td className="mono px-3 py-2 text-xs">{i.columns.join(", ")}</td>
                    <td className="px-3 py-2 text-xs text-muted">{i.method ?? "—"}</td>
                    <td className="px-3 py-2"><div className="flex gap-1">{i.primary ? <Badge tone="accent">primary</Badge> : null}{i.unique && !i.primary ? <Badge>unique</Badge> : null}</div></td>
                  </tr>))}</tbody></table>
            </div>
          )
        ) : null}
        {tab === "relations" ? (
          <div className="space-y-5">
            <div>
              <h3 className="eyebrow mb-2">Foreign keys</h3>
              {s.foreignKeys.length === 0 ? <p className="text-[13px] text-muted">{conn.provider === "mongodb" ? "MongoDB does not enforce relationships." : "No foreign keys."}</p> : (
                <ul className="space-y-1.5">{s.foreignKeys.map((f) => (
                  <li key={f.name} className="mono rounded-md border border-border bg-surface px-3 py-2 text-xs"><span className="font-semibold">{f.name}</span>: ({f.columns.join(", ")}) → {f.refSchema && f.refSchema !== "public" ? f.refSchema + "." : ""}{f.refTable}({f.refColumns.join(", ")}) <span className="text-faint">on delete {f.onDelete?.toLowerCase()}</span></li>
                ))}</ul>
              )}
            </div>
            <div>
              <h3 className="eyebrow mb-2">Constraints</h3>
              {s.constraints.length === 0 ? <p className="text-[13px] text-muted">No constraints.</p> : (
                <ul className="space-y-1.5">{s.constraints.map((c) => <li key={c.name} className="mono rounded-md border border-border bg-surface px-3 py-2 text-xs"><Badge className="mr-2">{c.type}</Badge><span className="font-semibold">{c.name}</span>{c.definition ? <span className="text-muted"> — {c.definition}</span> : null}</li>)}</ul>
              )}
            </div>
            <Link href={targetHref("/schema", { c: conn.id, schema: s.ref.schema, table: s.ref.name })} className="inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline"><Workflow className="size-3.5" /> See relationships in the diagram</Link>
          </div>
        ) : null}
        {tab === "stats" ? (
          <dl className="grid max-w-2xl grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3">
            {Object.entries(s.stats).map(([k, v]) => (
              <div key={k} className="bg-surface px-3.5 py-3">
                <dt className="eyebrow">{k.replace(/([A-Z])/g, " $1")}</dt>
                <dd className="mono mt-1 truncate text-[13px]" title={String(v ?? "")}>{/bytes$/i.test(k) ? fmtBytes(Number(v)) : typeof v === "number" ? fmtNum(v) : (v ?? "—")}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    </div>
  );
}

export default function ExplorerPage() {
  return <NoConnection>{(c) => <Explorer key={c.id} conn={c} />}</NoConnection>;
}
