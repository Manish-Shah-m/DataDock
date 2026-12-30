import { NextRequest } from "next/server";
import { getSessionUser } from "@/server/auth";
import { loadConnection } from "@/server/connections";
import { subscribe } from "@/server/realtime";

export const dynamic = "force-dynamic";

/** Server-Sent Events: change notifications and connection health for one connection. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "You need to sign in to continue." }, { status: 401 });
  const { id } = await ctx.params;
  let row;
  try {
    ({ row } = await loadConnection(id, user.id, "viewer"));
  } catch {
    return Response.json({ error: "Connection not found." }, { status: 404 });
  }
  const enc = new TextEncoder();
  let unsub: (() => void) | undefined;
  let ping: NodeJS.Timeout | undefined;
  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {}
      };
      unsub = subscribe(row, (e) => send(e.type, e.data));
      ping = setInterval(() => {
        try {
          controller.enqueue(enc.encode(": keep-alive\n\n"));
        } catch {}
      }, 20_000);
      req.signal.addEventListener("abort", () => {
        unsub?.();
        if (ping) clearInterval(ping);
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      unsub?.();
      if (ping) clearInterval(ping);
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
