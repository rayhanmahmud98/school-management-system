# SCHOOL MONITOR — Stage 8 Part 1: Render Staging Deployment Preflight

- **Date:** 2027-01-02
- **Mode:** **STRICT READ-ONLY INSPECTION** (No source changes, no dependency installation, no migrations, no database modifications, no `render.yaml`, no deployment, no secret exposure.)
- **Environment Observed:** Node `v22.24.0`, npm `10.9.9`, Bun `1.4.5`. No `.git` directory in this workspace (`NO_GIT`). PostgreSQL is **not** provisioned in this environment (`GET /api/health/ready` = `HTTP 503`).
- **Target:** New, separate **Render Web Service** + **Render PostgreSQL** staging instance (same region, **Internal Database URL**). Never connect staging to an existing production database.

---

## 1. Repository Deployment Compatibility

| Item | Inspected State | Render Compatibility |
|---|---|---|
| `package.json` | `"type": "module"`, 21 packages all in `dependencies` (`devDependencies` unset), **no `engines` field** | **Compatible with caveats** — installs `tsx`/`vite`/`typescript` at runtime so `npm start` works, but lacks Node version pinning and lockfile hygiene. |
| `package-lock.json` | **MISSING** (`yarn.lock`, `pnpm-lock.yaml` also missing). Only **`bun.lock`** (`54,698` bytes) exists | **Caveat** — `npm install` on Render will resolve `^` ranges non-deterministically without `package-lock.json` (and `npm ci` will **fail**). |
| `vite.config.ts` | `build.outDir: 'dist/client'`, `emptyOutDir: true`, **`sourcemap: true`** | **Compatible** — builds SPA into `dist/client`. Note: `sourcemap: true` will emit public `.js.map` files on a fresh build (though the pre-existing `dist/client/assets/` snapshot currently contains only `index-Cwguzha7.js` `2.7M` and `index-DpEUq9ey.css` `61K`). |
| `tsconfig.json` / `tsconfig.server.json` | `strict: true`, `noEmit: true`, `allowImportingTsExtensions: true`, `noUncheckedIndexedAccess: true` | **Compatible** — typecheck-only; backend runs directly via `tsx`. |
| `server/index.ts` | Listens on **`env.PORT` (`process.env.PORT`)** and **`'0.0.0.0'`** (`line 63`). When `NODE_ENV=production`, serves `dist/client` via `express.static` and SPA fallback for `GET` non-`/api` routes (`lines 19–34`). Graceful `SIGINT`/`SIGTERM` calls `server.close()` + `closePool()` (`lines 71–84`). | **Compatible with caveats** — **top-level static `import { createServer as createViteServer } from 'vite'` (`line 5`)** succeeds only because `vite` is in `dependencies` (would break if moved to `devDependencies`). Shutdown has no force-exit timeout for stalled keep-alive sockets. |
| `Dockerfile` / `render.yaml` | **Both absent** (also no `.nvmrc`, `.node-version`, `.tool-versions`, `.github/`) | Not required for a native Render Node Web Service, though a Node version pin (`NODE_VERSION` env var or `engines.node`) is strongly recommended. |
| `.gitignore` / `.gitattributes` | `.gitignore` ignores `node_modules/`, `dist/`, `.env`, `.env.*` (`!.env.example`), `*.dump`, `*.backup`, `*.sql.gz`, `*.bak`, logs, Playwright artifacts. `.gitattributes` enforces `eol=lf` on `*.sql` | **Good** — protects migration SHA-256 checksums across Windows/Linux and keeps secrets/backups out of Git. |
| `src/lib/api.ts` | Uses relative `/api/*` paths, `credentials: 'include'`, `X-Requested-With: XMLHttpRequest` | **Compatible** — same-origin single-service architecture needs no `VITE_*` API URL env var. Verified `downloadAttachmentBlob` (`stage6dHelpers.ts:365`) and CSV export (`ReportsSettingsView.tsx:172`) also send `credentials: 'include'` and `X-Requested-With`. |
| `dist/` & build | Single-service Express 5 serves both API and React SPA | **Compatible** — no separate Render Static Site required. |
| Existing deployment docs | `docs/development/LOCAL_WINDOWS_SETUP.md` and `docs/development/DATABASE_SETUP_AND_SAFETY.md` cover local Windows/PG; `docs/audit/PRODUCTION_READINESS.md` is stale (Stage 5) | No existing Render deployment doc. |

