"use client";
import { Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { useApp } from "@/components/app-provider";
import { Alert, Button, Field, Input, Modal, Select, Spinner, Switch } from "@/components/ui";
import { api, errMsg } from "@/lib/api";
import type { Conn, Structure } from "@/lib/types";

export type DdlOp = Record<string, unknown> & { op: string };
interface ColSpec { name: string; type: string; length?: string; nullable: boolean; primary: boolean; unique: boolean; autoIncrement: boolean; def: string }

export const blankCol = (type: string): ColSpec => ({ name: "", type, nullable: true, primary: false, unique: false, autoIncrement: false, def: "" });

export function colToApi(c: ColSpec) {
  const dk = c.def.trim();
  return {
    name: c.name, type: { type: c.type, length: c.length ? Number(c.length) : undefined },
    nullable: c.nullable && !c.primary, primary: c.primary, unique: c.unique, autoIncrement: c.autoIncrement,
    default: !dk ? { kind: "none" } : dk.toLowerCase() === "null" ? { kind: "null" } : /^(now\(\)|current_timestamp)$/i.test(dk) ? { kind: "now" } : /^(true|false)$/i.test(dk) ? { kind: "boolean", value: dk.toLowerCase() } : !Number.isNaN(Number(dk)) ? { kind: "number", value: Number(dk) } : { kind: "string", value: dk },
  };
}

function ColRow({ c, onChange, types, onRemove }: { c: ColSpec; onChange: (c: ColSpec) => void; types: string[]; onRemove?: () => void }) {
  const set = (p: Partial<ColSpec>) => onChange({ ...c, ...p });
  return (
    <div className="grid grid-cols-[1.3fr_1fr_64px_1fr_auto] items-center gap-1.5">
      <Input value={c.name} onChange={(e) => set({ name: e.target.value })} placeholder="column_name" className="mono text-xs" aria-label="Column name" />
      <Select value={c.type} onChange={(e) => set({ type: e.target.value })} className="text-xs" aria-label="Type">{types.map((t) => <option key={t}>{t}</option>)}</Select>
      <Input value={c.length ?? ""} onChange={(e) => set({ length: e.target.value.replace(/\D/g, "") })} placeholder={/char/.test(c.type) ? "len" : "—"} disabled={!/char/.test(c.type)} className="text-xs" aria-label="Length" />
      <Input value={c.def} onChange={(e) => set({ def: e.target.value })} placeholder="default" className="mono text-xs" aria-label="Default" />
      {onRemove ? <button aria-label="Remove column" onClick={onRemove} className="p-1 text-muted hover:text-danger"><Trash2 className="size-3.5" /></button> : <span />}
      <div className="col-span-5 -mt-0.5 mb-1 flex flex-wrap gap-x-4 gap-y-1 pl-1 text-[11px] text-muted">
        {[["primary", "Primary key"], ["nullable", "Nullable"], ["unique", "Unique"], ["autoIncrement", "Auto-increment"]].map(([k, l]) => (
          <label key={k} className="flex items-center gap-1.5"><Switch checked={c[k as "primary"] as boolean} onChange={(v) => set({ [k]: v } as Partial<ColSpec>)} label={l} />{l}</label>
        ))}
      </div>
    </div>
  );
}

export function useTypes(connId: string) {
  const [types, setTypes] = React.useState<string[]>([]);
  React.useEffect(() => { api<{ types: string[] }>(`/api/connections/${connId}/ddl`).then((r) => setTypes(r.types)).catch(() => {}); }, [connId]);
  return types;
}

/** Shows the generated SQL first, then applies it only after explicit confirmation. */
export function DdlRunner({ conn, op, database, onClose, onDone, title }: { conn: Conn; op: DdlOp | null; database?: string; onClose: () => void; onDone: () => void; title: string }) {
  const app = useApp();
  const [prev, setPrev] = React.useState<{ statements: string[]; destructive: boolean; transactional: boolean; note: string } | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [ack, setAck] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    setPrev(null); setErr(null); setAck(false);
    if (!op) return;
    api<typeof prev>(`/api/connections/${conn.id}/ddl`, { body: { op, preview: true, database } }).then(setPrev).catch((e) => setErr(errMsg(e)));
  }, [op, conn.id, database]);
  const can = app.role === "admin" && !conn.readOnly;
  async function apply() {
    setBusy(true);
    try {
      await api(`/api/connections/${conn.id}/ddl`, { body: { op, preview: false, confirm: true, database } });
      app.notify({ tone: "ok", title: "Schema change applied", body: title });
      onDone();
      onClose();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!op} onClose={onClose} title={title} description="Review the exact change before it is applied." width="max-w-xl"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={prev?.destructive ? "danger" : "primary"} disabled={!prev || !can || !ack} loading={busy} onClick={() => void apply()}>Apply change</Button></>}>
      <div className="space-y-3 text-[13px]">
        {err ? <Alert tone="danger">{err}</Alert> : null}
        {!prev && !err ? <div className="flex items-center gap-2 text-muted"><Spinner /> Generating statements…</div> : null}
        {prev ? (
          <>
            <pre className="mono max-h-56 overflow-auto rounded-md border border-border bg-surface-2 p-3 text-xs">{prev.statements.join(";\n\n") + (conn.provider === "mongodb" ? "" : ";")}</pre>
            <p className={prev.transactional ? "text-xs text-muted" : "text-xs font-medium text-danger"}>{prev.note}</p>
            {prev.destructive ? <Alert tone="danger">This change can destroy data or structure.</Alert> : null}
            {!can ? <Alert tone="warn">{app.role !== "admin" ? "Only workspace admins can apply schema changes." : "Enable write access on this connection (Connections page) to apply schema changes."}</Alert> : null}
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="accent-[var(--accent)]" /> I have reviewed this change and want to apply it to <b>{conn.name}</b></label>
          </>
        ) : null}
      </div>
    </Modal>
  );
}

