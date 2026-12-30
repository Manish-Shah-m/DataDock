"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { Conn, Role, Workspace } from "@/lib/types";

export interface Notice {
  id: number;
  tone: "ok" | "error" | "info";
  title: string;
  body?: string;
  at: number;
}
export interface Live {
  mechanism: string | null;
  status: "connected" | "error" | "unknown";
  latencyMs: number | null;
  error?: string | null;
  changeSeq: number;
  lastChangeAt: number | null;
  lastChangeSource: string | null;
}
export interface Security {
  allowPrivateHosts: boolean;
  hostAllowlist: string[];
  aiConfigured: boolean;
  aiModel: string | null;
  timeoutMs: number;
  maxRows: number;
}
export interface RecentItem {
  connectionId: string;
  database?: string;
  schema?: string;
  name: string;
  type: string;
}

interface Ctx {
  user: { id: string; name: string; email: string; preferences: Record<string, unknown> };
  workspaces: Workspace[];
  workspaceId: string | null;
  role: Role | null;
  security: Security;
  connections: Conn[];
  connectionsLoaded: boolean;
  refreshConnections: () => Promise<void>;
  checkHealth: () => Promise<void>;
  active: Conn | null;
  setActiveId: (id: string) => void;
  live: Live;
  recent: RecentItem[];
  pushRecent: (r: RecentItem) => void;
  notify: (n: { tone: Notice["tone"]; title: string; body?: string }) => void;
  notices: Notice[];
  clearNotices: () => void;
  switchWorkspace: (id: string) => Promise<void>;
  refreshTick: number;
  bump: () => void;
  reloadUser: () => Promise<void>;
}

const AppCtx = React.createContext<Ctx | null>(null);
export function useApp() {
  const c = React.useContext(AppCtx);
  if (!c) throw new Error("useApp outside provider");
  return c;
}

export function AppProvider({ children, initial }: { children: React.ReactNode; initial: Pick<Ctx, "user" | "workspaces" | "workspaceId" | "role" | "security"> }) {
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const [me, setMe] = React.useState(initial);
  const [connections, setConnections] = React.useState<Conn[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [storedId, setStoredId] = React.useState<string | null>(null);
  const [recent, setRecent] = React.useState<RecentItem[]>([]);
  const [notices, setNotices] = React.useState<Notice[]>([]);
  const [tick, setTick] = React.useState(0);
  const [live, setLive] = React.useState<Live>({ mechanism: null, status: "unknown", latencyMs: null, changeSeq: 0, lastChangeAt: null, lastChangeSource: null });
  const nid = React.useRef(0);

  React.useEffect(() => {
    setStoredId(localStorage.getItem("dd.active"));
    try {
      setRecent(JSON.parse(localStorage.getItem(`dd.recent.${initial.workspaceId}`) ?? "[]"));
    } catch {}
  }, [initial.workspaceId]);

  const refreshConnections = React.useCallback(async () => {
    try {
      const r = await api<{ connections: Conn[] }>("/api/connections");
      setConnections(r.connections);
    } finally {
      setLoaded(true);
    }
  }, []);
  React.useEffect(() => {
    void refreshConnections();
  }, [refreshConnections]);

  const checkHealth = React.useCallback(async () => {
    try {
      const r = await api<{ connections: Conn[] }>("/api/connections/health");
      setConnections(r.connections);
    } catch {}
  }, []);
  React.useEffect(() => {
    if (!connections.length) return;
    const t = setInterval(() => void checkHealth(), 60_000);
    return () => clearInterval(t);
  }, [connections.length, checkHealth]);

  const urlC = params.get("c");
  const active = React.useMemo(() => connections.find((c) => c.id === urlC) ?? connections.find((c) => c.id === storedId) ?? connections[0] ?? null, [connections, urlC, storedId]);
  const activeId = active?.id ?? null;

  const setActiveId = React.useCallback((id: string) => {
    localStorage.setItem("dd.active", id);
    setStoredId(id);
  }, []);
  React.useEffect(() => {
    if (urlC && connections.some((c) => c.id === urlC)) setActiveId(urlC);
  }, [urlC, connections, setActiveId]);

  const notify = React.useCallback((n: { tone: Notice["tone"]; title: string; body?: string }) => {
    setNotices((p) => [{ id: ++nid.current, at: Date.now(), ...n }, ...p].slice(0, 30));
    const fn = n.tone === "ok" ? toast.success : n.tone === "error" ? toast.error : toast;
    fn(n.title, { description: n.body });
  }, []);

  // Live channel (SSE) for the active connection: health + change notifications.
  React.useEffect(() => {
    if (!activeId) return;
    setLive({ mechanism: null, status: "unknown", latencyMs: null, changeSeq: 0, lastChangeAt: null, lastChangeSource: null });
    const es = new EventSource(`/api/connections/${activeId}/events`);
    es.addEventListener("hello", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setLive((l) => ({ ...l, mechanism: d.mechanism }));
    });
    es.addEventListener("health", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setLive((l) => ({ ...l, status: d.status, latencyMs: d.latencyMs ?? null, error: d.error ?? null }));
    });
    es.addEventListener("change", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setLive((l) => ({ ...l, changeSeq: l.changeSeq + 1, lastChangeAt: Date.now(), lastChangeSource: d.source }));
    });
    return () => es.close();
  }, [activeId]);

  const pushRecent = React.useCallback(
    (r: RecentItem) => {
      setRecent((prev) => {
        const next = [r, ...prev.filter((x) => !(x.connectionId === r.connectionId && x.name === r.name && x.schema === r.schema && x.database === r.database))].slice(0, 8);
        localStorage.setItem(`dd.recent.${initial.workspaceId}`, JSON.stringify(next));
        return next;
      });
    },
    [initial.workspaceId],
  );

  const switchWorkspace = React.useCallback(
    async (id: string) => {
      await api("/api/workspaces/active", { body: { id } });
      localStorage.removeItem("dd.active");
      window.location.href = pathname === "/" ? "/" : "/";
      void router;
    },
    [pathname, router],
  );

  const reloadUser = React.useCallback(async () => {
    const r = await api<{ user: Ctx["user"]; workspaces: Workspace[]; activeWorkspaceId: string | null; role: Role | null; security: Security }>("/api/me");
    setMe({ user: r.user, workspaces: r.workspaces, workspaceId: r.activeWorkspaceId, role: r.role, security: r.security });
  }, []);

  const value: Ctx = {
    ...me,
    connections,
    connectionsLoaded: loaded,
    refreshConnections,
    checkHealth,
    active,
    setActiveId,
    live,
    recent,
    pushRecent,
    notify,
    notices,
    clearNotices: () => setNotices([]),
    switchWorkspace,
    refreshTick: tick,
    bump: () => setTick((t) => t + 1),
    reloadUser,
  };
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

/** Target (connection/database/schema/table) encoded in the URL so links are shareable. */
export function useTarget() {
  const { active } = useApp();
  const p = useSearchParams();
  return {
    conn: active,
    database: p.get("db") || undefined,
    schema: p.get("schema") || undefined,
    table: p.get("table") || undefined,
  };
}

export function targetHref(path: string, t: { c?: string; db?: string; schema?: string; table?: string; extra?: Record<string, string> }) {
  const u = new URLSearchParams();
  if (t.c) u.set("c", t.c);
  if (t.db) u.set("db", t.db);
  if (t.schema) u.set("schema", t.schema);
  if (t.table) u.set("table", t.table);
  for (const [k, v] of Object.entries(t.extra ?? {})) u.set(k, v);
  const s = u.toString();
  return s ? `${path}?${s}` : path;
}
