"use client";
import { type ColumnSizingState, flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, KeyRound, Pencil, Trash2 } from "lucide-react";
import * as React from "react";
import { Select, Skeleton } from "@/components/ui";
import { cellText, isComplex, parseInput, previewText, unwrap } from "@/lib/cells";
import type { ColumnInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface GridSort {
  column: string;
  dir: "asc" | "desc";
}

export interface DataGridProps {
  columns: ColumnInfo[];
  rows: Record<string, unknown>[];
  rowIds: string[];
  loading: boolean;
  canEdit: boolean;
  isMongo: boolean;
  hidden: Record<string, boolean>;
  sort: GridSort[];
  onSort: (col: string, additive: boolean) => void;
  selected: Set<string>;
  onSelectedChange: (s: Set<string>) => void;
  pending: Map<string, Record<string, unknown>>;
  onCellEdit: (rowIdx: number, col: ColumnInfo, value: unknown) => void;
  onRequestJsonEdit: (rowIdx: number, col: ColumnInfo) => void;
  onEditRow: (rowIdx: number) => void;
  onDeleteRow: (rowIdx: number) => void;
  onContext: (e: React.MouseEvent, rowIdx: number, col: ColumnInfo) => void;
  onCopy: (text: string) => void;
  onError: (msg: string) => void;
}

function CellView({ value, col }: { value: unknown; col: ColumnInfo }) {
  const u = unwrap(value);
  if (u === null || u === undefined) return <span className="mono text-[11px] italic text-faint">NULL</span>;
  if (typeof u === "boolean") return <span className={cn("mono text-xs", u ? "text-ok" : "text-muted")}>{String(u)}</span>;
  if (typeof u === "object") return <span className="mono text-xs text-muted">{previewText(u, 80)}</span>;
  const mono = ["integer", "number", "uuid", "objectid", "date", "datetime", "time"].includes(col.kind);
  const right = col.kind === "integer" || col.kind === "number";
  return <span className={cn(mono && "mono text-xs", right && "block text-right")}>{previewText(u, 160)}</span>;
}

export function DataGrid(p: DataGridProps) {
  const [sizing, setSizing] = React.useState<ColumnSizingState>({});
  const [focus, setFocus] = React.useState<{ r: number; c: number } | null>(null);
  const [editing, setEditing] = React.useState<{ r: number; c: number; draft: string | boolean | null } | null>(null);
  const wrapRef = React.useRef<HTMLDivElement>(null);

  const visibleCols = React.useMemo(() => p.columns.filter((c) => !p.hidden[c.name]), [p.columns, p.hidden]);

  const defs = React.useMemo<ColumnDef<Record<string, unknown>>[]>(
    () =>
      visibleCols.map((c) => ({
        id: c.name,
        accessorFn: (r) => r[c.name],
        size: c.kind === "boolean" ? 100 : c.kind === "integer" ? 110 : c.kind === "json" || c.kind === "array" ? 220 : c.isPrimary ? 130 : 180,
        minSize: 60,
        header: c.name,
      })),
    [visibleCols],
  );
  const table = useReactTable({ data: p.rows, columns: defs, state: { columnSizing: sizing }, onColumnSizingChange: setSizing, columnResizeMode: "onChange", getCoreRowModel: getCoreRowModel() });

  const allSelected = p.rows.length > 0 && p.rowIds.every((id) => p.selected.has(id));
  const toggleAll = () => p.onSelectedChange(allSelected ? new Set() : new Set(p.rowIds));

  function startEdit(r: number, c: number) {
    const col = visibleCols[c];
    if (!p.canEdit || !col || col.kind === "binary") return;
    if (col.isPrimary && !p.isMongo && col.isGenerated) return;
    if (col.name === "_id") return;
    const raw = pendingValue(r, col);
    if (col.kind === "json" || col.kind === "array" || (col.kind === "unknown" && isComplex(raw))) {
      p.onRequestJsonEdit(r, col);
      return;
    }
    const u = unwrap(raw);
    setEditing({ r, c, draft: u === null || u === undefined ? (col.kind === "boolean" ? null : "") : col.kind === "boolean" ? Boolean(u) : String(u) });
  }
  function pendingValue(r: number, col: ColumnInfo) {
    const ch = p.pending.get(p.rowIds[r]);
    return ch && col.name in ch ? ch[col.name] : p.rows[r]?.[col.name];
  }
  function commit() {
    if (!editing) return;
    const col = visibleCols[editing.c];
    const res = parseInput(col, editing.draft, { isMongo: p.isMongo });
    if (!res.ok) {
      p.onError(res.error!);
      return;
    }
    const before = unwrap(p.rows[editing.r]?.[col.name]);
    if (!(before === res.value || (before === null && res.value === null) || String(before ?? "") === String(res.value ?? "") && typeof before !== "object")) p.onCellEdit(editing.r, col, res.value);
    setEditing(null);
    wrapRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (editing) return;
    if (!focus) {
      if (["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(e.key) && p.rows.length) setFocus({ r: 0, c: 0 });
      return;
    }
    const { r, c } = focus;
    const move = (nr: number, nc: number) => {
      e.preventDefault();
      const rr = Math.max(0, Math.min(p.rows.length - 1, nr));
      const cc = Math.max(0, Math.min(visibleCols.length - 1, nc));
      setFocus({ r: rr, c: cc });
      wrapRef.current?.querySelector(`[data-cell="${rr}-${cc}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    if (e.key === "ArrowDown") move(r + 1, c);
    else if (e.key === "ArrowUp") move(r - 1, c);
    else if (e.key === "ArrowRight" || (e.key === "Tab" && !e.shiftKey && c < visibleCols.length - 1)) move(r, c + 1);
    else if (e.key === "ArrowLeft" || (e.key === "Tab" && e.shiftKey && c > 0)) move(r, c - 1);
    else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit(r, c);
    } else if (e.key === " " && !e.ctrlKey) {
      e.preventDefault();
      const id = p.rowIds[r];
      const s = new Set(p.selected);
      s.has(id) ? s.delete(id) : s.add(id);
      p.onSelectedChange(s);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      e.preventDefault();
      p.onCopy(cellText(pendingValue(r, visibleCols[c])));
    } else if (e.key === "Delete" && p.canEdit) {
      p.onDeleteRow(r);
    }
  }

  const sortOf = (name: string) => p.sort.find((s) => s.column === name);

  return (
    <div ref={wrapRef} tabIndex={0} onKeyDown={onKeyDown} className="h-full overflow-auto outline-none" role="grid" aria-label="Records" aria-rowcount={p.rows.length}>
      <table className="dd-grid border-separate border-spacing-0 text-[13px]" style={{ width: table.getTotalSize() + 36 + 64, tableLayout: "fixed" }}>
        <thead className="sticky top-0 z-20">
          <tr>
            <th className="sticky left-0 z-30 w-9 bg-surface-2 px-0 text-center">
              <input type="checkbox" aria-label="Select all rows" checked={allSelected} onChange={toggleAll} className="accent-[var(--accent)]" />
            </th>
            {table.getHeaderGroups()[0].headers.map((h, i) => {
              const col = visibleCols[i];
              const s = sortOf(col.name);
              return (
                <th key={h.id} style={{ width: h.getSize() }} className="relative h-8 bg-surface-2 px-0 text-left font-medium" aria-sort={s ? (s.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <button onClick={(e) => p.onSort(col.name, e.shiftKey)} className="flex h-full w-full items-center gap-1 px-2.5 text-left hover:bg-surface-3" title="Click to sort · Shift+click to add a secondary sort">
                    {col.isPrimary ? <KeyRound className="size-3 shrink-0 text-accent" /> : null}
                    <span className="mono truncate text-xs">{col.name}</span>
                    <span className="mono truncate text-[10px] font-normal text-faint">{col.kind === "unknown" ? "" : col.dataType.split("(")[0]}</span>
                    {s ? (s.dir === "asc" ? <ArrowUp className="ml-auto size-3 shrink-0 text-accent" /> : <ArrowDown className="ml-auto size-3 shrink-0 text-accent" />) : null}
                  </button>
                  <div
                    onMouseDown={h.getResizeHandler()}
                    onTouchStart={h.getResizeHandler()}
                    onDoubleClick={() => h.column.resetSize()}
                    className={cn("absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize select-none touch-none hover:bg-accent/50", h.column.getIsResizing() && "bg-accent")}
                  />
                </th>
              );
            })}
            <th className="w-16 bg-surface-2" />
          </tr>
        </thead>
        <tbody>
          {p.loading && p.rows.length === 0
            ? Array.from({ length: 10 }).map((_, i) => (
                <tr key={i}>
                  <td colSpan={visibleCols.length + 2} className="px-3 py-1.5"><Skeleton className="h-4 w-full" /></td>
                </tr>
              ))
            : table.getRowModel().rows.map((row, r) => {
                const id = p.rowIds[r];
                const sel = p.selected.has(id);
                const ch = p.pending.get(id);
                return (
                  <tr key={id + r} className={cn("group", sel ? "bg-accent-soft/60" : "hover:bg-surface-2/60", p.loading && "opacity-60")} aria-selected={sel}>
                    <td className={cn("sticky left-0 z-10 w-9 px-0 text-center", sel ? "bg-accent-soft" : "bg-surface group-hover:bg-surface-2")}>
                      <input type="checkbox" aria-label={`Select row ${r + 1}`} checked={sel} onChange={() => { const s = new Set(p.selected); s.has(id) ? s.delete(id) : s.add(id); p.onSelectedChange(s); }} className="accent-[var(--accent)]" />
                    </td>
                    {visibleCols.map((col, c) => {
                      const changed = !!ch && col.name in ch;
                      const isFocus = focus?.r === r && focus?.c === c;
                      const isEdit = editing?.r === r && editing?.c === c;
                      const value = changed ? ch![col.name] : row.original[col.name];
                      return (
                        <td
                          key={col.name}
                          data-cell={`${r}-${c}`}
                          role="gridcell"
                          style={{ width: table.getColumn(col.name)?.getSize() }}
                          onClick={() => { setFocus({ r, c }); }}
                          onDoubleClick={() => startEdit(r, c)}
                          onContextMenu={(e) => { setFocus({ r, c }); p.onContext(e, r, col); }}
                          className={cn("h-8 max-w-0 overflow-hidden text-ellipsis whitespace-nowrap px-2.5 py-0", changed && "bg-warn-soft", isFocus && "outline outline-2 -outline-offset-2 outline-accent")}
                          title={isEdit ? undefined : cellText(value)}
                        >
                          {isEdit ? (
                            <CellEditor col={col} draft={editing!.draft} setDraft={(d) => setEditing({ ...editing!, draft: d })} commit={commit} cancel={() => { setEditing(null); wrapRef.current?.focus(); }} />
                          ) : (
                            <CellView value={value} col={col} />
                          )}
                        </td>
                      );
                    })}
                    <td className="w-16 px-1">
                      <div className="flex justify-end gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                        <button aria-label="Edit record" disabled={!p.canEdit} onClick={() => p.onEditRow(r)} className="rounded p-1 text-muted hover:bg-surface-3 hover:text-fg disabled:hidden"><Pencil className="size-3.5" /></button>
                        <button aria-label="Delete record" disabled={!p.canEdit} onClick={() => p.onDeleteRow(r)} className="rounded p-1 text-muted hover:bg-danger-soft hover:text-danger disabled:hidden"><Trash2 className="size-3.5" /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
        </tbody>
      </table>
    </div>
  );
}

function CellEditor({ col, draft, setDraft, commit, cancel }: { col: ColumnInfo; draft: string | boolean | null; setDraft: (d: string | boolean | null) => void; commit: () => void; cancel: () => void }) {
  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  };
  const base = "h-6 w-full rounded border border-accent bg-surface px-1.5 text-[13px] outline-none";
  if (col.kind === "boolean")
    return (
      <Select autoFocus className="h-6 py-0 text-xs" value={draft === null ? "null" : String(draft)} onChange={(e) => setDraft(e.target.value === "null" ? null : e.target.value === "true")} onBlur={commit} onKeyDown={onKey}>
        <option value="true">true</option><option value="false">false</option>{col.nullable ? <option value="null">NULL</option> : null}
      </Select>
    );
  if (col.kind === "enum")
    return (
      <Select autoFocus className="h-6 py-0 text-xs" value={typeof draft === "string" ? draft : ""} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={onKey}>
        {col.nullable ? <option value="">NULL</option> : null}{col.enumValues?.map((v) => <option key={v}>{v}</option>)}
      </Select>
    );
  return (
    <input
      autoFocus
      className={cn(base, ["integer", "number", "uuid", "datetime", "date"].includes(col.kind) && "mono")}
      type={col.kind === "date" ? "date" : "text"}
      inputMode={col.kind === "integer" || col.kind === "number" ? "decimal" : undefined}
      value={typeof draft === "string" ? draft : ""}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={onKey}
      placeholder={col.nullable ? "empty = NULL" : undefined}
    />
  );
}
