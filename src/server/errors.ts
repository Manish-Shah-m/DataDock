/** Translate low-level driver errors into explanations a human can act on, without leaking credentials. */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public hint?: string,
    public code?: string,
  ) {
    super(message);
  }
}

export interface Explained {
  message: string;
  hint?: string;
  code?: string;
  /** 1-based character position for SQL syntax errors when the driver reports it. */
  position?: number;
}

export function scrub(text: string, secrets: (string | undefined)[] = []): string {
  let out = text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]+)(:[^@/\s]*)?@/gi, "$1***@");
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("***");
  return out;
}

type Anyish = { code?: string | number; message?: string; errno?: number; sqlMessage?: string; position?: string; codeName?: string; name?: string; cause?: unknown };

export function explainDbError(err: unknown, secrets: (string | undefined)[] = []): Explained {
  if (err instanceof ApiError) return { message: err.message, hint: err.hint, code: err.code };
  let cause = err;
  const seen = new Set<object>();
  while (cause !== null && typeof cause === "object" && "cause" in cause && !seen.has(cause)) {
    seen.add(cause);
    const nestedCause = (cause as Anyish).cause;
    if (nestedCause === undefined) break;
    cause = nestedCause;
  }
  const e = (cause ?? {}) as Anyish;
  const raw = scrub(String(e.sqlMessage ?? e.message ?? cause ?? "Unknown error"), secrets);
  const code = e.code !== undefined ? String(e.code) : undefined;
  const out = (message: string, hint?: string): Explained => ({
    message,
    hint,
    code,
    position: e.position ? Number(e.position) : undefined,
  });

  switch (code) {
    case "ECONNREFUSED":
      return out("The server refused the connection.", "Check that the database is running and that the host and port are correct.");
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return out("The host name could not be resolved.", "Check the host spelling and your network or DNS settings.");
    case "ETIMEDOUT":
    case "ECONNRESET":
    case "PROTOCOL_CONNECTION_LOST":
      return out("The connection timed out or was dropped.", "A firewall or security group may be blocking the port, or the server is overloaded.");
    case "28P01":
    case "28000":
    case "ER_ACCESS_DENIED_ERROR":
    case "1045":
      return out("Authentication failed. The username or password is incorrect.", "Re-enter your credentials. For managed services, confirm the user is allowed to connect from this host.");
    case "3D000":
    case "ER_BAD_DB_ERROR":
      return out("That database does not exist on the server.", "Check the database name, or connect without one to list the available databases.");
    case "42P01":
    case "ER_NO_SUCH_TABLE":
      return out("The table or view does not exist.", "Check spelling and schema. Use the Database Explorer to see what is available.");
    case "42703":
    case "ER_BAD_FIELD_ERROR":
      return out("A referenced column does not exist.", "Open the table structure in the Explorer to see the exact column names.");
    case "42601":
    case "ER_PARSE_ERROR":
      return out("There is a syntax error in the statement.", "Check commas, parentheses and keyword spelling near the position reported.");
    case "42501":
    case "ER_TABLEACCESS_DENIED_ERROR":
      return out("The database user does not have permission to do that.", "Ask an administrator to grant the required privilege, or use a different user.");
    case "23505":
    case "ER_DUP_ENTRY":
      return out("A record with the same unique value already exists.", "Change the value that must be unique, or update the existing record instead.");
    case "23503":
    case "ER_ROW_IS_REFERENCED_2":
    case "ER_NO_REFERENCED_ROW_2":
      return out("The change violates a foreign-key relationship.", "Another table references this record, or the referenced record does not exist.");
    case "23502":
    case "ER_BAD_NULL_ERROR":
      return out("A required (NOT NULL) value is missing.", "Fill in every required field.");
    case "22P02":
    case "22007":
    case "22003":
    case "ER_TRUNCATED_WRONG_VALUE":
    case "ER_TRUNCATED_WRONG_VALUE_FOR_FIELD":
      return out("A value does not match the column's data type.", "Check numbers, dates, UUIDs and JSON for formatting mistakes.");
    case "57014":
    case "ER_QUERY_INTERRUPTED":
    case "3024":
      return out("The query was cancelled because it exceeded the time limit.", "Add filters or a LIMIT, or create an index on the columns you filter by.");
    case "25006":
      return out("The connection is read-only, so the write was blocked by the database.", "Enable write access on the connection (admin only) to modify data.");
    case "40P01":
    case "ER_LOCK_DEADLOCK":
    case "ER_LOCK_WAIT_TIMEOUT":
      return out("The operation was blocked by another transaction (lock or deadlock).", "Wait a moment and retry.");
    case "11000":
      return out("A document with the same unique key already exists.", "Change the value of the unique field or the _id.");
    case "13":
      return out("The MongoDB user is not authorized for this operation.", "Grant the user the necessary role (for example readWrite) on this database.");
    case "18":
      return out("MongoDB authentication failed.", "Check the username, password and the authSource (usually 'admin').");
  }
  if (e.name === "MongoServerSelectionError")
    return out("Could not reach a MongoDB server.", "Check the host, port, network access rules (for Atlas: the IP access list) and TLS options.");
  if (e.name === "MongoParseError" || e.name === "MongoAPIError") return out(raw, "Review the connection string format.");
  if (/self[- ]signed|certificate|SSL|TLS/i.test(raw))
    return out("The TLS/SSL handshake failed.", "Switch the SSL mode, or provide a server with a valid certificate.");
  if (/does not support SSL|server does not support/i.test(raw)) return out("The server does not support SSL.", "Set SSL to 'disable' for this server.");
  if (/no pg_hba.conf entry/i.test(raw)) return out("The server rejected this client address or SSL mode.", "Adjust pg_hba.conf or change the SSL option.");
  if (/timeout/i.test(raw)) return out("The operation timed out.", "Check network reachability and try again.");
  return out(raw.length > 400 ? raw.slice(0, 400) + "…" : raw);
}
