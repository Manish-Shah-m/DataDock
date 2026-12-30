"use client";
import { BookmarkPlus, Copy, ExternalLink, Search, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { targetHref, useApp } from "@/components/app-provider";
import { Badge, Button, EmptyState, Field, IconButton, Input, Modal, PageHeader, Select, Skeleton, Tabs } from "@/components/ui";
import { api, errMsg, qs } from "@/lib/api";
import { copyText, fmtMs, fmtTime, timeAgo } from "@/lib/utils";
import { History } from "lucide-react";

interface Item { id: string; connectionId: string; connection: string; provider: string; user: string | null; operation: string; source: string; language: "sql" | "mongo"; statement: string; database: string | null; status: "success" | "error"; durationMs: number; rowCount: number | null; error: string | null; createdAt: string }
interface Saved { id: string; name: string; folder: string; body: string; language: "sql" | "mongo"; connectionId: string | null; createdAt: string }
interface Audit { id: string; action: string; target: string | null; user: string | null; meta: Record<string, unknown>; createdAt: string }

export default function ActivityPage() {
  const app = useApp();
  const router = useRouter();
  const [tab, setTab] = React.useState<"history" | "saved" | "audit">("history");
  const [f, setF] = React.useState({ q: "", connectionId: "", operation: "", status: "" });
  const [q, setQ] = React.useState("");
  const [items, setItems] = React.useState<Item[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [ops, setOps] = React.useState<string[]>([]);
  const [offset, setOffset] = React.useState(0);
  const [saved, setSaved] = React.useState<Saved[] | null>(null);
  const [audit, setAudit] = React.useState<{ items: Audit[]; restricted: boolean } | null>(null);
  const [saveFor, setSaveFor] = React.useState<Item | null>(null);
  const [name, setName] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);

  React.useEffect(() => { const t = setTimeout(() => { setQ(f.q); setOffset(0); }, 300); return () => clearTimeout(t); }, [f.q]);
  const load = React.useCallback(async () => {
    try {
      const r = await api<{ items: Item[]; total: number; operations: string[] }>(`/api/history?${qs({ q, connectionId: f.connectionId, operation: f.operation, status: f.status, limit: 50, offset })}`);
      setItems(r.items); setTotal(r.total); setOps(r.operations);
    } catch (e) { setErr(errMsg(e)); }
  }, [q, f.connectionId, f.operation, f.status, offset]);
  React.useEffect(() => { if (tab === "history") void load(); }, [tab, load, app.refreshTick]);
  React.useEffect(() => {
    if (tab === "saved") void api<{ items: Saved[] }>("/api/saved-queries").then((r) => setSaved(r.items));
    if (tab === "audit") void api<{ items: Audit[]; restricted: boolean }>("/api/activity").then(setAudit);
  }, [tab]);

  const openInStudio = (connId: string, text: string, language: "sql" | "mongo") => {
    sessionStorage.setItem("dd.query.prefill", JSON.stringify({ conn: connId, text, language }));
    app.setActiveId(connId);
    router.push(targetHref("/query", { c: connId }));
  };

  return (
    <>
      <PageHeader title="Activity & History" description="Every query and data change, attributed and timed. Credentials and sensitive literals are never recorded." />
      <div className="border-b border-border px-5 pt-2"><Tabs value={tab} onChange={setTab} tabs={[{ value: "history", label: "Query history", count: tab === "history" ? total : undefined }, { value: "saved", label: "Saved queries" }, { value: "audit", label: "Audit log" }]} /></div>
      <div className="p-5">
        {tab === "history" ? (
          <>
            <div className="mb-3 flex flex-wrap gap-2">
              <div className="relative w-64"><Search className="absolute left-2.5 top-2.5 size-3.5 text-faint" /><Input className="pl-8" placeholder="Search statements" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></div>
              <Select className="w-44" value={f.connectionId} onChange={(e) => { setF({ ...f, connectionId: e.target.value }); setOffset(0); }}><option value="">All databases</option>{app.connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
              <Select className="w-40" value={f.operation} onChange={(e) => { setF({ ...f, operation: e.target.value }); setOffset(0); }}><option value="">All operations</option>{ops.map((o) => <option key={o}>{o}</option>)}</Select>
              <Select className="w-32" value={f.status} onChange={(e) => { setF({ ...f, status: e.target.value }); setOffset(0); }}><option value="">Any status</option><option value="success">Success</option><option value="error">Failed</option></Select>
            </div>
            {err ? <p className="text-danger">{err}</p> : !items ? <Skeleton className="h-48" /> : items.length === 0 ? <div className="rounded-lg border border-dashed border-border-strong"><EmptyState icon={History} title="No matching activity" body="Run a query or edit a record and it will be recorded here." /></div> : (
              <div className="overflow-x-auto rounded-lg border border-border bg-surface">
                <table className="w-full min-w-[900px] text-[13px]">
                  <thead><tr className="border-b border-border bg-surface-2 text-left text-[11px] uppercase tracking-wide text-faint">{["When", "Operation", "Statement", "Connection", "User", "Time", "Rows", ""].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
                  <tbody>{items.map((i) => (
                    <tr key={i.id} className="border-b border-border last:border-0 hover:bg-surface-2/50">
                      <td className="whitespace-nowrap px-3 py-2 text-xs" title={fmtTime(i.createdAt)}>{timeAgo(i.createdAt)}</td>
                      <td className="px-3 py-2"><Badge tone={i.status === "error" ? "danger" : "neutral"}>{i.operation.split(" ")[0]}</Badge></td>
                      <td className="max-w-md px-3 py-2"><div className="mono truncate text-xs" title={i.statement}>{i.statement.replace(/\s+/g, " ")}</div>{i.error ? <div className="truncate text-[11px] text-danger" title={i.error}>{i.error}</div> : null}</td>
                      <td className="px-3 py-2 text-xs"><div>{i.connection}</div><div className="text-faint">{i.database}</div></td>
                      <td className="px-3 py-2 text-xs">{i.user ?? "—"}<div className="text-faint">{i.source}</div></td>
                      <td className="mono px-3 py-2 text-xs">{fmtMs(i.durationMs)}</td>
                      <td className="mono px-3 py-2 text-xs">{i.rowCount ?? "—"}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-right">
                        <IconButton label="Copy statement" size="sm" onClick={() => void copyText(i.statement).then(() => app.notify({ tone: "ok", title: "Copied" }))}><Copy /></IconButton>
                        <IconButton label="Open in Query Studio" size="sm" onClick={() => openInStudio(i.connectionId, i.statement, i.language)}><ExternalLink /></IconButton>
                        <IconButton label="Save query" size="sm" onClick={() => { setSaveFor(i); setName(i.statement.replace(/\s+/g, " ").slice(0, 40)); }}><BookmarkPlus /></IconButton>
                      </td>
                    </tr>))}</tbody>
                </table>
              </div>
            )}
            {items && total > 50 ? <div className="mt-3 flex items-center justify-between text-xs text-muted"><span>{offset + 1}–{Math.min(offset + 50, total)} of {total}</span><div className="flex gap-2"><Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Newer</Button><Button size="sm" disabled={offset + 50 >= total} onClick={() => setOffset(offset + 50)}>Older</Button></div></div> : null}
          </>
        ) : null}
        {tab === "saved" ? (!saved ? <Skeleton className="h-40" /> : saved.length === 0 ? <EmptyState icon={BookmarkPlus} title="No saved queries" body="Use the bookmark button in Query Studio or here in the history to keep a query." /> : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">{saved.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1"><div className="text-[13px] font-medium">{s.name} {s.folder ? <Badge>{s.folder}</Badge> : null}</div><div className="mono truncate text-xs text-muted">{s.body.replace(/\s+/g, " ")}</div><div className="text-[11px] text-faint">{app.connections.find((c) => c.id === s.connectionId)?.name ?? "—"} · {timeAgo(s.createdAt)}</div></div>
              <Button size="sm" disabled={!s.connectionId} onClick={() => s.connectionId && openInStudio(s.connectionId, s.body, s.language)}>Open &amp; run</Button>
              <IconButton label="Copy" size="sm" onClick={() => void copyText(s.body)}><Copy /></IconButton>
              <IconButton label="Delete" size="sm" className="hover:text-danger" onClick={async () => { await api(`/api/saved-queries/${s.id}`, { method: "DELETE" }); setSaved(saved.filter((x) => x.id !== s.id)); }}><Trash2 /></IconButton>
            </li>))}</ul>
        )) : null}
        {tab === "audit" ? (!audit ? <Skeleton className="h-40" /> : audit.restricted ? <p className="text-[13px] text-muted">The audit log is visible to workspace admins.</p> : (
          <div className="overflow-hidden rounded-lg border border-border bg-surface"><table className="w-full text-[13px]"><thead><tr className="border-b border-border bg-surface-2 text-left text-[11px] uppercase tracking-wide text-faint">{["When", "User", "Action", "Target", "Details"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
            <tbody>{audit.items.map((a) => <tr key={a.id} className="border-b border-border last:border-0"><td className="whitespace-nowrap px-3 py-2 text-xs" title={fmtTime(a.createdAt)}>{timeAgo(a.createdAt)}</td><td className="px-3 py-2 text-xs">{a.user ?? "—"}</td><td className="mono px-3 py-2 text-xs">{a.action}</td><td className="px-3 py-2 text-xs">{a.target ?? "—"}</td><td className="mono max-w-64 truncate px-3 py-2 text-xs text-faint">{Object.keys(a.meta).length ? JSON.stringify(a.meta) : ""}</td></tr>)}</tbody></table></div>
        )) : null}
      </div>
      <Modal open={!!saveFor} onClose={() => setSaveFor(null)} title="Save query" footer={<><Button variant="ghost" onClick={() => setSaveFor(null)}>Cancel</Button><Button variant="primary" disabled={!name.trim()} onClick={async () => { if (!saveFor) return; await api("/api/saved-queries", { body: { connectionId: saveFor.connectionId, name, folder: "", language: saveFor.language, body: saveFor.statement } }); setSaveFor(null); app.notify({ tone: "ok", title: "Query saved" }); }}>Save</Button></>}>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
      </Modal>
    </>
  );
}
