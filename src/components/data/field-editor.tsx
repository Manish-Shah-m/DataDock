"use client";
import * as React from "react";
import { Input, Select, Switch, Textarea } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { ColumnInfo } from "@/lib/types";

export type Draft = string | boolean | null;

/** Type-aware editor used by the record form. Value is kept as raw text (or boolean/null) until validated on submit. */
export function FieldEditor({ col, value, onChange, disabled, autoFocus }: { col: ColumnInfo; value: Draft; onChange: (v: Draft) => void; disabled?: boolean; autoFocus?: boolean }) {
  const common = { disabled, autoFocus };
  switch (col.kind) {
    case "boolean":
      return (
        <div className="flex h-8 items-center gap-3">
          <Switch checked={value === true} disabled={disabled || value === null} onChange={onChange} label={col.name} />
          <span className="mono text-xs text-muted">{value === null ? "NULL" : String(value === true)}</span>
          {col.nullable ? (
            <button type="button" disabled={disabled} className="text-[11px] text-accent hover:underline" onClick={() => onChange(value === null ? false : null)}>
              {value === null ? "set value" : "set NULL"}
            </button>
          ) : null}
        </div>
      );
    case "enum":
      return (
        <Select value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} {...common}>
          <option value="">{col.nullable ? "NULL" : "Select…"}</option>
          {col.enumValues?.map((v) => <option key={v}>{v}</option>)}
        </Select>
      );
    case "integer":
    case "number":
      return <Input type="number" step={col.kind === "integer" ? 1 : "any"} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} className="mono" {...common} />;
    case "date":
      return <Input type="date" value={typeof value === "string" ? value.slice(0, 10) : ""} onChange={(e) => onChange(e.target.value)} {...common} />;
    case "time":
      return <Input type="time" step={1} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} {...common} />;
    case "datetime":
      return (
        <div className="flex gap-1.5">
          <Input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} placeholder="YYYY-MM-DD HH:MM:SS" className="mono" {...common} />
          <button type="button" disabled={disabled} className="shrink-0 rounded-md border border-border px-2 text-xs text-muted hover:bg-surface-2" onClick={() => onChange(new Date().toISOString())}>Now</button>
        </div>
      );
    case "json":
    case "array":
    case "unknown":
      return <JsonField value={typeof value === "string" ? value : ""} onChange={onChange} disabled={disabled} array={col.kind === "array"} />;
    case "binary":
      return <Input value="Binary values cannot be edited here" disabled />;
    default: {
      const long = col.kind === "text" && (!col.maxLength || col.maxLength > 255) && /text|char/i.test(col.dataType);
      return long ? (
        <Textarea value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} rows={2} {...common} />
      ) : (
        <Input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} className={cn(col.kind === "uuid" || col.kind === "objectid" ? "mono" : "")} maxLength={col.maxLength ?? undefined} {...common} />
      );
    }
  }
}

export function JsonField({ value, onChange, disabled, array, rows = 4 }: { value: string; onChange: (v: string) => void; disabled?: boolean; array?: boolean; rows?: number }) {
  let err: string | null = null;
  if (value.trim()) {
    try {
      const p = JSON.parse(value);
      if (array && !Array.isArray(p)) err = "Must be a JSON array";
    } catch (e) {
      err = (e as Error).message.replace(/^JSON\.parse: /, "");
    }
  }
  return (
    <div className="space-y-1">
      <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={rows} spellCheck={false} disabled={disabled} className={cn("mono text-xs", err && "border-danger")} placeholder={array ? "[ ]" : "{ }"} />
      <div className="flex items-center justify-between text-[11px]">
        <span className={err ? "text-danger" : "text-faint"}>{err ?? (value.trim() ? "Valid JSON" : "Empty = NULL")}</span>
        {!err && value.trim() ? (
          <button type="button" className="text-accent hover:underline" onClick={() => onChange(JSON.stringify(JSON.parse(value), null, 2))}>Format</button>
        ) : null}
      </div>
    </div>
  );
}
