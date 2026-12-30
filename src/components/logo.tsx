import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-6", className)} aria-hidden>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5" className="fill-accent" />
      <path d="M6 9.2h12M6 12.5h12M6 15.8h7" stroke="var(--accent-fg)" strokeWidth="1.9" strokeLinecap="round" fill="none" />
    </svg>
  );
}
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2 text-[15px] font-semibold tracking-tight", className)}>
      <LogoMark />
      DataDock
    </span>
  );
}
