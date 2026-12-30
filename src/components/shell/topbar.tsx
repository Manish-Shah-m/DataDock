"use client";
import { Bell, ChevronRight, Menu as MenuIcon, Monitor, Moon, RefreshCw, Search, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";
import { useApp } from "@/components/app-provider";
import { IconButton, Kbd, Menu, StatusDot, useOutsideClose } from "@/components/ui";
import { cn, fmtMs, timeAgo } from "@/lib/utils";
import { NAV } from "./nav";

function Notifications() {
  const { notices, clearNotices } = useApp();
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  useOutsideClose(ref, () => setOpen(false), open);
  return (
    <div ref={ref} className="relative">
      <IconButton label="Notifications" onClick={() => setOpen(!open)} active={open}>
        <span className="relative">
          <Bell />
          {notices.length ? <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-accent" /> : null}
        </span>
      </IconButton>
      {open ? (
        <div className="absolute right-0 z-[60] mt-1 w-80 rounded-lg border border-border bg-surface shadow-pop">
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="text-xs font-semibold">Notifications</span>
            {notices.length ? (
              <button className="text-[11px] text-muted hover:text-fg" onClick={clearNotices}>
                Clear
              </button>
            ) : null}
          </div>
          <div className="max-h-80 overflow-y-auto">
            {notices.length === 0 ? <p className="px-3 py-6 text-center text-xs text-faint">Operation results appear here.</p> : null}
            {notices.map((n) => (
              <div key={n.id} className="flex gap-2 border-b border-border px-3 py-2 last:border-0">
                <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", n.tone === "ok" ? "bg-ok" : n.tone === "error" ? "bg-danger" : "bg-faint")} />
                <div className="min-w-0">
                  <div className="text-[13px]">{n.title}</div>
                  {n.body ? <div className="truncate text-xs text-muted">{n.body}</div> : null}
                  <div className="text-[10.5px] text-faint">{timeAgo(new Date(n.at))}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function Topbar({ onMenu, onSearch }: { onMenu: () => void; onSearch: () => void }) {
  const app = useApp();
  const { theme, setTheme } = useTheme();
  const pathname = usePathname();
  const p = useSearchParams();
  const [spin, setSpin] = React.useState(false);
  const page = NAV.find((n) => (n.href === "/" ? pathname === "/" : pathname.startsWith(n.href)));
  const ws = app.workspaces.find((w) => w.id === app.workspaceId);
  const db = p.get("db") || app.active?.databaseName;
  const schema = p.get("schema");
  const table = p.get("table");
  const crumbs = [ws?.name, page?.label, pathname !== "/" && pathname !== "/connections" && pathname !== "/settings" && pathname !== "/activity" ? app.active?.name : null, db && pathname !== "/" ? db : null, schema && schema !== "public" ? schema : null, table].filter(Boolean) as string[];

  const status = app.live.status !== "unknown" ? app.live.status : (app.active?.lastStatus ?? "unknown");
  const latency = app.live.latencyMs ?? app.active?.lastLatencyMs ?? null;

  async function refresh() {
    setSpin(true);
    await Promise.all([app.checkHealth(), app.refreshConnections()]);
    app.bump();
    setTimeout(() => setSpin(false), 400);
  }
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
      <IconButton label="Open menu" className="md:hidden" onClick={onMenu}>
        <MenuIcon />
      </IconButton>
      <ol className="hidden min-w-0 items-center gap-1 text-[13px] sm:flex" aria-label="Breadcrumb">
        {crumbs.map((c, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1">
            {i > 0 ? <ChevronRight className="size-3 shrink-0 text-faint" /> : null}
            <span className={cn("truncate", i === crumbs.length - 1 ? "font-medium text-fg" : "text-muted")}>{c}</span>
          </li>
        ))}
      </ol>
      <span className="truncate text-[13px] font-medium sm:hidden">{page?.label}</span>

      <button onClick={onSearch} className="mx-auto hidden h-8 w-full max-w-sm items-center gap-2 rounded-md border border-border bg-surface-2 px-2.5 text-[13px] text-faint hover:border-border-strong md:flex">
        <Search className="size-3.5" />
        <span className="flex-1 text-left">Search tables, pages, connections…</span>
        <Kbd>Ctrl K</Kbd>
      </button>

      <div className="ml-auto flex items-center gap-1">
        <IconButton label="Search" className="md:hidden" onClick={onSearch}>
          <Search />
        </IconButton>
        {app.active ? (
          <div className="mr-1 hidden items-center gap-2 rounded-md border border-border px-2 py-1 text-xs lg:flex" title={app.live.mechanism ? `Live updates: ${app.live.mechanism}` : undefined}>
            <StatusDot status={status} />
            <span className="max-w-32 truncate font-medium">{app.active.name}</span>
            <span className="mono text-faint">{status === "connected" ? fmtMs(latency) : status === "error" ? "offline" : "…"}</span>
          </div>
        ) : null}
        <IconButton label="Refresh connections & data" onClick={() => void refresh()}>
          <RefreshCw className={cn(spin && "dd-spin")} />
        </IconButton>
        <Notifications />
        <Menu
          align="right"
          width="w-40"
          trigger={({ toggle }) => (
            <IconButton label="Theme" onClick={toggle}>
              {theme === "dark" ? <Moon /> : theme === "light" ? <Sun /> : <Monitor />}
            </IconButton>
          )}
          items={[
            { label: "Light", icon: Sun, checked: theme === "light", onSelect: () => setTheme("light") },
            { label: "Dark", icon: Moon, checked: theme === "dark", onSelect: () => setTheme("dark") },
            { label: "System", icon: Monitor, checked: theme === "system", onSelect: () => setTheme("system") },
          ]}
        />
      </div>
    </header>
  );
}