export function NewTableDialog({ open, onClose, conn, types, schemas, onOp }: { open: boolean; onClose: () => void; conn: Conn; types: string[]; schemas: string[]; onOp: (o: DdlOp) => void }) {
  const idType = types.includes("integer") ? "integer" : "int";
  const [name, setName] = React.useState("");
  const [schema, setSchema] = React.useState("public");
  const [cols, setCols] = React.useState<ColSpec[]>([]);
  React.useEffect(() => { if (open) { setName(""); setCols([{ ...blankCol(idType), name: "id", nullable: false, primary: true, autoIncrement: true }, { ...blankCol(types.includes("text") ? "text" : "varchar"), name: "name", nullable: false }]); } }, [open, idType, types]);
  return (
    <Modal open={open} onClose={onClose} width="max-w-2xl" title="Create table" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name || cols.some((c) => !c.name)} onClick={() => { onOp({ op: "createTable", table: name, schema: conn.provider === "postgres" ? schema : undefined, columns: cols.map(colToApi) }); onClose(); }}>Review SQL</Button></>}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Table name"><Input value={name} onChange={(e) => setName(e.target.value)} className="mono" autoFocus /></Field>
          {conn.provider === "postgres" ? <Field label="Schema"><Select value={schema} onChange={(e) => setSchema(e.target.value)}>{(schemas.length ? schemas : ["public"]).map((s) => <option key={s}>{s}</option>)}</Select></Field> : null}
        </div>
        <div className="grid grid-cols-[1.3fr_1fr_64px_1fr_auto] gap-1.5 text-[11px] font-medium text-faint"><span>Column</span><span>Type</span><span>Length</span><span>Default</span><span /></div>
        {cols.map((c, i) => <ColRow key={i} c={c} types={types} onChange={(n) => setCols((x) => x.map((y, j) => (j === i ? n : y)))} onRemove={cols.length > 1 ? () => setCols((x) => x.filter((_, j) => j !== i)) : undefined} />)}
        <Button size="sm" onClick={() => setCols([...cols, blankCol(types.includes("text") ? "text" : "varchar")])}><Plus /> Add column</Button>
      </div>
    </Modal>
  );
}

export function ColumnDialog({ open, onClose, types, table, schema, existing, onOp }: { open: boolean; onClose: () => void; types: string[]; table: string; schema?: string; existing?: Structure["columns"][number] | null; onOp: (o: DdlOp) => void }) {
  const [c, setC] = React.useState<ColSpec>(blankCol("text"));
  React.useEffect(() => {
    if (!open) return;
    if (existing) {
      const base = existing.dataType.toLowerCase().replace(/\(.*\)/, "").replace("character varying", "varchar").replace("character", "char").trim();
      const len = /\((\d+)\)/.exec(existing.dataType)?.[1];
      setC({ ...blankCol(types.includes(base) ? base : types[0]), name: existing.name, length: len, nullable: existing.nullable, def: existing.default && !/nextval|GENERATED/i.test(existing.default) ? existing.default.replace(/^'(.*)'::.*$/, "$1") : "" });
    } else setC(blankCol(types.includes("text") ? "text" : types[0] ?? "text"));
  }, [open, existing, types]);
  return (
    <Modal open={open} onClose={onClose} title={existing ? `Modify column ${existing.name}` : `Add column to ${table}`} width="max-w-xl" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!c.name} onClick={() => {
      const api_ = colToApi(c);
      onOp(existing ? { op: "alterColumn", table, schema, column: existing.name, type: api_.type, nullable: api_.nullable, default: api_.default } : { op: "addColumn", table, schema, column: api_ });
      onClose();
    }}>Review SQL</Button></>}>
      {existing ? <Alert tone="warn" className="mb-3">Changing a column type may fail or rewrite data. Review the SQL on the next step.</Alert> : null}
      <ColRow c={c} types={types} onChange={setC} />
    </Modal>
  );
}

