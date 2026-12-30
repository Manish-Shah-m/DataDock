"use client";
import { Check, Lock, ShieldCheck, Trash2 } from "lucide-react";
import { useTheme } from "next-themes";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import { useApp } from "@/components/app-provider";
import { Alert, Badge, Button, Field, Input, PageHeader, Panel, Segmented, Select, Tabs } from "@/components/ui";
import { api, errMsg } from "@/lib/api";
import type { Role } from "@/lib/types";
import { fmtNum } from "@/lib/utils";

interface Member { userId: string; name: string; email: string; role: Role }

export default function SettingsPage() {
  const app = useApp();
  const params = useSearchParams();
  const { theme, setTheme } = useTheme();
  const [tab, setTab] = React.useState<"profile" | "preferences" | "security" | "workspace">((params.get("tab") as "workspace") || "profile");
  const [name, setName] = React.useState(app.user.name);
  const [pw, setPw] = React.useState({ current: "", next: "" });
  const [pwErr, setPwErr] = React.useState<string | null>(null);
  const [members, setMembers] = React.useState<Member[]>([]);
  const [inv, setInv] = React.useState({ email: "", role: "viewer" as Role });
  const [newWs, setNewWs] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const isAdmin = app.role === "admin";
  const prefs = app.user.preferences as { pageSize?: number };

  const loadMembers = React.useCallback(async () => { if (app.workspaceId) setMembers((await api<{ members: Member[] }>(`/api/workspaces/${app.workspaceId}/members`)).members); }, [app.workspaceId]);
  React.useEffect(() => { if (tab === "workspace") void loadMembers(); }, [tab, loadMembers]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setErr(null);
    try { await fn(); app.notify({ tone: "ok", title: ok }); } catch (e) { setErr(errMsg(e)); }
  };
  const ws = app.workspaces.find((w) => w.id === app.workspaceId);

  return (
    <>
      <PageHeader title="Settings" description="Your profile, preferences and workspace." />
      <div className="border-b border-border px-5 pt-2"><Tabs value={tab} onChange={setTab} tabs={[{ value: "profile", label: "Profile" }, { value: "preferences", label: "Preferences" }, { value: "security", label: "Security" }, { value: "workspace", label: "Workspace & members" }]} /></div>
      <div className="max-w-3xl space-y-5 p-5">
        {err ? <Alert tone="danger">{err}</Alert> : null}
        {tab === "profile" ? (
          <Panel title="Profile" bodyClass="space-y-3 p-4">
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Email" hint="Email changes are not supported yet."><Input value={app.user.email} disabled /></Field>
            <Button variant="primary" disabled={!name.trim() || name === app.user.name} onClick={() => void run(async () => { await api("/api/me", { method: "PATCH", body: { name } }); await app.reloadUser(); }, "Profile updated")}>Save profile</Button>
          </Panel>
        ) : null}
        {tab === "preferences" ? (
          <Panel title="Preferences" bodyClass="space-y-4 p-4">
            <Field label="Theme"><Segmented value={(theme ?? "system") as "light"} onChange={(v) => setTheme(v)} options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "system" as "light", label: "System" }]} /></Field>
            <Field label="Default rows per page in the Data Editor"><Select className="w-32" value={prefs.pageSize ?? 50} onChange={(e) => void run(async () => { await api("/api/me", { method: "PATCH", body: { preferences: { pageSize: Number(e.target.value) } } }); await app.reloadUser(); }, "Preference saved")}>{[25, 50, 100, 250].map((n) => <option key={n}>{n}</option>)}</Select></Field>
            <p className="text-xs text-muted">Keyboard: <span className="mono">Ctrl/⌘ K</span> search · <span className="mono">Ctrl/⌘ B</span> toggle sidebar · <span className="mono">Ctrl/⌘ Enter</span> run query · arrows/Enter/F2 in the grid.</p>
          </Panel>
        ) : null}
        {tab === "security" ? (
          <>
            <Panel title="Change password" bodyClass="space-y-3 p-4">
              {pwErr ? <Alert tone="danger">{pwErr}</Alert> : null}
              <Field label="Current password"><Input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" /></Field>
              <Field label="New password" hint="At least 10 characters with letters and a number. Other sessions are signed out."><Input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></Field>
              <Button variant="primary" disabled={!pw.current || !pw.next} onClick={async () => { setPwErr(null); try { await api("/api/me/password", { body: { current: pw.current, next: pw.next } }); setPw({ current: "", next: "" }); app.notify({ tone: "ok", title: "Password changed" }); } catch (e) { setPwErr(errMsg(e)); } }}>Update password</Button>
            </Panel>
            <Panel title="How your data is protected" bodyClass="divide-y divide-border">
              {[
                [Lock, "Credentials", "Encrypted at rest with AES-256-GCM, bound to each connection. Decrypted only inside the server process; never sent to the browser or logged."],
                [ShieldCheck, "Network policy", `${app.security.allowPrivateHosts ? "Private/loopback hosts are allowed on this deployment." : "Private and loopback hosts are blocked."} ${app.security.hostAllowlist.length ? `Allow-list: ${app.security.hostAllowlist.join(", ")}.` : ""} Link-local and cloud-metadata addresses are always blocked; hostnames are resolved and pinned before connecting.`],
                [Check, "Query limits", `Timeout ${app.security.timeoutMs / 1000}s · max ${fmtNum(app.security.maxRows)} rows per query. Reads run in database-enforced read-only transactions; writes require editor role, a writable connection and explicit confirmation.`],
                [Check, "AI assistant", app.security.aiConfigured ? `Enabled (${app.security.aiModel}). It only proposes queries; it never executes anything. Schema metadata (not row data) is sent for generation.` : "Not configured (optional)."],
              ].map(([Icon, t, d]) => { const I = Icon as typeof Lock; return <div key={t as string} className="flex gap-3 p-4"><I className="mt-0.5 size-4 shrink-0 text-accent" /><div><div className="text-[13px] font-medium">{t as string}</div><p className="text-xs text-muted">{d as string}</p></div></div>; })}
            </Panel>
          </>
        ) : null}
        {tab === "workspace" ? (
          <>
            <Panel title={`Members of ${ws?.name}`} bodyClass="divide-y divide-border">
              {members.map((m) => (
                <div key={m.userId} className="flex items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1"><div className="text-[13px] font-medium">{m.name} {m.userId === app.user.id ? <Badge>you</Badge> : null}</div><div className="text-xs text-muted">{m.email}</div></div>
                  <Select className="w-28" value={m.role} disabled={!isAdmin || m.userId === ws?.ownerId} onChange={(e) => void run(async () => { await api(`/api/workspaces/${app.workspaceId}/members`, { method: "PATCH", body: { userId: m.userId, role: e.target.value } }); await loadMembers(); }, "Role updated")}><option>admin</option><option>editor</option><option>viewer</option></Select>
                  {(isAdmin || m.userId === app.user.id) && m.userId !== ws?.ownerId ? <Button size="sm" variant="ghost" onClick={() => void run(async () => { await api(`/api/workspaces/${app.workspaceId}/members`, { method: "DELETE", body: { userId: m.userId } }); if (m.userId === app.user.id) window.location.href = "/"; else await loadMembers(); }, m.userId === app.user.id ? "Left workspace" : "Member removed")}><Trash2 /></Button> : null}
                </div>
              ))}
              {isAdmin ? (
                <div className="flex flex-wrap items-end gap-2 bg-surface-2/50 p-4">
                  <Field label="Add member by email" className="min-w-52 flex-1"><Input type="email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} placeholder="teammate@company.com" /></Field>
                  <Field label="Role"><Select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value as Role })}><option value="viewer">viewer — read only</option><option value="editor">editor — edit data</option><option value="admin">admin — everything</option></Select></Field>
                  <Button variant="primary" disabled={!inv.email} onClick={() => void run(async () => { await api(`/api/workspaces/${app.workspaceId}/members`, { body: inv }); setInv({ ...inv, email: "" }); await loadMembers(); }, "Member added")}>Add</Button>
                </div>
              ) : <p className="p-4 text-xs text-muted">Only admins can manage members.</p>}
            </Panel>
            <Panel title="Create another workspace" bodyClass="flex items-end gap-2 p-4">
              <Field label="Name" className="flex-1"><Input value={newWs} onChange={(e) => setNewWs(e.target.value)} /></Field>
              <Button disabled={!newWs.trim()} onClick={() => void run(async () => { await api("/api/workspaces", { body: { name: newWs } }); window.location.href = "/"; }, "Workspace created")}>Create</Button>
            </Panel>
            <p className="text-xs text-muted">Roles: <b>viewer</b> can browse, query read-only and chart. <b>editor</b> can also change data when a connection allows writes. <b>admin</b> manages connections, schema changes and members.</p>
          </>
        ) : null}
      </div>
    </>
  );
}
