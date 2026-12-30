"use client";
import { CheckCircle2, FileUp, Upload } from "lucide-react";
import Papa from "papaparse";
import * as React from "react";
import { Alert, Badge, Button, Modal, Select } from "@/components/ui";
import { api, errMsg } from "@/lib/api";
import type { ColumnInfo } from "@/lib/types";
import { cn, fmtNum } from "@/lib/utils";

type Row = Record<string, unknown>;
const MAX_ROWS = 200_000;

function detectType(values: unknown[]): string {
  const v = values.filter((x) => x !== null && x !== undefined && x !== "").slice(0, 200).map(String);
  if (!v.length) return "empty";
  if (v.every((x) => /^-?\d+$/.test(x))) return "integer";
  if (v.every((x) => /^-?\d*\.?\d+(e[+-]?\d+)?$/i.test(x))) return "number";
  if (v.every((x) => /^(true|false)$/i.test(x))) return "boolean";
  if (v.every((x) => /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)?$/.test(x) && !Number.isNaN(Date.parse(x)))) return "date";
  if (v.every((x) => /^[[{]/.test(x.trim()) && (() => { try { JSON.parse(x); return true; } catch { return false; } })())) return "json";
  return "text";
}

function coerceForMongo(v: unknown, type: string): unknown {
  if (v === "" || v === null || v === undefined) return undefined;
  if (typeof v !== "string") return v;
  if (type === "integer" || type === "number") return Number(v);
  if (type === "boolean") return v.toLowerCase() === "true";
  if (type === "json") return JSON.parse(v);
  return v;
}

export function ImportModal({ open, onClose, connId, target, columns, isMongo, onDone }: { open: boolean; onClose: () => void; connId: string; target: { name: string; schema?: string; database?: string }; columns: ColumnInfo[]; isMongo: boolean; onDone: () => void }) {
  const [step, setStep] = React.useState<"file" | "map" | "check" | "run" | "done">("file");
  const [fileName, setFileName] = React.useState("");
  const [rows, setRows] = React.useState<Row[]>([]);
  const [fields, setFields] = React.useState<string[]>([]);
  const [map, setMap] = React.useState<Record<string, string>>({});
  const [err, setErr] = React.useState<string | null>(null);
  const [errors, setErrors] = React.useState<{ index: number; error: string }[]>([]);
  const [progress, setProgress] = React.useState(0);
  const [summary, setSummary] = React.useState<{ inserted: number; failed: number; errors: { index: number; error: string }[] } | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) { setStep("file"); setRows([]); setFields([]); setMap({}); setErr(null); setErrors([]); setSummary(null); setProgress(0); setFileName(""); }
  }, [open]);

  const types = React.useMemo(() => Object.fromEntries(fields.map((f) => [f, detectType(rows.map((r) => r[f]))])), [fields, rows]);

  function onFile(file: File) {
    setErr(null);
    setFileName(file.name);
    const finish = (data: Row[], cols: string[]) => {
      if (!data.length) return setErr("The file contains no records.");
      if (data.length > MAX_ROWS) return setErr(`Files are limited to ${fmtNum(MAX_ROWS)} rows per import.`);
      setRows(data);
      setFields(cols);
      const m: Record<string, string> = {};
      for (const f of cols) {
        const hit = columns.find((c) => c.name.toLowerCase() === f.trim().toLowerCase());
        m[f] = hit ? hit.name : isMongo ? f : "";
      }
      setMap(m);
      setStep("map");
    };
    if (/\.json$/i.test(file.name)) {
      file.text().then((t) => {
        try {
          const j = JSON.parse(t);
          const arr = Array.isArray(j) ? j : [j];
          if (!arr.every((x) => x && typeof x === "object" && !Array.isArray(x))) throw new Error("Expected an array of objects.");
          const cols = [...new Set(arr.flatMap((o: Row) => Object.keys(o)))];
          finish(arr.map((o: Row) => Object.fromEntries(cols.map((c) => [c, typeof o[c] === "object" && o[c] !== null && !isMongo ? JSON.stringify(o[c]) : o[c]]))), cols);
        } catch (e) { setErr(`Could not read JSON: ${errMsg(e)}`); }
      });
    } else if (/\.(csv|tsv|txt)$/i.test(file.name)) {
      Papa.parse<Row>(file, { header: true, skipEmptyLines: true, complete: (r) => finish(r.data, r.meta.fields ?? []), error: (e) => setErr(e.message) });
    } else setErr("Please choose a .csv or .json file. (SQL files are not imported — they could contain arbitrary statements; use Query Studio.)");
  }

  const mapped = React.useMemo(() => {
    const active = fields.filter((f) => map[f]);
    return rows.map((r) => {
      const o: Row = {};
      for (const f of active) {
        const v = isMongo ? (() => { try { return coerceForMongo(r[f], types[f]); } catch { return r[f]; } })() : r[f];
        if (v !== undefined) o[map[f]] = v;
      }
      return o;
    });
  }, [rows, fields, map, isMongo, types]);

  const targets = Object.values(map).filter(Boolean);
  const dup = targets.length !== new Set(targets).size;
  const missing = isMongo ? [] : columns.filter((c) => c.required && !c.isGenerated && !targets.includes(c.name));

  async function validate() {
    setBusy(true); setErr(null); setStep("check");
    const all: { index: number; error: string }[] = [];
    try {
      for (let i = 0; i < mapped.length; i += 1000) {
        const r = await api<{ errors: { index: number; error: string }[] }>(`/api/connections/${connId}/import`, { body: { ref: target, rows: mapped.slice(i, i + 1000), validateOnly: true } });
        all.push(...r.errors.map((e) => ({ index: e.index + i, error: e.error })));
        setProgress(Math.round(((i + 1000) / mapped.length) * 100));
      }
      setErrors(all);
    } catch (e) { setErr(errMsg(e)); }
    finally { setBusy(false); setProgress(0); }
  }

  async function run() {
    setStep("run"); setBusy(true); setErr(null);
    const bad = new Set(errors.map((e) => e.index));
    const good = mapped.map((r, i) => ({ r, i })).filter((x) => !bad.has(x.i));
    let inserted = 0; let failed = errors.length; const errs = [...errors];
    try {
      for (let i = 0; i < good.length; i += 500) {
        const chunk = good.slice(i, i + 500);
        const r = await api<{ inserted: number; failed?: number; errors: { index: number; error: string }[] }>(`/api/connections/${connId}/import`, { body: { ref: target, rows: chunk.map((x) => x.r), confirm: true } });
        inserted += r.inserted; failed += r.failed ?? 0;
        errs.push(...r.errors.map((e) => ({ index: chunk[e.index]?.i ?? e.index, error: e.error })));
        setProgress(Math.round(((i + chunk.length) / good.length) * 100));
      }
    } catch (e) { setErr(errMsg(e)); }
    setSummary({ inserted, failed, errors: errs.slice(0, 100) });
    setStep("done"); setBusy(false); onDone();
  }

  const validCount = mapped.length - errors.length;
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} dismissible={!busy} width="max-w-3xl" title={`Import into ${target.name}`} description="CSV or JSON · validated server-side · imported in batches"
      footer={
        step === "map" ? <><Button variant="ghost" onClick={() => setStep("file")}>Back</Button><Button variant="primary" disabled={!targets.length || dup || missing.length > 0} onClick={() => void validate()}>Validate {fmtNum(rows.length)} rows</Button></>
        : step === "check" ? <><Button variant="ghost" onClick={() => setStep("map")} disabled={busy}>Back</Button><Button variant="primary" disabled={busy || validCount === 0} onClick={() => void run()}>Import {fmtNum(validCount)} valid row{validCount === 1 ? "" : "s"}</Button></>
        : step === "done" ? <Button variant="primary" onClick={onClose}>Close</Button> : undefined
      }>
      {err ? <Alert tone="danger" className="mb-3">{err}</Alert> : null}
      {step === "file" ? (
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border-strong px-6 py-12 text-center hover:bg-surface-2">
          <Upload className="size-6 text-muted" />
          <span className="text-[13px] font-medium">Choose a CSV or JSON file</span>
          <span className="text-xs text-muted">JSON must be an array of objects. The first CSV row is treated as the header.</span>
          <input type="file" accept=".csv,.tsv,.json,.txt" className="sr-only" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        </label>
      ) : null}
      {step === "map" ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-[13px]"><FileUp className="size-4 text-muted" /><b>{fileName}</b><span className="text-muted">· {fmtNum(rows.length)} rows · {fields.length} columns</span></div>
          <div className="overflow-hidden rounded-lg border border-border">
            <table className="w-full text-[13px]">
              <thead><tr className="border-b border-border bg-surface-2 text-left text-[11px] uppercase tracking-wide text-faint"><th className="px-3 py-2 font-medium">File column</th><th className="px-3 py-2 font-medium">Detected</th><th className="px-3 py-2 font-medium">Sample</th><th className="px-3 py-2 font-medium">Import into</th></tr></thead>
              <tbody>{fields.map((f) => (
                <tr key={f} className="border-b border-border last:border-0">
                  <td className="mono px-3 py-1.5 text-xs">{f}</td>
                  <td className="px-3 py-1.5"><Badge>{types[f]}</Badge></td>
                  <td className="mono max-w-40 truncate px-3 py-1.5 text-xs text-muted">{String(rows[0]?.[f] ?? "")}</td>
                  <td className="px-3 py-1.5">
                    {isMongo ? <input value={map[f] ?? ""} onChange={(e) => setMap({ ...map, [f]: e.target.value })} className="mono h-7 w-full rounded border border-border bg-surface px-2 text-xs" /> : (
                      <Select value={map[f] ?? ""} onChange={(e) => setMap({ ...map, [f]: e.target.value })} className="h-7 text-xs"><option value="">— skip —</option>{columns.filter((c) => c.kind !== "binary").map((c) => <option key={c.name} value={c.name}>{c.name} ({c.dataType})</option>)}</Select>
                    )}
                  </td>
                </tr>))}</tbody>
            </table>
          </div>
          {dup ? <Alert tone="danger">Two file columns are mapped to the same target column.</Alert> : null}
          {missing.length ? <Alert tone="warn" title="Required columns are not mapped">{missing.map((c) => c.name).join(", ")}</Alert> : null}
        </div>
      ) : null}
      {step === "check" ? (
        <div className="space-y-3">
          {busy ? <div><p className="mb-2 text-[13px] text-muted">Validating against the table structure…</p><Progress value={progress} /></div> : (
            <>
              <div className="flex gap-6 text-[13px]"><span><b className="text-ok">{fmtNum(validCount)}</b> valid</span><span><b className={errors.length ? "text-danger" : ""}>{fmtNum(errors.length)}</b> with errors</span></div>
              {errors.length ? <><p className="text-xs text-muted">Rows with errors are skipped. Nothing has been written yet.</p>
                <ul className="max-h-56 space-y-1 overflow-auto rounded-md border border-border p-2 text-xs">{errors.slice(0, 100).map((e) => <li key={e.index}><span className="mono text-faint">row {e.index + 2}</span> — {e.error}</li>)}</ul></> : <Alert tone="ok">All rows passed validation.</Alert>}
            </>
          )}
        </div>
      ) : null}
      {step === "run" ? <div><p className="mb-2 text-[13px] text-muted">Importing in batches of 500…</p><Progress value={progress} /></div> : null}
      {step === "done" && summary ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-[13px] font-medium"><CheckCircle2 className="size-5 text-ok" /> Import finished</div>
          <div className="flex gap-6 text-[13px]"><span><b className="text-ok">{fmtNum(summary.inserted)}</b> inserted</span><span><b className={summary.failed ? "text-danger" : ""}>{fmtNum(summary.failed)}</b> failed or skipped</span></div>
          {summary.errors.length ? <ul className="max-h-48 space-y-1 overflow-auto rounded-md border border-border p-2 text-xs">{summary.errors.map((e, i) => <li key={i}><span className="mono text-faint">row {e.index + 2}</span> — {e.error}</li>)}</ul> : null}
        </div>
      ) : null}
    </Modal>
  );
}

function Progress({ value }: { value: number }) {
  return <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className={cn("h-full bg-accent transition-all")} style={{ width: `${Math.min(100, value)}%` }} /></div>;
}
