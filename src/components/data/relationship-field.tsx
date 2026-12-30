"use client";
import * as React from "react";
import { Alert, Input, Select, useOutsideClose } from "@/components/ui";
import { api, errMsg, qs } from "@/lib/api";
import { cellText } from "@/lib/cells";
import type { ColumnInfo, ForeignKey } from "@/lib/types";

interface LookupResult {
  columns: ColumnInfo[];
  rows: Record<string, unknown>[];
}

interface RelationshipFieldProps {
  connectionId: string;
  database?: string;
  isMySql: boolean;
  foreignKey: ForeignKey;
  localColumns: ColumnInfo[];
  values: Record<string, string | boolean | null>;
  onChange: (values: Record<string, string | boolean | null>) => void;
  disabled?: boolean;
}

function guessLabelColumn(columns: ColumnInfo[], refColumns: string[]) {
  const displayable = columns.filter((c) => c.kind !== "binary" && c.kind !== "json" && c.kind !== "array");
  return (
    displayable.find((c) => /name|title|label|description|code|email/i.test(c.name))?.name ??
    displayable.find((c) => !c.isPrimary)?.name ??
    refColumns[0] ??
    ""
  );
}

export function RelationshipField({ connectionId, database, isMySql, foreignKey, localColumns, values, onChange, disabled }: RelationshipFieldProps) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [result, setResult] = React.useState<LookupResult>({ columns: [], rows: [] });
  const [displayColumn, setDisplayColumn] = React.useState("");
  const [selectedLabel, setSelectedLabel] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const root = React.useRef<HTMLDivElement>(null);
  useOutsideClose(root, () => setOpen(false), open);

  const selectedKey = JSON.stringify(foreignKey.columns.map((name) => values[name] ?? ""));
  const labelColumn = displayColumn && result.columns.some((column) => column.name === displayColumn)
    ? displayColumn
    : guessLabelColumn(result.columns, foreignKey.refColumns);

  React.useEffect(() => {
    const term = search.trim();
    const selectedValues = JSON.parse(selectedKey) as (string | boolean)[];
    const hasSelection = selectedValues.every((value) => value !== "");
    if (!open && !hasSelection) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      async function load() {
        setLoading(true);
        setError(null);
        try {
          const filters = !term && hasSelection
            ? foreignKey.refColumns.map((column, i) => ({
                column,
                op: "eq" as const,
                value: String(selectedValues[i] ?? ""),
              }))
            : undefined;
          const query = qs({
            table: foreignKey.refTable,
            schema: isMySql ? undefined : foreignKey.refSchema,
            database: isMySql ? foreignKey.refSchema ?? database : database,
            pageSize: 100,
            search: term || undefined,
            filters: filters ? JSON.stringify(filters) : undefined,
          });
          const next = await api<LookupResult>(`/api/connections/${connectionId}/records?${query}`, { signal: controller.signal });
          if (controller.signal.aborted) return;
          setResult(next);
          if (!term && hasSelection && next.rows[0]) {
            const label = guessLabelColumn(next.columns, foreignKey.refColumns);
            setSelectedLabel(cellText(next.rows[0][label] ?? foreignKey.refColumns.map((name) => next.rows[0][name]).join(", ")));
          }
        } catch (e) {
          if (!controller.signal.aborted && (e as Error).name !== "AbortError") setError(errMsg(e));
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
      void load();
    }, term ? 180 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [connectionId, database, foreignKey, isMySql, open, search, selectedKey]);

  function choose(row: Record<string, unknown>) {
    const next: Record<string, string | boolean | null> = {};
    foreignKey.columns.forEach((name, i) => {
      const local = localColumns.find((column) => column.name === name);
      const value = row[foreignKey.refColumns[i]];
      next[name] = value === null || value === undefined ? null : typeof value === "boolean" ? value : String(value);
      if (local?.kind === "boolean" && typeof value === "string") next[name] = value === "true";
    });
    onChange(next);
    setSelectedLabel(cellText(row[labelColumn] ?? foreignKey.refColumns.map((name) => row[name]).join(", ")));
    setSearch("");
    setOpen(false);
  }

  function clear() {
    onChange(Object.fromEntries(foreignKey.columns.map((name) => [name, null])));
    setSelectedLabel("");
    setSearch("");
    setOpen(false);
  }

  const canClear = localColumns.length === foreignKey.columns.length && localColumns.every((column) => column.nullable);

  return (
    <div ref={root} className="relative">
      <div className="flex gap-1.5">
        <Input
          value={open ? search : selectedLabel}
          placeholder={selectedLabel || `Search ${foreignKey.refTable}…`}
          disabled={disabled}
          onFocus={() => { if (!disabled) { setOpen(true); setSearch(""); } }}
          onChange={(e) => { setSearch(e.target.value); setOpen(true); }}
          aria-label={`Search related ${foreignKey.refTable} records`}
          autoComplete="off"
        />
        {canClear ? <button type="button" disabled={disabled} className="rounded border border-border px-2 text-xs text-muted hover:bg-surface-2 disabled:opacity-50" onClick={clear}>Clear</button> : null}
      </div>
      {open && !disabled ? (
        <div className="absolute z-50 mt-1 w-full rounded-md border border-border bg-surface p-2 shadow-pop">
          {result.columns.length > 1 ? (
            <label className="mb-1.5 flex items-center gap-2 text-[11px] text-muted">
              Show as
              <Select className="h-7 flex-1 text-xs" value={labelColumn} onChange={(e) => setDisplayColumn(e.target.value)}>
                {result.columns.filter((column) => column.kind !== "binary" && column.kind !== "json" && column.kind !== "array").map((column) => (
                  <option key={column.name} value={column.name}>{column.name}</option>
                ))}
              </Select>
            </label>
          ) : null}
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <div className="max-h-52 overflow-auto">
            {loading ? <p className="p-2 text-xs text-muted">Loading…</p> : null}
            {!loading && result.rows.length === 0 && !error ? <p className="p-2 text-xs text-muted">No matching records.</p> : null}
            {result.rows.map((row, i) => (
              <button
                type="button"
                key={`${foreignKey.refColumns.map((name) => String(row[name])).join("|")}:${i}`}
                className="block w-full rounded px-2 py-1.5 text-left text-xs hover:bg-surface-2"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(row)}
              >
                <span className="font-medium">{cellText(row[labelColumn] ?? foreignKey.refColumns.map((name) => row[name]).join(", "))}</span>
                <span className="ml-2 mono text-faint">{foreignKey.refColumns.map((name) => `${name}=${cellText(row[name])}`).join(", ")}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
