"use client";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Copy, Download } from "lucide-react";
import * as React from "react";
import { Button, IconButton, Menu, Segmented } from "@/components/ui";
import { cellText, previewText, unwrap } from "@/lib/cells";
import type { QueryResult } from "@/lib/types";
import { cn, download, fmtMs, fmtNum } from "@/lib/utils";

const PAGE = 100;

function toCsv(cols: string[], rows: unknown[][]) {
  const cell = (v: unknown) => {
    let s = cellText(v);
    if (/^[=+@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\r\n");
}

export function ResultGrid({ result, onCopy, extra }: { result: QueryResult; onCopy?: (t: string) => void; extra?: React.ReactNode }) {
  const [view, setView] = React.useState<"table" | "json">("table");
  const [sort, setSort] = React.useState<{ i: number; dir: "asc" | "desc" } | null>(null);
  const [page, setPage] = React.useState(0);
  React.useEffect(() => { setPage(0); setSort(null); }, [result]);

  const rows = React.useMemo(() => {
    if (!sort) return result.rows;
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...result.rows].sort((a, b) => {
      const x = unwrap(a[sort.i]); const y = unwrap(b[sort.i]);
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      const nx = Number(x); const ny = Number(y);
      if (!Number.isNaN(nx) && !Number.isNaN(ny) && typeof x !== "object") return (nx - ny) * dir;
      return String(cellText(x)).localeCompare(String(cellText(y))) * dir;
    });
  }, [result.rows, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const slice = rows.slice(page * PAGE, page * PAGE + PAGE);
  const names = result.columns.map((c) => c.name);
  const asObjects = () => result.rows.map((r) => Object.fromEntries(names.map((n, i) => [n, unwrap(r[i])])));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-1.5 text-xs text-muted">
        <span className="mono"><b className="text-fg">{fmtNum(result.rowCount)}</b> {result.affectedRows !== null ? "affected" : `row${result.rowCount === 1 ? "" : "s"}`}{result.truncated ? " (truncated at the row limit)" : ""}</span>
        <span className="mono">{fmtMs(result.durationMs)}</span>
        {result.command ? <span className="mono uppercase">{result.command}</span> : null}
        {result.rolledBack ? <span className="rounded bg-warn-soft px-1.5 py-px font-medium text-warn">dry run — rolled back</span> : null}
        <div className="ml-auto flex items-center gap-2">
          {extra}
          <Segmented size="sm" value={view} onChange={setView} options={[{ value: "table", label: "Table" }, { value: "json", label: "JSON" }]} />
          <Menu align="right" width="w-36" trigger={({ toggle }) => <Button size="xs" onClick={toggle}><Download /> Export</Button>}
            items={[{ label: "CSV", onSelect: () => download("result.csv", toCsv(names, result.rows), "text/csv") }, { label: "JSON", onSelect: () => download("result.json", JSON.stringify(asObjects(), null, 2), "application/json") }]} />
          <IconButton label="Copy as JSON" size="sm" onClick={() => onCopy?.(JSON.stringify(asObjects(), null, 2))}><Copy /></IconButton>
        </div>
      </div>
      {result.columns.length === 0 ? (
        <div className="p-6 text-center text-[13px] text-muted">The statement ran successfully{result.affectedRows !== null ? ` and affected ${fmtNum(result.affectedRows)} row${result.affectedRows === 1 ? "" : "s"}` : ""}. No rows were returned.</div>
      ) : view === "json" ? (
        <pre className="mono min-h-0 flex-1 overflow-auto p-3 text-xs">{JSON.stringify(asObjects().slice(0, 500), null, 2)}{result.rows.length > 500 ? "\n… first 500 rows shown" : ""}</pre>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="dd-grid min-w-full border-separate border-spacing-0 text-[13px]">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className="w-10 bg-surface-2 px-2 text-right text-[11px] font-normal text-faint">#</th>
                {result.columns.map((c, i) => (
                  <th key={i} className="h-8 bg-surface-2 p-0 text-left font-medium">
                    <button onClick={() => setSort((s) => (s?.i === i ? (s.dir === "asc" ? { i, dir: "desc" } : null) : { i, dir: "asc" }))} className="flex h-full w-full items-center gap-1.5 whitespace-nowrap px-2.5 hover:bg-surface-3">
                      <span className="mono text-xs">{c.name}</span>
                      <span className="mono text-[10px] font-normal text-faint">{c.type}</span>
                      {sort?.i === i ? (sort.dir === "asc" ? <ArrowUp className="size-3 text-accent" /> : <ArrowDown className="size-3 text-accent" />) : null}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {slice.map((r, ri) => (
                <tr key={ri} className="hover:bg-surface-2/60">
                  <td className="mono bg-surface px-2 text-right text-[11px] text-faint">{page * PAGE + ri + 1}</td>
                  {r.map((v, ci) => {
                    const u = unwrap(v);
                    return (
                      <td key={ci} onClick={() => onCopy?.(cellText(v))} title="Click to copy" className="h-7 max-w-80 cursor-copy truncate whitespace-nowrap px-2.5">
                        {u === null || u === undefined ? <span className="mono text-[11px] italic text-faint">NULL</span> : typeof u === "boolean" ? <span className={cn("mono text-xs", u ? "text-ok" : "text-muted")}>{String(u)}</span> : typeof u === "object" ? <span className="mono text-xs text-muted">{previewText(u, 100)}</span> : <span className={cn(typeof u === "number" && "mono block text-right text-xs")}>{previewText(u, 200)}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view === "table" && pages > 1 ? (
        <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-1 text-xs text-muted">
          <IconButton label="Previous page" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}><ChevronLeft /></IconButton>
          <span className="mono">{page + 1} / {pages}</span>
          <IconButton label="Next page" size="sm" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}><ChevronRight /></IconButton>
        </div>
      ) : null}
    </div>
  );
}
