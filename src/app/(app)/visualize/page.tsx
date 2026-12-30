"use client";
import { ArrowLeftRight, BarChart3, Download, GripVertical, LayoutDashboard, Play, Plus, Printer, RefreshCw, Save, Trash2, X } from "lucide-react";
import * as React from "react";
import { useApp } from "@/components/app-provider";
import { NoConnection } from "@/components/no-connection";
import { CodeEditor } from "@/components/query/code-editor";
import { Alert, Badge, Button, EmptyState, Field, IconButton, Input, Modal, Panel, Segmented, Select, Skeleton, Tabs } from "@/components/ui";
import { ChartView, suggestTypes, toSeries, type ChartType, type VizConfig } from "@/components/viz/chart-view";
import { api, errMsg } from "@/lib/api";
import type { ColumnInfo, Conn, ObjectInfo, QueryResult, Structure } from "@/lib/types";
import { cn, download, timeAgo } from "@/lib/utils";

interface Viz { id: string; connectionId: string; title: string; config: VizConfig; createdAt: string }
interface Dash { id: string; title: string; widgets: { id: string; vizId: string; span: number }[] }
const TYPES: { v: ChartType; label: string }[] = [{ v: "bar", label: "Bar" }, { v: "line", label: "Line" }, { v: "area", label: "Area" }, { v: "pie", label: "Pie" }, { v: "scatter", label: "Scatter" }, { v: "histogram", label: "Distribution" }, { v: "card", label: "Summary" }];
const AGGS = ["count", "sum", "avg", "min", "max", "none"] as const;

async function fetchData(connId: string, cfg: VizConfig): Promise<QueryResult> {
  return api<QueryResult>(`/api/connections/${connId}/chart`, { body: { source: cfg.source } });
}

