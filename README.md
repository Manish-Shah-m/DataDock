# DataDock — Your Databases. One Workspace. Complete Control.

## Introduction
DataDock is a visual database management platform. Connect PostgreSQL, MySQL, MariaDB and MongoDB, then explore, edit, query, diagram and chart them from one authenticated workspace. It exists because most database tools are either terminal-first or visually dated: DataDock offers a spreadsheet-like editor for people who don't want to write SQL, and a Monaco-based query studio for people who do — both working on the same live data.

AI is an **optional** productivity feature (natural-language → query *proposals*). It is never required and never executes anything on its own.

## Project Objective
Make database management accessible, graphical and intelligent without hiding the power of the database: safe-by-default visual CRUD, a real developer workspace, honest per-provider capabilities, and security designed in from the start (encrypted credentials, server-side connections, strict authorization, outbound network policy).

## Key Features

Legend: ✅ implemented and verified in this repo · 🧪 implemented but **not** yet run against a live server of that type · 🗺 planned.

| Area | Status | Notes |
|---|---|---|
| Authentication (register, login, logout, password reset, sessions, profile) | ✅ | bcrypt (cost 12), opaque DB-backed sessions, HttpOnly cookie, rate limits |
| Workspaces, roles (admin / editor / viewer), add members by email | ✅ | Connection ownership enforced on every request |
| Connections: wizard, test, save, rotate credentials, delete | ✅ PostgreSQL, ✅ MongoDB, 🧪 MySQL/MariaDB | Credentials AES‑256‑GCM encrypted |
| Connection health & activity (status, latency, last successful query, active DB, recent operations, execution-time chart) | ✅ | Overview page, top bar, SSE heartbeat |
| Database Explorer (databases, schemas, tables, views, collections, columns, PK/FK, indexes, constraints, stats, search, context menu) | ✅ PG/Mongo, 🧪 MySQL | Always read live; nothing hardcoded |
| Visual Data Editor (grid, inline edit, add/edit forms, type-aware editors, foreign-key dropdowns, generated-key feedback, multi-select, delete confirmation, sort, filters, search, column resize/hide, keyboard navigation, pagination, unsaved-changes bar) | ✅ PG/Mongo, 🧪 MySQL | |
| SQL editor (Monaco, formatting, schema autocomplete, syntax sanity check, tabs, history, saved queries) | ✅ | Falls back to a textarea if the Monaco CDN is unreachable |
| MongoDB workspace (filter / projection / sort / pipeline / insert / update / delete, examples) | ✅ | Separate from SQL; `$where`/`$function` blocked |
| Execution safety (read-only transactions, confirmation, dry run/rollback where truly possible, timeouts, row limits) | ✅ | See [Security](#security-considerations) |
| AI assistant (generate, explain, explain error, improve, summarize) | ✅ code path; needs your `AI_API_KEY` | Proposals are validated and never auto‑executed |
| Schema Designer (React Flow ERD, drag/zoom/pan/search, PNG/Mermaid/JSON export; create table, add/modify/drop column, indexes, FKs, constraints) | ✅ PG, 🧪 MySQL, ✅ Mongo (collections/indexes) | Previews exact SQL; requires confirmation |
| Visualization (bar, line, area, pie, scatter, distribution, summary; saved charts; dashboards with reorder/resize/filters/export) | ✅ | Always computed from live read-only queries |
| Real-time updates | ✅ PG (txn‑counter polling), ✅ Mongo (change streams on replica sets, else polling), 🧪 MySQL (counter polling) | Mechanism is shown in the UI |
| Import (CSV/JSON: preview, type detection, mapping, validation, batches, summary) / Export (CSV/JSON/SQL, filtered) | ✅ | SQL *file import* is deliberately not supported |
| Activity & history, audit log | ✅ | Credentials/sensitive literals redacted |
| Light / dark themes, responsive shell, command palette (Ctrl/⌘ K) | ✅ | |
| MySQL binlog CDC, Postgres LISTEN/NOTIFY triggers, SMTP invitations, Redis, multi-instance realtime | 🗺 | Not implemented |

**Deviations from the original brief:** the backend is a *Node.js service layer inside Next.js route handlers* (`src/server/`) rather than a separate FastAPI service; there is no Redis dependency (rate limiting and the realtime hub are in-process — run one instance, or add Redis before scaling out); schema migrations use `drizzle-kit push`.

## Technology Stack
- **Frontend:** Next.js 16 (App Router), React 19, TypeScript 5.9, Tailwind CSS 4, Lucide, TanStack Table 8.21, Monaco (`@monaco-editor/react`), Framer Motion, Recharts, `@xyflow/react` 13, `next-themes`, `sonner`, Geist fonts.
- **Backend (Node.js 22):** Next.js route handlers, `zod`, `bcryptjs`, Node `crypto`, Server‑Sent Events.
- **Database drivers:** `pg` 8, `mysql2` 3, `mongodb` 7.
- **Application database:** PostgreSQL 15+ via Drizzle ORM 0.45.
- **Tooling:** Vitest, Docker, Docker Compose, GitHub Actions.

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React UI] -- HTTPS + cookie --> N[Next.js route handlers<br/>src/app/api]
  B -- SSE --> N
  N --> A[Auth / RBAC / CSRF / rate limit]
  A --> S[Service layer<br/>src/server]
  S --> AD{Adapter factory<br/>+ network guard}
  AD --> PG[PgAdapter] --> UPG[(User PostgreSQL)]
  AD --> MY[MySqlAdapter] --> UMY[(User MySQL / MariaDB)]
  AD --> MO[MongoAdapter] --> UMO[(User MongoDB)]
  S --> APP[(DataDock app DB<br/>PostgreSQL + Drizzle)]
  S --> AI[Optional OpenAI-compatible API]
