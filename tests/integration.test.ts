/**
 * Integration tests against REAL databases. Each suite runs only when its connection settings are present:
 *   IT_PG_URL=postgresql://user:pass@127.0.0.1:5432/dbname
 *   IT_MYSQL_URL=mysql://user:pass@127.0.0.1:3306/dbname      (MySQL or MariaDB)
 *   IT_MONGO_URI=mongodb://127.0.0.1:27017/datadock_it
 * `docker compose -f docker-compose.test.yml up -d` provides all three.
 */
import { afterAll, describe, expect, it } from "vitest";
import { MongoAdapter } from "../src/server/adapters/mongo";
import { MySqlAdapter } from "../src/server/adapters/mysql";
import { PgAdapter } from "../src/server/adapters/pg";
import type { ConnConfig, DatabaseAdapter } from "../src/server/adapters/types";

const parse = (u: string, provider: "postgres" | "mysql" | "mariadb"): ConnConfig => {
  const x = new URL(u);
  return { provider, host: x.hostname, port: Number(x.port), database: x.pathname.slice(1), username: decodeURIComponent(x.username), password: decodeURIComponent(x.password), ssl: "disable" };
};

function relationalSuite(name: string, make: () => DatabaseAdapter, provider: "postgres" | "mysql" | "mariadb") {
  describe(name, () => {
    const a = make();
    const T = `dd_it_${Date.now()}`;
    const R = `${T}_ref`;
    const q = (s: string) => (provider === "postgres" ? `"${s}"` : `\`${s}\``);
    afterAll(async () => {
      await a.runDdl([`DROP TABLE IF EXISTS ${q(T)}`]).catch(() => {});
      await a.runDdl([`DROP TABLE IF EXISTS ${q(R)}`]).catch(() => {});
      await a.disconnect();
    });
    it("connects and reports version/latency", async () => {
      const r = await a.testConnection();
      expect(r.ok).toBe(true);
      expect(r.serverVersion.length).toBeGreaterThan(3);
    });
    it("rejects bad credentials with a clear error", async () => {
      const bad = provider === "postgres" ? new PgAdapter({ ...parse(process.env.IT_PG_URL!, provider), password: "nope" }) : new MySqlAdapter({ ...parse(process.env.IT_MYSQL_URL!, provider), password: "nope" }, provider);
      await expect(bad.testConnection()).rejects.toBeTruthy();
      await bad.disconnect();
    });
    it("creates a table, discovers its structure and relationships", async () => {
      const id = provider === "postgres" ? "id serial PRIMARY KEY" : "id int AUTO_INCREMENT PRIMARY KEY";
      await a.runDdl([`CREATE TABLE ${q(T)} (${id}, name varchar(50) NOT NULL, qty int, meta ${provider === "postgres" ? "jsonb" : "json"})`]);
      const s = await a.getStructure({ name: T });
      expect(s.primaryKey).toEqual(["id"]);
      expect(s.columns.map((c) => c.name)).toEqual(["id", "name", "qty", "meta"]);
      expect(s.columns.find((c) => c.name === "name")?.required).toBe(true);
      expect((await a.listObjects()).some((o) => o.name === T)).toBe(true);
      await a.runDdl([
        `CREATE TABLE ${q(R)} (id int PRIMARY KEY, label varchar(50) NOT NULL)`,
        `ALTER TABLE ${q(T)} ADD COLUMN ref_id int`,
        `ALTER TABLE ${q(T)} ADD CONSTRAINT ${q(`${T}_ref_fk`)} FOREIGN KEY (ref_id) REFERENCES ${q(R)}(id)`,
      ]);
      const withRelationship = await a.getRecords({ name: T }, { page: 1, pageSize: 1, sort: [], filters: [], match: "all" });
      expect(withRelationship.foreignKeys?.[0]).toMatchObject({ columns: ["ref_id"], refTable: R, refColumns: ["id"] });
    });
    it("inserts, reads with filter/sort/pagination, updates and deletes", async () => {
      const first = await a.insertRecord({ name: T }, { name: "item 1", qty: 1, meta: { n: 1 } });
      expect(first.key?.id).toBeDefined();
      for (let i = 2; i <= 7; i++) await a.insertRecord({ name: T }, { name: `item ${i}`, qty: i, meta: { n: i } });
      const page = await a.getRecords({ name: T }, { page: 2, pageSize: 3, sort: [{ column: "qty", dir: "desc" }], filters: [], match: "all" });
      expect(page.total).toBe(7);
      expect(page.rows.map((r) => Number(r.qty))).toEqual([4, 3, 2]);
      const f = await a.getRecords({ name: T }, { page: 1, pageSize: 50, sort: [], filters: [{ column: "name", op: "contains", value: "item 3" }], match: "all" });
      expect(f.total).toBe(1);
      const key = f.keys[0]!;
      await a.updateRecord({ name: T }, key, { qty: 99 });
      const u = await a.getRecords({ name: T }, { page: 1, pageSize: 50, sort: [], filters: [{ column: "qty", op: "eq", value: "99" }], match: "all" });
      expect(u.total).toBe(1);
      expect((await a.deleteRecords({ name: T }, [key])).affected).toBe(1);
      expect((await a.getRecords({ name: T }, { page: 1, pageSize: 50, sort: [], filters: [], match: "all" })).total).toBe(6);
    });
    it("resists SQL injection through filter values and column names", async () => {
      const r = await a.getRecords({ name: T }, { page: 1, pageSize: 5, sort: [], filters: [{ column: "name", op: "eq", value: `x' OR '1'='1` }], match: "all" });
      expect(r.total).toBe(0);
      await expect(a.getRecords({ name: T }, { page: 1, pageSize: 5, sort: [{ column: "name; drop table x", dir: "asc" }], filters: [{ column: "zzz", op: "eq", value: "1" }], match: "all" })).rejects.toBeTruthy();
    });
    it("enforces read-only execution at the database level", async () => {
      const ok = await a.executeQuery(`SELECT COUNT(*) AS n FROM ${q(T)}`, { mode: "read", limit: 100, timeoutMs: 10_000 });
      expect(Number(ok.rows[0][0])).toBe(6);
      await expect(a.executeQuery(`DELETE FROM ${q(T)}`, { mode: "read", limit: 100, timeoutMs: 10_000 })).rejects.toBeTruthy();
      expect((await a.getRecords({ name: T }, { page: 1, pageSize: 5, sort: [], filters: [], match: "all" })).total).toBe(6);
    });
    it("rolls back dry runs and truncates at the row limit", async () => {
      const r = await a.executeQuery(`DELETE FROM ${q(T)} WHERE qty < 100`, { mode: "write", limit: 100, timeoutMs: 10_000, dryRun: true });
      expect(r.rolledBack).toBe(true);
      expect((await a.getRecords({ name: T }, { page: 1, pageSize: 5, sort: [], filters: [], match: "all" })).total).toBe(6);
      const t = await a.executeQuery(`SELECT * FROM ${q(T)}`, { mode: "read", limit: 2, timeoutMs: 10_000 });
      expect(t.rows).toHaveLength(2);
      expect(t.truncated).toBe(true);
    });
    it("provides a change fingerprint for live updates", async () => {
      const f1 = await a.fingerprint();
      await a.insertRecord({ name: T }, { name: "fp", qty: 1 });
      await new Promise((r) => setTimeout(r, 1500));
      expect(await a.fingerprint()).not.toBe(f1);
    });
  });
}

