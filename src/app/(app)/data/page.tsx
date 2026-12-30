"use client";
import { ChevronLeft, ChevronRight, Columns3, Copy, Download, Filter, Plus, RefreshCw, Save, Search, Trash2, Undo2, Upload, X, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { targetHref, useApp, useTarget } from "@/components/app-provider";
import { DataGrid, type GridSort } from "@/components/data/data-grid";
import { JsonField } from "@/components/data/field-editor";
import { ImportModal } from "@/components/data/import-modal";
import { RecordForm } from "@/components/data/record-form";
import { NoConnection } from "@/components/no-connection";
import { Alert, Badge, Button, ConfirmDialog, ContextMenu, EmptyState, IconButton, Input, Menu, Modal, Select, useOutsideClose, type MenuItem } from "@/components/ui";
import { api, errMsg, qs } from "@/lib/api";
import { cellText, unwrap } from "@/lib/cells";
import type { ColumnInfo, Conn, Filter as F, ForeignKey, ObjectInfo } from "@/lib/types";
import { cn, fmtMs, fmtNum } from "@/lib/utils";
import { Table2 } from "lucide-react";

interface Records {
  columns: ColumnInfo[];
  foreignKeys?: ForeignKey[];
  rows: Record<string, unknown>[];
  keys: (Record<string, unknown> | null)[];
  total: number;
  totalExact: boolean;
  primaryKey: string[];
  editable: boolean;
  editableReason?: string;
  durationMs: number;
  fetchedAt: string;
}

const OPS: { v: F["op"]; label: string; noValue?: boolean }[] = [
  { v: "contains", label: "contains" }, { v: "eq", label: "equals" }, { v: "neq", label: "not equals" }, { v: "startsWith", label: "starts with" }, { v: "endsWith", label: "ends with" },
  { v: "gt", label: ">" }, { v: "gte", label: "≥" }, { v: "lt", label: "<" }, { v: "lte", label: "≤" }, { v: "isNull", label: "is empty", noValue: true }, { v: "notNull", label: "is not empty", noValue: true },
];

function Popover({ trigger, children, width = "w-[460px]" }: { trigger: (t: { toggle: () => void; open: boolean }) => React.ReactNode; children: (close: () => void) => React.ReactNode; width?: string }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  useOutsideClose(ref, () => setOpen(false), open);
  return (
    <div ref={ref} className="relative">
      {trigger({ toggle: () => setOpen((o) => !o), open })}
      {open ? <div className={cn("absolute left-0 z-40 mt-1 max-w-[92vw] rounded-lg border border-border bg-surface p-3 shadow-pop", width)}>{children(() => setOpen(false))}</div> : null}
    </div>
  );
}

function FilterPanel({ columns, filters, match, onApply, close }: { columns: ColumnInfo[]; filters: F[]; match: "all" | "any"; onApply: (f: F[], m: "all" | "any") => void; close: () => void }) {
  const [rows, setRows] = React.useState<F[]>(filters.length ? filters : [{ column: columns[0]?.name ?? "", op: "contains", value: "" }]);
  const [m, setM] = React.useState(match);
  const set = (i: number, patch: Partial<F>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between text-xs text-muted">
        <span>Show rows matching</span>
        <Select value={m} onChange={(e) => setM(e.target.value as "all" | "any")} className="h-6 w-28 text-xs"><option value="all">all filters</option><option value="any">any filter</option></Select>
      </div>
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_110px_1fr_24px] items-center gap-1.5">
          <Select value={r.column} onChange={(e) => set(i, { column: e.target.value })} className="text-xs">{columns.map((c) => <option key={c.name}>{c.name}</option>)}</Select>
          <Select value={r.op} onChange={(e) => set(i, { op: e.target.value as F["op"] })} className="text-xs">{OPS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}</Select>
          <Input value={r.value ?? ""} disabled={OPS.find((o) => o.v === r.op)?.noValue} onChange={(e) => set(i, { value: e.target.value })} onKeyDown={(e) => e.key === "Enter" && (onApply(rows.filter((x) => x.column), m), close())} className="text-xs" placeholder="value" />
          <button aria-label="Remove filter" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} className="text-muted hover:text-danger"><X className="size-3.5" /></button>
        </div>
      ))}
      <div className="flex items-center justify-between pt-1">
        <Button size="xs" variant="ghost" onClick={() => setRows((r) => [...r, { column: columns[0]?.name ?? "", op: "contains", value: "" }])}><Plus /> Add filter</Button>
        <div className="flex gap-1.5">
          <Button size="xs" variant="ghost" onClick={() => { onApply([], "all"); close(); }}>Clear</Button>
          <Button size="xs" variant="primary" onClick={() => { onApply(rows.filter((x) => x.column), m); close(); }}>Apply</Button>
        </div>
      </div>
    </div>
  );
}