```

- **Frontend:** client components under `src/app/(app)` and `src/components`. All data flows through `/api/*`; the browser never receives credentials or connection strings.
- **Backend:** each route is wrapped by `api()` (`src/server/http.ts`): session auth, same-origin (CSRF) check, rate limiting, zod validation, uniform error mapping.
- **Database adapters:** the `DatabaseAdapter` interface (`src/server/adapters/types.ts`) covers `testConnection, listDatabases, listSchemas, listObjects, getStructure, getRecords, insertRecord, updateRecord, deleteRecords, executeQuery, getIndexes, getRelationships, getSchemaGraph, getStatistics, fingerprint, watch, runDdl`. `PgAdapter` and `MySqlAdapter` share `SqlBase`; `MongoAdapter` is separate. No ORM is forced on user databases.
- **Application database:** users, sessions, password resets, workspaces, members, connections (encrypted secret), query history, saved queries, visualizations, dashboards, audit log (`src/db/schema.ts`). Separate from any connected database; DataDock refuses to connect to its own metadata DB.
- **Authentication & authorization:** every connection route calls `loadConnection(id, user, minRole)`; callers must be members of the connection's workspace with a sufficient role, otherwise 404 (existence is not revealed).
- **Real-time:** `src/server/realtime.ts` keeps one hub per connection — Mongo Change Streams when supported, otherwise polling (PostgreSQL `txid_snapshot_xmax`, MySQL/MariaDB `Com_insert/update/delete/replace`, Mongo `serverStatus`/`dbStats`). Changes made through DataDock are pushed instantly. Delivery to the browser is SSE (`/api/connections/:id/events`).

## Folder Structure
```
src/
  app/
    (auth)/             login, register, forgot, reset
    (app)/              authenticated shell + pages: overview, connections, explorer, data, query, schema, visualize, activity, settings
    api/                route handlers (auth, connections/[id]/{meta,records,query,ddl,import,export,chart,events}, history, dashboards, ai, …)
  components/           ui.tsx primitives, shell/, data/ (grid, forms, import), query/ (Monaco, results), schema/, viz/
  db/                   Drizzle client + application schema
  lib/                  browser helpers (api client, cell parsing, formatting)
  server/               auth, crypto, netguard, http wrapper, connections, query-service, realtime, ddl, ai, audit/redact
    adapters/           pg.ts, mysql.ts, mongo.ts, sql-base.ts, sqlsafety.ts, mongo-safety.ts
tests/                  unit + integration tests (Vitest)
docker-compose.yml      DataDock + metadata PostgreSQL (+ optional sample databases)
docker-compose.test.yml disposable databases for integration tests
drizzle.prod.config.ts  schema push config reading DATABASE_URL
```

## Prerequisites
| Tool | Version used |
|---|---|
| Node.js / npm | 22.x / 10.x |
| PostgreSQL (application DB) | 15 (14–16 should work) |
| MongoDB (optional, to connect to) | 7.0 standalone verified |
| MySQL 8.4 / MariaDB 11 (optional) | adapters implemented; verify with `docker-compose.test.yml` |
| Docker + Compose (optional) | 24+ |
| Git | any |

Python is **not** required.

## Installation Guide
```bash
git clone <repository-url> datadock
cd datadock
npm ci
```
(The same commands work in Windows PowerShell.)

## Environment Configuration
```bash
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
```
| Variable | Required | Secret | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | **yes** | DataDock's own PostgreSQL |
| `DATADOCK_ENCRYPTION_KEY` | yes | **yes — never commit; back it up** | 32‑byte (64 hex chars) key for AES‑256‑GCM credential encryption. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Losing it makes saved connections unreadable |
| `DATADOCK_ALLOW_PRIVATE_HOSTS` | no (`false`) | no | Allow loopback/RFC1918 database hosts. Link‑local/metadata IPs are always blocked |
| `DATADOCK_ALLOWED_HOSTS` | no | no | Comma list (supports `*.suffix`); if set, only these hosts can be connected to |
| `DATADOCK_ALLOWED_ORIGINS` | no | no | Extra browser origins accepted for state-changing requests |
| `DATADOCK_QUERY_TIMEOUT_MS`, `DATADOCK_MAX_ROWS` | no | no | Query timeout (30000) and row cap (10000) |
| `DATADOCK_DEV_RESET_LINKS` | no | no | `true` returns/prints password‑reset links (no SMTP is bundled). **Never in production** |
| `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` | no | **`AI_API_KEY` yes** | Any OpenAI‑compatible chat‑completions API |

## First-Time Setup
```bash
# 1. Create the application database
createdb -U postgres datadock
#    PowerShell: & "C:\Program Files\PostgreSQL\16\bin\createdb.exe" -U postgres datadock

# 2. Edit .env: DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/datadock and DATADOCK_ENCRYPTION_KEY=<64 hex chars>

# 3. Apply the schema
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/datadock npx drizzle-kit push --config drizzle.prod.config.ts
#    PowerShell: $env:DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/datadock"; npx drizzle-kit push --config drizzle.prod.config.ts

# 4. Start
npm run dev
```
Open <http://localhost:3000>, register (a personal workspace is created) and add a connection.

## Running the Application
- Development: `npm run dev` → port **3000** (`npm run dev -- -p 3100` if busy).
- Production: `npm run build && npm start` (`PORT=8080 npm start` to change port).
Frontend and backend are one process. Health check: `GET /api/health`.

## Docker Setup
```bash
export DATADOCK_ENCRYPTION_KEY=$(openssl rand -hex 32)
docker compose up -d                       # DataDock + metadata PostgreSQL → http://localhost:3000
docker compose --profile sample up -d      # also start sample MySQL, MariaDB, MongoDB
docker compose logs -f datadock
docker compose down                        # add -v to delete data
```
Services: `app-db` (PostgreSQL 16 for DataDock's own data), `datadock` (builds the image, applies the schema, serves on 3000), optional `sample-mysql`, `sample-mariadb`, `sample-mongo` (connect to them from the UI using those host names; compose sets `DATADOCK_ALLOW_PRIVATE_HOSTS=true`). The Docker files are provided but were not built in the authoring sandbox (no Docker daemon).

## Connecting Databases
| Provider | Example |
|---|---|
| PostgreSQL | host `127.0.0.1`, port `5432`, db `shop`, user `app`, password `example-password` — or `postgresql://app:example-password@127.0.0.1:5432/shop` |
| MySQL / MariaDB | host `127.0.0.1`, port `3306`, user `app`, password `example-password` — or `mysql://app:example-password@127.0.0.1:3306/shop` |
| MongoDB (local) | `mongodb://127.0.0.1:27017/shop` or `mongodb://app:example-password@127.0.0.1:27017/shop?authSource=admin` |
| MongoDB Atlas | `mongodb+srv://app:example-password@cluster0.example.mongodb.net/shop` (add DataDock's server IP to the Atlas IP access list) |

New connections start **read-only** inside DataDock until a workspace admin enables writes. For defence in depth, give DataDock a read-only database user whenever writes aren't needed.

## API Documentation
All endpoints need the `dd_session` cookie (except auth) and JSON bodies; errors look like `{ "error", "hint?", "code?" }`.
- `POST /api/auth/register | login | logout | forgot | reset`
- `GET/PATCH /api/me`, `POST /api/me/password`, `POST /api/workspaces`, `POST /api/workspaces/active`, `GET/POST/PATCH/DELETE /api/workspaces/:id/members`
- `GET/POST /api/connections`, `POST /api/connections/test`, `GET /api/connections/health`, `GET/PATCH/DELETE /api/connections/:id` (PATCH: `name`, `readOnly`, `rotate{username,password,uri}`)
- `GET /api/connections/:id/meta?kind=databases|objects|structure|graph|stats[&database=&schema=&table=]`
- `GET /api/connections/:id/records?table=&schema=&database=&page=&pageSize=&sort=[{column,dir}]&filters=[{column,op,value}]&match=all|any&search=` → `{columns, rows, keys, total, totalExact, editable}`; `POST` insert `{ref, values}`; `PATCH` `{ref, key, values, unset?}`; `DELETE` `{ref, keys, confirm: true}`
- `POST /api/connections/:id/query` `{language: "sql"|"mongo", statement, database?, confirm?, dryRun?, limit?}` → result, or `{requiresConfirmation: true, …}` for writes (resend with `confirm: true`)
- `POST /api/connections/:id/ddl` `{op, preview, confirm?}` · `GET …/export?format=csv|json|sql` · `POST …/import` (≤1000 rows per batch) · `POST …/chart` · `GET …/events` (SSE)
- `GET /api/history`, `GET /api/activity`, `/api/saved-queries`, `/api/visualizations`, `/api/dashboards`, `GET /api/overview`, `POST /api/ai`, `GET /api/health`

There is no generated OpenAPI/Swagger page (FastAPI is not used); request schemas are `zod` objects next to each route.

## Testing
```bash
npx vitest run tests/unit.test.ts                 # SQL/Mongo safety, network guard, crypto, redaction, DDL generation
docker compose -f docker-compose.test.yml up -d   # disposable real databases
IT_PG_URL=postgresql://postgres:test@127.0.0.1:55432/it \
IT_MYSQL_URL=mysql://root:test@127.0.0.1:53306/it \
IT_MONGO_URI=mongodb://127.0.0.1:57017/datadock_it \
npx vitest run                                     # + real-database integration tests
# MariaDB: IT_MYSQL_URL=mysql://root:test@127.0.0.1:53307/it IT_MYSQL_PROVIDER=mariadb
```
Integration suites cover connect / failed credentials, structure discovery, insert/update/delete, filtering/sorting/pagination, SQL-injection resistance, database-enforced read-only execution, dry-run rollback, row limits and change detection.

**Verified in the last run:** unit tests 16/16; PostgreSQL 15 and MongoDB 7 integration suites passed; an HTTP-level run against the production build covered registration, login, SSRF/app-DB/port rejection, encrypted credential storage, CRUD, confirmations, dry run, DDL preview/apply, import/export, charts, SSE, MongoDB CRUD/aggregation, cross-user isolation (404s) and CSRF rejection. **Not executed:** the MySQL/MariaDB suite (no server available in the authoring environment), Docker builds, and browser-driven UI tests (none exist yet).

## Deployment Guide
Vercel alone is **not** suitable: DataDock holds database connections, long-lived SSE streams and in-process state. Deploy the app as one container (Fly.io, Railway, Render, ECS, Cloud Run with min-instances=1, or a VM). A CDN may sit in front.
1. **PostgreSQL:** managed Postgres ≥ 14; create DB and user; `DATABASE_URL=…?sslmode=require`.
2. **Secrets:** generate `DATADOCK_ENCRYPTION_KEY` and store it in the platform secret manager.
3. **Build:** `docker build -t datadock .` (or `npm ci && npm run build`).
4. **Migrate:** `DATABASE_URL=… npx drizzle-kit push --config drizzle.prod.config.ts` (the Docker image does this on start).
5. **Run:** `npm start` on port 3000; run **one instance** until rate limiting and the realtime hub are moved to shared storage.
6. **HTTPS:** terminate TLS at the proxy and forward `X-Forwarded-Proto` and `X-Forwarded-Host`; the session cookie becomes `Secure` automatically on HTTPS.
7. **CORS:** UI and API are same-origin; cross-origin mutations are rejected. Add trusted origins only via `DATADOCK_ALLOWED_ORIGINS`.
8. **Network:** keep `DATADOCK_ALLOW_PRIVATE_HOSTS=false` unless your databases are on a private network; pin hosts with `DATADOCK_ALLOWED_HOSTS`; restrict container egress to needed database ports.
9. **Health checks:** `GET /api/health`.
10. **Redis:** not used currently.

## Troubleshooting
| Symptom | Fix |
|---|---|
| Connection refused | Wrong host/port or DB not listening. Inside Docker, `127.0.0.1` is the container — use the service name or `host.docker.internal` |
| Authentication failed | Re‑enter credentials; Mongo: check `authSource`; managed DBs: allow DataDock's IP |
| “Private and loopback addresses are disabled” | Set `DATADOCK_ALLOW_PRIVATE_HOSTS=true` (understand the SSRF trade‑off) |
| PostgreSQL 5432 / MySQL 3306 port in use | Change the host port mapping (e.g. `"55432:5432"`) or stop the other server (`lsof -i :5432`; PowerShell `netstat -ano | findstr 5432`) |
| MongoDB server selection error | Check URI, TLS, Atlas IP access list; `mongodb+srv` needs DNS SRV |
| `DATADOCK_ENCRYPTION_KEY is not set` / `DATABASE_URL is required` | Fill `.env`, restart |
| “Cross-origin request blocked” | Browser origin differs from `Host`; make the proxy forward `Host`/`X-Forwarded-Host` or add `DATADOCK_ALLOWED_ORIGINS` |
| Migration fails | Check `DATABASE_URL` reachability and `CREATE` privilege, then re-run `drizzle-kit push` |
| Frontend can't reach backend | They are the same server; check the process is running and the port isn't blocked |
| SQL editor shows a plain textarea | Monaco loads from a CDN; allow `cdn.jsdelivr.net` or use the fallback |
| Docker: compose says `DATADOCK_ENCRYPTION_KEY` missing | Export it before `docker compose up` |

## Security Considerations
- **Credentials:** AES‑256‑GCM with a key from the environment; ciphertext is bound to its connection id (AAD). Decrypted only inside the server; never sent to the browser, logs or history; error text is scrubbed of passwords and credential URIs. Rotation verifies new credentials before replacing old ones.
- **Network / SSRF:** hostnames are resolved and every address checked; PostgreSQL/MySQL connections are **pinned to the checked IP** (anti DNS-rebinding); link‑local and metadata ranges always blocked; private ranges opt‑in; optional host allow‑list; risky ports (SSH, SMTP, Redis…) refused; DataDock's metadata DB cannot be connected; `mongodb+srv` SRV targets are validated.
- **Query control:** one statement per request; a comment/literal-aware classifier separates reads, DML and DDL; reads run in `READ ONLY` transactions (PostgreSQL/MySQL); Mongo reads accept only `find/aggregate/countDocuments/distinct` and block `$out/$merge/$where/$function`; writes require editor role + writable connection + explicit confirmation; timeouts and row caps apply; dry run is offered only where rollback really exists (never claimed for MongoDB or MySQL DDL). Mongo read-only is enforced by DataDock's allow-list, **not** by the database — use a read‑only Mongo user for hard guarantees.
- **Authentication:** bcrypt, 30‑day sessions stored hashed, HttpOnly + SameSite=Lax cookie, same‑origin check on all mutations, rate limits on login/register/reset/test/query/AI, password change signs out other sessions, uniform responses for unknown accounts.
- **Authorization:** workspace roles; non‑admins only see their own history; foreign resources return 404.
- **Audit:** connection/schema/member events in `activity_logs`; queries in `query_history` with credentials removed and all literals masked when a statement touches password/token/secret-like names.
- **AI:** receives schema metadata (not row data, except an explicit “summarize results” sample), treats it as untrusted, validates output (single statement, known tables, Mongo allow‑list) and only *proposes*.
- **Known limits:** in‑memory rate limiting; no MFA/SSO; no email transport; database error messages may echo identifiers.

## Future Improvements
MySQL binlog CDC and optional Postgres LISTEN/NOTIFY triggers; Redis-backed rate limiting and realtime for multi-instance deployments; SMTP + email invitations; MFA/SSO; SSH tunnels; query-plan visualisation; Playwright UI tests; streaming exports for very large tables; column-level permissions.

## Contributing
Fork, branch, `npm ci`, implement with tests (`npx vitest run`), make sure `npx next typegen && npx tsc --noEmit && npm run build` pass, then open a pull request describing behaviour and security impact. Never commit secrets.

## License
MIT — see [LICENSE](./LICENSE).