if (process.env.IT_PG_URL) relationalSuite("PostgreSQL adapter", () => new PgAdapter(parse(process.env.IT_PG_URL!, "postgres")), "postgres");
if (process.env.IT_MYSQL_URL) {
  const prov = (process.env.IT_MYSQL_PROVIDER as "mysql" | "mariadb") ?? "mysql";
  relationalSuite(`${prov} adapter`, () => new MySqlAdapter(parse(process.env.IT_MYSQL_URL!, prov), prov), prov);
}

if (process.env.IT_MONGO_URI) {
  describe("MongoDB adapter", () => {
    const uri = process.env.IT_MONGO_URI!;
    const a = new MongoAdapter({ provider: "mongodb", host: "x", port: 0, database: "", username: "", password: "", ssl: "disable", uri });
    const C = `dd_it_${Date.now()}`;
    afterAll(async () => {
      await a.dropCollection(C).catch(() => {});
      await a.disconnect();
    });
    it("connects", async () => expect((await a.testConnection()).ok).toBe(true));
    it("inserts, queries, updates and deletes documents", async () => {
      for (let i = 1; i <= 7; i++) await a.insertRecord({ name: C }, { name: `item ${i}`, qty: i, tags: ["a"], meta: { n: i } });
      const s = await a.getStructure({ name: C });
      expect(s.columns.find((c) => c.name === "qty")?.kind).toBe("integer");
      const page = await a.getRecords({ name: C }, { page: 2, pageSize: 3, sort: [{ column: "qty", dir: "desc" }], filters: [], match: "all" });
      expect(page.total).toBe(7);
      expect(page.rows.map((r) => r.qty)).toEqual([4, 3, 2]);
      const f = await a.getRecords({ name: C }, { page: 1, pageSize: 10, sort: [], filters: [{ column: "qty", op: "gte", value: "6" }], match: "all" });
      expect(f.total).toBe(2);
      await a.updateRecord({ name: C }, f.keys[0]!, { qty: 100 }, ["tags"]);
      const u = await a.getRecords({ name: C }, { page: 1, pageSize: 10, sort: [], filters: [{ column: "qty", op: "eq", value: "100" }], match: "all" });
      expect(u.total).toBe(1);
      expect(u.rows[0].tags).toBeUndefined();
      expect((await a.deleteRecords({ name: C }, [u.keys[0]!])).affected).toBe(1);
    });
    it("runs find/aggregate in read mode and refuses writes", async () => {
      const r = await a.executeQuery(JSON.stringify({ collection: C, operation: "aggregate", pipeline: [{ $group: { _id: null, n: { $sum: 1 } } }] }), { mode: "read", limit: 100, timeoutMs: 10_000 });
      expect(r.rows[0][1]).toBe(6);
      await expect(a.executeQuery(JSON.stringify({ collection: C, operation: "deleteMany", filter: {} }), { mode: "read", limit: 100, timeoutMs: 10_000 })).rejects.toBeTruthy();
      await expect(a.executeQuery(JSON.stringify({ collection: C, operation: "find", filter: { $where: "1" } }), { mode: "read", limit: 100, timeoutMs: 10_000 })).rejects.toBeTruthy();
    });
  });
}
