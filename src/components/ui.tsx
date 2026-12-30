"use client";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/* ───────── Buttons ───────── */
type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "outline";
  size?: "xs" | "sm" | "md";
  loading?: boolean;
};
export const Button = React.forwardRef<HTMLButtonElement, BtnProps>(function Button(
  { variant = "secondary", size = "md", loading, className, children, disabled, ...p },
  ref,
) {
  const v = {
    primary: "bg-accent text-accent-fg hover:bg-accent-hover border-transparent",
    secondary: "bg-surface-2 hover:bg-surface-3 border-border text-fg",
    outline: "bg-transparent hover:bg-surface-2 border-border-strong text-fg",
    ghost: "bg-transparent hover:bg-surface-2 border-transparent text-muted hover:text-fg",
    danger: "bg-danger text-white hover:opacity-90 border-transparent",
  }[variant];
  const s = { xs: "h-6 px-2 text-[11px] gap-1", sm: "h-7 px-2.5 text-xs gap-1.5", md: "h-8 px-3 text-[13px] gap-2" }[size];
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn("inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-md border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0", v, s, className)}
      {...p}
    >
      {loading ? <Loader2 className="dd-spin" /> : null}
      {children}
    </button>
  );
});

export function Tip({ label, children, side = "bottom" }: { label: string; children: React.ReactNode; side?: "bottom" | "top" | "right" }) {
  return (
    <span className="group/tip relative inline-flex">
      {children}
      <span
        role="tooltip"
        className={cn(
          "pointer-events-none absolute z-[80] whitespace-nowrap rounded bg-fg px-1.5 py-0.5 text-[11px] text-bg opacity-0 shadow transition-opacity delay-300 group-hover/tip:opacity-100",
          side === "bottom" && "left-1/2 top-full mt-1.5 -translate-x-1/2",
          side === "top" && "bottom-full left-1/2 mb-1.5 -translate-x-1/2",
          side === "right" && "left-full top-1/2 ml-2 -translate-y-1/2",
        )}
      >
        {label}
      </span>
    </span>
  );
}

export const IconButton = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; side?: "bottom" | "top" | "right"; active?: boolean; size?: "sm" | "md" }>(
  function IconButton({ label, side, active, size = "md", className, children, ...p }, ref) {
    return (
      <Tip label={label} side={side}>
        <button
          ref={ref}
          aria-label={label}
          className={cn(
            "inline-flex items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40 [&_svg]:size-4",
            size === "md" ? "size-8" : "size-7",
            active && "bg-surface-2 text-fg",
            className,
          )}
          {...p}
        >
          {children}
        </button>
      </Tip>
    );
  },
);

/* ───────── Inputs ───────── */
const field =
  "h-8 w-full rounded-md border border-border bg-surface px-2.5 text-[13px] text-fg placeholder:text-faint transition-colors hover:border-border-strong focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-60";
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(field, className)} {...p} />;
});
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={cn(field, "h-auto min-h-16 py-1.5", className)} {...p} />;
});
export function Select({ className, children, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(field, "appearance-none bg-[length:12px] bg-[right_8px_center] bg-no-repeat pr-6", className)} style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239a978b' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }} {...p}>
      {children}
    </select>
  );
}
export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string | null; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("block space-y-1", className)}>
      <span className="text-xs font-medium text-muted">{label}</span>
      {children}
      {error ? <span className="block text-[11px] text-danger">{error}</span> : hint ? <span className="block text-[11px] text-faint">{hint}</span> : null}
    </label>
  );
}
export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative h-[18px] w-8 shrink-0 rounded-full border transition-colors disabled:opacity-50", checked ? "border-accent bg-accent" : "border-border-strong bg-surface-3")}
    >
      <span className={cn("absolute top-px size-3.5 rounded-full bg-white shadow transition-all", checked ? "left-[15px]" : "left-px")} />
    </button>
  );
}

