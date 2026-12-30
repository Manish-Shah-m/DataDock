"use client";
import { Plug } from "lucide-react";
import Link from "next/link";
import { useApp } from "@/components/app-provider";
import { Button, EmptyState } from "@/components/ui";
import { Skeleton } from "@/components/ui";

export function NoConnection({ children }: { children: (c: NonNullable<ReturnType<typeof useApp>["active"]>) => React.ReactNode }) {
  const { active, connectionsLoaded, role } = useApp();
  if (!connectionsLoaded)
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  if (!active)
    return (
      <EmptyState
        icon={Plug}
        title="No database connected yet"
        body="Connect PostgreSQL, MySQL, MariaDB or MongoDB to start exploring. Credentials are encrypted and stay on the server."
        action={
          role === "admin" ? (
            <Link href="/connections?new=1">
              <Button variant="primary">Add a connection</Button>
            </Link>
          ) : (
            <p className="text-xs text-muted">Ask a workspace admin to add a connection.</p>
          )
        }
      />
    );
  return <>{children(active)}</>;
}

export function ProviderMark({ provider, className }: { provider: string; className?: string }) {
  const m: Record<string, string> = { postgres: "Pg", mysql: "My", mariadb: "Ma", mongodb: "Mo" };
  return <span className={`mono inline-flex size-6 shrink-0 items-center justify-center rounded border border-border bg-surface-2 text-[10px] font-semibold ${className ?? ""}`}>{m[provider] ?? "Db"}</span>;
}
