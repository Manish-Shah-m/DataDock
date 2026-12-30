"use client";
import { Activity, CircleAlert, RefreshCw, Timer } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { targetHref, useApp } from "@/components/app-provider";
import { ProviderMark } from "@/components/no-connection";
import { Badge, Button, EmptyState, PageHeader, Panel, Skeleton, StatusDot } from "@/components/ui";
import { api } from "@/lib/api";
import type { Conn } from "@/lib/types";
import { fmtMs, fmtNum, fmtTime, PROVIDER_LABEL, timeAgo } from "@/lib/utils";
import { Plug } from "lucide-react";

type OvConn = Conn & { lastSuccessAt: string | null; lastSuccessMs: number | null; lastDatabase: string; ops7d: number; errors7d: number; avgMs: number | null; durations: { at: string; ms: number }[] };
interface Recent { id: string; connectionId: string; connection: string; operation: string; statement: string; status: "success" | "error"; durationMs: number; rowCount: number | null; database: string | null; source: string; createdAt: string; user: string | null }

function Spark({ data }: { data: { ms: number }[] }) {
  if (data.length < 2) return <span className="text-xs text-faint">not enough data</span>;
  return (
    <div className="h-8 w-28">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, bottom: 2, left: 0, right: 0 }}>
          <defs>
            <linearGradient id="sp" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area dataKey="ms" type="monotone" stroke="var(--accent)" strokeWidth={1.5} fill="url(#sp)" isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function OverviewPage() {
  const app = useApp();
  const [data, setData] = React.useState<{ connections: OvConn[]; recent: Recent[] } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setData(await api("/api/overview"));
  }, []);
  React.useEffect(() => {
    void load();
  }, [load, app.refreshTick]);

  async function check() {
    setBusy(true);
    await app.checkHealth();
    await load();
    setBusy(false);
  }

  const conns = data?.connections ?? [];
  const online = conns.filter((c) => c.lastStatus === "connected").length;
  const lat = conns.filter((c) => c.lastLatencyMs !== null).map((c) => c.lastLatencyMs as number);
  const ops = conns.reduce((a, c) => a + c.ops7d, 0);
  const errs = conns.reduce((a, c) => a + c.errors7d, 0);
  const series = (data?.recent ?? []).filter((r) => r.status === "success").slice().reverse().map((r, i) => ({ i, ms: r.durationMs, label: `${r.operation} · ${r.connection}` }));

  return (
    <>
      <PageHeader
        title="Overview"
        description="Live health, latency and recent operations across every connected database."
        actions={
          <Button onClick={check} loading={busy} disabled={!conns.length}>
            <RefreshCw /> Check connections
          </Button>
        }
      />
      {!data ? (
        <div className="space-y-3 p-5">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : conns.length === 0 ? (
        <EmptyState
          icon={Plug}
          title="Connect your first database"
          body="Add a PostgreSQL, MySQL, MariaDB or MongoDB connection. DataDock will start tracking its health and activity right away."
          action={<Link href="/connections?new=1"><Button variant="primary">Add a connection</Button></Link>}
        />
      ) : (
        <div className="space-y-5 p-5">
          <dl className="grid grid-cols-2 divide-x divide-border rounded-lg border border-border bg-surface lg:grid-cols-4">
            {[
              ["Connected", `${online} / ${conns.length}`, online === conns.length ? "text-ok" : "text-warn"],
              ["Median latency", lat.length ? fmtMs(lat.sort((a, b) => a - b)[Math.floor(lat.length / 2)]) : "—", ""],
              ["Operations · 7d", fmtNum(ops), ""],
              ["Failed · 7d", fmtNum(errs), errs ? "text-danger" : ""],
            ].map(([k, v, c]) => (
              <div key={k} className="px-4 py-3">
                <dt className="eyebrow">{k}</dt>
                <dd className={`mono mt-1 text-xl font-semibold tracking-tight ${c}`}>{v}</dd>
              </div>
            ))}
          </dl>

          <Panel title="Connection health" bodyClass="overflow-x-auto">
            <table className="w-full min-w-[820px] text-[13px]">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-faint">
                  {["Connection", "Active database", "Latency", "Last successful query", "Avg exec time", "Ops · 7d", ""].map((h) => (
                    <th key={h} className="px-3.5 py-2 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {conns.map((c) => (
                  <tr key={c.id} className="border-b border-border last:border-0 hover:bg-surface-2/50">
                    <td className="px-3.5 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <ProviderMark provider={c.provider} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium">
                            <StatusDot status={c.lastStatus} /> {c.name}
                            {!c.readOnly ? <Badge tone="warn">writes on</Badge> : null}
                          </div>
                          <div className="truncate text-xs text-faint" title={c.lastError ?? undefined}>
                            {c.lastStatus === "error" ? <span className="text-danger">{c.lastError}</span> : `${PROVIDER_LABEL[c.provider]} · ${c.serverVersion ?? ""}`}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="mono px-3.5 py-2.5 text-xs">{c.lastDatabase || "—"}</td>
                    <td className="mono px-3.5 py-2.5 text-xs">
                      {c.lastStatus === "connected" ? fmtMs(c.lastLatencyMs) : "—"}
                      <div className="font-sans text-[11px] text-faint">checked {timeAgo(c.lastCheckedAt)}</div>
                    </td>
                    <td className="px-3.5 py-2.5 text-xs">
                      {c.lastSuccessAt ? (
                        <>
                          <div title={fmtTime(c.lastSuccessAt)}>{timeAgo(c.lastSuccessAt)}</div>
                          <div className="mono text-faint">{fmtMs(c.lastSuccessMs)}</div>
                        </>
                      ) : (
                        <span className="text-faint">no queries yet</span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5">
                      <div className="flex items-center gap-2">
                        <Spark data={c.durations} />
                        <span className="mono text-xs">{c.avgMs !== null ? fmtMs(c.avgMs) : ""}</span>
                      </div>
                    </td>
                    <td className="mono px-3.5 py-2.5 text-xs">
                      {fmtNum(c.ops7d)}
                      {c.errors7d ? <span className="ml-1 text-danger">({c.errors7d} failed)</span> : null}
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      <Link href={targetHref("/explorer", { c: c.id })} onClick={() => app.setActiveId(c.id)} className="text-xs text-accent hover:underline">
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
            <Panel title="Recent operations" bodyClass="divide-y divide-border">
              {data.recent.length === 0 ? (
                <p className="px-4 py-8 text-center text-[13px] text-muted">No operations yet. Run a query in Query Studio or edit a record to see activity here.</p>
              ) : (
                data.recent.map((r) => (
                  <div key={r.id} className="flex items-center gap-3 px-3.5 py-2">
                    {r.status === "error" ? <CircleAlert className="size-4 shrink-0 text-danger" /> : <Activity className="size-4 shrink-0 text-faint" />}
                    <Badge tone={r.status === "error" ? "danger" : "neutral"} className="w-16 justify-center">{r.operation.split(" ")[0]}</Badge>
                    <div className="min-w-0 flex-1">
                      <div className="mono truncate text-xs">{r.statement.replace(/\s+/g, " ")}</div>
                      <div className="text-[11px] text-faint">{r.connection}{r.database ? ` · ${r.database}` : ""} · {r.user ?? "system"} · {timeAgo(r.createdAt)}</div>
                    </div>
                    <span className="mono flex items-center gap-1 text-xs text-muted"><Timer className="size-3" />{fmtMs(r.durationMs)}</span>
                  </div>
                ))
              )}
            </Panel>
            <Panel title="Query execution time" bodyClass="p-3">
              {series.length < 2 ? (
                <p className="py-10 text-center text-[13px] text-muted">Execution times will chart here once queries have run.</p>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                      <defs>
                        <linearGradient id="qt" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.3} />
                          <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <XAxis dataKey="i" hide />
                      <YAxis tick={{ fontSize: 10, fill: "var(--faint)" }} tickFormatter={(v) => `${v}ms`} axisLine={false} tickLine={false} />
                      <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12 }} formatter={(v) => [`${v} ms`, "Duration"]} labelFormatter={(_, p) => p?.[0]?.payload?.label ?? ""} />
                      <Area dataKey="ms" type="monotone" stroke="var(--accent)" strokeWidth={1.5} fill="url(#qt)" isAnimationActive={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
