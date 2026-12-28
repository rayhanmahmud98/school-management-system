# SCHOOL MONITOR — MODULE 12 / STAGE 5 REMEDIATION REPORT

## 1. Executive Summary

Stage 5 executed controlled, targeted remediation of verified critical and high-risk security, authorization, database/transaction integrity, concurrency, monetary-precision, and frontend integration defects identified across Stages 1–4.

- **Status Verdict:** **NO-GO FOR PRODUCTION** until PostgreSQL is provisioned, forward migration `013_stage5_integrity_and_rbac_hardening.sql` is applied and tested, DB-backed and browser E2E tests are executed, and the separately scoped Finance accounting subsystem / feature gaps are decided by stakeholders.
- **Master Specification Status:** `NOT FOUND IN PROJECT` (no claim of exact master-specification compliance is made).
- **Old Migrations (`001`–`012`):** Untouched. All schema/RBAC hardening was added strictly via forward migration `server/db/migrations/013_stage5_integrity_and_rbac_hardening.sql`.
- **Environment Constraints:** PostgreSQL remains `UNAVAILABLE`. Playwright Chromium browser revision mismatch (`1260` required vs `1247` cached) remains `BLOCKED BY ENVIRONMENT`; no browser downloads or package installs were performed. Git metadata (`.git`) is not present in this workspace container.

## 2. Verification Summary

