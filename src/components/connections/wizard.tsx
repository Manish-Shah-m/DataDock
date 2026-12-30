"use client";
import { CheckCircle2, Eye, EyeOff, Lock, ShieldCheck, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { useApp, targetHref } from "@/components/app-provider";
import { ProviderMark } from "@/components/no-connection";
import { Alert, Badge, Button, Field, Input, Modal, Segmented, Select } from "@/components/ui";
import { api, errMsg, ApiClientError } from "@/lib/api";
import type { Conn, TestResult } from "@/lib/types";
import { cn, fmtMs } from "@/lib/utils";

type Provider = "postgres" | "mysql" | "mariadb" | "mongodb";
const PROVIDERS: { id: Provider; name: string; blurb: string; port: number; uriExample: string }[] = [
  { id: "postgres", name: "PostgreSQL", blurb: "Schemas, tables, views, constraints", port: 5432, uriExample: "postgresql://user:password@host:5432/dbname" },
  { id: "mysql", name: "MySQL", blurb: "Tables, views, foreign keys", port: 3306, uriExample: "mysql://user:password@host:3306/dbname" },
  { id: "mariadb", name: "MariaDB", blurb: "MySQL-compatible, open source", port: 3306, uriExample: "mariadb://user:password@host:3306/dbname" },
  { id: "mongodb", name: "MongoDB", blurb: "Local, replica sets and Atlas", port: 27017, uriExample: "mongodb+srv://user:password@cluster0.example.mongodb.net/dbname" },
];

export function ConnectionWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const app = useApp();
  const router = useRouter();
  const [provider, setProvider] = React.useState<Provider | null>(null);
  const [mode, setMode] = React.useState<"fields" | "uri">("fields");
  const [show, setShow] = React.useState(false);
  const [f, setF] = React.useState({ name: "", host: "", port: "", database: "", username: "", password: "", ssl: "disable", uri: "", authSource: "" });
  const [test, setTest] = React.useState<{ ok: boolean; result?: TestResult; error?: string; hint?: string } | null>(null);
  const [testing, setTesting] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState<Conn | null>(null);

  React.useEffect(() => {
    if (open) {
      setProvider(null); setMode("fields"); setShow(false); setTest(null); setSaved(null);
      setF({ name: "", host: "", port: "", database: "", username: "", password: "", ssl: "disable", uri: "", authSource: "" });
    }
  }, [open]);

  const meta = PROVIDERS.find((p) => p.id === provider);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setF((p) => ({ ...p, [k]: e.target.value }));
    setTest(null);
  };
  const payload = () => ({
    provider, mode, name: f.name || undefined, ssl: f.ssl,
    ...(mode === "uri" ? { uri: f.uri } : { host: f.host, port: f.port ? Number(f.port) : undefined, database: f.database, username: f.username, password: f.password, authSource: f.authSource || undefined }),
  });

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      const r = await api<{ result: TestResult }>("/api/connections/test", { body: payload() });
      setTest({ ok: true, result: r.result });
    } catch (e) {
      setTest({ ok: false, error: errMsg(e), hint: e instanceof ApiClientError ? e.hint : undefined });
    } finally {
      setTesting(false);
    }
  }
  async function save() {
    setSaving(true);
    try {
      const r = await api<{ connection: Conn }>("/api/connections", { body: payload() });
      await app.refreshConnections();
      app.setActiveId(r.connection.id);
      app.notify({ tone: "ok", title: `Connected to ${r.connection.name}`, body: "Credentials were encrypted and stored server-side." });
      setSaved(r.connection);
    } catch (e) {
      setTest({ ok: false, error: errMsg(e), hint: e instanceof ApiClientError ? e.hint : undefined });
    } finally {
      setSaving(false);
    }
  }

  const ready = mode === "uri" ? f.uri.length > 8 : !!f.host && (provider === "mongodb" || !!f.username);

  return (
    <Modal open={open} onClose={onClose} width="max-w-2xl" title={saved ? "Connection saved" : provider ? `New ${meta?.name} connection` : "Add a connection"} description={saved ? undefined : provider ? "Test first — a connection can only be saved after the server has reached the database." : "Choose a database provider."}
      footer={
        saved ? (
          <>
            <Button variant="ghost" onClick={onClose}>Close</Button>
            <Button variant="primary" onClick={() => { onClose(); router.push(targetHref("/explorer", { c: saved.id })); }}>Explore database</Button>
          </>
        ) : provider ? (
          <>
            <Button variant="ghost" onClick={() => setProvider(null)}>Back</Button>
            <Button onClick={runTest} loading={testing} disabled={!ready}>Test connection</Button>
            <Button variant="primary" onClick={save} loading={saving} disabled={!ready || !test?.ok}>Save connection</Button>
          </>
        ) : undefined
      }
    >
      {saved ? (
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 size-5 text-ok" />
          <div className="text-[13px]">
            <p className="font-medium">{saved.name} is now in your sidebar.</p>
            <p className="mt-1 text-muted">It starts in <b>read-only</b> mode. An admin can enable writes from the Connections page when you need to edit data.</p>
          </div>
        </div>
      ) : !provider ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {PROVIDERS.map((p) => (
            <button key={p.id} onClick={() => { setProvider(p.id); setF((x) => ({ ...x, port: String(p.port) })); setMode(p.id === "mongodb" ? "uri" : "fields"); }} className="flex items-start gap-3 rounded-lg border border-border bg-surface p-3.5 text-left transition-colors hover:border-accent hover:bg-surface-2">
              <ProviderMark provider={p.id} className="size-8 text-xs" />
              <div>
                <div className="text-[13px] font-semibold">{p.name}</div>
                <div className="text-xs text-muted">{p.blurb}</div>
                <div className="mono mt-1 text-[10.5px] text-faint">default port {p.port}</div>
              </div>
            </button>
          ))}
          <div className="col-span-full mt-1 flex items-center gap-2 text-xs text-muted"><Lock className="size-3.5" /> Connections run on the DataDock server. Your password is encrypted with AES-256-GCM and never sent back to the browser.</div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <Segmented value={mode} onChange={(m) => { setMode(m); setTest(null); }} options={[{ value: "fields", label: "Connection details" }, { value: "uri", label: "Connection URI" }]} />
            <Badge tone="neutral"><ShieldCheck className="size-3" /> server-side only</Badge>
          </div>
          <Field label="Connection name" hint="Optional. Defaults to the database name."><Input value={f.name} onChange={set("name")} placeholder={provider === "mongodb" ? "Production MongoDB" : "Analytics warehouse"} /></Field>
          {mode === "uri" ? (
            <Field label="Connection URI" hint={`Example: ${meta?.uriExample}`}>
              <div className="relative">
                <Input type={show ? "text" : "password"} value={f.uri} onChange={set("uri")} placeholder={meta?.uriExample} autoComplete="off" spellCheck={false} className="mono pr-8" />
                <button type="button" aria-label={show ? "Hide URI" : "Show URI"} onClick={() => setShow(!show)} className="absolute right-2 top-2 text-muted hover:text-fg">{show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</button>
              </div>
            </Field>
          ) : (
            <div className="grid gap-3 sm:grid-cols-[1fr_110px]">
              <Field label="Host"><Input value={f.host} onChange={set("host")} placeholder="db.example.com" spellCheck={false} /></Field>
              <Field label="Port"><Input value={f.port} onChange={set("port")} inputMode="numeric" /></Field>
              <Field label="Database" hint={provider === "mongodb" ? undefined : "Leave empty to list all databases (MySQL/MariaDB)."}><Input value={f.database} onChange={set("database")} placeholder={provider === "postgres" ? "postgres" : ""} /></Field>
              <span />
              <Field label="Username"><Input value={f.username} onChange={set("username")} autoComplete="off" /></Field>
              <span />
              <Field label="Password" className="sm:col-span-2">
                <div className="relative">
                  <Input type={show ? "text" : "password"} value={f.password} onChange={set("password")} autoComplete="new-password" className="pr-8" />
                  <button type="button" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)} className="absolute right-2 top-2 text-muted hover:text-fg">{show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</button>
                </div>
              </Field>
              {provider === "mongodb" ? <Field label="Auth source" hint="Usually “admin”."><Input value={f.authSource} onChange={set("authSource")} placeholder="admin" /></Field> : null}
            </div>
          )}
          {provider !== "mongodb" || mode === "fields" ? (
            <Field label="SSL / TLS" hint="“Verify” checks the server certificate and hostname (recommended for the internet).">
              <Select value={f.ssl} onChange={set("ssl")}>
                <option value="disable">Disabled</option>
                <option value="require">Require (encrypt, skip certificate verification)</option>
                <option value="verify">Verify certificate</option>
              </Select>
            </Field>
          ) : null}

          {test ? (
            test.ok && test.result ? (
              <div className="rounded-md border border-ok/40 bg-ok-soft p-3 text-[13px]">
                <div className="flex items-center gap-2 font-medium text-ok"><CheckCircle2 className="size-4" /> Connection successful</div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                  <dt className="text-muted">Server</dt><dd className="mono truncate">{test.result.serverVersion}</dd>
                  <dt className="text-muted">Database</dt><dd className="mono">{test.result.database || "—"}</dd>
                  <dt className="text-muted">Latency</dt><dd className="mono">{fmtMs(test.result.latencyMs)}</dd>
                  <dt className="text-muted">Permissions</dt>
                  <dd>read ✓ · write {test.result.permissions.canWrite === null ? "unknown" : test.result.permissions.canWrite ? "granted" : "not granted"}</dd>
                </dl>
                <p className={cn("mt-2 text-xs text-muted")}>New connections start in read-only mode in DataDock regardless of database privileges.</p>
              </div>
            ) : (
              <Alert tone="danger" title={<span className="flex items-center gap-1"><XCircle className="size-4" />Could not connect</span> as unknown as string}>
                {test.error}
                {test.hint ? <div className="mt-1 text-muted">{test.hint}</div> : null}
              </Alert>
            )
          ) : null}
          {!app.security.allowPrivateHosts ? <p className="text-xs text-faint">Network policy: private and loopback addresses are blocked on this deployment.</p> : null}
        </div>
      )}
    </Modal>
  );
}
