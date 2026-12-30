"use client";
import * as React from "react";
import { Alert, Badge, Button, Field, Modal, Textarea } from "@/components/ui";
import { cellText, parseInput, unwrap } from "@/lib/cells";
import type { ColumnInfo, ForeignKey } from "@/lib/types";
import { FieldEditor, JsonField, type Draft } from "./field-editor";
import { RelationshipField } from "./relationship-field";

function toDraft(col: ColumnInfo, v: unknown): Draft {
  const u = unwrap(v);
  if (u === null || u === undefined) return col.kind === "boolean" ? null : "";
  if (col.kind === "boolean") return Boolean(u);
  if (typeof u === "object") return JSON.stringify(u, null, 2);
  return String(u);
}

export interface RecordFormProps {
  open: boolean;
  onClose: () => void;
  mode: "insert" | "edit";
  columns: ColumnInfo[];
  foreignKeys?: ForeignKey[];
  initial?: Record<string, unknown> | null;
  isMongo: boolean;
  isMySql: boolean;
  connectionId: string;
  database?: string;
  onSubmit: (values: Record<string, unknown>, unset: string[]) => Promise<void>;
  title?: string;
}

export function RecordForm({ open, onClose, mode, columns, foreignKeys = [], initial, isMongo, isMySql, connectionId, database, onSubmit, title }: RecordFormProps) {
  const [draft, setDraft] = React.useState<Record<string, Draft>>(() => {
    const d: Record<string, Draft> = {};
    for (const c of columns) d[c.name] = mode === "edit" ? toDraft(c, initial?.[c.name]) : c.kind === "boolean" ? (c.default ? null : c.nullable ? null : false) : "";
    return d;
  });
  const [jsonDoc, setJsonDoc] = React.useState(() => {
    if (!isMongo) return "{}";
    const doc = { ...(initial ?? {}) };
    if (mode === "edit") delete doc._id;
    return JSON.stringify(doc, null, 2);
  });
  const [touched, setTouched] = React.useState<Set<string>>(new Set());
  const [errors, setErrors] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [serverErr, setServerErr] = React.useState<string | null>(null);
  const visibleColumns = columns.filter((c) => mode !== "insert" || !c.isGenerated);
  const foreignKeyGroups = foreignKeys.filter((fk) =>
    fk.columns.length > 0 && fk.columns.every((name) => visibleColumns.some((column) => column.name === name)),
  );
  const foreignKeyByFirstColumn = new Map(foreignKeyGroups.map((fk) => [fk.columns[0], fk]));
  const groupedForeignKeyColumns = new Set(foreignKeyGroups.flatMap((fk) => fk.columns));

  async function submit() {
    setServerErr(null);
    try {
      if (isMongo) {
        let doc: Record<string, unknown>;
        try {
          doc = JSON.parse(jsonDoc || "{}");
          if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error();
        } catch {
          setErrors(["The document must be a valid JSON object."]);
          return;
        }
        const unset = mode === "edit" ? Object.keys(initial ?? {}).filter((k) => k !== "_id" && !(k in doc)) : [];
        setBusy(true);
        await onSubmit(doc, unset);
      } else {
        const errs: string[] = [];
        const out: Record<string, unknown> = {};
        for (const c of columns) {
          if (mode === "insert" && c.isGenerated) continue;
          const raw = draft[c.name];
          if (mode === "insert") {
            const blank = raw === "" || raw === undefined || (c.kind === "boolean" && raw === null && !!c.default);
            if (blank) {
              if (c.required && !c.isGenerated) errs.push(`${c.name} is required`);
              continue;
            }
          } else if (!touched.has(c.name)) continue;
          if (c.kind === "binary") continue;
          const r = parseInput(c, raw === undefined ? "" : raw, { isMongo: false });
          if (!r.ok) errs.push(r.error!);
          else out[c.name] = r.value;
        }
        setErrors(errs);
        if (errs.length) return;
        if (mode === "edit" && Object.keys(out).length === 0) {
          setErrors(["No fields were changed."]);
          return;
        }
        setBusy(true);
        await onSubmit(out, []);
      }
      onClose();
    } catch (e) {
      setServerErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} width="max-w-2xl" title={title ?? (mode === "insert" ? "Add record" : "Edit record")} description={isMongo ? "Edit the document as JSON. Extended JSON such as {\"$date\": \"…\"} is supported." : "Fields are generated from the live table structure."}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>{mode === "insert" ? "Insert record" : "Save changes"}</Button></>}>
      <div className="space-y-3.5">
        {serverErr ? <Alert tone="danger">{serverErr}</Alert> : null}
        {errors.length ? <Alert tone="danger" title="Please fix the following">{errors.map((e) => <div key={e}>• {e}</div>)}</Alert> : null}
        {isMongo ? (
          <>
            {mode === "edit" ? <Field label="_id (read-only)"><Textarea readOnly rows={1} value={cellText(initial?._id)} className="mono text-xs" /></Field> : null}
            <Field label="Document"><JsonField value={jsonDoc} onChange={setJsonDoc} rows={14} /></Field>
            {mode === "edit" ? <p className="text-xs text-muted">Fields you remove from the JSON will be unset in the database.</p> : null}
          </>
        ) : (
          <div className="grid gap-3.5 sm:grid-cols-2">
            {visibleColumns.map((c) => {
              const foreignKey = foreignKeyByFirstColumn.get(c.name);
              if (foreignKey) {
                const localColumns = foreignKey.columns.map((name) => columns.find((column) => column.name === name)!);
                const wide = localColumns.length > 1 || localColumns.some((column) => column.kind === "json" || column.kind === "array");
                const readOnly = mode === "edit" && localColumns.some((column) => column.isPrimary);
                return (
                  <div key={`fk:${foreignKey.name}`} className={wide ? "sm:col-span-2" : ""}>
                    <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted">
                      <span className="mono text-fg">{foreignKey.columns.join(" + ")}</span>
                      {localColumns.some((column) => column.required && !column.isGenerated) ? <span className="text-danger" title="Required">*</span> : null}
                      <span className="mono ml-auto text-[10.5px] font-normal text-faint">
                        → {foreignKey.refSchema ? `${foreignKey.refSchema}.` : ""}{foreignKey.refTable}
                      </span>
                    </label>
                    <RelationshipField
                      connectionId={connectionId}
                      database={database}
                      isMySql={isMySql}
                      foreignKey={foreignKey}
                      localColumns={localColumns}
                      values={draft}
                      disabled={readOnly || busy}
                      onChange={(changes) => {
                        setDraft((d) => ({ ...d, ...changes }));
                        setTouched((t) => new Set([...t, ...Object.keys(changes)]));
                      }}
                    />
                    <p className="mt-0.5 text-[11px] text-faint">{readOnly ? "Cannot be changed" : `Select a record from ${foreignKey.refTable}.`}</p>
                  </div>
                );
              }
              if (groupedForeignKeyColumns.has(c.name)) return null;
              const wide = c.kind === "json" || c.kind === "array" || (c.kind === "text" && (!c.maxLength || c.maxLength > 255) && /text/i.test(c.dataType));
              const readOnly = mode === "edit" && (c.isPrimary || (c.isGenerated && /GENERATED ALWAYS/.test(c.default ?? "")));
              return (
                <div key={c.name} className={wide ? "sm:col-span-2" : ""}>
                  <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted">
                    <span className="mono text-fg">{c.name}</span>
                    {c.required && !c.isGenerated ? <span className="text-danger" title="Required">*</span> : null}
                    {c.isPrimary ? <Badge tone="accent">PK</Badge> : null}
                    <span className="mono ml-auto text-[10.5px] font-normal text-faint">{c.dataType}</span>
                  </label>
                  <FieldEditor
                    col={c}
                    value={draft[c.name] ?? ""}
                    disabled={readOnly || busy}
                    onChange={(v) => {
                      setDraft((d) => ({ ...d, [c.name]: v }));
                      setTouched((t) => new Set(t).add(c.name));
                    }}
                  />
                  <p className="mt-0.5 text-[11px] text-faint">
                    {readOnly ? "Cannot be changed" : mode === "insert" && c.default ? `Default: ${c.default}` : mode === "insert" && c.isGenerated ? "Generated automatically" : c.comment ?? ""}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
