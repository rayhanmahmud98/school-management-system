# SCHOOL MONITOR — Test Inventory & Execution Results

- **Audit Date:** 2027-01-02
- **Category Score:** **`48 / 100`**
- **Evidence Coverage:** **`65%`** (Unit/contract tests and typecheck executed directly; **0 real-DB, 0 live E2E, 0 staging, 0 prod observations**.)

---

## 1. Commands Executed During This Audit

| Command | Result | Duration | Notes |
|---|---|---|---|
| `npx tsx --test server/lib/*.test.ts tests/unit/*.test.ts` | **`PASS` (`277/277`, `38` suites, `0` fail, `0` skip)** | `9.91s` | Pure unit & static contract assertions; **0 PostgreSQL connections**. |
| `npm run typecheck` (`tsc --noEmit` client + server) | **`PASS` (exit `0`)** | `~11s` | `strict: true`, `noUncheckedIndexedAccess: true`, `noUnusedLocals: true`. |
| `bun audit` | **`PASS` (`0` vulnerabilities / `230` packages)** | `0.21s` | Read-only lockfile audit (`bun.lock`). |
| `GET http://localhost:3000/api/health/live` | **`HTTP 200`** (`{"status":"ok"}`) | `<1s` | Process liveness only. |
| `GET http://localhost:3000/api/health/ready` | **`HTTP 503`** (`configured:false`) | `<1s` | Confirms PostgreSQL is unconfigured/unavailable. |

**Not Executed (Blocked / Read-Only Scope):**
- `npm run test:e2e` (Playwright Chromium suite — PostgreSQL unavailable).
- `npm run db:status`, `npm run db:migrate`, `npm run db:verify` (PostgreSQL unavailable).
- `npm run build` (avoided writing `dist/` in strict audit-only mode; `typecheck` verified).
- ESLint / Prettier (not installed/configured; `npm run lint` aliases `npm run typecheck`).

---

## 2. Strict Classification of All Test Files

| Classification | File Count | Executed in Audit? | Description |
|---|---:|---|---|
| **`UNIT`** | `24` (approx.) | **Yes (PASS)** | Pure logic tests (money, errors, rate limiter, upload validation, security checks, accounting/payment/receipt/wallet/reconciliation/import/cutover helpers, Stage 7 Part 2 DB verifier logic, Stage 7 Part 4A dashboard helpers, Stage 7 Part 4B tie-aware `computeExamRankings`). |
| **`MOCKED` / Static Contract** | `5`+ | **Yes (PASS)** | Source-text / regex contract tests reading `.sql`/`.ts`/`.tsx` files via `readFileSync` — notably including `server/lib/financeStage6cIntegration.test.ts` (despite `"Integration"` in its filename, it uses **zero** `pg` pool connections!) plus `migration014`–`017.test.ts` and parts of Stage 6D–7 contract suites. |
| **`LOCAL INTEGRATION` (unauth/CSRF HTTP)** | `12` Playwright specs (`42` `test()` calls) | **No (not run)** | `tests/e2e/*.spec.ts` — majority assert unauthenticated `401` and CSRF `403` responses without login. `4` specs (`academics`, `admin-rbac`, `staff`, `students`) contain `test.skip` for auth-dependent DB flows. |
| **`REAL DATABASE`** | **`0`** | **NO** | Zero test files import `server/db/pool.ts` or connect to PostgreSQL. |
| **`STAGING`** | **`0`** | **NO** | No staging environment configured or observed. |
| **`PRODUCTION OBSERVATION`** | **`0`** | **NO** | Not deployed to production. |

---

## 3. Complete Unit & Contract Test File Inventory (`29` files, `277` passing tests)

### `server/lib/` (`17` files)
`errors.test.ts`, `financeAccounting.test.ts`, `financeFrontendContracts.test.ts`, `financePayments.test.ts`, `financeReceipts.test.ts`, `financeReconciliation.test.ts`, `financeStage6cIntegration.test.ts` *(static contract only — no DB)*, `financeTransfersExpenses.test.ts`, `financeWalletRefund.test.ts`, `migration014.test.ts`, `migration015.test.ts`, `migration016.test.ts`, `migration017.test.ts`, `money.test.ts`, `rateLimit.test.ts`, `securityChecks.test.ts`, `uploadValidation.test.ts`.

### `tests/unit/` (`12` files)
`stage6dFrontend.test.ts`, `stage6eFrontend.test.ts`, `stage6ePart5Reports.test.ts`, `stage6fPart1PaymentImport.test.ts`, `stage6fPart2PaymentImport.test.ts`, `stage6fPart3Frontend.test.ts`, `stage6gPart1LegacyCutover.test.ts`, `stage6gPart2GuardedExecution.test.ts`, `stage6gPart3CutoverUi.test.ts`, `stage7Part2DbVerification.test.ts`, `stage7Part4aDashboard.test.ts`, `stage7Part4bExamRanking.test.ts`.

*(Note: Several files use `describe`/`it` instead of `test()`, so Node's runner reports `277` total tests across `38` suites.)*

### `tests/e2e/` (`12` Playwright spec files, `42` `test()` calls, `4` `test.skip` calls)
- **Auth/Bootstrap references:** `foundation.spec.ts` (5), `academics.spec.ts` (4, 1 skip), `admin-rbac.spec.ts` (4, 1 skip), `staff.spec.ts` (4, 1 skip), `students.spec.ts` (4, 1 skip).
- **Unauth/CSRF API smoke only:** `attendance.spec.ts` (3), `communications.spec.ts` (3), `exams.spec.ts` (3), `finance.spec.ts` (3), `library.spec.ts` (3), `reports-settings.spec.ts` (3), `transport.spec.ts` (3).

---

## 4. Key Reliability & Coverage Gaps

1. **Zero real-DB integration or concurrency tests** — double-entry journal balance triggers, immutability triggers (`013`–`020`), bulk invoice race conditions, transport vehicle capacity races, library fine settlement sync, and cross-role IDOR denials remain **unproven at runtime**.
2. **No `npm test` script** in `package.json` — developers and CI must invoke `npx tsx --test ...` manually.
3. **Misleading test filename:** `server/lib/financeStage6cIntegration.test.ts` performs static source regex assertions, not real integration testing.
4. **Heavy reliance on regex/string contract tests** instead of behavioral tests for React UI and route handlers.
5. **No code coverage tooling** (e.g., `c8` / Node `--experimental-test-coverage` reporting) configured in scripts or CI.
