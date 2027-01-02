# SCHOOL MONITOR — Audit Evidence Index

- **Audit Date:** 2027-01-02
- **Audit Directory:** `docs/audit/independent_audit_2027-01-02/`
- **Integrity Guarantee:** Every item below distinguishes **independently verified direct evidence** from **historical prior reports** and **environment-blocked unknowns**.

---

## 1. Independently Verified CLI & Runtime Checks (2027-01-02)

| Check | Exact Command / Endpoint | Observed Result |
|---|---|---|
| Runtime versions | `date -u && node -v && npm -v` | `2027-01-02T08:03:29Z`, Node `v22.24.0`, npm `10.9.9` |
| Bun version & lockfile | `which bun && bun --version` | `/usr/local/bin/bun`, `1.4.5`; `bun.lock` present (`54,698` bytes); no `package-lock.json` |
| Git status | `git status -s && git log -n 5 --oneline` | `fatal: not a git repository` (`NO_GIT`) |
| Env var presence (names only) | `env \| cut -d= -f1 \| grep ...` | Only `APP_URL`, `NODE_ENV`, `PORT` set; `DATABASE_URL`/`PG*`/`LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` unset |
| Liveness probe | `GET http://localhost:3000/api/health/live` | `HTTP 200` (`{"status":"ok"}`) |
| Readiness probe | `GET http://localhost:3000/api/health/ready` | `HTTP 503` (`configured:false, connected:false, schemaReady:false`) |
| TypeScript check | `npm run typecheck` | Exit `0` (client + server `tsconfig`) |
| Unit & contract tests | `npx tsx --test server/lib/*.test.ts tests/unit/*.test.ts` | Exit `0` — `277` tests, `38` suites, `277` pass, `0` fail, `0` skipped (`9.91s`) |
| Dependency audit | `bun audit` | `0` vulnerabilities across `230` packages (`205ms`) |
| Core/audit doc search | `find . -maxdepth 4 ...` | `software audit.md` NOT FOUND; `PRD.md`, `DESIGN_SYSTEM.md`, `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `CODE_STYLE.md`, `TESTING.md`, `AGENTS.md` ALL NOT FOUND |
| Static dangerous sink & secret scan | `grep -rnE ... server/ src/ shared/` | Zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function`, `child_process`, `exec`/`spawn`, hardcoded keys/passwords, `any`, `TODO`, `FIXME`, `@ts-ignore` |
| Outbound HTTP scan | `grep -rnE '\bfetch\(\|http\.request\|https\.request' server/` | `NONE` (confirms Email/SMS external providers are stubbed) |
| Migration SQL static scan | Node script across `server/db/migrations/*.sql` | `20` files, `103` `CREATE TABLE`, `0` CRLF, `0` executable `DROP TABLE`/`TRUNCATE`, `0` `FLOAT`/`DOUBLE PRECISION`/`REAL`/`MONEY`, `39` triggers, `35` functions, `130` unique seeded permission codes |
| Route count scan | Node script across `server/routes/**/*.ts` | `336` registered HTTP routes across `24` route files; all 7 finance sub-routers mounted after `financeRouter.use(requireAuth)` |
| Line-count scan | `wc -l` across `server/`, `src/`, `shared/` | `99,592` total lines; largest: `financeReconciliationService.ts` (`2,607`), `accountingRepository.ts` (`2,461`), `ExamsView.tsx` (`2,112`), `FinanceView.tsx` (`2,059`), `financePaymentService.ts` (`2,037`) |
| UI Accessibility indicators | Node script across `69` `src/` TS/TSX files | `504` `aria-*` attrs, `3` `alt` attrs, `345` `<label>` tags, `4` `window.print()` calls, `0` real placeholder data hits |

---

## 2. Key Source File References Cited Across Reports

