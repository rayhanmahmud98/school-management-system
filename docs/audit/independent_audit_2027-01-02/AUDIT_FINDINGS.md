# SCHOOL MONITOR — Consolidated Audit Findings Register

- **Audit Date:** 2027-01-02
- **Total Entries:** 25 (`1` Critical, `7` High, `9` Medium, `6` Low, `1` Info, `1` Verified-Clean Note)
- **Redaction Note:** No credentials, tokens, passwords, PII, or exploit payloads are included.

Severity breakdown:
- **Confirmed Defect** = verified directly in source code/config/SQL during this audit.
- **Environment-Blocked Gate** = cannot be verified due to unavailable PostgreSQL/staging/prod.
- **Suspected / Architectural Risk** = static design weakness requiring runtime validation or scaling trigger.

---

## Critical Findings (1)

| ID | Type | Title | Evidence | Risk / Impact | Remediation |
|---|---|---|---|---|---|
| `F-01` | Environment-Blocked Gate | Zero live PostgreSQL, real-DB integration, concurrency, or restore verification | `GET /api/health/ready` = `HTTP 503` (`DATABASE_URL`/`PG*` unset); `0` real-DB test files across `server/lib/*.test.ts` and `tests/unit/*.test.ts` | Cannot prove migrations `001`–`020` apply cleanly, triggers enforce immutability, FKs hold, money calculations reconcile, or cross-role IDOR blocks unauthorized access at runtime. | Provision PostgreSQL 15+, run `npm run db:migrate && npm run db:verify`, build DB-backed integration/concurrency tests, execute Playwright E2E, and complete a restore drill. |

---

## High Findings (7)