**Note on `render` build-time vs runtime:** Render may treat the app cleanly with `NODE_ENV=production` **only because** `devDependencies` is currently empty in `package.json`. If `typescript`, `vite`, `@vitejs/plugin-react`, `@tailwindcss/vite`, or `tsx` are later moved to `devDependencies`, `npm install` under `NODE_ENV=production` will break both `npm run build` and `npm start` unless `server/index.ts` dynamically imports `vite` and compiles server JS (or runs with build tooling installed).

---

## 2. Exact Build, Start & Database Commands (Existing `package.json` Scripts Only)

No scripts invented. Exact scripts verified in `package.json`:

| Purpose | Exact Command | Notes |
|---|---|---|
| Dependency installation | `npm install` *(note: `npm ci` **cannot** run because `package-lock.json` is absent; `bun.lock` exists)* | Recommended to keep `NODE_ENV` compatible or commit `package-lock.json` before production. |
| TypeScript compilation (typecheck only) | `npm run typecheck` | Runs `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`. |
| React production build (+ typecheck) | `npm run build` | Runs `npm run typecheck && vite build` → outputs to `dist/client/`. |
| Production server startup | `npm start` | Runs `tsx server/index.ts` (requires `NODE_ENV=production` so Express serves `dist/client/` instead of mounting Vite dev middleware). |
| Database migration status (read-only) | `npm run db:status` | Runs `tsx server/db/migrate.ts status`. |
| Database schema verification (read-only) | `npm run db:verify` | Runs `tsx server/db/verify.ts` (checks all 20 migrations & 103 tables). |
| One-time migration apply (manual only) | `npm run db:migrate` | Runs `tsx server/db/migrate.ts up`. **Do NOT put this in Build/Start commands.** |

**Express Frontend Serving Verification:** Verified in `server/index.ts:19-34`. When `env.isProduction` (`NODE_ENV === 'production'`), Express mounts `express.static(path.join(rootDir, 'dist', 'client'))` and returns `dist/client/index.html` with `200 OK` for any `GET` route that does not start with `/api`. Non-existent `/api/*` routes return structured JSON `404` (`server/app.ts:70`).

**Network Binding Verification:** Verified in `server/index.ts:63`: `app.listen(env.PORT, '0.0.0.0', ...)`. Matches Render's required host (`0.0.0.0`) and `PORT` env var (`env.PORT` defaults to `3000` if unset).

---

## 3. PostgreSQL Compatibility (Render Internal URL & SSL)