| File | Lines Inspected / Cited | Findings Linked |
|---|---|---|
| `package.json` | 1–41 | `F-06`, `F-19` |
| `README.md` | 1 | `F-02` |
| `.env.example` | 1–54 | Baseline verified |
| `vite.config.ts` | 1–19 (line 16 `sourcemap: true`) | `F-12` |
| `tsconfig.json`, `tsconfig.server.json` | Full | Strict TS verified |
| `playwright.config.ts` | 1–31 | E2E config verified |
| `server/index.ts` | 1–93 (lines 71–77 shutdown) | `F-21` |
| `server/app.ts` | 1–75 (lines 16–28 headers, 31–66 CORS/JSON/CSRF) | `F-03`, `F-25` |
| `server/config/env.ts` | 1–53 (line 15 `PGSSLMODE`, line 26 cutover flag) | `F-04`, `F-25` |
| `server/db/pool.ts` | 1–316 (lines 10–18 SSL, 136 `console.error`, 150–295 46-table check, 312 error msg) | `F-04`, `F-05`, `F-20` |
| `server/db/migrate.ts` | 1–233 | Advisory lock, SHA-256, tx verified |
| `server/db/verify.ts` | 1–248 | Read-only catalog verifier verified |
| `server/middleware/auth.ts` | 1–103 | Live perms & `mustChangePassword` verified |
| `server/middleware/csrf.ts` | 1–66 | Origin / `X-Requested-With` check verified |
| `server/middleware/errorHandler.ts` | 1–90 | Structured error handling verified |
| `server/middleware/validate.ts` | 1–54 | Zod middleware verified |
| `server/lib/session.ts` | 1–37 (lines 17–25 cookie flags) | `F-15` |
| `server/lib/password.ts` | 1–35 | `scrypt` verified, `F-22` |
| `server/lib/rateLimit.ts` | 1–103 | `F-07` |
| `server/lib/uploadValidation.ts` | 1–145 | Magic bytes & extension verified |
| `server/lib/csvExport.ts` | 1–30 | Formula neutralization verified |
| `server/lib/logger.ts` | 1–25 | `F-21` |
| `server/lib/errors.ts` | 1–103 | PG error mapping verified |
| `server/lib/legacyCutover.ts` | 981–994 | Strict `'true'` flag verified |
| `server/routes/index.ts` | 1–39 | Route mounting verified |
| `server/routes/auth.routes.ts` | 1–373 | Auth/session/bootstrap verified |
| `server/routes/finance.routes.ts` | 1–120, 480–496 | Auth & sub-router mounting verified |
| `server/routes/admin/roles.routes.ts` | Grepped (lines 21, 59, 68, 92) | `F-08` |
| `server/routes/admin/users.routes.ts` | Grepped (lines 130, 206, 280, 377, 415) | `F-08` |
| `server/routes/attendance.routes.ts` | Grepped | `F-13` |
| `server/routes/transport.routes.ts` | Grepped | `F-13` |
| `server/routes/settings.routes.ts` | 1–30 | Shared auth-read note |
| `server/services/messagingProvider.ts` | 1–50 | `F-10` |
| `server/services/financeLegacyCutoverService.ts` | Lines 406, 470, 524 | `F-11` |
| `server/services/dashboardService.ts` | Lines 22–24, 1133–1192 | `F-16` |
| `server/repositories/examsRepository.ts` | Lines 692–702 | `F-14` |
| `src/components/dashboardHelpers.ts` | Lines 10–103 | `F-16` |
| `src/components/students/Student360View.tsx` | Line 731 | Verified non-placeholder text |
| `server/db/migrations/001_initial_auth.sql` | Lines 9–13 | `F-08` |
| `server/db/migrations/002_users_rbac_audit.sql` | Lines 28–42, 58–59 | `F-08` |
| `server/db/migrations/008_fees_finance.sql` | Line 109 | `F-23` |
| `server/db/migrations/012_reports_settings.sql` | Lines 25–27 | `F-16` |
| `server/db/migrations/013_stage5_integrity_and_rbac_hardening.sql` | Lines 49–53 | `F-09` |
| `server/lib/financeStage6cIntegration.test.ts` | 1–60 | Classified static contract (no DB) |
| `tests/e2e/finance.spec.ts` | 1–148 | Unauth/CSRF smoke specs verified |

---

## 3. Historical Evidence Inspected (NOT Treated as Ground Truth)

- `docs/development/LOCAL_WINDOWS_SETUP.md` (current)
- `docs/development/DATABASE_SETUP_AND_SAFETY.md` (current)
- `docs/audit/PRODUCTION_READINESS.md` (**stale** — Stage 5 snapshot; `F-17`)
- `docs/audit/STAGE_7_PART3_COMPLETE_FEATURE_IMPLEMENTATION_ASSESSMENT.md` (predates Stage 7 Parts 4A & 4B fixes)
- Note: `37` additional `docs/audit/STAGE_*.md` reports exist as historical context.

---

## 4. Unverified / Environment-Blocked Evidence

- Live PostgreSQL schema, migrations `001`–`020` execution, `npm run db:verify` output.
- Runtime execution of triggers, CHECK constraints, unique indexes, and FK enforcement.
- Concurrency/race testing under parallel HTTP requests.
- Authenticated Playwright E2E UI verification (desktop/mobile, WCAG keyboard/contrast live check).
- Automated backup creation and separate-DB `pg_restore` drill verification.
- Staging/production deployment, TLS termination, monitoring/alerting, and load testing.