/* ───────── Display ───────── */
export function Badge({ tone = "neutral", children, className }: { tone?: "neutral" | "ok" | "warn" | "danger" | "accent"; children: React.ReactNode; className?: string }) {
  const t = {
    neutral: "bg-surface-2 text-muted border-border",
    ok: "bg-ok-soft text-ok border-transparent",
    warn: "bg-warn-soft text-warn border-transparent",
    danger: "bg-danger-soft text-danger border-transparent",
    accent: "bg-accent-soft text-accent border-transparent",
  }[tone];
  return <span className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-px text-[11px] font-medium leading-4", t, className)}>{children}</span>;
}
export function StatusDot({ status, className }: { status: string; className?: string }) {
  const c = status === "connected" ? "bg-ok" : status === "error" ? "bg-danger" : "bg-faint";
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", c, status === "connected" && "shadow-[0_0_0_3px_var(--ok-soft)]", className)} />;
}
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("dd-spin size-4 text-muted", className)} />;
}
export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="mono rounded border border-border bg-surface-2 px-1 py-px text-[10px] text-muted">{children}</kbd>;
}
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("dd-pulse rounded bg-surface-3", className)} />;
}
export function EmptyState({ icon: Icon, title, body, action }: { icon: React.ComponentType<{ className?: string }>; title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 flex size-10 items-center justify-center rounded-md border border-border bg-surface-2">
        <Icon className="size-5 text-muted" />
      </div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {body ? <p className="mt-1 max-w-sm text-[13px] text-muted">{body}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
export function Alert({ tone = "warn", title, children, className }: { tone?: "warn" | "danger" | "ok" | "info"; title?: React.ReactNode; children?: React.ReactNode; className?: string }) {
  const t = { warn: "border-warn/40 bg-warn-soft text-warn", danger: "border-danger/40 bg-danger-soft text-danger", ok: "border-ok/40 bg-ok-soft text-ok", info: "border-border bg-surface-2 text-muted" }[tone];
  return (
    <div className={cn("flex gap-2 rounded-md border px-3 py-2 text-[13px]", t, className)}>
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        {title ? <div className="font-medium">{title}</div> : null}
        {children ? <div className={cn(title && "mt-0.5", "text-fg/80")}>{children}</div> : null}
      </div>
    </div>
  );
}
export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-5 py-4">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        {description ? <p className="mt-0.5 text-[13px] text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
export function Panel({ title, actions, children, className, bodyClass }: { title?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cn("rounded-lg border border-border bg-surface", className)}>
      {title ? (
        <header className="flex h-10 items-center justify-between border-b border-border px-3.5">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h2>
          <div className="flex items-center gap-1">{actions}</div>
        </header>
      ) : null}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}
export function Segmented<T extends string>({ value, onChange, options, size = "md" }: { value: T; onChange: (v: T) => void; options: { value: T; label: React.ReactNode; title?: string }[]; size?: "sm" | "md" }) {
  return (
    <div className="inline-flex rounded-md border border-border bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn("flex items-center gap-1.5 rounded px-2.5 text-xs font-medium transition-colors [&_svg]:size-3.5", size === "md" ? "h-6" : "h-5", value === o.value ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: React.ReactNode; count?: number }[] }) {
  return (
    <div className="flex gap-4 border-b border-border">
      {tabs.map((t) => (
        <button key={t.value} onClick={() => onChange(t.value)} className={cn("relative -mb-px flex h-9 items-center gap-1.5 border-b-2 text-[13px] font-medium transition-colors", value === t.value ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg")}>
          {t.label}
          {t.count !== undefined ? <span className="rounded bg-surface-3 px-1 text-[10px] text-muted">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/* ───────── Overlays ───────── */
export function Modal({ open, onClose, title, description, children, footer, width = "max-w-lg", dismissible = true }: { open: boolean; onClose: () => void; title: string; description?: string; children: React.ReactNode; footer?: React.ReactNode; width?: string; dismissible?: boolean }) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  React.useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && dismissible && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose, dismissible]);
  if (!mounted) return null;
  return createPortal(
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto p-4 pt-[10vh]">
          <motion.div className="fixed inset-0 bg-black/40" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} onClick={dismissible ? onClose : undefined} />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={cn("relative w-full rounded-lg border border-border bg-surface shadow-pop", width)}
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.14 }}
          >
            <header className="flex items-start justify-between gap-4 border-b border-border px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold">{title}</h2>
                {description ? <p className="mt-0.5 text-xs text-muted">{description}</p> : null}
              </div>
              {dismissible ? (
                <button aria-label="Close" onClick={onClose} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg">
                  <X className="size-4" />
                </button>
              ) : null}
            </header>
            <div className="max-h-[65vh] overflow-y-auto px-4 py-4">{children}</div>
            {footer ? <footer className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">{footer}</footer> : null}
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

export function ConfirmDialog({ open, onClose, onConfirm, title, children, confirmLabel = "Confirm", danger, typeToConfirm }: { open: boolean; onClose: () => void; onConfirm: () => Promise<void> | void; title: string; children: React.ReactNode; confirmLabel?: string; danger?: boolean; typeToConfirm?: string }) {
  const [busy, setBusy] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  React.useEffect(() => {
    if (open) setTyped("");
  }, [open]);
  const blocked = !!typeToConfirm && typed !== typeToConfirm;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            loading={busy}
            disabled={blocked}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        {children}
        {typeToConfirm ? (
          <Field label={`Type “${typeToConfirm}” to confirm`}>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
          </Field>
        ) : null}
      </div>
    </Modal>
  );
}

export function useOutsideClose(ref: React.RefObject<HTMLElement | null>, onClose: () => void, active: boolean) {
  React.useEffect(() => {
    if (!active) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
    };
  }, [ref, onClose, active]);
}

export interface MenuItem {
  label: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
}
function MenuList({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <>
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="my-1 h-px bg-border" />
        ) : (
          <button
            key={i}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onSelect?.();
            }}
            className={cn("flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-surface-2 disabled:opacity-40 [&_svg]:size-3.5", it.danger ? "text-danger" : "text-fg")}
          >
            {it.icon ? <it.icon className="text-muted" /> : <span className="size-3.5" />}
            <span className="flex-1 truncate">{it.label}</span>
            {it.checked ? <Check className="text-accent" /> : null}
          </button>
        ),
      )}
    </>
  );
}
export function Menu({ trigger, items, align = "left", width = "w-52" }: { trigger: (p: { open: boolean; toggle: () => void }) => React.ReactNode; items: MenuItem[]; align?: "left" | "right"; width?: string }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  useOutsideClose(ref, () => setOpen(false), open);
  return (
    <div ref={ref} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      <AnimatePresence>
        {open ? (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.1 }}
            className={cn("absolute z-[60] mt-1 rounded-lg border border-border bg-surface p-1 shadow-pop", width, align === "right" ? "right-0" : "left-0")}
          >
            <MenuList items={items} onClose={() => setOpen(false)} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
export function ContextMenu({ at, items, onClose }: { at: { x: number; y: number } | null; items: MenuItem[]; onClose: () => void }) {
  const ref = React.useRef<HTMLDivElement>(null);
  useOutsideClose(ref, onClose, !!at);
  if (!at) return null;
  return createPortal(
    <div ref={ref} style={{ left: Math.min(at.x, window.innerWidth - 220), top: Math.min(at.y, window.innerHeight - items.length * 32 - 16) }} className="fixed z-[90] w-52 rounded-lg border border-border bg-surface p-1 shadow-pop">
      <MenuList items={items} onClose={onClose} />
    </div>,
    document.body,
  );
}
