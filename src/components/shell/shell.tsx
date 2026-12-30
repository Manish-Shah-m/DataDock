"use client";
import * as React from "react";
import { cn } from "@/lib/utils";
import { CommandPalette } from "./command-palette";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

export function Shell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = React.useState(false);
  const [drawer, setDrawer] = React.useState(false);
  const [palette, setPalette] = React.useState(false);

  React.useEffect(() => {
    setCollapsed(localStorage.getItem("dd.sidebar") === "1");
  }, []);
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "b") {
        e.preventDefault();
        setCollapsed((c) => {
          localStorage.setItem("dd.sidebar", c ? "0" : "1");
          return !c;
        });
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  return (
    <div className="flex h-screen overflow-hidden">
      <div className={cn("hidden shrink-0 border-r border-border bg-surface transition-[width] duration-200 md:block", collapsed ? "w-14" : "w-[248px]")}>
        <Sidebar
          collapsed={collapsed}
          onToggle={() => {
            setCollapsed(!collapsed);
            localStorage.setItem("dd.sidebar", collapsed ? "0" : "1");
          }}
        />
      </div>
      {drawer ? (
        <div className="fixed inset-0 z-50 md:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 w-[264px] border-r border-border bg-surface shadow-pop" onClick={(e) => (e.target as HTMLElement).closest("a") && setDrawer(false)}>
            <Sidebar collapsed={false} onToggle={() => setDrawer(false)} mobile />
          </div>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar onMenu={() => setDrawer(true)} onSearch={() => setPalette(true)} />
        <main className="min-h-0 flex-1 overflow-auto">{children}</main>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