| Check | Status | Actual Result |
| --- | --- | --- |
| `npx --yes tsx --test server/lib/*.test.ts` | `TESTED SUCCESSFULLY` | **14/14 passed** (`money`, `uploadValidation`, `rateLimit`, `errors`, `securityChecks`) |
| `npm run typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | `TESTED SUCCESSFULLY` | **Passed** (0 errors) |
| `compile_applet` / production build | `TESTED SUCCESSFULLY` | **Passed** (`Build succeeded`) |
| `restart_dev_server` | `TESTED SUCCESSFULLY` | **Passed** (fresh Express runtime loaded Stage 5 changes) |
| `npx playwright test --grep-invert '\bauthenticated\b|frontend shell'` | `TESTED SUCCESSFULLY` | **37/37 passed** in 2.5s (unauthenticated 401 & CSRF guards across Modules 1–11) |
| Forward migration `013` execution against PostgreSQL | `BLOCKED BY ENVIRONMENT` | PostgreSQL unavailable |
| DB-backed authenticated/concurrency Playwright tests (4 skipped in suite) | `BLOCKED BY ENVIRONMENT` | PostgreSQL unavailable |
| Playwright Chromium UI/shell test (1 test) | `BLOCKED BY ENVIRONMENT` | Browser rev `1260` not installed (`1247` cached) |
| `git status` / `git diff` | `BLOCKED BY ENVIRONMENT` | Workspace is not a Git repository (`fatal: not a git repository`) |

## 3. Remediated Areas (Code Changes Verified by Typecheck/Build/Unit Tests)

### 3.1 Critical Failures & Authorization / RBAC (`SEC-01`–`SEC-11`, `SEC-15`–`SEC-18`, `FUNC-01`/`DB-01`, `DB-14`)
- **Reports SQL defect (`FUNC-01` / `DB-01`)**: Replaced nonexistent `academic_years.is_current` with `academic_years.is_active` in `server/routes/reports.routes.ts` (regression-checked by `securityChecks.test.ts`).
- **Reports export permission matrix (`SEC-03`, `DB-14`)**: Added per-dataset permission enforcement (`EXPORT_DATASET_PERMISSIONS`) on `GET /api/reports/export/:dataset` and granted `reports.export` explicitly to `admin` in migration `013`.
- **Server-side forced password change (`SEC-06`)**: Enforced `user.mustChangePassword` inside `requireAuth` using `isAllowedDuringPasswordChange`, returning `403 PASSWORD_CHANGE_REQUIRED` for all non-auth/health endpoints.
- **Student & guardian object-level scoping (`SEC-01`, `SEC-05`)**: Added `buildStudentScopePredicate`, `assertCanAccessStudent`, `buildGuardianScopePredicate`, `assertCanAccessGuardian`, `assertTeacherAssignedToSection`, and `assertTeacherAssignedToSectionSubject` in `server/lib/ownershipScope.ts`; applied across `students.routes.ts`, `guardians.routes.ts`, `studentRepository.ts`, `guardianRepository.ts`, and `academics.routes.ts` (`GET /sections/:id/students`). Revoked overly broad `students.read` from `parent` and `attendance.read` from `student`/`parent` in migration `013`.
- **Exam & attendance privacy/assignment guards (`SEC-02`, `SEC-04`)**: Blocked `student`/`parent` from raw marks sheets, schedules (filtered to `published`), components, history, and student/staff attendance sheets; enforced teacher section/subject assignment checks in `attendance.routes.ts` and `exams.routes.ts`.
- **File upload & download hardening (`SEC-07`, `SEC-18`)**: Created `server/lib/uploadValidation.ts` enforcing strict base64 decoding, binary magic-byte detection (JPEG/PNG/WebP/PDF), MIME-to-extension matching, and filename sanitization. Applied to photo and document routes in `students.routes.ts` and `staff.routes.ts`, plus `Cache-Control: private, no-store` on document downloads.
- **Auth rate limiter & session rotation (`SEC-08`, `SEC-10`)**: Replaced the single shared Map with `AuthRateLimiter` (`server/lib/rateLimit.ts`) separating IP spray, IP+account, and high-ceiling account soft buckets with bounded heap pruning; rotated session token hash and cookie atomically inside `/change-password`.
- **Admin session inspection (`SEC-09`)**: Blocked non-`admin` users from viewing an `admin` account's sessions on `GET /api/admin/users/:id/sessions`.
- **Announcement author/admin scoping (`SEC-11`)**: Guarded `POST /announcements/:id/duplicate` (admin/principal, author, or published) and `GET /announcements/:id/history` (admin/principal or author) in `server/routes/communications.routes.ts`, adding `writeAuditLog` on duplication.
- **Cross-module data exposure & query validation (`SEC-15`, `SEC-16`, `DB-17`)**:
  - Filtered calendar `examinations` to `status = 'published'` for `student`/`parent` in `communicationsRepository.ts`.
  - Restricted `GET /api/finance/categories` and `GET /api/finance/structures` via `canViewAllFeeStructures` and Zod-validated `academicYearId`.
  - Masked `purchase_price` (`NULL::numeric`) on `GET /api/library/copies` unless `canViewLibraryPurchasePrice` passes.
  - Zod-validated UUID query/body parameters in `academics.routes.ts`, `exams.routes.ts`, `staff.routes.ts`, and `finance.routes.ts`.
- **Production DB error sanitization (`SEC-17`)**: Sanitized raw DB error message returned by `checkDatabaseReadiness()` when `NODE_ENV === 'production'`, logging full detail server-side.

### 3.2 Database, Transactions, Monetary Precision & Concurrency (`DB-02`–`DB-10`, `DB-13`, `DB-15`, `DB-16`, `DB-18`, `DB-20`, `DB-21`)
- **Migration runner advisory lock & duplicate detection (`DB-03`, `DB-21`)**: `server/db/migrate.ts` now acquires PostgreSQL session-level `pg_advisory_lock` on a dedicated `pool.connect()` client, executes each migration transaction on that same client, releases the lock/client in `finally`, and rejects duplicate version prefixes.
- **Shared-vehicle capacity & deadlock-safe locking (`DB-04`)**: `server/routes/transport.routes.ts` locks the `transport_vehicles` row before `transport_routes` and counts active assignments across **all active routes sharing `vehicle_id`**.
- **Academic year activation policy & lock narrowing (`DB-06`, `DB-15`)**: `server/services/academicsService.ts` acquires `pg_advisory_xact_lock`, reads `school_settings.allow_multiple_active_academic_years`, and demotes other active years only when `FALSE`. Migration `013` replaces rigid unique `idx_academic_years_single_active` with non-unique `idx_academic_years_active`. Section placement locks narrowed to `FOR UPDATE OF s`.
- **Exact fixed-point monetary arithmetic (`DB-07`)**: Added `server/lib/money.ts` (`BigInt` minor units, 2 decimal places) and replaced IEEE-754 `Number.EPSILON` arithmetic across `financeRepository.ts`, `libraryRepository.ts`, and `library.routes.ts` fine waivers.
- **Finance transaction invariants (`DB-05`, `DB-08`, `DB-09`, `DB-10`, `DB-18`)**:
  - `createSingleInvoice`: rejects `academicYearId` mismatch against the student's current active placement (`400 ACADEMIC_YEAR_MISMATCH`).
  - `generateBulkClassInvoices`: serializes per academic year + billing period with `pg_advisory_xact_lock` and wraps each student insert in `SAVEPOINT bulk_inv_sp` so `23505` duplicates skip cleanly without aborting the batch.
  - `recordFeePayment` & `reverseFeePayment`: settles linked `library_fines` when invoice balance reaches `0`, reopens them to `'invoiced'` if a reversal leaves balance `> 0`, and restores `'overdue'` status when `due_date < CURRENT_DATE` on full reversal.
  - `cancelInvoice`: rejects cancelling invoices with zero remaining balance (`409 INVOICE_ZERO_BALANCE`) so zero-amount ledger rows are not created.
- **External I/O outside transaction (`DB-13`)**: Moved `dispatchExternalMessage(...)` out of `withTransaction` in `server/repositories/communicationsRepository.ts`.
- **Retryable conflict mapping (`DB-16`)**: Mapped PostgreSQL `40001` and `40P01` to `409 RETRYABLE_CONFLICT` in `server/lib/errors.ts`.
- **Database-level immutability (`DB-02` partial, `DB-20`)**: Migration `013` adds `BEFORE UPDATE OR DELETE` immutability triggers on `finance_ledger_entries` and `audit_logs`, plus a `CHECK ... NOT VALID` single-sided non-zero ledger entry constraint.

### 3.3 Focused Frontend Integration Fixes (`FUNC-09`, `FUNC-10`, `FUNC-15`)
- Added `src/lib/format.ts` (`formatCurrency`) and wired `src/components/finance/FinanceView.tsx` to load `currencySymbol` from `GET /api/settings` instead of displaying unprefixed bare numbers (`FUNC-10`).
- Added `.catch(...)` error handling and inline Confirm/Keep confirmation controls before destructive reservation cancellations and catalog additions in `src/components/library/LibraryView.tsx`, and before ending transport assignments in `src/components/transport/TransportView.tsx` (`FUNC-09`, `FUNC-15`).

## 4. Intentionally Deferred / Separate Phase Items

The following items were NOT implemented as part of surgical Stage 5 remediation and are classified as **`REQUIRES NEW FEATURE DEVELOPMENT`**:
1. **Finance 38-item Accounting Subsystem Gaps** (from Stage 2 provisional matrix: multi-invoice/category payment allocations, dual receipts, student credit wallets, cash/bank accounts & transfers, expense vouchers, partial reversals/refunds, bank reconciliation, maker/checker approvals, batch payment imports). These require new schema tables, approval workflows, UI screens, and explicit stakeholder business rules.
2. **Async Server-Side Pickers (`FUNC-02`)**: `LibraryView.tsx`, `TransportView.tsx`, and `ExamsView.tsx` still fetch dropdown lists with `pageSize=100` truncation on very large datasets; replacing them with paginated async search comboboxes requires shared UI component work.
3. **Self-Service Student/Parent Views (`FUNC-06`)**: Dedicated portal dashboards beyond existing RBAC-scoped APIs require product design and stakeholder rules.
4. **Master Specification Verification**: Original master specification remains `NOT FOUND IN PROJECT`.
5. **Distributed Rate Limiter & External Provider Queue**: `AuthRateLimiter` is in-memory per instance; horizontal scaling requires Redis or a PostgreSQL rate-limit store.
