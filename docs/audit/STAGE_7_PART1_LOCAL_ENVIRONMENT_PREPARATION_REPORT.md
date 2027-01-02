# Stage 7 Part 1 — Local Windows Environment Preparation Report

No migrations were executed, no databases were modified, and no historical financial cutover was executed or enabled during Stage 7 Part 1.

## 1. Project Structure Findings

- **Runtime inspected**: Node.js `v22.24.0`, npm `10.9.9`
- **Frontend entry points**: `index.html` → `src/main.tsx` → `src/App.tsx` (React 19, TypeScript, Tailwind CSS v4 via `@tailwindcss/vite`, `src/index.css`)
- **Backend entry points**: `server/index.ts` → `server/app.ts` → `server/routes/index.ts` (Express 5)
- **Single-process startup**: `npm run dev` (`tsx server/index.ts`) mounts Vite middleware inside Express on port `3000`; `npm start` serves `dist/client` when `NODE_ENV=production`.
- **Database configuration & pooling**: `server/config/env.ts` (Zod validation + `dotenv`) and `server/db/pool.ts` (`pg.Pool`, native `pg` driver, no ORM)
- **Migration runner**: `server/db/migrate.ts` (`up` and `status` commands)
- **Migration directory**: `server/db/migrations/` (20 files: `001`–`020`)
- **Playwright configuration**: `playwright.config.ts` (`testDir: './tests/e2e'`, 12 spec files, `chromium` project)
- **Upload & storage directories**: None required on disk. Student/staff documents, expense attachments, reconciliation statement evidence, and payment import CSVs are stored directly in PostgreSQL tables.
- **TypeScript configs**: `tsconfig.json` (`src`, `shared`) and `tsconfig.server.json` (`server`, `shared`, `vite.config.ts`, `playwright.config.ts`)
- **Vite build output**: `dist/client` (`vite.config.ts`)

## 2. Environment Configuration Findings

- Updated `.env.example` to accurately document actual server variables without inventing credentials or enabling cutover execution:
  - Runtime: `NODE_ENV`, `PORT`
  - PostgreSQL: `DATABASE_URL` or discrete `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGPOOL_MAX`, `PG_CONNECTION_TIMEOUT_MS`, `PG_IDLE_TIMEOUT_MS`
  - Sessions: `SESSION_COOKIE_NAME`, `SESSION_TTL_HOURS` (**No `SESSION_SECRET` is used** — opaque random tokens are SHA-256 hashed and stored in PostgreSQL `sessions`)
  - CSRF & Origin: `CORS_ALLOWED_ORIGINS` (**No separate CSRF secret env var is used** — `server/middleware/csrf.ts` validates `Origin` against `Host` / `X-Forwarded-Host` / `CORS_ALLOWED_ORIGINS`, or requires `X-Requested-With: XMLHttpRequest`)
  - Optional messaging: `EMAIL_PROVIDER_URL`, `EMAIL_PROVIDER_API_KEY`, `SMS_PROVIDER_URL`, `SMS_PROVIDER_API_KEY`
  - Playwright E2E: `PLAYWRIGHT_BASE_URL`, `PLAYWRIGHT_SKIP_WEBSERVER`
  - Cutover flag: `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED=` (kept empty/disabled)
- Verified no backend secrets appear in any `VITE_*` variables (`import.meta.env` is unused in `src/`).

## 3. Database Connection, Health Endpoints & Migration Runner Findings

### Pool & Readiness (`server/db/pool.ts`, `server/routes/health.routes.ts`)
- Singleton `pg.Pool` with configurable max size, connect/idle timeouts, and `PGSSLMODE` (`disable`, `require`, `verify-full`).
- Idle client errors logged via `pool.on('error', ...)`; query errors mapped safely through `mapPgError()`.
- `withTransaction()` executes `BEGIN` / `COMMIT` / `ROLLBACK` and releases clients in `finally`.
- `closePool()` executes `pool.end()` during graceful `SIGINT`/`SIGTERM` shutdown and after CLI migrations.
- `GET /api/health/live` returns `200 { status: "ok", timestamp }`.
- `GET /api/health/ready` runs `checkDatabaseReadiness()` and honestly returns `503` when unconfigured, unreachable, or missing core tables.
  - **Coverage note**: `schemaReady` checks 46 core tables from migrations `001`–`012`; it does not yet inspect Stage 6 tables (`013`–`020`), so `npm run db:status` should always be run after migrating.

### Migration Runner (`server/db/migrate.ts`)
- Ordered ascending execution (`localeCompare` on `/^\d+_.+\.sql$/`).
- History tracked in `schema_migrations (version PK, filename, checksum, applied_at)`.
- Duplicate version prefixes and SHA-256 checksum mismatches throw immediately.
- Serialized via session advisory lock `pg_advisory_lock(hashtext('school_monitor_schema_migrations'))`.
- Each migration and its `schema_migrations` insert run atomically inside `BEGIN` / `COMMIT` with `ROLLBACK` on error.
- Dedicated client is unlocked/released and the pool is closed in `finally`.
- Uses `fileURLToPath`, `path.join`, `path.resolve`, and `path.sep` (Windows path safe).

### Windows Compatibility Notes
- Added `.gitattributes` enforcing `LF` line endings on `*.sql` and source files so Windows Git checkouts (`core.autocrlf=true`) do not alter migration SHA-256 checksums.
- Added `.gitignore` to keep `.env`, local backups (`*.dump`, `*.sql.gz`, `*.backup`, `*.bak`), `node_modules/`, `dist/`, and test artifacts out of Git.
- **Session cookie caveat (`server/lib/session.ts`)**: Cookies currently set `httpOnly: true, secure: true, sameSite: 'none', partitioned: true` (designed for HTTPS iframe previews). Documented in `LOCAL_WINDOWS_SETUP.md` to use `http://localhost:3000` in Chrome/Brave (or local HTTPS) rather than `http://127.0.0.1:3000`.

