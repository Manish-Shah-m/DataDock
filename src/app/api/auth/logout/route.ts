import { destroySession } from "@/server/auth";
import { api } from "@/server/http";

export const POST = api(async () => {
  await destroySession();
  return { ok: true };
}, { auth: false });