### Verified Current Behavior (`server/config/env.ts` & `server/db/pool.ts`)
- **`DATABASE_URL` handling:** Checked first (`pool.ts:28-33`). If non-empty, passes `{ ...base, connectionString: env.DATABASE_URL }` to `new Pool(...)`. Takes precedence over discrete `PGHOST`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`.
- **CRITICAL SSL INTERACTION (Verified Live with `pg` `8.23.1`):**
  ```text
  env.PGSSLMODE default = 'disable'  (server/config/env.ts:15)
  With ssl: false + '?sslmode=require' in DATABASE_URL  -->  pool.options.ssl === false
  With ssl: { rejectUnauthorized: false }                -->  pool.options.ssl === { rejectUnauthorized: false }
  With ssl: { rejectUnauthorized: true }                 -->  pool.options.ssl === { rejectUnauthorized: true }
  ```
  - **What this means on Render:**
    - If **`PGSSLMODE` is left unset**, it defaults to `'disable'`, which passes `ssl: false` to `pg.Pool` and **overrides `?sslmode=require` in Render's `DATABASE_URL`**, breaking TLS or failing connections that require SSL.
    - If **`PGSSLMODE=verify-full`**, `pool.ts:17` passes `{ rejectUnauthorized: true }`, which **fails against Render's internal self-signed PostgreSQL certificate** unless a CA certificate is explicitly supplied.
    - If **`PGSSLMODE=require`**, `pool.ts:14-15` passes `{ rejectUnauthorized: false }`, which **connects over TLS and works with Render internal PostgreSQL self-signed certificates** — **this is the exact value required for Render staging internal PostgreSQL without modifying code.**
    - *(Do NOT confuse Render internal SSL behavior with external/public internet DB connections, where CA-verified TLS `verify-full` is preferred.)*
- **Pooling & Timeouts (`server/config/env.ts:16-18`, `pool.ts:20-26`):**
  - `PGPOOL_MAX`: default `10` (range `1–100`) — appropriate for Render starter/staging PostgreSQL connection limits.
  - `PG_CONNECTION_TIMEOUT_MS`: default `10000` (`10s`).
  - `PG_IDLE_TIMEOUT_MS`: default `30000` (`30s`).
  - Idle pool errors logged via `logger.error` (`pool.ts:56-58`).
- **Shutdown handling (`server/index.ts:71-84`):** Handles `SIGINT` and `SIGTERM`, closes HTTP server, awaits `closePool()`, and exits `0`. *(Minor caveat: no force-exit timer if a long-lived keep-alive request hangs.)*
- **Migrations:** `server/db/migrate.ts` uses `pg_advisory_lock(hashtext('school_monitor_schema_migrations'))`, per-migration transactions, SHA-256 checksums, and releases client + closes pool in `finally`.
- **Database readiness check:** See Section 6.
- **Note on external Render PostgreSQL vs Internal:** Always use Render's **Internal Database URL** when the Web Service and PostgreSQL database are in the **same Render region** (private network, lower latency, no egress cost). Never connect staging to production.

---

## 4. Authentication, Session, Proxy, Origin & CSRF Compatibility

| Control | Current Implementation | Compatibility Behind Render HTTPS Proxy |
|---|---|---|
| `trust proxy` | `app.set('trust proxy', 1)` (`server/app.ts:12`) | **Compatible** — matches Render's single reverse proxy hop so `req.ip`, `X-Forwarded-Host`, and rate-limit IP keying resolve properly. |
| Session cookies | `HttpOnly: true`, `Secure: true`, `SameSite: 'none'`, `Partitioned: true`, `Path: '/'` (`server/lib/session.ts:17-25`) | **Compatible over Render HTTPS** (`https://<service>.onrender.com`). Note: `SameSite=None; Partitioned` is configured for HTTPS iframe previews; standalone same-origin HTTPS works in modern Chromium/Firefox/Safari, though some strict privacy settings treat `SameSite=None` differently than `SameSite=Lax`. **Do not remove `HttpOnly` or `Secure`.** |
| Session persistence | Opaque 32-byte `base64url` token, SHA-256 hashed, stored in PostgreSQL `sessions` table (`sessionRepository.ts`) | **Compatible** — survives Render restarts/redeploys (no in-memory session store, no `SESSION_SECRET`). |
| Session expiration | `SESSION_TTL_HOURS` (default `24`, range `1–720`). Queries enforce `s.expires_at > NOW()`. No scheduled background purge job (`0` cron workers) | **Compatible** — expired sessions are rejected immediately; old rows simply remain in `sessions` until deleted on logout or future maintenance job. |
| Login / logout / forced password change | `POST /api/auth/login`, `/logout`, `/logout-all`, `/change-password`, `/bootstrap-admin`; rotates session token & deletes sibling sessions on password change (`auth.routes.ts:346-356`) | **Compatible** — first-run bootstrap locks itself atomically once an admin exists. |
| CSRF protection | `server/middleware/csrf.ts` checks `Origin` host against `X-Forwarded-Host` / `Host` / `CORS_ALLOWED_ORIGINS` (or requires `X-Requested-With: XMLHttpRequest`) on all state-changing `/api/*` requests | **Compatible** — same-origin Render requests match `Host`/`X-Forwarded-Host` AND `src/lib/api.ts` always sends `X-Requested-With: XMLHttpRequest`. **Do not disable or weaken CSRF.** |
| CORS | Disabled unless `CORS_ALLOWED_ORIGINS` is set; strict allowlist with `Access-Control-Allow-Credentials: true` (`server/app.ts:31-47`) | **Compatible** — leave `CORS_ALLOWED_ORIGINS` **empty** for same-origin single-service Render deployment. |
| Rate limiter | In-memory `AuthRateLimiter` (`server/lib/rateLimit.ts`) | **Compatible for single-instance staging only** (resets on redeploy; not shared across >1 instance). |
| Security headers | `X-Request-Id`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` (`server/app.ts:23-26`). **Missing:** CSP, HSTS, framing policy (`X-Frame-Options` / `frame-ancestors`). | Render terminates TLS, but adding HSTS/CSP is recommended post-preflight (do not weaken auth). |

---

## 5. Complete Environment Variable Table (Verified from Source)

Only variables **actually referenced** in `server/config/env.ts`, `server/`, or `playwright.config.ts`. No secrets exposed, no variables invented.

| Variable | Phase | Required | Purpose | Example Format |
|---|---|---|---|---|
| `NODE_ENV` | **Runtime** (leave unset or `development` if devDeps ever added; `production` for staging start) | **Yes** | Controls static serving of `dist/client` (`server/index.ts:19`), production error redaction in `/api/health/ready` (`pool.ts:137`) | `production` |
| `PORT` | **Runtime** | **Yes** (Render injects automatically) | Port Express binds on `0.0.0.0` (default `3000`) | `10000` (injected by Render) |
| `DATABASE_URL` | **Runtime** | **Yes** (unless all discrete `PG*` vars set) | PostgreSQL connection string; takes precedence over `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD` | `postgresql://<user>:<pass>@<internal-host>:5432/<db>?sslmode=require` *(Render Internal URL)* |
| `PGSSLMODE` | **Runtime** | **Yes on Render** | Controls `pg.Pool` SSL option (`disable` \| `require` \| `verify-full`). **Defaults to `disable`, which overrides `?sslmode=require` in `DATABASE_URL`!** Set to `require` for Render internal self-signed TLS. | `require` |
| `PGHOST` | **Runtime** | No (only if `DATABASE_URL` unset) | Discrete DB host (default unset) | `<internal-host>` |
| `PGPORT` | **Runtime** | No | Discrete DB port (default `5432`) | `5432` |
| `PGDATABASE` | **Runtime** | No (only if `DATABASE_URL` unset) | Discrete DB name | `school_monitor_staging` |
| `PGUSER` | **Runtime** | No (only if `DATABASE_URL` unset) | Discrete DB username | `<db-user>` |
| `PGPASSWORD` | **Runtime** | No (only if `DATABASE_URL` unset) | Discrete DB password | `<redacted-secret>` |
| `PGPOOL_MAX` | **Runtime** | No | Max `pg.Pool` connections (default `10`, range `1–100`) | `10` |
| `PG_CONNECTION_TIMEOUT_MS` | **Runtime** | No | DB connection timeout ms (default `10000`, range `1000–60000`) | `10000` |
| `PG_IDLE_TIMEOUT_MS` | **Runtime** | No | DB idle timeout ms (default `30000`, range `1000–300000`) | `30000` |
| `SESSION_COOKIE_NAME` | **Runtime** | No | Cookie name matching `/^[a-zA-Z0-9_-]+$/` (default `sms_session`) | `sms_session` |
| `SESSION_TTL_HOURS` | **Runtime** | No | Session lifetime hours (default `24`, range `1–720`) | `24` |
| `CORS_ALLOWED_ORIGINS` | **Runtime** | No | Comma-separated explicit allowed origins (leave **empty** for same-origin Render) | *(empty)* |
| `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` | **Runtime** | No (**keep empty!**) | Guard flag; activates **only** if strictly equal to `'true'` | *(empty / unset)* |
| `EMAIL_PROVIDER_URL` | **Runtime** | No | Read in `messagingProvider.ts:16` (adapter currently stubbed `'queued'`) | *(empty)* |
| `EMAIL_PROVIDER_API_KEY` | **Runtime** | No | Read in `messagingProvider.ts:16` (adapter currently stubbed) | *(empty)* |
| `SMS_PROVIDER_URL` | **Runtime** | No | Read in `messagingProvider.ts:17` (adapter currently stubbed) | *(empty)* |
| `SMS_PROVIDER_API_KEY` | **Runtime** | No | Read in `messagingProvider.ts:17` (adapter currently stubbed) | *(empty)* |
| `NODE_VERSION` | **Build** (Render platform var) | Recommended | Pin Node runtime on Render (no `.nvmrc` / `engines.node` in repo) | `22.24.0` |
| `PLAYWRIGHT_BASE_URL` | Test only | No | Overrides E2E base URL (`playwright.config.ts:3`) | *(do not set on Render)* |
| `PLAYWRIGHT_SKIP_WEBSERVER` | Test only | No | Skips auto-starting dev server (`playwright.config.ts:22`) | *(do not set on Render)* |
| `CI` | Test only | No | Playwright workers/retries/forbidOnly (`playwright.config.ts:8-10`) | *(do not set on Render)* |