/* ───────── Builder ───────── */
function Builder({ conn, onSaved }: { conn: Conn; onSaved: () => void }) {
  const app = useApp();
  const isMongo = conn.provider === "mongodb";
  const [kind, setKind] = React.useState<"table" | "query">("table");
  const [objs, setObjs] = React.useState<ObjectInfo[]>([]);
  const [tbl, setTbl] = React.useState("");
  const [cols, setCols] = React.useState<ColumnInfo[]>([]);
  const [x, setX] = React.useState("");
  const [y, setY] = React.useState("");
  const [agg, setAgg] = React.useState<(typeof AGGS)[number]>("count");
  const [bucket, setBucket] = React.useState<"none" | "day" | "month" | "year">("none");
  const [limit, setLimit] = React.useState(200);
  const [statement, setStatement] = React.useState(isMongo ? '{\n  "collection": "",\n  "operation": "aggregate",\n  "pipeline": [\n    { "$group": { "_id": "$status", "count": { "$sum": 1 } } }\n  ]\n}' : "SELECT 1 AS x, 1 AS y");
  const [xCol, setXCol] = React.useState("");
  const [yCol, setYCol] = React.useState("");
  const [type, setType] = React.useState<ChartType>("bar");
  const [result, setResult] = React.useState<QueryResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [saveOpen, setSaveOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");

  React.useEffect(() => {
    api<{ objects: ObjectInfo[] }>(`/api/connections/${conn.id}/meta?kind=objects`).then((r) => { setObjs(r.objects); if (r.objects[0]) setTbl(`${r.objects[0].schema ?? ""}\u0000${r.objects[0].name}`); }).catch(() => {});
    const pre = sessionStorage.getItem("dd.viz.query");
    if (pre) { try { const p = JSON.parse(pre); if (p.conn === conn.id) { setKind("query"); setStatement(p.statement); } } catch {} sessionStorage.removeItem("dd.viz.query"); }
  }, [conn.id]);
  React.useEffect(() => {
    if (!tbl) return;
    const [schema, name] = tbl.split("\u0000");
    const p = new URLSearchParams({ kind: "structure", table: name }); if (schema) p.set("schema", schema);
    api<{ structure: Structure }>(`/api/connections/${conn.id}/meta?${p}`).then((r) => {
      setCols(r.structure.columns);
      const first = r.structure.columns.find((c) => ["text", "enum", "date", "datetime", "boolean"].includes(c.kind)) ?? r.structure.columns[0];
      setX(first?.name ?? ""); setY(""); setAgg("count"); setBucket("none"); setResult(null);
    }).catch((e) => setErr(errMsg(e)));
  }, [tbl, conn.id]);

  const xKind = cols.find((c) => c.name === x)?.kind;
  const isDate = xKind === "date" || xKind === "datetime";
  const numeric = cols.filter((c) => c.kind === "integer" || c.kind === "number");

  const config = (): VizConfig => {
    if (kind === "table") { const [schema, name] = tbl.split("\u0000"); return { type, source: { kind: "table", ref: { name, schema: schema || undefined }, x, y: y || undefined, agg: y || agg === "count" ? agg : "count", bucket: isDate ? (bucket === "none" ? "month" : bucket) : "none", limit }, xCol: "x", yCol: "y" }; }
    return { type, source: { kind: "query", statement }, xCol, yCol };
  };

  async function run() {
    setBusy(true); setErr(null);
    try {
      const cfg = config();
      const r = await fetchData(conn.id, cfg);
      setResult(r);
      if (kind === "query") {
        const num = r.columns.find((c) => ["integer", "number"].includes(c.kind) && c.name !== r.columns[0].name) ?? r.columns[1];
        const xc = xCol && r.columns.some((c) => c.name === xCol) ? xCol : r.columns[0]?.name ?? "";
        const yc = yCol && r.columns.some((c) => c.name === yCol) ? yCol : num?.name ?? "";
        setXCol(xc); setYCol(yc);
        const s = suggestTypes(r, xc, yc); if (s[0]) setType(s[0]);
      } else { const s = suggestTypes(r); if (s[0]) setType(s[0]); }
    } catch (e) { setErr(errMsg(e)); setResult(null); } finally { setBusy(false); }
  }

  const xc = kind === "table" ? "x" : xCol; const yc = kind === "table" ? "y" : yCol;
  const points = result ? toSeries(result, xc, yc || undefined) : [];
  const suggested = suggestTypes(result, xc, yc || undefined);

  async function save() {
    await api("/api/visualizations", { body: { connectionId: conn.id, title, config: { ...config(), type } } });
    setSaveOpen(false); app.notify({ tone: "ok", title: "Chart saved", body: title }); onSaved();
  }

  return (
    <div className="grid gap-5 p-5 xl:grid-cols-[360px_1fr]">
      <Panel title="Data source" bodyClass="space-y-3 p-3.5">
        <Segmented value={kind} onChange={(k) => { setKind(k); setResult(null); setErr(null); }} options={[{ value: "table", label: isMongo ? "Collection" : "Table" }, { value: "query", label: "Query" }]} />
        {kind === "table" ? (
          <>
            <Field label={isMongo ? "Collection" : "Table"}><Select value={tbl} onChange={(e) => setTbl(e.target.value)}>{objs.map((o) => <option key={`${o.schema}${o.name}`} value={`${o.schema ?? ""}\u0000${o.name}`}>{o.schema && o.schema !== "public" ? `${o.schema}.` : ""}{o.name}</option>)}</Select></Field>
            <Field label="Group by (X axis)"><Select value={x} onChange={(e) => setX(e.target.value)}>{cols.filter((c) => c.kind !== "binary").map((c) => <option key={c.name}>{c.name}</option>)}</Select></Field>
            {isDate ? <Field label="Time bucket"><Select value={bucket === "none" ? "month" : bucket} onChange={(e) => setBucket(e.target.value as typeof bucket)}><option value="day">Day</option><option value="month">Month</option><option value="year">Year</option></Select></Field> : null}
            <div className="grid grid-cols-2 gap-2">
              <Field label="Aggregate"><Select value={agg} onChange={(e) => setAgg(e.target.value as typeof agg)}>{AGGS.map((a) => <option key={a}>{a}</option>)}</Select></Field>
              <Field label="Value column"><Select value={y} onChange={(e) => setY(e.target.value)} disabled={agg === "count" && false}><option value="">{agg === "count" ? "(count rows)" : "— choose —"}</option>{numeric.map((c) => <option key={c.name}>{c.name}</option>)}</Select></Field>
            </div>
            <Field label="Max groups"><Input type="number" value={limit} min={1} max={5000} onChange={(e) => setLimit(Math.min(5000, Math.max(1, Number(e.target.value) || 200)))} /></Field>
          </>
        ) : (
          <>
            <div className="h-44 overflow-hidden rounded-md border border-border"><CodeEditor language={isMongo ? "json" : "sql"} value={statement} onChange={setStatement} minimal={isMongo} onRun={() => void run()} /></div>
            <p className="text-[11px] text-muted">{isMongo ? "Use find or aggregate." : "Read-only SELECT queries."} The first column becomes X; pick the value column below after running.</p>
            {result ? <div className="grid grid-cols-2 gap-2"><Field label="X"><Select value={xCol} onChange={(e) => setXCol(e.target.value)}>{result.columns.map((c) => <option key={c.name}>{c.name}</option>)}</Select></Field><Field label="Y"><Select value={yCol} onChange={(e) => setYCol(e.target.value)}><option value="">(none)</option>{result.columns.map((c) => <option key={c.name}>{c.name}</option>)}</Select></Field></div> : null}
          </>
        )}
        <Button variant="primary" className="w-full" onClick={() => void run()} loading={busy} disabled={kind === "table" && (!x || (agg !== "count" && agg !== "none" && !y))}><Play /> {result ? "Refresh data" : "Build chart"}</Button>
        {err ? <Alert tone="danger">{err}</Alert> : null}
      </Panel>
      <Panel title="Preview" actions={result ? <Button size="xs" variant="primary" onClick={() => { setTitle(""); setSaveOpen(true); }}><Save /> Save chart</Button> : null} bodyClass="p-4">
        {!result ? <EmptyState icon={BarChart3} title="Build a chart from your data" body="Choose a source and press Build chart. Every chart is computed by a live, read-only query — nothing is sampled or invented." /> : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {TYPES.map((t) => <button key={t.v} onClick={() => setType(t.v)} className={cn("flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs", type === t.v ? "border-accent bg-accent-soft font-medium text-accent" : "border-border hover:bg-surface-2")}>{t.label}{suggested.includes(t.v) ? <span className="text-[9px] uppercase text-accent">suggested</span> : null}</button>)}
            </div>
            <ChartView type={type} points={points} height={340} yLabel={kind === "table" ? (agg === "count" ? "count" : `${agg}(${y})`) : yCol} />
            <p className="mt-2 text-[11px] text-faint">{result.rowCount} data point{result.rowCount === 1 ? "" : "s"} · computed in {result.durationMs} ms{result.truncated ? " · truncated" : ""}</p>
          </>
        )}
      </Panel>
      <Modal open={saveOpen} onClose={() => setSaveOpen(false)} title="Save chart" footer={<><Button variant="ghost" onClick={() => setSaveOpen(false)}>Cancel</Button><Button variant="primary" disabled={!title.trim()} onClick={() => void save()}>Save</Button></>}>
        <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
        <p className="mt-2 text-xs text-muted">Only the source and settings are stored. Data is re-queried each time the chart is shown.</p>
      </Modal>
    </div>
  );
}

