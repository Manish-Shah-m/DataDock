import { ApiError } from "../errors";
import { isAppDatabase, resolveAllowedHost, assertPort, assertMongoUriAllowed, parseMongoUri } from "../netguard";
import { MongoAdapter } from "./mongo";
import { MySqlAdapter } from "./mysql";
import { PgAdapter } from "./pg";
import type { ConnConfig, DatabaseAdapter } from "./types";

/** Build a (pinned, policy-checked) adapter from a fully resolved configuration. */
export async function createAdapter(cfg: ConnConfig): Promise<DatabaseAdapter> {
  if (cfg.provider === "mongodb") {
    const parsed = parseMongoUri(cfg.uri ?? "");
    await assertMongoUriAllowed(parsed);
    return new MongoAdapter(cfg);
  }
  assertPort(cfg.port);
  const ip = await resolveAllowedHost(cfg.host);
  if (cfg.provider === "postgres" && isAppDatabase(cfg.host, cfg.port, cfg.database || "postgres"))
    throw new ApiError(400, "DataDock's own application database cannot be connected as a workspace database.");
  if (cfg.provider === "postgres" && isAppDatabase(ip, cfg.port, cfg.database || "postgres"))
    throw new ApiError(400, "DataDock's own application database cannot be connected as a workspace database.");
  const pinned = { ...cfg, pinnedIp: ip };
  if (cfg.provider === "postgres") return new PgAdapter(pinned);
  return new MySqlAdapter(pinned, cfg.provider);
}