| ID | Type | Title | Evidence | Risk / Impact | Remediation |
|---|---|---|---|---|---|
| `F-02` | Confirmed Defect | Missing `software audit.md` v3.3, master spec, and all 8 core repository docs | Recursive repo search found zero matches for `software audit.md`, `PRD.md`, `DESIGN_SYSTEM.md`, `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `CODE_STYLE.md`, `TESTING.md`, `AGENTS.md`. `README.md` is 1 line. | No authoritative product acceptance baseline; high drift risk across developers and AI coding agents. | Restore/author core docs (`PRD.md`, `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `TESTING.md`, `AGENTS.md`) and attach official master specification. |
| `F-03` | Confirmed Defect | Missing CSP, HSTS, and framing security headers | `server/app.ts:16-28` sets `X-Request-Id`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` only. | Reduced defense-in-depth against XSS, protocol downgrade, and clickjacking. | Add CSP (with carefully scoped `frame-ancestors` for preview vs prod), HSTS when HTTPS/prod, and regression test. |
| `F-04` | Confirmed Defect | Unsafe production PostgreSQL TLS defaults | `server/config/env.ts:15` defaults `PGSSLMODE` to `'disable'` with no `isProduction` guard; `server/db/pool.ts:14-15` sets `{ rejectUnauthorized: false }` for `'require'`. | Risk of unencrypted or MITM-vulnerable DB transport if deployed without explicitly setting `PGSSLMODE=verify-full`. | Enforce `PGSSLMODE=verify-full` (or explicit CA opt-in) when `NODE_ENV=production` at startup. |
| `F-05` | Confirmed Defect | Incomplete `/api/health/ready` schema check | `server/db/pool.ts:150-295` checks only `46` tables from migrations `001`–`012`. Migrations `013`–`020` add `57` tables (103 total) that are not checked. | Readiness probe can report `200 ready` even when Stage 6C–6G finance/accounting/cutover tables or `013` triggers are missing. | Verify `schema_migrations` contains latest expected version or check critical tables across `001`–`020`. |
| `F-06` | Confirmed Defect | Missing CI/CD, ESLint/Prettier, `npm test`, Docker/IaC, monitoring, and backup automation | No `.github/`, no Dockerfile/compose, no ESLint/Prettier config, `package.json` `lint` aliases `typecheck`, no `test` script, no APM/alerting library. | Regressions, broken builds, unrun tests, and silent production failures can reach users undetected. | Add `.github/workflows/ci.yml`, `npm test`, ESLint/Prettier, container/deploy manifests, structured log shipping/alerting, and scheduled verified `pg_dump` backups. |
| `F-07` | Confirmed Defect | In-memory per-process rate limiter | `server/lib/rateLimit.ts:19-68` stores buckets in a local `Map`. | Resets on restart and does not coordinate across horizontally scaled instances, weakening brute-force protection. | Back rate limiting with Redis or PostgreSQL for multi-instance production deployments. |
| `F-08` | Confirmed Defect | RBAC & admin audit integrity weaknesses | `001_initial_auth.sql:11-13` & `002_users_rbac_audit.sql:40-42` hardcode 7-role CHECK with no FK `users.role -> roles(code)`; `admin/users.routes.ts:130,206,280` read `existing` outside tx (TOCTOU); lines `377,415` swallow revocation audit errors via `.catch(() => {})`; `admin/roles.routes.ts:92` logs only `permissionCount` without added/removed diff; no session revocation on role change; no explicit self-demotion guard when ≥2 admins exist; no custom role CRUD. | Race conditions on concurrent admin edits, incomplete forensic audit trail on privilege changes, stale frontend role tabs, and inability to create custom roles. | Wrap mutations in `withTransaction` + `FOR UPDATE`, fail or alert on critical audit write failure, record permission diffs, revoke sessions on role change, enforce explicit self-demotion rule, and design migration `021` if custom roles are required. |

---

## Medium Findings (9)

| ID | Type | Title | Evidence | Risk / Impact | Remediation |
|---|---|---|---|---|---|
| `F-09` | Confirmed Defect | `NOT VALID` CHECK constraint & zero DB `GRANT`/`REVOKE` in migrations | `013_stage5_integrity_and_rbac_hardening.sql:49-53` adds `finance_ledger_single_sided_nonzero` as `NOT VALID` with no later `VALIDATE CONSTRAINT`. Zero `GRANT`/`REVOKE` statements across `001`–`020`. | Historical rows aren't verified by the CHECK; DB-level append-only role restrictions rely on manual DBA setup rather than versioned migrations. | Audit existing DB data, run `VALIDATE CONSTRAINT` via new forward-only migration, and document/script least-privilege DB role grants. |
| `F-10` | Confirmed Defect | Email & SMS external dispatch stubbed | `server/services/messagingProvider.ts:44-48` returns `'queued'` without sending; zero `fetch()`/`http.request` calls anywhere in `server/`. | External notifications cannot actually be delivered even if provider env vars are populated. | Implement real Email/SMS provider adapters with retry/dead-letter handling outside request transactions. |
| `F-11` | Confirmed Defect | Incomplete legacy financial cutover scope | `server/services/financeLegacyCutoverService.ts:406,470,524` extracts only `student_fee_invoices`, `fee_payments`, and `fee_waivers`. Unallocated receipts, credit wallets, and refund liabilities are omitted. | A cutover executed solely with current scope would leave wallet/refund/unallocated balances out of opening GL balances. *(Safely mitigated: `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` defaults to disabled.)* | Extend cutover scope or require explicit manual opening-balance reconciliation prior to any live cutover approval. |
| `F-12` | Confirmed Defect | Production client source maps enabled | `vite.config.ts:16` sets `sourcemap: true`. | Exposes full frontend source code in production `dist/client` if served publicly. | Disable public source maps (`false` or `'hidden'` uploaded only to private error-tracking). |
| `F-13` | Confirmed Defect | Incomplete CRUD / workflow controls in Transport, Attendance, Academics & Reports | `transport.routes.ts` has no edit/archive/reorder/delete routes; `attendance.routes.ts` has no unlock/reopen/post-lock correction or staff lock; `academics` lacks automated year rollover wizard; `window.print()` used 4× with no server-side PDF generator. | Operational friction requiring manual DB fixes or ad-hoc browser printing for official records. | Implement missing CRUD/unlock workflows and server-side PDF generation where required by stakeholders. |
| `F-14` | Confirmed Defect | N+1 per-student SQL query in exam ranking calculation | `server/repositories/examsRepository.ts:692-702` executes one `student_attendance_records` query per student inside a `for` loop. | Slow result computation for large classes/cohorts (e.g., 200+ students = 200+ DB round-trips inside a transaction). | Replace loop with a single batched `GROUP BY student_id` query using `ANY($1::uuid[])`. |
| `F-15` | Confirmed Defect | Cookie flags break plain-HTTP non-`localhost` local access | `server/lib/session.ts:17-25` unconditionally sets `secure: true, sameSite: 'none', partitioned: true`. | Local testing via `http://127.0.0.1:3000`, LAN IPs, or strict Brave Shields drops session cookies. | Keep `Secure; SameSite=None; Partitioned` for HTTPS/iframe preview; make local plain-HTTP behavior documented/configurable without weakening prod. |
| `F-16` | Confirmed Defect | Default timezone & currency mismatch | `012_reports_settings.sql:25-27` defaults `school_settings` to `'UTC'`, `'USD'`, `'$'`, while `dashboardService.ts:22-24` and `dashboardHelpers.ts:10-12` fall back to `'Asia/Dhaka'`, `'BDT'`, `'৳'`. | Inconsistent formatting/date boundaries if `school_settings` row is missing or unconfigured. | Align defaults to one explicit stakeholder-approved locale/currency baseline. |
| `F-17` | Confirmed Defect | Stale `PRODUCTION_READINESS.md` | `docs/audit/PRODUCTION_READINESS.md` reflects Stage 5 (`001`–`013`, `14/14` tests, nonexistent `SESSION_SECRET`, lists implemented Stage 6C–6E finance features as missing). | Misleads operators and reviewers about actual codebase state. | Update or archive historical Stage 5 snapshot with clear superseding banner. |