/* ───────── widget ───────── */
function Widget({ viz, conn, filter, tick, height = 240 }: { viz: Viz; conn: Conn | undefined; filter?: { text: string; from: string; to: string }; tick: number; height?: number }) {
  const [res, setRes] = React.useState<QueryResult | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    setErr(null);
    if (!conn) { setErr("This chart’s connection no longer exists."); return; }
    fetchData(conn.id, viz.config).then(setRes).catch((e) => setErr(errMsg(e)));
  }, [viz.id, viz.config, conn, tick]);
  if (err) return <p className="p-3 text-xs text-danger">{err}</p>;
  if (!res) return <Skeleton className="m-3 h-40" />;
  let pts = toSeries(res, viz.config.xCol, viz.config.yCol);
  if (filter?.text) pts = pts.filter((p) => String(p.x).toLowerCase().includes(filter.text.toLowerCase()));
  if (filter?.from) pts = pts.filter((p) => !/^\d{4}/.test(String(p.x)) || String(p.x) >= filter.from);
  if (filter?.to) pts = pts.filter((p) => !/^\d{4}/.test(String(p.x)) || String(p.x).slice(0, filter.to.length) <= filter.to);
  return <div className="p-2"><ChartView type={viz.config.type} points={pts} height={height} /></div>;
}

