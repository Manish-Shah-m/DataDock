"use client";
import { AlignLeft, BookmarkPlus, ChevronDown, History as HistoryIcon, Lightbulb, Play, Plus, Sparkles, Undo2, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { format as formatSql } from "sql-formatter";
import { useApp, useTarget } from "@/components/app-provider";
import { NoConnection } from "@/components/no-connection";
import { CodeEditor, setCompletionSchema } from "@/components/query/code-editor";
import { ResultGrid } from "@/components/query/result-grid";
import { Alert, Badge, Button, Field, IconButton, Input, Menu, Modal, Select, Spinner, Tabs } from "@/components/ui";
import { api, ApiClientError, errMsg } from "@/lib/api";
import type { Conn, ObjectInfo, QueryResult, SchemaGraph } from "@/lib/types";
import { cn, copyText, fmtMs, timeAgo } from "@/lib/utils";

/* ───────── types ───────── */
interface MongoState { collection: string; op: string; filter: string; projection: string; sort: string; limit: string; pipeline: string; document: string; update: string; field: string }
interface QTab { id: string; title: string; text: string; mongo: MongoState }
interface Preflight { requiresConfirmation: true; operation: string; destructive: boolean; missingWhere: boolean; database: string; connection: string; canRollback: boolean; rollbackNote: string; warnings: string[] }
interface HistoryItem { id: string; operation: string; statement: string; status: "success" | "error"; durationMs: number; createdAt: string; language: "sql" | "mongo"; rowCount: number | null; user: string | null }
interface Saved { id: string; name: string; folder: string; body: string; language: "sql" | "mongo"; connectionId: string | null }
interface Proposal { language: "sql" | "mongo"; statement: string; explanation: string; confidence: string; operation: string; write: boolean; destructive: boolean; warnings: string[]; valid: boolean }

const MONGO_OPS = ["find", "aggregate", "countDocuments", "distinct", "insertOne", "insertMany", "updateOne", "updateMany", "deleteOne", "deleteMany"];
const emptyMongo = (collection = ""): MongoState => ({ collection, op: "find", filter: "{}", projection: "", sort: "", limit: "50", pipeline: "[\n  { \"$match\": {} },\n  { \"$limit\": 10 }\n]", document: "{\n  \n}", update: "{ \"$set\": { } }", field: "" });
const MONGO_EXAMPLES: { label: string; apply: (m: MongoState) => MongoState }[] = [
  { label: "Find the first 20 documents", apply: (m) => ({ ...m, op: "find", filter: "{}", sort: "", limit: "20" }) },
  { label: "Find with a condition ($gt)", apply: (m) => ({ ...m, op: "find", filter: "{ \"price\": { \"$gt\": 100 } }", sort: "{ \"price\": -1 }", limit: "10" }) },
  { label: "Count by a field (aggregation)", apply: (m) => ({ ...m, op: "aggregate", pipeline: "[\n  { \"$group\": { \"_id\": \"$status\", \"count\": { \"$sum\": 1 } } },\n  { \"$sort\": { \"count\": -1 } }\n]" }) },
  { label: "Distinct values of a field", apply: (m) => ({ ...m, op: "distinct", field: "status", filter: "{}" }) },
  { label: "Update one document (write)", apply: (m) => ({ ...m, op: "updateOne", filter: "{ \"_id\": { \"$oid\": \"…\" } }", update: "{ \"$set\": { \"status\": \"done\" } }" }) },
];

function jsonOrErr(label: string, text: string, required = false): { v?: unknown; err?: string } {
  if (!text.trim()) return required ? { err: `${label} is required` } : {};
  try { return { v: JSON.parse(text) }; } catch (e) { return { err: `${label}: ${(e as Error).message}` }; }
}
function buildSpec(m: MongoState): { spec?: Record<string, unknown>; errors: string[] } {
  const errors: string[] = [];
  const spec: Record<string, unknown> = { collection: m.collection, operation: m.op };
  const add = (key: string, label: string, text: string, required = false) => { const r = jsonOrErr(label, text, required); if (r.err) errors.push(r.err); else if (r.v !== undefined) spec[key] = r.v; };
  if (!m.collection) errors.push("Choose a collection");
  if (["find", "countDocuments", "distinct", "updateOne", "updateMany", "deleteOne", "deleteMany"].includes(m.op)) add("filter", "Filter", m.filter);
  if (m.op === "find") { add("projection", "Projection", m.projection); add("sort", "Sort", m.sort); if (m.limit) spec.limit = Number(m.limit); }
  if (m.op === "aggregate") add("pipeline", "Pipeline", m.pipeline, true);
  if (m.op === "insertOne") add("document", "Document", m.document, true);
  if (m.op === "insertMany") add("documents", "Documents", m.document, true);
  if (m.op.startsWith("update")) add("update", "Update", m.update, true);
  if (m.op === "distinct") { if (!m.field) errors.push("Field is required"); spec.field = m.field; }
  return { spec: errors.length ? undefined : spec, errors };
}
const newTab = (n: number, mongo: MongoState, text = ""): QTab => ({ id: Math.random().toString(36).slice(2, 9), title: `Query ${n}`, text, mongo });

/* ───────── page ───────── */
function Studio({ conn }: { conn: Conn }) {
  const app = useApp();
  const t = useTarget();
  const isMongo = conn.provider === "mongodb";
  const dbParam = t.database && t.database !== conn.databaseName ? t.database : undefined;
  const storeKey = `dd.query.${conn.id}`;
  const [tabs, setTabs] = React.useState<QTab[]>([]);
  const [activeTab, setActiveTab] = React.useState("");
  const [objs, setObjs] = React.useState<ObjectInfo[]>([]);
  const [results, setResults] = React.useState<Record<string, { result?: QueryResult; error?: { message: string; hint?: string }; ranAt?: number }>>({});
  const [running, setRunning] = React.useState(false);
  const [pre, setPre] = React.useState<{ p: Preflight } | null>(null);
  const [side, setSide] = React.useState<"history" | "saved">("history");
  const [showSide, setShowSide] = React.useState(true);
  const [history, setHistory] = React.useState<HistoryItem[]>([]);
  const [saved, setSaved] = React.useState<Saved[]>([]);
  const [saveOpen, setSaveOpen] = React.useState(false);
  const [saveForm, setSaveForm] = React.useState({ name: "", folder: "" });
  const [limit, setLimit] = React.useState("1000");
  const [ai, setAi] = React.useState({ prompt: "", busy: false, proposal: null as Proposal | null, limitation: null as string | null, error: null as string | null });
  const [aiText, setAiText] = React.useState<{ title: string; text: string | null; busy: boolean } | null>(null);
  const [resTab, setResTab] = React.useState<"results" | "plan">("results");

  const tab = tabs.find((x) => x.id === activeTab) ?? tabs[0];
  const res = tab ? results[tab.id] : undefined;

  /* init tabs */
  React.useEffect(() => {
    let init: QTab[] = [];
    try { init = JSON.parse(localStorage.getItem(storeKey) ?? "[]"); } catch {}
    const q = (name: string, schema?: string) => {
      if (isMongo) return newTab(init.length + 1, { ...emptyMongo(name), op: "find", filter: "{}", limit: "50" });
      const qq = (s: string) => (conn.provider === "postgres" ? `"${s}"` : `\`${s}\``);
      return newTab(init.length + 1, emptyMongo(), `SELECT *\nFROM ${schema && conn.provider === "postgres" ? qq(schema) + "." : ""}${qq(name)}\nLIMIT 100;`);
    };
    try {
      const pre = JSON.parse(sessionStorage.getItem("dd.query.prefill") ?? "null");
      if (pre && pre.conn === conn.id) {
        const nt = newTab(init.length + 1, emptyMongo(), pre.language === "sql" ? pre.text : "");
        if (pre.language === "mongo") { try { const sp = JSON.parse(pre.text); nt.mongo = { ...emptyMongo(sp.collection), op: sp.operation, collection: sp.collection, filter: sp.filter ? JSON.stringify(sp.filter, null, 2) : "{}", projection: sp.projection ? JSON.stringify(sp.projection) : "", sort: sp.sort ? JSON.stringify(sp.sort) : "", limit: String(sp.limit ?? 50), pipeline: sp.pipeline ? JSON.stringify(sp.pipeline, null, 2) : emptyMongo().pipeline, document: sp.document ? JSON.stringify(sp.document, null, 2) : sp.documents ? JSON.stringify(sp.documents, null, 2) : "{}", update: sp.update ? JSON.stringify(sp.update, null, 2) : emptyMongo().update, field: sp.field ?? "" }; } catch {} }
        nt.title = "From history";
        init = [...init, nt];
      }
      sessionStorage.removeItem("dd.query.prefill");
    } catch {}
    if (t.table) init = [...init, q(t.table, t.schema)];
    if (init.length === 0) init = [newTab(1, emptyMongo(), isMongo ? "" : "-- Press Ctrl+Enter to run\nSELECT 1;")];
    setTabs(init);
    setActiveTab(init[init.length - 1].id);
  }, [conn.id]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (tabs.length) localStorage.setItem(storeKey, JSON.stringify(tabs.slice(-12))); }, [tabs, storeKey]);

  /* schema for autocomplete + collections */
  React.useEffect(() => {
    setCompletionSchema(null);
    api<{ objects: ObjectInfo[] }>(`/api/connections/${conn.id}/meta?kind=objects${dbParam ? `&database=${dbParam}` : ""}`).then((r) => {
      setObjs(r.objects);
      if (isMongo) setTabs((ts) => ts.map((x) => (x.mongo.collection ? x : { ...x, mongo: { ...x.mongo, collection: r.objects[0]?.name ?? "" } })));
    }).catch(() => {});
    if (!isMongo) api<{ graph: SchemaGraph }>(`/api/connections/${conn.id}/meta?kind=graph${dbParam ? `&database=${dbParam}` : ""}`).then((r) => setCompletionSchema(r.graph)).catch(() => {});
  }, [conn.id, isMongo, dbParam]);

  const loadSide = React.useCallback(async () => {
    const [h, s] = await Promise.all([api<{ items: HistoryItem[] }>(`/api/history?connectionId=${conn.id}&limit=40`), api<{ items: Saved[] }>("/api/saved-queries")]);
    setHistory(h.items);
    setSaved(s.items.filter((x) => x.connectionId === conn.id));
  }, [conn.id]);
  React.useEffect(() => { void loadSide().catch(() => {}); }, [loadSide]);

  const patch = (p: Partial<QTab>) => setTabs((ts) => ts.map((x) => (x.id === tab?.id ? { ...x, ...p } : x)));
  const patchMongo = (p: Partial<MongoState>) => tab && patch({ mongo: { ...tab.mongo, ...p } });

  const statement = React.useMemo(() => {
    if (!tab) return { text: "", errors: [] as string[] };
    if (!isMongo) return { text: tab.text, errors: [] };
    const b = buildSpec(tab.mongo);
    return { text: b.spec ? JSON.stringify(b.spec, null, 2) : "", errors: b.errors };
  }, [tab, isMongo]);

  const run = React.useCallback(async (confirm = false, dryRun = false) => {
    if (!tab || running) return;
    if (!statement.text.trim() || statement.errors.length) return;
    setRunning(true);
    setResTab("results");
    const id = tab.id;
    try {
      const r = await api<QueryResult | Preflight>(`/api/connections/${conn.id}/query`, { body: { language: isMongo ? "mongo" : "sql", statement: statement.text, database: dbParam, confirm, dryRun, limit: Number(limit), source: "studio" } });
      if ("requiresConfirmation" in r) { setPre({ p: r }); return; }
      setResults((x) => ({ ...x, [id]: { result: r, ranAt: Date.now() } }));
      setPre(null);
      if (r.affectedRows !== null && !dryRun) app.notify({ tone: "ok", title: `${r.command ?? "Statement"} affected ${r.affectedRows} row${r.affectedRows === 1 ? "" : "s"}`, body: `${fmtMs(r.durationMs)} on ${conn.name}` });
      if (dryRun) app.notify({ tone: "info", title: "Dry run complete — changes were rolled back" });
    } catch (e) {
      setPre(null);
      setResults((x) => ({ ...x, [id]: { error: { message: errMsg(e), hint: e instanceof ApiClientError ? e.hint : undefined }, ranAt: Date.now() } }));
    } finally {
      setRunning(false);
      void loadSide().catch(() => {});
    }
  }, [tab, running, statement, conn.id, conn.name, isMongo, dbParam, limit, app, loadSide]);
  const runRef = React.useRef(run);
  runRef.current = run;

  const format = () => {
    if (!tab || isMongo) return;
    try { patch({ text: formatSql(tab.text, { language: conn.provider === "postgres" ? "postgresql" : conn.provider === "mariadb" ? "mariadb" : "mysql", keywordCase: "upper", tabWidth: 2 }) }); }
    catch (e) { app.notify({ tone: "error", title: "Could not format", body: errMsg(e) }); }
  };

  async function askAi() {
    setAi((a) => ({ ...a, busy: true, proposal: null, limitation: null, error: null }));
    try {
      const r = await api<{ proposal?: Proposal; limitation?: string }>("/api/ai", { body: { connectionId: conn.id, task: "generate", prompt: ai.prompt, database: dbParam } });
      setAi((a) => ({ ...a, busy: false, proposal: r.proposal ?? null, limitation: r.limitation ?? null }));
    } catch (e) { setAi((a) => ({ ...a, busy: false, error: errMsg(e) })); }
  }
  function useProposal(p: Proposal) {
    if (p.language === "mongo") {
      try {
        const s = JSON.parse(p.statement);
        const m = emptyMongo(s.collection);
        patchMongo({ ...m, op: s.operation, collection: s.collection, filter: s.filter ? JSON.stringify(s.filter, null, 2) : "{}", projection: s.projection ? JSON.stringify(s.projection) : "", sort: s.sort ? JSON.stringify(s.sort) : "", limit: String(s.limit ?? 50), pipeline: s.pipeline ? JSON.stringify(s.pipeline, null, 2) : m.pipeline });
      } catch {}
    } else patch({ text: p.statement });
    setAi((a) => ({ ...a, proposal: null }));
    app.notify({ tone: "info", title: "AI query placed in the editor", body: "Review and edit it, then press Run." });
  }
  async function aiTask(task: "explain" | "explainError" | "improve" | "summarize", title: string) {
    setAiText({ title, text: null, busy: true });
    try {
      const sample = task === "summarize" && res?.result ? { columns: res.result.columns.map((c) => c.name), rows: res.result.rows.slice(0, 20), total: res.result.rowCount } : undefined;
      const r = await api<{ text: string }>("/api/ai", { body: { connectionId: conn.id, task, statement: statement.text, error: res?.error?.message, sample } });
      setAiText({ title, text: r.text, busy: false });
    } catch (e) { setAiText({ title, text: errMsg(e), busy: false }); }
  }

  async function saveQuery() {
    await api("/api/saved-queries", { body: { connectionId: conn.id, name: saveForm.name, folder: saveForm.folder, language: isMongo ? "mongo" : "sql", body: statement.text } });
    setSaveOpen(false);
    app.notify({ tone: "ok", title: "Query saved", body: saveForm.name });
    void loadSide();
  }
  const openInTab = (text: string, language: "sql" | "mongo", title: string) => {
    const nt = newTab(tabs.length + 1, emptyMongo(objs[0]?.name), language === "sql" ? text : "");
    nt.title = title.slice(0, 24);
    if (language === "mongo") { try { const s = JSON.parse(text); nt.mongo = { ...emptyMongo(s.collection), op: s.operation, collection: s.collection, filter: s.filter ? JSON.stringify(s.filter, null, 2) : "{}", projection: s.projection ? JSON.stringify(s.projection) : "", sort: s.sort ? JSON.stringify(s.sort) : "", limit: String(s.limit ?? 50), pipeline: s.pipeline ? JSON.stringify(s.pipeline, null, 2) : emptyMongo().pipeline, document: s.document ? JSON.stringify(s.document, null, 2) : s.documents ? JSON.stringify(s.documents, null, 2) : "{}", update: s.update ? JSON.stringify(s.update, null, 2) : emptyMongo().update, field: s.field ?? "" }; } catch {} }
    setTabs((ts) => [...ts, nt]);
    setActiveTab(nt.id);
  };

  if (!tab) return null;
  const m = tab.mongo;
  const isWriteOp = isMongo && ["insertOne", "insertMany", "updateOne", "updateMany", "deleteOne", "deleteMany"].includes(m.op);

  return (
    <div className="flex h-full">
      {showSide ? (
        <aside className="hidden w-64 shrink-0 flex-col border-r border-border lg:flex">
          <div className="flex items-center justify-between border-b border-border px-2 pt-1"><Tabs value={side} onChange={setSide} tabs={[{ value: "history", label: "History" }, { value: "saved", label: "Saved", count: saved.length }]} /><IconButton label="Hide panel" size="sm" onClick={() => setShowSide(false)}><X /></IconButton></div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {side === "history" ? (history.length === 0 ? <p className="p-4 text-center text-xs text-muted">Executed queries appear here.</p> : history.map((h) => (
              <button key={h.id} onClick={() => openInTab(h.statement, h.language, h.operation)} className="block w-full border-b border-border px-3 py-2 text-left hover:bg-surface-2">
                <div className="mono line-clamp-2 break-all text-[11.5px]">{h.statement.replace(/\s+/g, " ")}</div>
                <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-faint"><span className={cn("size-1.5 rounded-full", h.status === "success" ? "bg-ok" : "bg-danger")} />{h.operation.split(" ")[0]} · {fmtMs(h.durationMs)} · {timeAgo(h.createdAt)}</div>
              </button>))) : (saved.length === 0 ? <p className="p-4 text-center text-xs text-muted">Save queries you reuse with the bookmark button.</p> : saved.map((s) => (
              <div key={s.id} className="group flex items-start border-b border-border hover:bg-surface-2">
                <button onClick={() => openInTab(s.body, s.language, s.name)} className="min-w-0 flex-1 px-3 py-2 text-left"><div className="truncate text-[13px] font-medium">{s.name}</div><div className="mono truncate text-[11px] text-faint">{s.folder ? `${s.folder} · ` : ""}{s.body.replace(/\s+/g, " ")}</div></button>
                <button aria-label="Delete saved query" onClick={async () => { await api(`/api/saved-queries/${s.id}`, { method: "DELETE" }); void loadSide(); }} className="p-2 text-faint opacity-0 hover:text-danger group-hover:opacity-100"><X className="size-3.5" /></button>
              </div>)))}
          </div>
        </aside>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* tabs */}
        <div className="flex items-center border-b border-border bg-surface-2/50">
          {!showSide ? <IconButton label="Show history & saved" size="sm" className="mx-1 hidden lg:inline-flex" onClick={() => setShowSide(true)}><HistoryIcon /></IconButton> : null}
          <div className="flex min-w-0 flex-1 overflow-x-auto">
            {tabs.map((x) => (
              <div key={x.id} className={cn("group flex h-9 shrink-0 items-center gap-1.5 border-r border-border pl-3 pr-1.5 text-[13px]", x.id === tab.id ? "bg-surface font-medium" : "text-muted hover:bg-surface-2")}>
                <button onClick={() => setActiveTab(x.id)} className="max-w-32 truncate">{x.title}</button>
                {tabs.length > 1 ? <button aria-label={`Close ${x.title}`} onClick={() => { const rest = tabs.filter((t2) => t2.id !== x.id); setTabs(rest); if (x.id === tab.id) setActiveTab(rest[rest.length - 1].id); }} className="rounded p-0.5 opacity-0 hover:bg-surface-3 group-hover:opacity-100"><X className="size-3" /></button> : null}
              </div>
            ))}
          </div>
          <IconButton label="New query tab" size="sm" className="mx-1" onClick={() => { const nt = newTab(tabs.length + 1, emptyMongo(objs[0]?.name)); setTabs([...tabs, nt]); setActiveTab(nt.id); }}><Plus /></IconButton>
        </div>

        {/* AI bar */}
        <div className="border-b border-border bg-surface px-3 py-2">
          <form onSubmit={(e) => { e.preventDefault(); if (ai.prompt.trim()) void askAi(); }} className="flex items-center gap-2">
            <Sparkles className="size-4 shrink-0 text-accent" />
            <Input value={ai.prompt} onChange={(e) => setAi({ ...ai, prompt: e.target.value })} placeholder={isMongo ? "Ask in plain English — e.g. “count orders by status”" : "Ask in plain English — e.g. “the five most expensive products”"} maxLength={500} aria-label="Ask AI" disabled={!app.security.aiConfigured} />
            <Button type="submit" size="sm" loading={ai.busy} disabled={!app.security.aiConfigured || !ai.prompt.trim()}>Generate</Button>
          </form>
          {!app.security.aiConfigured ? <p className="mt-1 pl-6 text-[11px] text-faint">The AI assistant is optional and not configured. Set <span className="mono">AI_API_KEY</span> on the server to enable natural-language queries — everything else works without it.</p> : null}
          {ai.error ? <p className="mt-2 pl-6 text-xs text-danger">{ai.error}</p> : null}
          {ai.limitation ? <Alert tone="info" className="mt-2" title="The assistant couldn’t build a query for that">{ai.limitation}</Alert> : null}
          {ai.proposal ? (
            <div className="mt-2 rounded-md border border-accent/40 bg-accent-soft/40 p-3">
              <div className="mb-1.5 flex items-center gap-2 text-xs"><Badge tone="accent">AI proposal</Badge><Badge>{ai.proposal.operation}</Badge><span className="text-muted">confidence: {ai.proposal.confidence}</span>{ai.proposal.write ? <Badge tone="warn">changes data</Badge> : <Badge tone="ok">read-only</Badge>}</div>
              <pre className="mono max-h-40 overflow-auto rounded bg-surface p-2 text-xs">{ai.proposal.statement}</pre>
              {ai.proposal.explanation ? <p className="mt-1.5 text-[13px]">{ai.proposal.explanation}</p> : null}
              {ai.proposal.warnings.map((w) => <p key={w} className="mt-1 text-xs text-warn">⚠ {w}</p>)}
              <div className="mt-2 flex items-center gap-2"><Button size="sm" variant="primary" onClick={() => useProposal(ai.proposal!)}>Use in editor</Button><Button size="sm" variant="ghost" onClick={() => setAi({ ...ai, proposal: null })}>Dismiss</Button><span className="text-[11px] text-muted">Nothing runs until you review it and press Run.</span></div>
            </div>
          ) : null}
        </div>

        {/* editor */}
        <div className="flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5">
          <Button variant="primary" size="sm" onClick={() => void run()} loading={running} disabled={!statement.text.trim() || statement.errors.length > 0} title="Ctrl/Cmd + Enter"><Play /> Run</Button>
          {!isMongo ? <Button size="sm" onClick={format}><AlignLeft /> Format</Button> : null}
          <Button size="sm" onClick={() => { setSaveForm({ name: tab.title, folder: "" }); setSaveOpen(true); }} disabled={!statement.text.trim()}><BookmarkPlus /> Save</Button>
          {app.security.aiConfigured && statement.text.trim() ? (
            <Menu width="w-48" trigger={({ toggle }) => <Button size="sm" onClick={toggle}><Lightbulb /> Ask AI <ChevronDown className="size-3" /></Button>}
              items={[{ label: "Explain this query", onSelect: () => void aiTask("explain", "Explanation") }, { label: "Suggest improvements", onSelect: () => void aiTask("improve", "Suggestions") }, ...(res?.result ? [{ label: "Summarize the results", onSelect: () => void aiTask("summarize", "Result summary") }] : [])]} />
          ) : null}
          <div className="ml-auto flex items-center gap-2 text-xs text-muted">
            <label className="flex items-center gap-1.5">row limit<Select value={limit} onChange={(e) => setLimit(e.target.value)} className="h-6 w-20 text-xs">{[100, 1000, 5000, 10000].filter((n) => n <= app.security.maxRows).map((n) => <option key={n}>{n}</option>)}</Select></label>
            <Badge tone={conn.readOnly ? "neutral" : "warn"}>{conn.readOnly ? "read-only connection" : "writes enabled"}</Badge>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-rows-[minmax(140px,42%)_1fr]">
          <div className="min-h-0 overflow-hidden border-b border-border">
            {isMongo ? (
              <div className="h-full overflow-y-auto p-3">
                <div className="mb-3 flex flex-wrap items-end gap-3">
                  <Field label="Collection" className="w-48"><Select value={m.collection} onChange={(e) => patchMongo({ collection: e.target.value })}>{!objs.length ? <option value="">—</option> : null}{objs.map((o) => <option key={o.name}>{o.name}</option>)}</Select></Field>
                  <Field label="Operation" className="w-44"><Select value={m.op} onChange={(e) => patchMongo({ op: e.target.value })}>{MONGO_OPS.map((o) => <option key={o}>{o}</option>)}</Select></Field>
                  {m.op === "find" ? <Field label="Limit" className="w-24"><Input value={m.limit} onChange={(e) => patchMongo({ limit: e.target.value.replace(/\D/g, "") })} /></Field> : null}
                  {m.op === "distinct" ? <Field label="Field" className="w-40"><Input value={m.field} onChange={(e) => patchMongo({ field: e.target.value })} /></Field> : null}
                  <Menu width="w-64" trigger={({ toggle }) => <Button size="sm" onClick={toggle}><Lightbulb /> Examples</Button>} items={MONGO_EXAMPLES.map((ex) => ({ label: ex.label, onSelect: () => patchMongo(ex.apply(m)) }))} />
                  {isWriteOp ? <Badge tone="warn">write operation — confirmation required</Badge> : null}
                </div>
                <div className="grid gap-3 lg:grid-cols-2">
                  {["find", "countDocuments", "distinct", "updateOne", "updateMany", "deleteOne", "deleteMany"].includes(m.op) ? <JsonBox label="Filter" value={m.filter} onChange={(v) => patchMongo({ filter: v })} /> : null}
                  {m.op === "find" ? <><JsonBox label="Projection" value={m.projection} onChange={(v) => patchMongo({ projection: v })} placeholder='{ "name": 1 }' /><JsonBox label="Sort" value={m.sort} onChange={(v) => patchMongo({ sort: v })} placeholder='{ "createdAt": -1 }' /></> : null}
                  {m.op === "aggregate" ? <JsonBox label="Pipeline" value={m.pipeline} onChange={(v) => patchMongo({ pipeline: v })} tall className="lg:col-span-2" /> : null}
                  {m.op === "insertOne" || m.op === "insertMany" ? <JsonBox label={m.op === "insertOne" ? "Document" : "Documents (array)"} value={m.document} onChange={(v) => patchMongo({ document: v })} tall className="lg:col-span-2" /> : null}
                  {m.op.startsWith("update") ? <JsonBox label="Update" value={m.update} onChange={(v) => patchMongo({ update: v })} /> : null}
                </div>
                {statement.errors.length ? <p className="mt-2 text-xs text-danger">{statement.errors.join(" · ")}</p> : null}
              </div>
            ) : (
              <CodeEditor language="sql" value={tab.text} onChange={(v) => patch({ text: v })} onRun={() => void runRef.current()} onFormat={format} validateSql />
            )}
          </div>

          <div className="flex min-h-0 flex-col">
            <div className="flex items-center gap-3 border-b border-border px-3"><Tabs value={resTab} onChange={setResTab} tabs={[{ value: "results", label: "Results" }, ...(isMongo ? [{ value: "plan" as const, label: "Operation" }] : [])]} /></div>
            <div className="min-h-0 flex-1">
              {resTab === "plan" ? <pre className="mono h-full overflow-auto p-3 text-xs">{statement.text || "—"}</pre>
                : running && !res ? <div className="flex h-full items-center justify-center gap-2 text-[13px] text-muted"><Spinner /> Running…</div>
                : res?.error ? (
                  <div className="space-y-2 p-4"><Alert tone="danger" title="The query failed">{res.error.message}{res.error.hint ? <div className="mt-1 text-muted">{res.error.hint}</div> : null}</Alert>
                    {app.security.aiConfigured ? <Button size="sm" onClick={() => void aiTask("explainError", "Error explained")}><Lightbulb /> Explain this error</Button> : null}</div>
                ) : res?.result ? <ResultGrid result={res.result} onCopy={(txt) => void copyText(txt).then(() => app.notify({ tone: "info", title: "Copied", body: txt.slice(0, 60) }))} extra={<Link href={`/visualize?c=${conn.id}&from=query`} onClick={() => sessionStorage.setItem("dd.viz.query", JSON.stringify({ statement: statement.text, conn: conn.id }))} className="text-accent hover:underline">Chart this</Link>} />
                : <div className="flex h-full items-center justify-center text-[13px] text-muted"><span className="flex items-center gap-2">Press <kbd className="mono rounded border border-border bg-surface-2 px-1 text-[11px]">Ctrl</kbd> + <kbd className="mono rounded border border-border bg-surface-2 px-1 text-[11px]">Enter</kbd> to run</span></div>}
            </div>
          </div>
        </div>
      </div>

      {/* confirmation for writes */}
      <Modal open={!!pre} onClose={() => setPre(null)} title="Confirm data change" width="max-w-lg"
        footer={<><Button variant="ghost" onClick={() => setPre(null)}>Cancel</Button>{pre?.p.canRollback ? <Button onClick={() => void run(true, true)} loading={running}><Undo2 /> Dry run (roll back)</Button> : null}<Button variant="danger" loading={running} onClick={() => void run(true, false)}>Execute</Button></>}>
        {pre ? (
          <div className="space-y-3 text-[13px]">
            <dl className="grid grid-cols-[90px_1fr] gap-y-1 rounded-md border border-border bg-surface-2 p-3 text-xs">
              <dt className="text-muted">Connection</dt><dd className="font-medium">{pre.p.connection}</dd>
              <dt className="text-muted">Database</dt><dd className="mono">{pre.p.database}</dd>
              <dt className="text-muted">Operation</dt><dd className="mono font-medium">{pre.p.operation}</dd>
            </dl>
            {pre.p.warnings.map((w) => <Alert key={w} tone="danger">{w}</Alert>)}
            {pre.p.destructive && !pre.p.warnings.length ? <Alert tone="warn">This operation can remove or alter existing data or structure.</Alert> : null}
            <pre className="mono max-h-40 overflow-auto rounded-md border border-border bg-surface p-2 text-xs">{statement.text}</pre>
            <p className={cn("text-xs", pre.p.canRollback ? "text-muted" : "font-medium text-danger")}>{pre.p.rollbackNote}</p>
          </div>
        ) : null}
      </Modal>
      <Modal open={saveOpen} onClose={() => setSaveOpen(false)} title="Save query" footer={<><Button variant="ghost" onClick={() => setSaveOpen(false)}>Cancel</Button><Button variant="primary" disabled={!saveForm.name.trim()} onClick={() => void saveQuery()}>Save</Button></>}>
        <div className="space-y-3"><Field label="Name"><Input value={saveForm.name} onChange={(e) => setSaveForm({ ...saveForm, name: e.target.value })} autoFocus /></Field><Field label="Folder" hint="Optional, for organising."><Input value={saveForm.folder} onChange={(e) => setSaveForm({ ...saveForm, folder: e.target.value })} /></Field><p className="text-xs text-muted">Sensitive literals are masked before saving.</p></div>
      </Modal>
      <Modal open={!!aiText} onClose={() => setAiText(null)} title={aiText?.title ?? ""} description="AI-generated — verify before relying on it." width="max-w-xl">
        {aiText?.busy ? <div className="flex items-center gap-2 text-muted"><Spinner /> Thinking…</div> : <div className="whitespace-pre-wrap text-[13px] leading-relaxed">{aiText?.text}</div>}
      </Modal>
    </div>
  );
}

function JsonBox({ label, value, onChange, tall, placeholder, className }: { label: string; value: string; onChange: (v: string) => void; tall?: boolean; placeholder?: string; className?: string }) {
  const err = value.trim() ? (() => { try { JSON.parse(value); return null; } catch (e) { return (e as Error).message; } })() : null;
  return (
    <div className={className}>
      <div className="mb-1 flex items-center justify-between text-xs"><span className="font-medium text-muted">{label}</span>{err ? <span className="text-danger">invalid JSON</span> : value.trim() ? <button className="text-accent hover:underline" onClick={() => onChange(JSON.stringify(JSON.parse(value), null, 2))}>Format</button> : <span className="text-faint">{placeholder ?? "optional"}</span>}</div>
      <div className={cn("overflow-hidden rounded-md border", err ? "border-danger" : "border-border")} style={{ height: tall ? 170 : 96 }}><CodeEditor language="json" value={value} onChange={onChange} minimal /></div>
    </div>
  );
}

export default function QueryPage() {
  return <NoConnection>{(c) => <Studio key={c.id} conn={c} />}</NoConnection>;
}