---

## Low Findings (6)

| ID | Type | Title | Evidence | Risk / Impact | Remediation |
|---|---|---|---|---|---|
| `F-18` | Confirmed Defect | Oversized monolithic source files | 23+ files >1,100 lines (`financeReconciliationService.ts` = 2,607, `accountingRepository.ts` = 2,461, `ExamsView.tsx` = 2,112, `FinanceView.tsx` = 2,059, `financePaymentService.ts` = 2,037). | Harder review, slower context loading, elevated merge/regression risk for humans and AI agents. | Incrementally split by sub-domain/panel during planned feature work. |
| `F-19` | Confirmed Defect | Build/test packages in `dependencies` & `tsx` in `start` | `package.json`: `@playwright/test`, `@types/*`, `typescript`, `vite` under `dependencies`; `"start": "tsx server/index.ts"`. | Larger production install surface; runtime TS transpilation overhead in prod. | Move dev/test tooling to `devDependencies`; compile server to JS for production containers. |
| `F-20` | Confirmed Defect | Inconsistent error logging/sanitization in `pool.ts` | `server/db/pool.ts:136` uses `console.error`; line `137` checks `process.env.NODE_ENV` instead of `env.isProduction`; line `312` returns raw schema `error.message`. | Bypasses structured JSON logger and could leak DB error text in edge cases. | Use `logger.error`, `env.isProduction`, and generic prod error message. |
| `F-21` | Confirmed Defect | Logger lacks redaction & shutdown lacks timeout | `server/lib/logger.ts` has no secret/PII redaction or `debug` level; `server/index.ts:71-77` `server.close(...)` has no force-exit timer. | Accidental sensitive field logging or hung deploys on open keep-alive sockets. | Add redaction allow/blocklist to logger and `setTimeout(...).unref()` fallback in shutdown. |
| `F-22` | Confirmed Defect | `scrypt` parameters not persisted in hash format | `server/lib/password.ts:10-11` stores `scrypt$<salt>$<hash>` using Node defaults. | Cannot transparently evolve `N`/`r`/`p` cost factors across existing user hashes. | Store cost parameters in future hash format while maintaining backward verification. |
| `F-23` | Suspected / Risk | `ON DELETE CASCADE` on `student_fee_invoices` line items | `008_fees_finance.sql:109` cascades deletes from invoices to items. | Theoretical loss of line items if a privileged DB session executes a raw `DELETE` (app cancels instead of deleting). | Consider `ON DELETE RESTRICT` in a future forward-only migration after verifying workflows. |

---

## Info / Verified-Clean Notes (2)

| ID | Type | Title | Evidence | Notes |
|---|---|---|---|---|
| `F-24` | Environment Note | No `.git` repository present | `git status` returned `fatal: not a git repository`. | Commit history, blame, and diff-based regression checks could not be performed inside this workspace. |
| `F-25` | Verified Clean | Strong static hygiene & dependency audit | `bun audit` checked `230` packages → `0` vulnerabilities; zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `exec`, `spawn`, hardcoded secrets, `any`, `TODO`, `FIXME`, or `@ts-ignore`; Stage 7 Part 4A & 4B fixes verified in source/unit tests. | Maintain via automated CI gates (`F-06`). |
