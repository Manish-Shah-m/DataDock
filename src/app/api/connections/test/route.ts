import { getActiveWorkspace, requireRole } from "@/server/auth";
import { ApiError, explainDbError } from "@/server/errors";
import { api, body } from "@/server/http";
import { connectionInput, normalizeInput, testNormalized } from "@/server/connections";

/** Tests credentials without storing anything. The request body is never logged. */
export const POST = api(
  async ({ req, user }) => {
    const { active } = await getActiveWorkspace(user.id);
    if (!active) throw new ApiError(400, "Create a workspace first.");
    await requireRole(active.id, user.id, "admin");
    const input = await body(req, connectionInput);
    const n = normalizeInput(input);
    try {
      return { ok: true, result: await testNormalized(n), target: { host: n.host, port: n.port, database: n.databaseName, username: n.username } };
    } catch (e) {
      const ex = explainDbError(e, [n.secret.password, n.secret.uri]);
      throw new ApiError(400, ex.message, ex.hint, ex.code);
    }
  },
  { rate: { key: "conn-test", limit: 30, windowMs: 10 * 60_000 } },
);
