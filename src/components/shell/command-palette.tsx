"use client";
import { CornerDownLeft, Database, Search, Table2 } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { targetHref, useApp } from "@/components/app-provider";
import { Modal } from "@/components/ui";
import { api } from "@/lib/api";
import type { ObjectInfo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { NAV } from "./nav";

interface Item {
  id: string;
  label: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
  run: () => void;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const app = useApp();
  const [q, setQ] = React.useState("");
  const [sel, setSel] = React.useState(0);
  const [objs, setObjs] = React.useState<ObjectInfo[]>([]);

  React.useEffect(() => {
    if (!open) return;
    setQ("");
    setSel(0);
    if (app.active) api<{ objects: ObjectInfo[] }>(`/api/connections/${app.active.id}/meta?kind=objects`).then((r) => setObjs(r.objects)).catch(() => setObjs([]));
  }, [open, app.active]);

  const items: Item[] = React.useMemo(() => {
    const go = (href: string) => () => {
      onClose();
      router.push(href);
    };
    const out: Item[] = NAV.map((n) => ({ id: n.href, label: n.label, hint: "Page", icon: n.icon, run: go(n.href === "/" || n.href === "/connections" || n.href === "/settings" || n.href === "/activity" ? n.href : targetHref(n.href, { c: app.active?.id })) }));
    for (const c of app.connections) out.push({ id: `c${c.id}`, label: c.name, hint: "Connection", icon: Database, run: () => { app.setActiveId(c.id); go(targetHref("/explorer", { c: c.id }))(); } });
    if (app.active)
      for (const o of objs) out.push({ id: `t${o.schema}.${o.name}`, label: `${o.schema && o.schema !== "public" ? o.schema + "." : ""}${o.name}`, hint: `Open ${o.type} in Data Editor`, icon: Table2, run: go(targetHref("/data", { c: app.active.id, schema: o.schema, table: o.name })) });
    const s = q.trim().toLowerCase();
    return (s ? out.filter((i) => i.label.toLowerCase().includes(s) || (NAV.find((n) => n.label === i.label)?.keywords.includes(s) ?? false)) : out).slice(0, 40);
  }, [q, objs, app, router, onClose]);

  return (
    <Modal open={open} onClose={onClose} title="Search" width="max-w-xl">
      <div className="-mx-4 -my-4">
        <div className="flex items-center gap-2 border-b border-border px-4">
          <Search className="size-4 text-faint" />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, items.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              if (e.key === "Enter") items[sel]?.run();
            }}
            placeholder="Jump to a page, connection, table or collection…"
            className="h-11 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
          />
        </div>
        <div className="max-h-80 overflow-y-auto p-1.5">
          {items.length === 0 ? <p className="py-8 text-center text-[13px] text-faint">No matches.</p> : null}
          {items.map((it, i) => (
            <button key={it.id} onMouseMove={() => setSel(i)} onClick={it.run} className={cn("flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left text-[13px]", i === sel && "bg-surface-2")}>
              <it.icon className="size-4 text-muted" />
              <span className="flex-1 truncate">{it.label}</span>
              <span className="text-[11px] text-faint">{it.hint}</span>
              {i === sel ? <CornerDownLeft className="size-3 text-faint" /> : null}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