## 4. Migration Inventory (All 20 Verified, 0 CRLF, Unmodified)

| Version | Filename | Bytes | SHA-256 (prefix) |
|---|---|---:|---|
| 001 | `001_initial_auth.sql` | 1,748 | `7d67254636d8` |
| 002 | `002_users_rbac_audit.sql` | 10,029 | `53959ee887e5` |
| 003 | `003_students_guardians_lifecycle.sql` | 9,885 | `9b78f4b8550c` |
| 004 | `004_teachers_staff.sql` | 7,924 | `3b94ad635869` |
| 005 | `005_academics_routines.sql` | 11,039 | `58335ffb2615` |
| 006 | `006_attendance.sql` | 4,034 | `436e9f3ac850` |
| 007 | `007_exams_grading.sql` | 12,623 | `a92b286be69f` |
| 008 | `008_fees_finance.sql` | 8,703 | `7c8d2d4f3a34` |
| 009 | `009_library.sql` | 13,925 | `e2ba555cc315` |
| 010 | `010_transport.sql` | 6,044 | `27f8de4fc1a0` |
| 011 | `011_communications_calendar.sql` | 7,733 | `536df5f0911e` |
| 012 | `012_reports_settings.sql` | 2,009 | `fcd7ca3bd34e` |
| 013 | `013_stage5_integrity_and_rbac_hardening.sql` | 3,202 | `2a089653bc34` |
| 014 | `014_finance_accounting_foundation.sql` | 31,505 | `f49be61d9cd3` |
| 015 | `015_payment_allocations_receipts_wallet_refunds.sql` | 42,166 | `d2caea139616` |
| 016 | `016_account_transfers_expenses.sql` | 29,794 | `6f045518c38c` |
| 017 | `017_reconciliation_foundation.sql` | 41,224 | `9f5ffaf78e22` |
| 018 | `018_payment_import_foundation.sql` | 12,778 | `4b578bb6ffe4` |
| 019 | `019_legacy_cutover_foundation.sql` | 24,293 | `21d476389404` |
| 020 | `020_legacy_cutover_execution.sql` | 15,514 | `2d9f4979b3ea` |

## 5. Files Created & Modified

### Created
- `.gitattributes` — enforces LF line endings on SQL migrations and source files.
- `.gitignore` — excludes `.env`, `node_modules/`, `dist/`, backups, logs, and Playwright outputs.
- `docs/development/LOCAL_WINDOWS_SETUP.md` — PowerShell-ready Windows 10/11 + VS Code + PostgreSQL setup guide.
- `docs/development/DATABASE_SETUP_AND_SAFETY.md` — database creation, migration guarantees, backup/restore, security, and readiness guide.
- `docs/audit/STAGE_7_PART1_LOCAL_ENVIRONMENT_PREPARATION_REPORT.md` — this report.

### Modified
- `.env.example` — accurately documents all real environment variables and security defaults without adding secrets or enabling cutover execution.

### Untouched
- All migrations `001`–`020`, application code, `package.json`, and `server/lib/session.ts`.

## 6. Available Project Scripts (`package.json`)

- `npm run dev` — `tsx server/index.ts` (Express 5 + Vite middleware)
- `npm run build` — `npm run typecheck && vite build` (client output in `dist/client`)
- `npm start` — `tsx server/index.ts` (serves `dist/client` when `NODE_ENV=production`)
- `npm run lint` — `npm run typecheck`
- `npm run typecheck` — `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`
- `npm run db:migrate` — `tsx server/db/migrate.ts up`
- `npm run db:status` — `tsx server/db/migrate.ts status`
- `npm run test:e2e` — `playwright test`

## 7. Verification Executed & Exact Results

- **Migration inventory & CRLF check**: `20` files (`001`–`020`), `0` duplicate prefixes, `0` CRLF files.
- **TypeScript / Lint (`lint_applet`)**: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`).
- **Production build (`compile_applet`)**: PASS (`Build succeeded - the applet is compiled`).
- **Unit & static contract tests (`npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`)**: **249 pass / 0 fail / 38 suites** (includes migration contract tests for `014`–`020` and migration runner advisory-lock/duplicate-prefix checks).
- **Health endpoints (`http://127.0.0.1:3000`)**:
  - `GET /api/health/live` → `HTTP 200` (`{"status":"ok","timestamp":"2026-12-31T09:36:45.589Z"}`)
  - `GET /api/health/ready` → `HTTP 503` (`configured: false`, `connected: false`, `schemaReady: false`)
- **PostgreSQL live integration**: **NOT VERIFIED** (PostgreSQL is not configured in this container).
- **Playwright E2E (`npm run test:e2e`)**: **NOT RUN** (requires live PostgreSQL for authenticated flows; `npx playwright install chromium` is documented for Windows setup).

## 8. Remaining Setup Requirements on Local Windows

1. Install Node.js LTS, VS Code, PostgreSQL (15/16/17), and Chrome or Brave.
2. Run `npm install`, create local role/database, copy `.env.example` to `.env`, and configure PostgreSQL credentials.
3. Run `npm run db:status` and `npm run db:migrate` locally (verify all 20 migrations show `[applied]`).
4. Start with `npm run dev` and verify `http://localhost:3000/api/health/ready` returns `200`.
5. Run `npx playwright install chromium` once, then run `npm run test:e2e` against the running local database.
6. Confirm cookie behavior on `http://localhost:3000` in Chrome/Brave (see cookie note in Section 3 before testing production hosting).