- **No `VITE_*` build-time variables** exist or are required anywhere in `src/` or `shared/`.
- **No `SESSION_SECRET`** variable is used anywhere in the application.

---

## 6. Health Checks Assessment

| Endpoint | Verified Behavior | Appropriate for Render Health Check? |
|---|---|---|
| `GET /api/health/live` | Always returns `HTTP 200` with `{ "status": "ok", "timestamp": "..." }` when Express is listening (`server/routes/health.routes.ts:7-13`). | **YES — RECOMMENDED** for initial staging boot & Render Health Check Path (allows the web service to start cleanly *before* the one-time manual migration runs, and prevents restart loops on transient DB hiccups). |
| `GET /api/health/ready` | Calls `checkDatabaseReadiness()` (`pool.ts:118-315`): checks `configured`, `SELECT 1`, and `to_regclass(...)` for **`46` core tables from migrations `001`–`012` only**. Returns `200` only if all three pass; otherwise `503`. | **NO — NOT SAFE as sole migration gate & risky before first migration.** (1) Returns `503` on a fresh unmigrated DB (causing Render deploy failure on first boot!). (2) **Verified gap:** checks only **46 of 103** tables — migrations **`013`–`020`** (`57` tables covering immutability triggers, accounting, payments, receipts, wallets, refunds, transfers, expenses, reconciliation, CSV imports, and legacy cutover) are **NOT checked**, so it can return `200 ready` on a partially migrated database! Use `npm run db:verify` manually after migrating to verify all 20 migrations and 103 tables. |