/* ───────── dashboards ───────── */
function Dashboards({ vizs, conns }: { vizs: Viz[]; conns: Conn[] }) {
  const app = useApp();
  const [dashes, setDashes] = React.useState<Dash[]>([]);
  const [cur, setCur] = React.useState<string>("");
  const [newOpen, setNewOpen] = React.useState(false);
  const [newTitle, setNewTitle] = React.useState("");
  const [add, setAdd] = React.useState("");
  const [tick, setTick] = React.useState(0);
  const [filter, setFilter] = React.useState({ text: "", from: "", to: "" });
  const [drag, setDrag] = React.useState<string | null>(null);
  const canEdit = app.role !== "viewer";

  const load = React.useCallback(async () => { const r = await api<{ items: Dash[] }>("/api/dashboards"); setDashes(r.items); setCur((c) => c || r.items[0]?.id || ""); }, []);
  React.useEffect(() => { void load(); }, [load]);
  const d = dashes.find((x) => x.id === cur);
  const save = async (patch: Partial<Dash>) => { if (!d) return; setDashes((ds) => ds.map((x) => (x.id === d.id ? { ...x, ...patch } : x))); await api(`/api/dashboards/${d.id}`, { method: "PATCH", body: patch }).catch((e) => app.notify({ tone: "error", title: "Could not save dashboard", body: errMsg(e) })); };

  async function exportReport() {
    if (!d) return;
    const out = [];
    for (const w of d.widgets) {
      const v = vizs.find((x) => x.id === w.vizId); const c = conns.find((x) => x.id === v?.connectionId);
      if (!v || !c) continue;
      try { const r = await fetchData(c.id, v.config); out.push({ title: v.title, type: v.config.type, source: v.config.source, columns: r.columns.map((c) => c.name), rows: r.rows }); } catch (e) { out.push({ title: v.title, error: errMsg(e) }); }
    }
    download(`${d.title.replace(/\W+/g, "_")}-report.json`, JSON.stringify({ dashboard: d.title, generatedAt: new Date().toISOString(), widgets: out }, null, 2), "application/json");
  }

  return (
    <div className="p-5">
      <div className="mb-4 flex flex-wrap items-center gap-2 no-print">
        <Select value={cur} onChange={(e) => setCur(e.target.value)} className="w-56" aria-label="Dashboard">{dashes.length === 0 ? <option value="">No dashboards</option> : null}{dashes.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</Select>
        {canEdit ? <Button onClick={() => { setNewTitle(""); setNewOpen(true); }}><Plus /> New dashboard</Button> : null}
        {d ? (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Input placeholder="Filter categories…" value={filter.text} onChange={(e) => setFilter({ ...filter, text: e.target.value })} className="w-40" aria-label="Category filter" />
            <Input placeholder="From (YYYY-MM)" value={filter.from} onChange={(e) => setFilter({ ...filter, from: e.target.value })} className="w-32" aria-label="From date" />
            <Input placeholder="To (YYYY-MM)" value={filter.to} onChange={(e) => setFilter({ ...filter, to: e.target.value })} className="w-32" aria-label="To date" />
            <IconButton label="Refresh all charts" onClick={() => setTick((t) => t + 1)}><RefreshCw /></IconButton>
            <Button onClick={() => void exportReport()}><Download /> Export report</Button>
            <IconButton label="Print / save as PDF" onClick={() => window.print()}><Printer /></IconButton>
            {canEdit ? <IconButton label="Delete dashboard" className="hover:text-danger" onClick={async () => { await api(`/api/dashboards/${d.id}`, { method: "DELETE" }); setCur(""); await load(); }}><Trash2 /></IconButton> : null}
          </div>
        ) : null}
      </div>
      {!d ? <EmptyState icon={LayoutDashboard} title="No dashboard yet" body="Combine saved charts into a dashboard. Save charts from the Builder first." action={canEdit ? <Button variant="primary" onClick={() => setNewOpen(true)}><Plus /> New dashboard</Button> : undefined} /> : (
        <>
          <input defaultValue={d.title} key={d.id} disabled={!canEdit} onBlur={(e) => e.target.value.trim() && e.target.value !== d.title && void save({ title: e.target.value.trim() })} className="mb-3 w-full max-w-xl border-b border-transparent bg-transparent text-xl font-semibold tracking-tight outline-none hover:border-border focus:border-accent" aria-label="Dashboard title" />
          {canEdit ? (
            <div className="mb-4 flex items-center gap-2 no-print">
              <Select value={add} onChange={(e) => setAdd(e.target.value)} className="w-64"><option value="">Add a saved chart…</option>{vizs.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}</Select>
              <Button disabled={!add} onClick={() => { void save({ widgets: [...d.widgets, { id: Math.random().toString(36).slice(2, 9), vizId: add, span: 1 }] }); setAdd(""); }}><Plus /> Add</Button>
            </div>
          ) : null}
          {d.widgets.length === 0 ? <p className="py-10 text-center text-[13px] text-muted">Empty dashboard. Add a chart above.</p> : (
            <div className="grid gap-4 lg:grid-cols-3">
              {d.widgets.map((w) => {
                const v = vizs.find((x) => x.id === w.vizId);
                return (
                  <div key={w.id} draggable={canEdit} onDragStart={() => setDrag(w.id)} onDragOver={(e) => canEdit && e.preventDefault()} onDrop={() => { if (!drag || drag === w.id) return; const ws = [...d.widgets]; const from = ws.findIndex((x) => x.id === drag); const to = ws.findIndex((x) => x.id === w.id); const [m] = ws.splice(from, 1); ws.splice(to, 0, m); void save({ widgets: ws }); setDrag(null); }}
                    className={cn("rounded-lg border border-border bg-surface", w.span === 2 ? "lg:col-span-2" : w.span === 3 ? "lg:col-span-3" : "", drag === w.id && "opacity-50")}>
                    <header className="flex h-9 items-center gap-1 border-b border-border px-2.5">
                      {canEdit ? <GripVertical className="size-3.5 cursor-grab text-faint no-print" /> : null}
                      <span className="truncate text-[13px] font-medium">{v?.title ?? "Missing chart"}</span>
                      {canEdit ? <div className="ml-auto flex items-center no-print">
                        <IconButton label="Resize" size="sm" onClick={() => void save({ widgets: d.widgets.map((x) => (x.id === w.id ? { ...x, span: (x.span % 3) + 1 } : x)) })}><ArrowLeftRight /></IconButton>
                        <IconButton label="Remove from dashboard" size="sm" onClick={() => void save({ widgets: d.widgets.filter((x) => x.id !== w.id) })}><X /></IconButton>
                      </div> : null}
                    </header>
                    {v ? <Widget viz={v} conn={conns.find((c) => c.id === v.connectionId)} filter={filter} tick={tick} /> : <p className="p-3 text-xs text-muted">This chart was deleted.</p>}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="New dashboard" footer={<><Button variant="ghost" onClick={() => setNewOpen(false)}>Cancel</Button><Button variant="primary" disabled={!newTitle.trim()} onClick={async () => { const r = await api<{ item: Dash }>("/api/dashboards", { body: { title: newTitle } }); setNewOpen(false); await load(); setCur(r.item.id); }}>Create</Button></>}>
        <Field label="Title"><Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} autoFocus /></Field>
      </Modal>
    </div>
  );
}

export default function VisualizePage() {
  const app = useApp();
  const [tab, setTab] = React.useState<"builder" | "saved" | "dash">("builder");
  const [vizs, setVizs] = React.useState<Viz[]>([]);
  const [tick, setTick] = React.useState(0);
  const loadViz = React.useCallback(async () => setVizs((await api<{ items: Viz[] }>("/api/visualizations")).items), []);
  React.useEffect(() => { void loadViz().catch(() => {}); }, [loadViz]);

  return (
    <NoConnection>
      {(conn) => (
        <div>
          <div className="border-b border-border px-5 pt-3"><Tabs value={tab} onChange={setTab} tabs={[{ value: "builder", label: "Chart builder" }, { value: "saved", label: "Saved charts", count: vizs.length }, { value: "dash", label: "Dashboards" }]} /></div>
          {tab === "builder" ? <Builder key={conn.id} conn={conn} onSaved={() => { void loadViz(); }} /> : null}
          {tab === "saved" ? (
            <div className="p-5">
              {vizs.length === 0 ? <EmptyState icon={BarChart3} title="No saved charts" body="Build a chart and press Save chart to keep it here." /> : (
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {vizs.map((v) => {
                    const c = app.connections.find((x) => x.id === v.connectionId);
                    return (
                      <Panel key={v.id} title={v.title} actions={<IconButton label="Delete chart" size="sm" onClick={async () => { await api(`/api/visualizations/${v.id}`, { method: "DELETE" }); await loadViz(); }}><Trash2 /></IconButton>}>
                        <Widget viz={v} conn={c} tick={tick} height={200} />
                        <div className="flex items-center justify-between border-t border-border px-3 py-1.5 text-[11px] text-faint"><span>{c?.name ?? "deleted connection"}</span><span className="flex items-center gap-2"><Badge>{v.config.type}</Badge>{timeAgo(v.createdAt)}</span></div>
                      </Panel>
                    );
                  })}
                </div>
              )}
              {vizs.length ? <div className="mt-3"><Button size="sm" onClick={() => setTick((t) => t + 1)}><RefreshCw /> Refresh</Button></div> : null}
            </div>
          ) : null}
          {tab === "dash" ? <Dashboards vizs={vizs} conns={app.connections} /> : null}
        </div>
      )}
    </NoConnection>
  );
}
