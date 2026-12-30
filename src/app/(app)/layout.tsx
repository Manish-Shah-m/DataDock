import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AppProvider } from "@/components/app-provider";
import { Shell } from "@/components/shell/shell";
import { createWorkspace, getActiveWorkspace, getSessionUser } from "@/server/auth";
import { limits } from "@/server/query-service";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  let { memberships, active } = await getActiveWorkspace(user.id);
  if (!active) {
    await createWorkspace(user.id, `${user.name}'s workspace`);
    ({ memberships, active } = await getActiveWorkspace(user.id));
  }
  const security = {
    allowPrivateHosts: process.env.DATADOCK_ALLOW_PRIVATE_HOSTS === "true",
    hostAllowlist: (process.env.DATADOCK_ALLOWED_HOSTS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    aiConfigured: !!process.env.AI_API_KEY,
    aiModel: process.env.AI_API_KEY ? (process.env.AI_MODEL ?? "gpt-4o-mini") : null,
    ...limits(),
  };
  return (
    <Suspense>
      <AppProvider
        initial={{
          user,
          workspaces: memberships,
          workspaceId: active?.id ?? null,
          role: active?.role ?? null,
          security,
        }}
      >
        <Shell>{children}</Shell>
      </AppProvider>
    </Suspense>
  );
}