*(No changes made to either endpoint.)*

---

## 7. Safe One-Time Fresh Staging Database Migration Procedure

**Rule:** Do **NOT** add `npm run db:migrate` to Render's Build Command or Start Command. Do **NOT** run migrations automatically on every deployment.

After creating the new, separate **Render PostgreSQL** staging instance (same region as the Web Service) and deploying the Web Service with `DATABASE_URL` (Internal URL) and `PGSSLMODE=require`:

1. **Open Render Web Service → Shell** (so you use the private Internal Database URL with zero local exposure, or use External URL only transiently with TLS if needed).
2. **Confirm DB identity and environment (read-only):**
   - Verify `DATABASE_URL` points to the **new staging database** (never production) and `PGSSLMODE=require` is set.
   - Confirm `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` is unset/empty.
3. **Inspect migration status before changing anything (read-only):**
   ```bash
   npm run db:status
   ```
   Confirm `discovered=20`, `applied=0`, `pending=20`, `checksumMismatches=0`, `missingFiles=0`.
4. **Take a baseline check / ensure empty fresh staging DB** (for any pre-populated database, take a `pg_dump -F c` backup first and test restore).
5. **Run migrations once manually:**
   ```bash
   npm run db:migrate
   ```
   Applies `001`–`020` in ascending order inside per-migration transactions protected by `pg_advisory_lock`.
