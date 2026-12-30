import bcrypt from "bcryptjs";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { db } from "@/db";
import { sessions, users, workspaceMembers, workspaces } from "@/db/schema";
import { ApiError } from "./errors";
import { randomToken, sha256 } from "./crypto";

export const SESSION_COOKIE = "dd_session";
export const WORKSPACE_COOKIE = "dd_ws";
const SESSION_DAYS = 30;

export type Role = "admin" | "editor" | "viewer";
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };

export function roleAtLeast(role: Role, min: Role) {
  return RANK[role] >= RANK[min];
}

export async function hashPassword(pw: string) {
  return bcrypt.hash(pw, 12);
}
export async function verifyPassword(pw: string, hash: string) {
  return bcrypt.compare(pw, hash);
}

export function validatePasswordStrength(pw: string): string | null {
  if (pw.length < 10) return "Password must be at least 10 characters.";
  if (pw.length > 200) return "Password is too long.";
  if (!/[a-z]/i.test(pw) || !/[0-9]/.test(pw)) return "Password must include letters and at least one number.";
  return null;
}

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  preferences: Record<string, unknown>;
};

export async function createSession(userId: string, opts: { secure: boolean; userAgent?: string | null }) {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.insert(sessions).values({ userId, tokenHash: sha256(token), expiresAt, userAgent: opts.userAgent?.slice(0, 300) ?? null });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: opts.secure,
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  jar.delete(SESSION_COOKIE);
  jar.delete(WORKSPACE_COOKIE);
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await db
    .select({ id: users.id, email: users.email, name: users.name, preferences: users.preferences })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return rows[0] ?? null;
}

export async function requireUser(): Promise<SessionUser> {
  const u = await getSessionUser();
  if (!u) throw new ApiError(401, "You need to sign in to continue.", undefined, "unauthenticated");
  return u;
}

export async function listMemberships(userId: string) {
  return db
    .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role, ownerId: workspaces.ownerId })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(workspaces.createdAt);
}

export async function getRole(workspaceId: string, userId: string): Promise<Role | null> {
  const r = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);
  return r[0]?.role ?? null;
}

export async function requireRole(workspaceId: string, userId: string, min: Role): Promise<Role> {
  const role = await getRole(workspaceId, userId);
  if (!role) throw new ApiError(404, "Workspace not found.");
  if (!roleAtLeast(role, min)) throw new ApiError(403, `This action requires the ${min} role in this workspace.`, "Ask a workspace admin to change your role.", "forbidden");
  return role;
}

/** Active workspace = cookie if the user is a member, otherwise the first membership. */
export async function getActiveWorkspace(userId: string) {
  const ms = await listMemberships(userId);
  const jar = await cookies();
  const wanted = jar.get(WORKSPACE_COOKIE)?.value;
  const active = ms.find((m) => m.id === wanted) ?? ms[0] ?? null;
  return { memberships: ms, active };
}

export async function createWorkspace(userId: string, name: string) {
  const [ws] = await db.insert(workspaces).values({ name, ownerId: userId }).returning();
  await db.insert(workspaceMembers).values({ workspaceId: ws.id, userId, role: "admin" });
  return ws;
}