function Editor({ conn }: { conn: Conn }) {
  const app = useApp();
  const router = useRouter();
  const t = useTarget();
  const isMongo = conn.provider === "mongodb";
  const dbParam = t.database && t.database !== conn.databaseName ? t.database : undefined;
  const table = t.table;
  const schema = t.schema;

  const [objs, setObjs] = React.useState<ObjectInfo[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(Number((app.user.preferences as { pageSize?: number }).pageSize) || 50);
  const [sort, setSort] = React.useState<GridSort[]>([]);
  const [filters, setFilters] = React.useState<F[]>([]);
  const [match, setMatch] = React.useState<"all" | "any">("all");
  const [searchInput, setSearchInput] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [data, setData] = React.useState<Records | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [hidden, setHidden] = React.useState<Record<string, boolean>>({});
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [pending, setPending] = React.useState<Map<string, Record<string, unknown>>>(new Map());
  const [stale, setStale] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [formMode, setFormMode] = React.useState<null | { mode: "insert" | "edit"; row?: number }>(null);
  const [delTargets, setDelTargets] = React.useState<number[] | null>(null);
  const [jsonEdit, setJsonEdit] = React.useState<{ row: number; col: ColumnInfo; text: string } | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [guardAction, setGuardAction] = React.useState<(() => void) | null>(null);
  const [menu, setMenu] = React.useState<{ at: { x: number; y: number }; row: number; col: ColumnInfo } | null>(null);
  const [now, setNow] = React.useState(Date.now());

  const ref = React.useMemo(() => ({ name: table ?? "", schema, database: dbParam }), [table, schema, dbParam]);

  const writable = !!data?.editable && !conn.readOnly && app.role !== "viewer";
  const rowIds = React.useMemo(() => (data ? data.keys.map((k, i) => (k ? JSON.stringify(k) : `idx:${i}`)) : []), [data]);

  /* tables list */
  React.useEffect(() => {
    api<{ objects: ObjectInfo[] }>(`/api/connections/${conn.id}/meta?${qs({ kind: "objects", database: dbParam })}`).then((r) => {
      setObjs(r.objects);
      if (!table && r.objects[0]) router.replace(targetHref("/data", { c: conn.id, db: dbParam, schema: r.objects[0].schema, table: r.objects[0].name }));
    }).catch((e) => setError(errMsg(e)));
  }, [conn.id, dbParam, app.refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps

  /* reset when the table changes */
  React.useEffect(() => {
    setPage(1); setSort([]); setFilters([]); setMatch("all"); setSearch(""); setSearchInput(""); setHidden({}); setSelected(new Set()); setPending(new Map()); setData(null); setError(null); setStale(false);
    if (table) app.pushRecent({ connectionId: conn.id, database: dbParam, schema, name: table, type: objs.find((o) => o.name === table)?.type ?? "table" });
  }, [conn.id, table, schema, dbParam]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    const h = setTimeout(() => { setSearch(searchInput); setPage(1); }, 300);
    return () => clearTimeout(h);
  }, [searchInput]);

  const abort = React.useRef<AbortController | null>(null);
  const fetchRows = React.useCallback(async (silent = false) => {
    if (!table) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    if (!silent) setLoading(true);
    try {
      const q = qs({ table, schema, database: dbParam, page, pageSize, sort: sort.length ? JSON.stringify(sort) : undefined, filters: filters.length ? JSON.stringify(filters) : undefined, match, search: search || undefined });
      const r = await api<Records>(`/api/connections/${conn.id}/records?${q}`, { signal: ac.signal });
      setData(r);
      setError(null);
      setStale(false);
      setNow(Date.now());
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError(errMsg(e));
    } finally {
      if (abort.current === ac) setLoading(false);
    }
  }, [conn.id, table, schema, dbParam, page, pageSize, sort, filters, match, search]);
  React.useEffect(() => { void fetchRows(); }, [fetchRows, app.refreshTick]);

  /* live updates: refresh automatically unless the user has unsaved work */
  const lastSeq = React.useRef(app.live.changeSeq);
  React.useEffect(() => {
    if (app.live.changeSeq === lastSeq.current) return;
    lastSeq.current = app.live.changeSeq;
    if (pending.size === 0) void fetchRows(true);
    else setStale(true);
  }, [app.live.changeSeq]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { const i = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(i); }, []);

  /* warn before leaving with unsaved edits */
  React.useEffect(() => {
    if (!pending.size) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [pending.size]);

  const guard = (action: () => void) => (pending.size ? setGuardAction(() => action) : action());

  /* editing */
  function stageEdit(rowIdx: number, col: ColumnInfo, value: unknown) {
    const id = rowIds[rowIdx];
    setPending((p) => {
      const n = new Map(p);
      const cur = { ...(n.get(id) ?? {}) };
      const original = unwrap(data!.rows[rowIdx][col.name]);
      if (JSON.stringify(original) === JSON.stringify(value)) delete cur[col.name];
      else cur[col.name] = value;
      if (Object.keys(cur).length) n.set(id, cur); else n.delete(id);
      return n;
    });
  }

  async function savePending() {
    if (!data) return;
    setSaving(true);
    let ok = 0;
    const failed: string[] = [];
    const next = new Map(pending);
    for (const [id, values] of pending) {
      const idx = rowIds.indexOf(id);
      const key = data.keys[idx];
      if (!key) { failed.push("A row without a primary key cannot be updated"); continue; }
      try {
        await api(`/api/connections/${conn.id}/records`, { method: "PATCH", body: { ref, key, values } });
        next.delete(id);
        ok++;
      } catch (e) { failed.push(errMsg(e)); }
    }
    setPending(next);
    setSaving(false);
    if (ok) app.notify({ tone: "ok", title: `Saved ${ok} record${ok === 1 ? "" : "s"}`, body: table });
    if (failed.length) app.notify({ tone: "error", title: `${failed.length} update${failed.length === 1 ? "" : "s"} failed`, body: failed[0] });
    await fetchRows(true);
  }

  async function submitForm(values: Record<string, unknown>, unset: string[]) {
    if (!data || !formMode) return;
    if (formMode.mode === "insert") {
      const result = await api<{ key: Record<string, unknown> | null }>(`/api/connections/${conn.id}/records`, { body: { ref, values } });
      const generatedKey = Object.entries(result.key ?? {}).filter(([name]) => data.columns.some((c) => c.name === name && c.isGenerated));
      const keyLabel = generatedKey.map(([name, value]) => `${name}: ${cellText(value)}`).join(", ");
      app.notify({ tone: "ok", title: "Record inserted", body: keyLabel ? `${table} · Generated ${keyLabel}` : table });
    } else {
      const key = data.keys[formMode.row!];
      await api(`/api/connections/${conn.id}/records`, { method: "PATCH", body: { ref, key, values, unset } });
      setPending((p) => { const n = new Map(p); n.delete(rowIds[formMode.row!]); return n; });
      app.notify({ tone: "ok", title: "Record updated", body: table });
    }
    await fetchRows(true);
  }

  async function doDelete() {
    if (!data || !delTargets) return;
    const keys = delTargets.map((i) => data.keys[i]).filter(Boolean);
    try {
      const r = await api<{ affected: number; durationMs: number }>(`/api/connections/${conn.id}/records`, { method: "DELETE", body: { ref, keys, confirm: true } });
      app.notify({ tone: "ok", title: `Deleted ${r.affected} record${r.affected === 1 ? "" : "s"}`, body: `${table} · ${fmtMs(r.durationMs)}` });
      setSelected(new Set());
      setDelTargets(null);
      await fetchRows(true);
    } catch (e) {
      app.notify({ tone: "error", title: "Delete failed — nothing was changed", body: errMsg(e) });
      setDelTargets(null);
    }
  }

  function exportAs(format: "csv" | "json" | "sql") {
    const q = qs({ table, schema, database: dbParam, format, sort: sort.length ? JSON.stringify(sort) : undefined, filters: filters.length ? JSON.stringify(filters) : undefined, match, search: search || undefined });
    window.location.assign(`/api/connections/${conn.id}/export?${q}`);
    app.notify({ tone: "info", title: `Exporting ${table} as ${format.toUpperCase()}`, body: filters.length || search ? "Current filters are applied." : "All rows (up to 100,000)." });
  }

  function onSort(col: string, additive: boolean) {
    guard(() => {
      setSort((s) => {
        const cur = s.find((x) => x.column === col);
        const next: GridSort | null = !cur ? { column: col, dir: "asc" } : cur.dir === "asc" ? { column: col, dir: "desc" } : null;
        const base = additive ? s.filter((x) => x.column !== col) : [];
        return next ? [...base, next] : base;
      });
      setPage(1);
    });
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const from = data && data.total ? (page - 1) * pageSize + 1 : 0;
  const to = data ? Math.min(page * pageSize, data.total) : 0;
  const hiddenCount = Object.values(hidden).filter(Boolean).length;
  const secondsAgo = data ? Math.max(0, Math.round((now - new Date(data.fetchedAt).getTime()) / 1000)) : 0;

  const ctxItems = (): MenuItem[] => {
    if (!menu || !data) return [];
    const { row, col } = menu;
    const val = pending.get(rowIds[row])?.[col.name] ?? data.rows[row][col.name];
    return [
      { label: "Copy value", icon: Copy, onSelect: () => void navigator.clipboard.writeText(cellText(val)) },
      { label: "Copy row as JSON", icon: Copy, onSelect: () => void navigator.clipboard.writeText(JSON.stringify(data.rows[row], null, 2)) },
      { label: "Filter by this value", icon: Filter, onSelect: () => guard(() => { setFilters([{ column: col.name, op: val === null || val === undefined ? "isNull" : "eq", value: cellText(val) }]); setPage(1); }) },
      { separator: true, label: "" },
      { label: "Edit record…", disabled: !writable, onSelect: () => setFormMode({ mode: "edit", row }) },
      { label: "Set cell to NULL", disabled: !writable || (!col.nullable && !isMongo) || col.isPrimary, onSelect: () => stageEdit(row, col, null) },
      { label: "Delete record…", icon: Trash2, danger: true, disabled: !writable, onSelect: () => setDelTargets([row]) },
    ];
  };

  if (!table && objs.length === 0 && !error)
    return <EmptyState icon={Table2} title={`No ${isMongo ? "collections" : "tables"} found`} body="Create one in the Schema Designer, or import data from a file." />;

  return (
    <div className="flex h-full flex-col">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
        <Select value={`${schema ?? ""}\u0000${table ?? ""}`} onChange={(e) => { const [s, n] = e.target.value.split("\u0000"); guard(() => router.replace(targetHref("/data", { c: conn.id, db: dbParam, schema: s || undefined, table: n }))); }} className="mono w-52 font-medium" aria-label="Table">
          {objs.map((o) => <option key={`${o.schema}.${o.name}`} value={`${o.schema ?? ""}\u0000${o.name}`}>{o.schema && o.schema !== "public" ? `${o.schema}.` : ""}{o.name}{o.type === "view" ? " (view)" : ""}</option>)}
        </Select>
        <div className="relative min-w-40 flex-1 sm:max-w-64">
          <Search className="absolute left-2.5 top-2.5 size-3.5 text-faint" />
          <Input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Search all columns" className="pl-8" aria-label="Search records" />
        </div>
        <Popover trigger={({ toggle }) => (
          <Button onClick={toggle} variant={filters.length ? "outline" : "secondary"}><Filter /> Filter{filters.length ? <Badge tone="accent">{filters.length}</Badge> : null}</Button>
        )}>
          {(close) => data ? <FilterPanel columns={data.columns} filters={filters} match={match} onApply={(f, m) => guard(() => { setFilters(f); setMatch(m); setPage(1); })} close={close} /> : <p className="text-xs text-muted">Loading columns…</p>}
        </Popover>
        <Popover width="w-56" trigger={({ toggle }) => <Button onClick={toggle}><Columns3 /> Columns{hiddenCount ? <Badge>{hiddenCount} hidden</Badge> : null}</Button>}>
          {() => (
            <div className="max-h-72 space-y-0.5 overflow-auto">
              {data?.columns.map((c) => (
                <label key={c.name} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[13px] hover:bg-surface-2">
                  <input type="checkbox" checked={!hidden[c.name]} onChange={() => setHidden((h) => ({ ...h, [c.name]: !h[c.name] }))} className="accent-[var(--accent)]" />
                  <span className="mono truncate text-xs">{c.name}</span>
                </label>
              ))}
            </div>
          )}
        </Popover>
        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="primary" disabled={!writable} onClick={() => setFormMode({ mode: "insert" })} title={writable ? undefined : "Editing is disabled for this table or connection"}><Plus /> Add record</Button>
          <Button disabled={!writable} onClick={() => setImporting(true)}><Upload /> Import</Button>
          <Menu align="right" width="w-44" trigger={({ toggle }) => <Button onClick={toggle} disabled={!data}><Download /> Export</Button>}
            items={[{ label: "CSV", onSelect: () => exportAs("csv") }, { label: "JSON", onSelect: () => exportAs("json") }, ...(isMongo ? [] : [{ label: "SQL INSERTs", onSelect: () => exportAs("sql") }])]} />
          <IconButton label="Refresh data" onClick={() => guard(() => void fetchRows())}><RefreshCw className={cn(loading && "dd-spin")} /></IconButton>
        </div>
      </div>

      {/* status rows */}
      {pending.size > 0 ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-warn/40 bg-warn-soft px-3 py-1.5 text-[13px]">
          <span className="font-medium text-warn">{pending.size} record{pending.size === 1 ? "" : "s"} with unsaved changes</span>
          <span className="text-xs text-muted">Highlighted cells are not saved yet.</span>
          <div className="ml-auto flex gap-1.5">
            <Button size="sm" onClick={() => setPending(new Map())}><Undo2 /> Discard</Button>
            <Button size="sm" variant="primary" loading={saving} onClick={() => void savePending()}><Save /> Save changes</Button>
          </div>
        </div>
      ) : null}
      {stale ? <div className="flex items-center gap-3 border-b border-border bg-surface-2 px-3 py-1.5 text-xs"><Zap className="size-3.5 text-accent" /> The data changed in the database while you have unsaved edits. <button className="text-accent underline" onClick={() => guard(() => void fetchRows())}>Reload</button></div> : null}
      {selected.size > 0 ? (
        <div className="flex items-center gap-3 border-b border-border bg-accent-soft px-3 py-1.5 text-[13px]">
          <b>{selected.size} selected</b>
          <Button size="xs" onClick={() => data && void navigator.clipboard.writeText(JSON.stringify(data.rows.filter((_, i) => selected.has(rowIds[i])), null, 2)).then(() => app.notify({ tone: "ok", title: "Copied rows as JSON" }))}><Copy /> Copy JSON</Button>
          <Button size="xs" variant="danger" disabled={!writable} onClick={() => setDelTargets(rowIds.map((id, i) => (selected.has(id) ? i : -1)).filter((i) => i >= 0))}><Trash2 /> Delete…</Button>
          <button className="ml-auto text-xs text-muted hover:text-fg" onClick={() => setSelected(new Set())}>Clear selection</button>
        </div>
      ) : null}
      {data && !writable ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-2 px-3 py-1.5 text-xs text-muted">
          <Badge tone="warn">read-only</Badge>
          {!data.editable ? data.editableReason : app.role === "viewer" ? "Your role in this workspace is viewer." : "This connection is in read-only mode, so records can be browsed but not modified."}
          {data.editable && app.role === "admin" && conn.readOnly ? (
            <button className="text-accent underline" onClick={async () => { await api(`/api/connections/${conn.id}`, { method: "PATCH", body: { readOnly: false } }); await app.refreshConnections(); app.notify({ tone: "info", title: "Write access enabled", body: conn.name }); }}>Enable writes</button>
          ) : null}
        </div>
      ) : null}

      {/* grid */}
      <div className="relative min-h-0 flex-1">
        {error ? (
          <div className="p-5"><Alert tone="danger" title="Could not load records">{error}</Alert></div>
        ) : data && data.rows.length === 0 && !loading ? (
          <EmptyState icon={Table2} title={filters.length || search ? "No records match" : "This table is empty"} body={filters.length || search ? "Try removing a filter or changing your search." : writable ? "Add the first record, or import a CSV/JSON file." : undefined} action={filters.length || search ? <Button onClick={() => { setFilters([]); setSearchInput(""); }}>Clear filters</Button> : writable ? <Button variant="primary" onClick={() => setFormMode({ mode: "insert" })}><Plus /> Add record</Button> : undefined} />
        ) : (
          <DataGrid
            columns={data?.columns ?? []} rows={data?.rows ?? []} rowIds={rowIds} loading={loading} canEdit={writable} isMongo={isMongo} hidden={hidden}
            sort={sort} onSort={onSort} selected={selected} onSelectedChange={setSelected} pending={pending}
            onCellEdit={stageEdit}
            onRequestJsonEdit={(row, col) => { const v = pending.get(rowIds[row])?.[col.name] ?? data!.rows[row][col.name]; setJsonEdit({ row, col, text: v === null || v === undefined ? "" : JSON.stringify(unwrap(v), null, 2) }); }}
            onEditRow={(r) => setFormMode({ mode: "edit", row: r })} onDeleteRow={(r) => setDelTargets([r])}
            onContext={(e, row, col) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, row, col }); }}
            onCopy={(text) => void navigator.clipboard.writeText(text).then(() => app.notify({ tone: "info", title: "Copied", body: text.slice(0, 60) }))}
            onError={(m) => app.notify({ tone: "error", title: "Invalid value", body: m })}
          />
        )}
      </div>

      {/* footer */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-surface px-3 py-1.5 text-xs text-muted">
        <span className="mono">{data ? `${fmtNum(from)}–${fmtNum(to)} of ${data.totalExact ? "" : "~"}${fmtNum(data.total)}` : "—"}</span>
        <div className="flex items-center gap-0.5">
          <IconButton label="Previous page" size="sm" disabled={page <= 1 || loading} onClick={() => guard(() => setPage((p) => p - 1))}><ChevronLeft /></IconButton>
          <span className="mono px-1">page <input aria-label="Page number" className="mono w-10 rounded border border-border bg-surface px-1 text-center" value={page} onChange={(e) => { const n = Number(e.target.value); if (n >= 1 && n <= totalPages) guard(() => setPage(n)); }} /> / {fmtNum(totalPages)}</span>
          <IconButton label="Next page" size="sm" disabled={page >= totalPages || loading} onClick={() => guard(() => setPage((p) => p + 1))}><ChevronRight /></IconButton>
        </div>
        <label className="flex items-center gap-1.5">rows <Select value={pageSize} onChange={(e) => guard(() => { setPageSize(Number(e.target.value)); setPage(1); })} className="h-6 w-20 text-xs">{[25, 50, 100, 250, 500].map((n) => <option key={n}>{n}</option>)}</Select></label>
        <span className="ml-auto flex items-center gap-3">
          {data ? <span title={app.live.mechanism ?? undefined}>{fmtMs(data.durationMs)} · updated {secondsAgo < 5 ? "just now" : `${secondsAgo}s ago`}</span> : null}
          <span className="flex items-center gap-1.5" title={app.live.mechanism ?? "Connecting to live updates…"}>
            <span className={cn("size-1.5 rounded-full", app.live.mechanism && app.live.mechanism !== "unavailable" ? "bg-ok" : "bg-faint")} />
            {app.live.mechanism ? (app.live.mechanism.startsWith("MongoDB Change") ? "Live (change stream)" : app.live.mechanism === "unavailable" ? "Live updates unavailable" : "Live (polling)") : "…"}
          </span>
        </span>
      </div>

      {/* dialogs */}
      {data && formMode ? (
        <RecordForm key={formMode.mode === "edit" ? `edit:${formMode.row}` : "insert"} open onClose={() => setFormMode(null)} mode={formMode.mode} columns={data.columns} foreignKeys={data.foreignKeys} isMongo={isMongo} isMySql={conn.provider === "mysql" || conn.provider === "mariadb"} connectionId={conn.id} database={ref.database} initial={formMode.mode === "edit" ? { ...data.rows[formMode.row!], ...(pending.get(rowIds[formMode.row!]) ?? {}) } : null} onSubmit={submitForm} />
      ) : null}
      <ConfirmDialog open={!!delTargets} onClose={() => setDelTargets(null)} danger title={`Delete ${delTargets?.length ?? 0} record${delTargets?.length === 1 ? "" : "s"}?`} confirmLabel={`Delete ${delTargets?.length ?? 0}`} onConfirm={doDelete}>
        <p>This will permanently delete the following from <b className="mono">{table}</b> in <b>{conn.name}</b>{isMongo ? "" : ". The delete runs in one transaction — if any row fails, none are removed"}.</p>
        <div className="max-h-48 overflow-auto rounded-md border border-border">
          <table className="w-full text-xs">
            <tbody>
              {delTargets?.slice(0, 8).map((i) => (
                <tr key={i} className="border-b border-border last:border-0">
                  <td className="mono px-2 py-1 text-faint">{data?.primaryKey.map((k) => `${k}=${cellText(data.rows[i]?.[k])}`).join(", ")}</td>
                  <td className="mono max-w-64 truncate px-2 py-1 text-muted">{data?.columns.filter((c) => !c.isPrimary).slice(0, 3).map((c) => cellText(data.rows[i]?.[c.name])).join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {delTargets && delTargets.length > 8 ? <p className="px-2 py-1 text-xs text-muted">…and {delTargets.length - 8} more</p> : null}
        </div>
        <p className="text-xs text-danger">This cannot be undone.</p>
      </ConfirmDialog>
      <ConfirmDialog open={!!guardAction} onClose={() => setGuardAction(null)} title="Discard unsaved changes?" confirmLabel="Discard changes" danger onConfirm={() => { setPending(new Map()); guardAction?.(); setGuardAction(null); }}>
        <p>You have {pending.size} record{pending.size === 1 ? "" : "s"} with unsaved edits. Continuing will discard them.</p>
      </ConfirmDialog>
      <Modal open={!!jsonEdit} onClose={() => setJsonEdit(null)} title={`Edit ${jsonEdit?.col.name}`} description={jsonEdit?.col.dataType} width="max-w-xl"
        footer={<><Button variant="ghost" onClick={() => setJsonEdit(null)}>Cancel</Button><Button variant="primary" onClick={() => {
          if (!jsonEdit) return;
          try { stageEdit(jsonEdit.row, jsonEdit.col, jsonEdit.text.trim() ? JSON.parse(jsonEdit.text) : null); setJsonEdit(null); } catch { app.notify({ tone: "error", title: "Invalid JSON" }); }
        }}>Apply to cell</Button></>}>
        {jsonEdit ? <JsonField value={jsonEdit.text} onChange={(v) => setJsonEdit({ ...jsonEdit, text: v })} array={jsonEdit.col.kind === "array"} rows={14} /> : null}
      </Modal>
      <ContextMenu at={menu?.at ?? null} items={ctxItems()} onClose={() => setMenu(null)} />
      {data && table ? <ImportModal open={importing} onClose={() => setImporting(false)} connId={conn.id} target={ref} columns={data.columns} isMongo={isMongo} onDone={() => void fetchRows(true)} /> : null}
    </div>
  );
}

export default function DataPage() {
  return <NoConnection>{(c) => <Editor key={c.id} conn={c} />}</NoConnection>;
}