6. **Verify complete schema integrity (read-only):**
   ```bash
   npm run db:status
   npm run db:verify
   ```
   Expect `RESULT: PASS` across all **20 migrations**, **103 tables**, key columns, PKs, FKs, CHECK constraints, unique indexes, triggers, and functions.
7. **Verify runtime health & first-run bootstrap:**
   - `GET https://<staging-service>.onrender.com/api/health/live` → `HTTP 200`
   - `GET https://<staging-service>.onrender.com/api/health/ready` → `HTTP 200` (`configured: true, connected: true, schemaReady: true`)
   - Open `https://<staging-service>.onrender.com` and verify login/bootstrap flow and cookie persistence in Chrome/Brave.

---

## 8. Recommended Render Configuration (No `render.yaml` Created)

- **Is `render.yaml` necessary?** **No** — a single Web Service + single PostgreSQL database is simpler and safer to configure directly in the Render Dashboard for staging. *(You can optionally adopt `render.yaml` later once staging passes and repo structure stabilizes.)*

| Render Setting | Recommended Value |
|---|---|
| Service Type | **Web Service** |
| Repository Branch | Target staging branch containing the latest verified code (note: `.git` is absent in this AI Studio workspace — verify exact branch name on GitHub before connecting) |
| Runtime | **Node** (pin `NODE_VERSION=22.24.0`) |
| Root Directory | `.` (repository root) |
| Region | Same region as the new Render PostgreSQL staging instance (e.g., `Singapore` / nearest region) |
| Build Command | `npm install && npm run build` |
| Start Command | `npm start` |
| Health Check Path | `/api/health/live` |
| Auto-Deploy | Optional for staging (`On Commit` or `Manual` — prefer `Manual` until migration `001`–`020` completes and CI exists) |
| PostgreSQL Instance | **New, separate Render PostgreSQL staging instance** (PostgreSQL 15, 16, or 17) in the **same region**; connect via **Internal Database URL** |
| Required Env Vars | `NODE_ENV=production`, `NODE_VERSION=22.24.0`, `DATABASE_URL=<Render Internal DB URL>`, `PGSSLMODE=require` |
| Keep Empty / Unset | `CORS_ALLOWED_ORIGINS`, `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED`, `EMAIL_PROVIDER_*`, `SMS_PROVIDER_*` |
| Optional Tuning | `PGPOOL_MAX=10`, `SESSION_COOKIE_NAME=sms_session`, `SESSION_TTL_HOURS=24` |
| Instance Scaling | **1 instance only** for staging (in-memory `AuthRateLimiter` is per-process) |

---

## 9. Blockers & Required Changes Before Staging Go-Live

