import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import { ApiError, explainDbError } from "./errors";
import { rateLimit } from "./ratelimit";
import { getSessionUser, type SessionUser } from "./auth";

export interface Ctx {
  req: NextRequest;
  user: SessionUser;
  params: Record<string, string>;
  ip: string;
  url: URL;
}
export interface PublicCtx extends Omit<Ctx, "user"> {
  user: SessionUser | null;
}

export function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

export function isSecureRequest(req: NextRequest): boolean {
  return req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
}

/** CSRF defence in depth on top of SameSite=Lax cookies: state-changing requests must be same-origin. */
function assertSameOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const extra = (process.env.DATADOCK_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (origin) {
    let oh = "";
    try {
      oh = new URL(origin).host;
    } catch {}
    if (oh === host || extra.includes(origin)) return;
    throw new ApiError(403, "Cross-origin request blocked.", undefined, "csrf");
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new ApiError(403, "Cross-origin request blocked.", undefined, "csrf");
}

interface Opts {
  /** Require an authenticated session (default true). */
  auth?: boolean;
  rate?: { key: string; limit: number; windowMs: number };
}

type RouteCtx = { params: Promise<Record<string, string>> };

export function api(fn: (c: Ctx) => Promise<unknown>, opts?: Opts & { auth?: true }): (req: NextRequest, ctx: RouteCtx) => Promise<Response>;
export function api(fn: (c: PublicCtx) => Promise<unknown>, opts: Opts & { auth: false }): (req: NextRequest, ctx: RouteCtx) => Promise<Response>;
export function api(fn: (c: never) => Promise<unknown>, opts: Opts = {}) {
  return async (req: NextRequest, rctx: RouteCtx): Promise<Response> => {
    try {
      const ip = clientIp(req);
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) assertSameOrigin(req);
      if (opts.rate) {
        const r = rateLimit(`${opts.rate.key}:${ip}`, opts.rate.limit, opts.rate.windowMs);
        if (!r.ok)
          throw new ApiError(429, `Too many attempts. Try again in ${r.retryAfterSec}s.`, undefined, "rate_limited");
      }
      const user = await getSessionUser();
      if (opts.auth !== false && !user) throw new ApiError(401, "You need to sign in to continue.", undefined, "unauthenticated");
      const params = rctx?.params ? await rctx.params : {};
      const out = await (fn as (c: unknown) => Promise<unknown>)({ req, user, params, ip, url: req.nextUrl });
      if (out instanceof Response) return out;
      return NextResponse.json(out ?? { ok: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      if (err instanceof ApiError) {
        return NextResponse.json({ error: err.message, hint: err.hint, code: err.code }, { status: err.status });
      }
      if (err instanceof Error && err.name === "NetworkPolicyError") {
        return NextResponse.json({ error: err.message, code: "network_policy" }, { status: 400 });
      }
      const ex = explainDbError(err);
      console.error("[api]", req.method, req.nextUrl.pathname, ex.code ?? "", ex.message);
      return NextResponse.json({ error: ex.message, hint: ex.hint, code: ex.code }, { status: 500 });
    }
  };
}

export async function body<S extends z.ZodType>(req: NextRequest, schema: S): Promise<z.infer<S>> {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    throw new ApiError(400, "Request body must be valid JSON.");
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    throw new ApiError(400, `Invalid request — ${msg}`, undefined, "validation");
  }
  return r.data;
}
