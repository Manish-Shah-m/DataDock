import dns from "node:dns/promises";
import net from "node:net";

/**
 * Outbound network policy for user-supplied database hosts (SSRF protection).
 *  - link-local / cloud metadata ranges are ALWAYS refused
 *  - loopback / private / CGNAT ranges are refused unless DATADOCK_ALLOW_PRIVATE_HOSTS=true
 *  - when DATADOCK_ALLOWED_HOSTS is set, only matching hostnames are allowed
 */

export class NetworkPolicyError extends Error {}

const BLOCKED_PORTS = new Set([22, 23, 25, 110, 143, 465, 587, 2375, 2376, 6379, 11211]);

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, p) => (acc << 8) + Number(p), 0) >>> 0;
}
function inCidr4(ip: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

export type IpClass = "public" | "private" | "blocked";

export function classifyIp(ipRaw: string): IpClass {
  let ip = ipRaw.toLowerCase();
  if (ip.startsWith("::ffff:") && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  if (net.isIPv4(ip)) {
    if (inCidr4(ip, "169.254.0.0", 16) || inCidr4(ip, "0.0.0.0", 8) || inCidr4(ip, "224.0.0.0", 3)) return "blocked";
    if (
      inCidr4(ip, "10.0.0.0", 8) ||
      inCidr4(ip, "172.16.0.0", 12) ||
      inCidr4(ip, "192.168.0.0", 16) ||
      inCidr4(ip, "127.0.0.0", 8) ||
      inCidr4(ip, "100.64.0.0", 10) ||
      inCidr4(ip, "192.0.0.0", 24)
    )
      return "private";
    return "public";
  }
  if (net.isIPv6(ip)) {
    if (ip === "::" || ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb") || ip.startsWith("ff") || ip === "fd00:ec2::254")
      return "blocked";
    if (ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd")) return "private";
    return "public";
  }
  return "blocked";
}

function hostAllowedByList(host: string): boolean {
  const list = (process.env.DATADOCK_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) return true;
  const h = host.toLowerCase();
  return list.some((p) => (p.startsWith("*.") ? h.endsWith(p.slice(1)) : h === p));
}

export function allowPrivate(): boolean {
  return process.env.DATADOCK_ALLOW_PRIVATE_HOSTS === "true";
}

export function assertPort(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new NetworkPolicyError("Port must be between 1 and 65535.");
  if (BLOCKED_PORTS.has(port)) throw new NetworkPolicyError(`Port ${port} is not permitted for database connections.`);
}

/**
 * Resolve a hostname and verify every resolved address against the policy.
 * Returns the first allowed IP so callers can pin the connection to it (prevents DNS rebinding).
 */
export async function resolveAllowedHost(host: string): Promise<string> {
  const h = host.trim().replace(/^\[|\]$/g, "");
  if (!h || /[\s/@\\]/.test(h)) throw new NetworkPolicyError("Host name is invalid.");
  if (!hostAllowedByList(h)) throw new NetworkPolicyError("This host is not on the workspace's allowed host list (DATADOCK_ALLOWED_HOSTS).");
  let addrs: string[];
  if (net.isIP(h)) addrs = [h];
  else {
    try {
      const res = await dns.lookup(h, { all: true });
      addrs = res.map((r) => r.address);
    } catch {
      throw new NetworkPolicyError(`Host "${h}" could not be resolved. Check the spelling and your DNS.`);
    }
  }
  if (addrs.length === 0) throw new NetworkPolicyError(`Host "${h}" did not resolve to any address.`);
  for (const a of addrs) {
    const c = classifyIp(a);
    if (c === "blocked") throw new NetworkPolicyError("Link-local, metadata and reserved addresses cannot be used as database hosts.");
    if (c === "private" && !allowPrivate())
      throw new NetworkPolicyError(
        "Private and loopback addresses are disabled on this DataDock deployment (set DATADOCK_ALLOW_PRIVATE_HOSTS=true to allow them).",
      );
  }
  return addrs[0];
}

/** Check a mongodb+srv hostname: resolve SRV targets and validate every one. */
export async function assertSrvAllowed(host: string) {
  if (!hostAllowedByList(host)) throw new NetworkPolicyError("This host is not on the allowed host list.");
  let recs: { name: string; port: number }[];
  try {
    recs = await dns.resolveSrv(`_mongodb._tcp.${host}`);
  } catch {
    throw new NetworkPolicyError(`SRV record for "${host}" could not be resolved.`);
  }
  for (const r of recs) {
    assertPort(r.port);
    await resolveAllowedHostIgnoringList(r.name);
  }
}

async function resolveAllowedHostIgnoringList(host: string) {
  const saved = process.env.DATADOCK_ALLOWED_HOSTS;
  // SRV targets live under the provider domain (e.g. *.mongodb.net); the allow-list applies to the SRV name itself.
  process.env.DATADOCK_ALLOWED_HOSTS = "";
  try {
    return await resolveAllowedHost(host);
  } finally {
    process.env.DATADOCK_ALLOWED_HOSTS = saved;
  }
}

/** Never let a user point DataDock at its own metadata database. */
export function isAppDatabase(host: string, port: number, database: string): boolean {
  const url = process.env.DATABASE_URL;
  if (!url) return false;
  try {
    const u = new URL(url);
    const appDb = decodeURIComponent(u.pathname.replace(/^\//, ""));
    const appPort = Number(u.port || 5432);
    const loop = (x: string) => ["localhost", "127.0.0.1", "::1", "[::1]"].includes(x.toLowerCase());
    const sameHost = u.hostname.toLowerCase() === host.toLowerCase() || (loop(u.hostname) && loop(host));
    return sameHost && appPort === port && appDb === database;
  } catch {
    return false;
  }
}

export interface ParsedMongoUri {
  scheme: "mongodb" | "mongodb+srv";
  username: string;
  password: string;
  hosts: { host: string; port: number }[];
  database: string;
  options: string;
}

export function parseMongoUri(uri: string): ParsedMongoUri {
  const m = /^(mongodb(?:\+srv)?):\/\/(?:([^:@/]+)(?::([^@/]*))?@)?([^/?]+)(?:\/([^?]*))?(?:\?(.*))?$/.exec(uri.trim());
  if (!m) throw new NetworkPolicyError("That is not a valid MongoDB connection string (expected mongodb:// or mongodb+srv://).");
  const scheme = m[1] as ParsedMongoUri["scheme"];
  const hosts = m[4].split(",").map((h) => {
    const idx = h.lastIndexOf(":");
    if (idx > 0 && !h.endsWith("]")) return { host: h.slice(0, idx), port: Number(h.slice(idx + 1)) };
    return { host: h, port: 27017 };
  });
  return {
    scheme,
    username: m[2] ? decodeURIComponent(m[2]) : "",
    password: m[3] ? decodeURIComponent(m[3]) : "",
    hosts,
    database: m[5] ? decodeURIComponent(m[5]) : "",
    options: m[6] ?? "",
  };
}

export async function assertMongoUriAllowed(parsed: ParsedMongoUri) {
  if (parsed.scheme === "mongodb+srv") {
    if (parsed.hosts.length !== 1) throw new NetworkPolicyError("mongodb+srv URIs must contain exactly one host.");
    await assertSrvAllowed(parsed.hosts[0].host);
    return;
  }
  for (const h of parsed.hosts) {
    assertPort(h.port);
    await resolveAllowedHost(h.host);
  }
}
