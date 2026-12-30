"use client";
import { KeyRound, Plug, Plus, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import { targetHref, useApp } from "@/components/app-provider";
import { ConnectionWizard } from "@/components/connections/wizard";
import { ProviderMark } from "@/components/no-connection";
import { Alert, Badge, Button, ConfirmDialog, EmptyState, Field, IconButton, Input, Modal, PageHeader, StatusDot, Switch } from "@/components/ui";
import { api, errMsg } from "@/lib/api";
import type { Conn } from "@/lib/types";
import { fmtMs, fmtTime, PROVIDER_LABEL, timeAgo } from "@/lib/utils";

export default function ConnectionsPage() {
  const app = useApp();
  const params = useSearchParams();
  const [wizard, setWizard] = React.useState(false);
  const [del, setDel] = React.useState<Conn | null>(null);
  const [rot, setRot] = React.useState<Conn | null>(null);
  const [rotForm, setRotForm] = React.useState({ username: "", password: "", uri: "" });
  const [rotErr, setRotErr] = React.useState<string | null>(null);
  const [rotBusy, setRotBusy] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const isAdmin = app.role === "admin";

  React.useEffect(() => {
    if (params.get("new") === "1" && isAdmin) setWizard(true);
  }, [params, isAdmin]);

  async function setWrites(c: Conn, on: boolean) {
    setBusyId(c.id);
    try {
      await api(`/api/connections/${c.id}`, { method: "PATCH", body: { readOnly: !on } });
      await app.refreshConnections();
      app.notify({ tone: on ? "info" : "ok", title: on ? `Write access enabled for ${c.name}` : `${c.name} is read-only again` });
    } catch (e) {
      app.notify({ tone: "error", title: "Could not change access mode", body: errMsg(e) });
    } finally {
      setBusyId(null);
    }
  }
  async function rotate() {
    if (!rot) return;
    setRotBusy(true);
    setRotErr(null);
    try {
      const body = rot.provider === "mongodb" && rotForm.uri ? { uri: rotForm.uri } : { username: rotForm.username || undefined, password: rotForm.password || undefined };
      await api(`/api/connections/${rot.id}`, { method: "PATCH", body: { rotate: body } });
      await app.refreshConnections();
      app.notify({ tone: "ok", title: "Credentials rotated", body: `${rot.name} reconnected with the new credentials.` });
      setRot(null);
    } catch (e) {
      setRotErr(errMsg(e));
    } finally {
      setRotBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Connections"
        description="Databases available in this workspace. Credentials are encrypted at rest and never leave the server."
        actions={
          <>
            <Button onClick={() => void app.checkHealth()}><RefreshCw /> Check all</Button>
            {isAdmin ? <Button variant="primary" onClick={() => setWizard(true)}><Plus /> New connection</Button> : null}
          </>
        }
      />
      <div className="p-5">
        {!isAdmin ? <Alert tone="info" className="mb-4">Only workspace admins can add, edit or delete connections.</Alert> : null}
        {app.connectionsLoaded && app.connections.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong">
            <EmptyState icon={Plug} title="No connections yet" body="Pick a provider, enter credentials, test, and save. The database appears in your sidebar immediately." action={isAdmin ? <Button variant="primary" onClick={() => setWizard(true)}><Plus /> Add a connection</Button> : undefined} />
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {app.connections.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5">
                <div className="flex min-w-[220px] flex-1 items-center gap-3">
                  <ProviderMark provider={c.provider} className="size-8 text-xs" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[13px] font-semibold"><StatusDot status={c.lastStatus} />{c.name}{app.active?.id === c.id ? <Badge tone="accent">active</Badge> : null}</div>
                    <div className="mono truncate text-xs text-faint">{c.username ? `${c.username}@` : ""}{c.host}:{c.port}{c.databaseName ? `/${c.databaseName}` : ""}</div>
                    {c.lastStatus === "error" ? <div className="text-xs text-danger">{c.lastError}</div> : <div className="text-xs text-muted">{PROVIDER_LABEL[c.provider]} · {c.serverVersion ?? "version unknown"}</div>}
                  </div>
                </div>
                <div className="text-xs text-muted">
                  <div>Latency <span className="mono text-fg">{c.lastStatus === "connected" ? fmtMs(c.lastLatencyMs) : "—"}</span></div>
                  <div title={fmtTime(c.lastCheckedAt)}>checked {timeAgo(c.lastCheckedAt)}</div>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <Switch checked={!c.readOnly} disabled={!isAdmin || busyId === c.id} onChange={(v) => void setWrites(c, v)} label="Allow writes" />
                  <span className={c.readOnly ? "text-muted" : "font-medium text-warn"}>{c.readOnly ? "Read-only" : "Writes enabled"}</span>
                </div>
                <div className="flex items-center gap-1">
                  <Link href={targetHref("/explorer", { c: c.id })} onClick={() => app.setActiveId(c.id)}><Button size="sm">Explore</Button></Link>
                  {isAdmin ? (
                    <>
                      <IconButton label="Rotate credentials" onClick={() => { setRot(c); setRotForm({ username: c.username, password: "", uri: "" }); setRotErr(null); }}><KeyRound /></IconButton>
                      <IconButton label="Delete connection" onClick={() => setDel(c)} className="hover:text-danger"><Trash2 /></IconButton>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-5 flex items-start gap-2 text-xs text-muted">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
          <p>
            Network policy: {app.security.allowPrivateHosts ? "private and loopback hosts are allowed on this deployment" : "private and loopback hosts are blocked"}
            {app.security.hostAllowlist.length ? `; only ${app.security.hostAllowlist.join(", ")} may be connected to` : ""}. Link-local and cloud-metadata addresses are always blocked.
          </p>
        </div>
      </div>

      <ConnectionWizard open={wizard} onClose={() => setWizard(false)} />
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger title="Delete connection" confirmLabel="Delete connection" typeToConfirm={del?.name}
        onConfirm={async () => {
          if (!del) return;
          try {
            await api(`/api/connections/${del.id}`, { method: "DELETE" });
            await app.refreshConnections();
            app.notify({ tone: "ok", title: `Deleted ${del.name}` });
          } catch (e) {
            app.notify({ tone: "error", title: "Delete failed", body: errMsg(e) });
          }
          setDel(null);
        }}>
        <p>This removes the stored credentials plus the saved queries, charts and history that belong to this connection. <b>Your database itself is not touched.</b></p>
      </ConfirmDialog>
      <Modal open={!!rot} onClose={() => setRot(null)} title="Rotate credentials" description={rot?.name}
        footer={<><Button variant="ghost" onClick={() => setRot(null)}>Cancel</Button><Button variant="primary" loading={rotBusy} onClick={() => void rotate()}>Test &amp; replace</Button></>}>
        <div className="space-y-3">
          <p className="text-xs text-muted">The new credentials are verified against the database before the old ones are replaced. Existing sessions to this connection are closed.</p>
          {rotErr ? <Alert tone="danger">{rotErr}</Alert> : null}
          {rot?.provider === "mongodb" ? (
            <>
              <Field label="New connection URI" hint="Or leave empty and just provide a new password below."><Input type="password" value={rotForm.uri} onChange={(e) => setRotForm({ ...rotForm, uri: e.target.value })} className="mono" autoComplete="off" /></Field>
            </>
          ) : null}
          <Field label="Username"><Input value={rotForm.username} onChange={(e) => setRotForm({ ...rotForm, username: e.target.value })} autoComplete="off" /></Field>
          <Field label="New password"><Input type="password" value={rotForm.password} onChange={(e) => setRotForm({ ...rotForm, password: e.target.value })} autoComplete="new-password" /></Field>
        </div>
      </Modal>
    </>
  );
}
