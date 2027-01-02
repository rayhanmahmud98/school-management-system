# SCHOOL MONITOR — Prioritized Remediation Roadmap

- **Audit Date:** 2027-01-02
- **Goal:** Progress honestly from **`NO-GO FOR PRODUCTION`** → **`LOCAL POSTGRESQL VERIFIED`** → **`STAGING VERIFIED`** → **`PRODUCTION CANDIDATE`**.
- **Rule:** Never modify existing migrations `001`–`020`. All schema changes must be forward-only (`021_*.sql`, etc.). Keep `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` disabled until a backed-up, reconciled, stakeholder-approved cutover window.

---

## Phase 1 — Unblock Verification & Critical Transport/Health Controls (Immediate / Pre-Staging)

| Priority | Finding | Action | Human / Approval Required? |
|---:|---|---|---|
| 1 | `F-01` | Provision PostgreSQL 15+ (local & staging), configure `.env` (`PGSSLMODE=disable` local loopback only, `verify-full` staging/prod), run `npm run db:status`, `npm run db:migrate`, and `npm run db:verify`. | Yes (DB provisioning & credentials) |
| 2 | `F-03` | Add `Content-Security-Policy` (environment-aware `frame-ancestors` for preview vs. prod), `Strict-Transport-Security` (prod HTTPS), and test headers in Express. | Confirm framing/domain policy |
| 3 | `F-04` | Fail fast or enforce `PGSSLMODE=verify-full` when `NODE_ENV=production`; remove silent `rejectUnauthorized: false` fallback for prod. | No (code safeguard) |
| 4 | `F-05` | Update `/api/health/ready` (`checkDatabaseReadiness`) to verify migration version/all critical tables across `001`–`020`, not only `001`–`012`. | No |
| 5 | `F-01` | Build real-DB integration & concurrency tests (journal balance, immutability triggers, parallel bulk invoicing, parallel vehicle capacity, payment/waiver/reversal, library fine sync, cross-role IDOR, `mustChangePassword`) and run authenticated Playwright E2E tests. | Yes (test DB environment) |

---

## Phase 2 — Security, RBAC & Operational Hardening (Pre-Production)

| Priority | Finding | Action | Human / Approval Required? |
|---:|---|---|---|
| 6 | `F-08` | Fix admin RBAC & audit gaps: wrap `admin/users.routes.ts` mutations in `withTransaction` + `FOR UPDATE`; stop swallowing audit write failures on admin session revocation; record added/removed permission diffs in `role_permissions_updated`; revoke active sessions on role change; add explicit self-demotion guard when ≥2 active admins exist. | No |
| 7 | `F-08` | If custom roles are required, approve and add forward-only migration `021` (drop/replace hardcoded 7-role CHECKs, add FK `users.role -> roles(code)`, role metadata columns) + backend CRUD + UI. | Yes (stakeholder decision + migration review) |
| 8 | `F-06` | Add `.github/workflows/ci.yml` (`typecheck`, `npm test`, `bun audit`, build, ephemeral Postgres `db:migrate` + `db:verify` + DB tests), add `npm test` script, install/configure ESLint & Prettier, add Dockerfile/deployment spec, and configure log aggregation + alerting. | Yes (CI/host platform choice) |
| 9 | `F-07` | Replace in-memory `AuthRateLimiter` with Redis or shared PostgreSQL rate-limit store for horizontal scaling. | Yes (infra choice if multi-replica) |
| 10 | `F-09` | Audit existing ledger rows, add forward-only migration to `VALIDATE CONSTRAINT finance_ledger_single_sided_nonzero`, and apply least-privilege DB role `GRANT`/`REVOKE` scripts in staging/prod. | Yes (DBA / prod data audit) |
| 11 | `F-01`, `F-06` | Execute and document an automated `pg_dump` → separate-DB `pg_restore` drill and confirm RTO/RPO targets with real-sized upload attachments. | Yes (ops sign-off) |

---

## Phase 3 — Product Gaps, Performance & Documentation Alignment

| Priority | Finding | Action | Human / Approval Required? |
|---:|---|---|---|
| 12 | `F-02`, `F-17` | Obtain/approve official master spec; author `ARCHITECTURE.md`, `DATABASE.md`, `SECURITY.md`, `TESTING.md`, `AGENTS.md`, `PRD.md`; archive/supersede stale `PRODUCTION_READINESS.md`. | Yes (master spec sign-off) |
| 13 | `F-11` | Expand legacy cutover scope (unallocated receipts, credit wallets, refund liabilities) or require signed manual opening-balance reconciliation prior to any live cutover. | Yes (finance stakeholder) |
| 14 | `F-10` | Implement real Email/SMS provider adapters with async retry/dead-letter queue outside request transactions. | Yes (provider credentials/budget) |
| 15 | `F-13` | Complete Transport edit/archive/reorder/delete endpoints, Attendance post-lock unlock/correction & staff lock, Academics year rollover wizard, and server-side PDF export (if required). | Yes (product prioritization) |
| 16 | `F-14` | Replace N+1 per-student attendance SQL loop in `server/repositories/examsRepository.ts:692-702` with a batched `GROUP BY` query. | No |
| 17 | `F-12`, `F-15`, `F-16` | Set `build.sourcemap: false` (or `'hidden'`) in `vite.config.ts`; add clean local plain-HTTP cookie dev strategy; align `school_settings` defaults (`UTC`/`USD`/`$`) vs dashboard fallbacks (`Asia/Dhaka`/`BDT`/`৳`). | Yes (locale/currency confirmation) |

---

## Phase 4 — Maintainability & Polish

| Priority | Finding | Action |
|---:|---|---|
| 18 | `F-18` | Incrementally decompose files >1,100 lines (`financeReconciliationService.ts`, `accountingRepository.ts`, `ExamsView.tsx`, `FinanceView.tsx`, `financePaymentService.ts`). |
| 19 | `F-19` | Move `@playwright/test`, `@types/*`, `typescript`, `vite` to `devDependencies`; compile server JS for production runtime instead of `tsx`. |
| 20 | `F-20`, `F-21`, `F-22`, `F-23` | Replace `console.error` in `pool.ts`, sanitize schema-check error text, add logger redaction + shutdown timeout, embed `scrypt` cost parameters in new hashes, evaluate `ON DELETE RESTRICT` for invoice items. |
| 21 | `F-24` | Ensure `.git` history is maintained in active dev/CI environments for traceable diffs and migration drift checks. |
