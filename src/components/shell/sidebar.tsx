"use client";
import { ChevronDown, ChevronsUpDown, Database, LogOut, PanelLeftClose, PanelLeftOpen, Plus, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import * as React from "react";
import { targetHref, useApp } from "@/components/app-provider";
import { LogoMark } from "@/components/logo";
import { IconButton, Menu, StatusDot, Tip } from "@/components/ui";
import { api } from "@/lib/api";
import { cn, PROVIDER_LABEL } from "@/lib/utils";
import { NAV } from "./nav";

function Group({ title, children, collapsed, defaultOpen = true, action }: { title: string; children: React.ReactNode; collapsed: boolean; defaultOpen?: boolean; action?: React.ReactNode }) {
  const [open, setOpen] = React.useState(defaultOpen);
  if (collapsed) return <div className="my-2 border-t border-border pt-2">{children}</div>;
  return (
    <div className="mt-4">
      <div className="mb-1 flex items-center justify-between px-3">
        <button onClick={() => setOpen(!open)} className="eyebrow flex items-center gap-1 hover:text-fg">
          <ChevronDown className={cn("size-3 transition-transform", !open && "-rotate-90")} />
          {title}
        </button>
        {action}
      </div>
      {open ? <div className="space-y-px px-2">{children}</div> : null}
    </div>
  );
}

export function Sidebar({ collapsed, onToggle, mobile }: { collapsed: boolean; onToggle: () => void; mobile?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const app = useApp();

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: {} });
    window.location.href = "/login";
  }
  const initials = app.user.name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const ws = app.workspaces.find((w) => w.id === app.workspaceId);

  return (
    <nav className="flex h-full flex-col" aria-label="Main">
      <div className={cn("flex h-12 shrink-0 items-center border-b border-border", collapsed ? "justify-center" : "justify-between px-3")}>
        {collapsed ? (
          <button onClick={onToggle} aria-label="Expand sidebar" className="rounded p-0.5 hover:bg-surface-2">
            <LogoMark />
          </button>
        ) : (
          <>
            <Link href="/" className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
              <LogoMark />
              DataDock
            </Link>
            <IconButton label={mobile ? "Close menu" : "Collapse sidebar (Ctrl+B)"} size="sm" onClick={onToggle}>
              {mobile ? <X /> : <PanelLeftClose />}
            </IconButton>
          </>
        )}
      </div>

      {!collapsed ? (
        <div className="border-b border-border p-2">
          <Menu
            width="w-60"
            trigger={({ toggle }) => (
              <button onClick={toggle} className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-surface-2">
                <span className="flex size-5 items-center justify-center rounded bg-surface-3 text-[10px] font-semibold">{ws?.name[0]?.toUpperCase()}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium leading-4">{ws?.name}</span>
                  <span className="block text-[10.5px] capitalize leading-3 text-faint">{ws?.role} · workspace</span>
                </span>
                <ChevronsUpDown className="size-3.5 text-faint" />
              </button>
            )}
            items={[
              ...app.workspaces.map((w) => ({ label: w.name, checked: w.id === app.workspaceId, onSelect: () => void app.switchWorkspace(w.id) })),
              { separator: true, label: "" },
              { label: "Manage workspaces", icon: Plus, onSelect: () => router.push("/settings?tab=workspace") },
            ]}
          />
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        <div className={cn("space-y-px", collapsed ? "px-1.5" : "px-2")}>
          {NAV.map((n) => {
            const on = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
            const href = n.href === "/" || n.href === "/connections" || n.href === "/settings" || n.href === "/activity" ? n.href : targetHref(n.href, { c: app.active?.id });
            const link = (
              <Link
                key={n.href}
                href={href}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "flex h-8 items-center rounded-md text-[13px] transition-colors [&_svg]:size-4",
                  collapsed ? "w-full justify-center" : "gap-2.5 px-2",
                  on ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-surface-2 hover:text-fg",
                )}
              >
                <n.icon />
                {collapsed ? null : n.label}
              </Link>
            );
            return collapsed ? (
              <Tip key={n.href} label={n.label} side="right">
                <span className="w-full">{link}</span>
              </Tip>
            ) : (
              link
            );
          })}
        </div>

        <Group
          title="Databases"
          collapsed={collapsed}
          action={
            <Link href="/connections?new=1" aria-label="Add connection" className="rounded p-0.5 text-faint hover:bg-surface-2 hover:text-fg">
              <Plus className="size-3.5" />
            </Link>
          }
        >
          {!app.connectionsLoaded ? null : app.connections.length === 0 ? (
            collapsed ? null : <p className="px-1 py-1 text-xs text-faint">No connections yet.</p>
          ) : (
            app.connections.map((c) => {
              const on = app.active?.id === c.id;
              const btn = (
                <button
                  key={c.id}
                  onClick={() => {
                    app.setActiveId(c.id);
                    router.push(targetHref("/explorer", { c: c.id }));
                  }}
                  className={cn("flex h-8 w-full items-center rounded-md text-[13px] hover:bg-surface-2", collapsed ? "justify-center" : "gap-2 px-2", on ? "text-fg" : "text-muted")}
                >
                  {collapsed ? <Database className="size-4" /> : <StatusDot status={c.lastStatus} />}
                  {collapsed ? null : (
                    <>
                      <span className="min-w-0 flex-1 truncate text-left">{c.name}</span>
                      <span className="mono text-[10px] uppercase text-faint">{c.provider === "postgres" ? "pg" : c.provider === "mongodb" ? "mongo" : c.provider}</span>
                    </>
                  )}
                </button>
              );
              return collapsed ? (
                <Tip key={c.id} label={`${c.name} · ${PROVIDER_LABEL[c.provider]}`} side="right">
                  <span className="relative w-full">
                    {btn}
                    <StatusDot status={c.lastStatus} className="absolute right-2 top-1.5 size-1.5" />
                  </span>
                </Tip>
              ) : (
                btn
              );
            })
          )}
        </Group>

        {app.recent.length > 0 && !collapsed ? (
          <Group title="Recent" collapsed={collapsed}>
            {app.recent
              .filter((r) => app.connections.some((c) => c.id === r.connectionId))
              .slice(0, 6)
              .map((r) => (
                <Link
                  key={`${r.connectionId}${r.schema}${r.name}`}
                  href={targetHref("/data", { c: r.connectionId, db: r.database, schema: r.schema, table: r.name })}
                  className="flex h-7 items-center gap-2 rounded-md px-2 text-[13px] text-muted hover:bg-surface-2 hover:text-fg"
                >
                  <span className="mono w-3 text-center text-[10px] text-faint">{r.type === "view" ? "v" : r.type === "collection" ? "c" : "t"}</span>
                  <span className="truncate">{r.schema && r.schema !== "public" ? `${r.schema}.` : ""}{r.name}</span>
                </Link>
              ))}
          </Group>
        ) : null}
      </div>

      <div className={cn("flex shrink-0 items-center border-t border-border p-2", collapsed ? "flex-col gap-1" : "gap-2")}>
        <Menu
          width="w-56"
          trigger={({ toggle }) => (
            <button onClick={toggle} className={cn("flex items-center gap-2 rounded-md p-1 hover:bg-surface-2", collapsed ? "" : "min-w-0 flex-1")} aria-label="User menu">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-semibold">{initials}</span>
              {collapsed ? null : (
                <span className="min-w-0 text-left">
                  <span className="block truncate text-[13px] font-medium leading-4">{app.user.name}</span>
                  <span className="block truncate text-[11px] leading-3 text-faint">{app.user.email}</span>
                </span>
              )}
            </button>
          )}
          items={[{ label: "Profile & settings", onSelect: () => router.push("/settings") }, { separator: true, label: "" }, { label: "Sign out", icon: LogOut, onSelect: () => void logout(), danger: true }]}
        />
        {collapsed ? (
          <IconButton label="Expand sidebar (Ctrl+B)" side="right" size="sm" onClick={onToggle}>
            <PanelLeftOpen />
          </IconButton>
        ) : null}
      </div>
    </nav>
  );
}
