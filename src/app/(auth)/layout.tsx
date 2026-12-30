import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/logo";
import { getSessionUser } from "@/server/auth";

export const dynamic = "force-dynamic";

export default async function AuthLayout({ children }: { children: ReactNode }) {
  if (await getSessionUser()) redirect("/");
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden flex-col justify-between border-r border-border bg-surface-2 p-10 lg:flex">
        <Wordmark />
        <div className="max-w-md">
          <p className="eyebrow mb-3">PostgreSQL · MySQL · MariaDB · MongoDB</p>
          <h2 className="text-[28px] font-semibold leading-tight tracking-tight">Your databases. One workspace. Complete control.</h2>
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            Connect, explore, edit, query and visualize every database from one place. Credentials are encrypted at rest and never reach your browser — all connections run server-side.
          </p>
          <dl className="mt-8 grid grid-cols-2 gap-x-6 gap-y-4 text-[13px]">
            {[["Encrypted credentials", "AES-256-GCM at rest"], ["Read-only by default", "Writes need explicit consent"], ["Network allow-listing", "SSRF-safe connection policy"], ["Full audit trail", "Every operation attributed"]].map(([a, b]) => (
              <div key={a}>
                <dt className="font-medium">{a}</dt>
                <dd className="text-muted">{b}</dd>
              </div>
            ))}
          </dl>
        </div>
        <p className="text-xs text-faint">© DataDock</p>
      </aside>
      <main className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <Wordmark className="mb-8 lg:hidden" />
          {children}
        </div>
      </main>
    </div>
  );
}