export function IndexDialog({ open, onClose, table, schema, columns, onOp }: { open: boolean; onClose: () => void; table: string; schema?: string; columns: string[]; onOp: (o: DdlOp) => void }) {
  const [name, setName] = React.useState("");
  const [sel, setSel] = React.useState<string[]>([]);
  const [unique, setUnique] = React.useState(false);
  React.useEffect(() => { if (open) { setName(`${table}_idx`); setSel([]); setUnique(false); } }, [open, table]);
  return (
    <Modal open={open} onClose={onClose} title={`Create index on ${table}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name || !sel.length} onClick={() => { onOp({ op: "createIndex", table, schema, name, columns: sel, unique }); onClose(); }}>Review SQL</Button></>}>
      <div className="space-y-3">
        <Field label="Index name"><Input value={name} onChange={(e) => setName(e.target.value)} className="mono" /></Field>
        <Field label="Columns (in order)"><div className="flex flex-wrap gap-1.5">{columns.map((c) => <button key={c} onClick={() => setSel((s) => (s.includes(c) ? s.filter((x) => x !== c) : [...s, c]))} className={`mono rounded border px-2 py-1 text-xs ${sel.includes(c) ? "border-accent bg-accent-soft text-accent" : "border-border hover:bg-surface-2"}`}>{c}{sel.includes(c) ? ` ·${sel.indexOf(c) + 1}` : ""}</button>)}</div></Field>
        <label className="flex items-center gap-2 text-[13px]"><Switch checked={unique} onChange={setUnique} label="Unique" /> Unique index</label>
      </div>
    </Modal>
  );
}

export function FkDialog({ open, onClose, table, schema, columns, tables, onOp }: { open: boolean; onClose: () => void; table: string; schema?: string; columns: string[]; tables: { name: string; schema?: string; columns: string[] }[]; onOp: (o: DdlOp) => void }) {
  const [name, setName] = React.useState("");
  const [col, setCol] = React.useState("");
  const [ref, setRef] = React.useState("");
  const [refCol, setRefCol] = React.useState("");
  const [onDelete, setOnDelete] = React.useState("NO ACTION");
  React.useEffect(() => { if (open) { setCol(columns[0] ?? ""); setRef(`${tables[0]?.schema ?? ""}\u0000${tables[0]?.name ?? ""}`); setName(`${table}_fk`); setOnDelete("NO ACTION"); } }, [open, columns, tables, table]);
  const [rs, rt] = ref.split("\u0000");
  const target = tables.find((t) => t.name === rt && (t.schema ?? "") === rs);
  React.useEffect(() => setRefCol(target?.columns[0] ?? ""), [target]);
  return (
    <Modal open={open} onClose={onClose} title={`Add foreign key to ${table}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name || !col || !rt || !refCol} onClick={() => { onOp({ op: "addForeignKey", table, schema, name, columns: [col], refSchema: rs || undefined, refTable: rt, refColumns: [refCol], onDelete }); onClose(); }}>Review SQL</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Constraint name" className="col-span-2"><Input value={name} onChange={(e) => setName(e.target.value)} className="mono" /></Field>
        <Field label="Column"><Select value={col} onChange={(e) => setCol(e.target.value)}>{columns.map((c) => <option key={c}>{c}</option>)}</Select></Field>
        <Field label="References table"><Select value={ref} onChange={(e) => setRef(e.target.value)}>{tables.map((t) => <option key={`${t.schema}.${t.name}`} value={`${t.schema ?? ""}\u0000${t.name}`}>{t.name}</option>)}</Select></Field>
        <Field label="Referenced column"><Select value={refCol} onChange={(e) => setRefCol(e.target.value)}>{target?.columns.map((c) => <option key={c}>{c}</option>)}</Select></Field>
        <Field label="On delete"><Select value={onDelete} onChange={(e) => setOnDelete(e.target.value)}>{["NO ACTION", "CASCADE", "SET NULL", "RESTRICT"].map((c) => <option key={c}>{c}</option>)}</Select></Field>
      </div>
    </Modal>
  );
}
