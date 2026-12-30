import { describe, expect, it, beforeAll } from "vitest";
import { analyzeSql, splitStatements } from "../src/server/adapters/sqlsafety";
import { analyzeMongoSpec } from "../src/server/adapters/mongo-safety";
import { classifyIp, parseMongoUri } from "../src/server/netguard";
import { decryptJson, encryptJson } from "../src/server/crypto";
import { redactStatement } from "../src/server/redact";
import { scrub, explainDbError } from "../src/server/errors";
import { buildDdl, ddlOp } from "../src/server/ddl";

beforeAll(() => {
  process.env.DATADOCK_ENCRYPTION_KEY = "00".repeat(32);
});

describe("SQL classification", () => {
  it("treats SELECT/EXPLAIN/SHOW as reads", () => {
    for (const s of ["select 1", "  SELECT * from t -- c", "show tables", "explain select 1", "with a as (select 1) select * from a"]) expect(analyzeSql(s).klass).toBe("read");
  });
  it("detects writes hidden in CTEs and SELECT INTO", () => {
    expect(analyzeSql("with d as (delete from t returning *) select * from d").klass).toBe("dml");
    expect(analyzeSql("select * into backup from t").klass).toBe("dml");
    expect(analyzeSql("explain analyze delete from t").klass).toBe("dml");
  });
  it("flags destructive statements and missing WHERE", () => {
    expect(analyzeSql("delete from t").missingWhere).toBe(true);
    expect(analyzeSql("delete from t where id = 1").missingWhere).toBe(false);
    expect(analyzeSql("drop table t").destructive).toBe(true);
    expect(analyzeSql("truncate t").klass).toBe("ddl");
  });
  it("rejects multiple statements and ignores semicolons in strings/comments", () => {
    expect(analyzeSql("select 1; drop table t").error).toBeTruthy();
    expect(splitStatements("select ';' as a; -- x;\nselect 2")).toHaveLength(2);
    expect(analyzeSql("select ';drop table t;' as a").error).toBeUndefined();
  });
  it("rejects unrecognised commands", () => {
    expect(analyzeSql("selec 1").error).toBeTruthy();
  });
  it("does not let keywords inside literals change the class", () => {
    expect(analyzeSql("select 'delete from t' as x").klass).toBe("read");
  });
});

describe("MongoDB operation validation", () => {
  it("allows plain finds and flags writes", () => {
    expect(analyzeMongoSpec({ collection: "a", operation: "find", filter: {} }).write).toBe(false);
    expect(analyzeMongoSpec({ collection: "a", operation: "deleteMany", filter: {} }).destructive).toBe(true);
  });
  it("blocks server-side JavaScript and write stages in reads", () => {
    expect(analyzeMongoSpec({ collection: "a", operation: "find", filter: { $where: "1" } }).error).toBeTruthy();
    expect(analyzeMongoSpec({ collection: "a", operation: "aggregate", pipeline: [{ $group: { _id: 1, f: { $function: {} } } }] }).error).toBeTruthy();
    expect(analyzeMongoSpec({ collection: "a", operation: "aggregate", pipeline: [{ $out: "x" }] }).write).toBe(true);
    expect(analyzeMongoSpec({ collection: "system.users", operation: "find" }).error).toBeTruthy();
  });
});

describe("network guard", () => {
  it("classifies addresses", () => {
    expect(classifyIp("169.254.169.254")).toBe("blocked");
    expect(classifyIp("127.0.0.1")).toBe("private");
    expect(classifyIp("10.1.2.3")).toBe("private");
    expect(classifyIp("192.168.1.1")).toBe("private");
    expect(classifyIp("::1")).toBe("private");
    expect(classifyIp("::ffff:169.254.169.254")).toBe("blocked");
    expect(classifyIp("8.8.8.8")).toBe("public");
  });
  it("parses MongoDB URIs", () => {
    const p = parseMongoUri("mongodb+srv://u%40x:p%3Aw@cluster0.abc.mongodb.net/shop?retryWrites=true");
    expect(p.username).toBe("u@x");
    expect(p.password).toBe("p:w");
    expect(p.database).toBe("shop");
    expect(parseMongoUri("mongodb://a:1,b:2/db").hosts).toHaveLength(2);
    expect(() => parseMongoUri("http://x")).toThrow();
  });
});

describe("credential encryption", () => {
  it("round-trips and binds to the owner id", () => {
    const enc = encryptJson({ password: "s3cret" }, "conn-1");
    expect(enc).not.toContain("s3cret");
    expect(decryptJson<{ password: string }>(enc, "conn-1").password).toBe("s3cret");
    expect(() => decryptJson(enc, "conn-2")).toThrow();
  });
  it("detects tampering", () => {
    const enc = encryptJson({ a: 1 }, "x").split(":");
    enc[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptJson(enc.join(":"), "x")).toThrow();
  });
});

describe("logging hygiene", () => {
  it("redacts credentials in URIs and sensitive literals", () => {
    expect(redactStatement("select 'mongodb://user:pass@host/db'")).not.toContain("pass");
    expect(redactStatement("update users set password = 'hunter2' where id = 1")).not.toContain("hunter2");
    expect(scrub("failed postgres://bob:topsecret@db/x", ["topsecret"])).not.toContain("topsecret");
  });
  it("explains common driver errors", () => {
    expect(explainDbError({ code: "ECONNREFUSED" }).message).toMatch(/refused/);
    expect(explainDbError({ code: "23505" }).message).toMatch(/unique/);
  });
  it("explains wrapped driver errors without exposing query parameters", () => {
    const cause = Object.assign(new Error('relation "users" does not exist'), { code: "42P01" });
    const explained = explainDbError({
      message: "Failed query: select from users params: person@example.com",
      cause,
    });
    expect(explained.code).toBe("42P01");
    expect(explained.message).toMatch(/table or view does not exist/i);
    expect(explained.message).not.toContain("person@example.com");
  });
});

describe("DDL generation", () => {
  it("quotes identifiers and escapes defaults", () => {
    const op = ddlOp.parse({ op: "createTable", table: "notes", columns: [{ name: "body", type: { type: "text" }, default: { kind: "string", value: "it's" } }] });
    const sql = buildDdl("postgres", op)[0];
    expect(sql).toContain('"public"."notes"');
    expect(sql).toContain("'it''s'");
  });
  it("rejects hostile identifiers and unknown types", () => {
    expect(ddlOp.safeParse({ op: "createTable", table: "a; drop table b", columns: [{ name: "id", type: { type: "integer" } }] }).success).toBe(false);
    const op = ddlOp.parse({ op: "createTable", table: "t", columns: [{ name: "id", type: { type: "integer; drop" } }] });
    expect(() => buildDdl("postgres", op)).toThrow();
  });
});