| Priority | Issue | Impact on Render Staging | Required Action |
|---|---|---|---|
| **Blocker (Config)** | `PGSSLMODE` defaults to `'disable'` and **overrides `?sslmode=require`** in `DATABASE_URL` (`server/config/env.ts:15`, `pool.ts:11-12`) | Staging DB connection fails or drops TLS if omitted; `verify-full` fails on Render's self-signed internal cert. | **Set `PGSSLMODE=require`** in Render env vars (no code edit required for staging). Long-term, fix `pool.ts` to respect URL `sslmode` / enforce TLS safely. |
| **Blocker (Repo State)** | Missing `package-lock.json` (only `bun.lock` exists) & missing `.git` in this workspace | `npm ci` fails; `npm install` is non-deterministic. | Confirm the GitHub branch you connect to Render has the latest code and optionally generate/commit `package-lock.json` in a separate change. |
| **Caveat (Verification)** | `/api/health/ready` checks only `46` of `103` tables (`001`–`012`) | Can report `200` even if `013`–`020` are missing. | Always run `npm run db:verify` manually after `npm run db:migrate`; use `/api/health/live` for Render's health check path. |
| **Caveat (Build)** | `vite.config.ts:16` has `sourcemap: true` | Fresh `npm run build` on Render will emit frontend `.js.map` files publicly under `dist/client/assets/`. | Disable or set `'hidden'` before exposing to untrusted users/production. |
| **Caveat (Future Refactor)** | `server/index.ts:5` statically imports `vite` | Safe today (`vite` is in `dependencies`), breaks if `vite` is later moved to `devDependencies`. | Dynamically import `vite` only when `!env.isProduction` before splitting `devDependencies`. |
| **Caveat (Scaling/Ops)** | In-memory `AuthRateLimiter`, no CSP/HSTS/framing headers, no cron session cleanup, no automated backup drill | Acceptable for **single-instance internal staging**; **must fix before production**. | Keep staging single-instance and access-controlled; address prior to production promotion. |

---

## 10. Explicit Verification Status

### Verified Directly (Read-Only Inspection)
- `package.json` scripts, dependency placement (`21` in `dependencies`, `0` in `devDependencies`), missing `engines`.
- Absence of `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Dockerfile`, `render.yaml`, `.nvmrc`, `.node-version`; presence of `bun.lock`, `.gitignore`, `.gitattributes`.
- `server/index.ts` binding (`env.PORT`, `'0.0.0.0'`), `NODE_ENV=production` serving `dist/client`, SPA fallback, static `vite` import, `SIGINT`/`SIGTERM` shutdown.
- `server/app.ts` `trust proxy: 1`, JSON limits, CORS allowlist, CSRF middleware, missing CSP/HSTS/framing headers.
- `server/config/env.ts` & `server/db/pool.ts` exact env var list, `DATABASE_URL` precedence, **`pg` `8.23.1` live runtime check proving `ssl: false` overrides `?sslmode=require`**, `ssl: { rejectUnauthorized: false }` for `PGSSLMODE=require`, and `46`-table check in `checkDatabaseReadiness()`.
- `server/lib/session.ts`, `server/middleware/auth.ts`, `server/middleware/csrf.ts`, `src/lib/api.ts`, `stage6dHelpers.ts:365`, `ReportsSettingsView.tsx:172`.
- `server/routes/health.routes.ts`, `server/db/migrate.ts`, `server/db/verify.ts`, `20` LF-clean migration files (`001`–`020`).

### Unverified (Cannot Verify Without Render / Live PostgreSQL)
- Actual Render build execution (`npm install && npm run build`) on Render's Linux build container.
- Actual Render runtime startup (`npm start`) and `NODE_VERSION=22.24.0` availability/behavior.
- Actual TLS handshake against Render's Internal PostgreSQL URL with `PGSSLMODE=require`.
- Execution of `npm run db:status`, `npm run db:migrate`, and `npm run db:verify` against a real Render PostgreSQL database.
- End-to-end browser login, `Secure; SameSite=None; Partitioned` cookie round-trip behind Render's HTTPS proxy, CSRF headers behind Render's `X-Forwarded-Host`, and authenticated Playwright E2E flows.
- Actual GitHub repository branch name and sync status (`.git` is absent in this workspace).
- Render PostgreSQL automated backup/restore behavior and staging memory/CPU usage (including `2.7 MB` JS bundle load time and `tsx` runtime footprint).

**Preflight Verdict:** **`CONDITIONALLY COMPATIBLE FOR RENDER STAGING`** — no code edits are strictly required to run a single-instance Render staging test **provided** you set `PGSSLMODE=require`, `NODE_ENV=production`, `NODE_VERSION=22.24.0`, and `DATABASE_URL` (Render Internal URL), use `/api/health/live` as Render's health check path, and run `npm run db:status` → `npm run db:migrate` → `npm run db:verify` manually once.
