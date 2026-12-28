# SCHOOL MONITOR — DEFECT REMEDIATION LOG (STAGE 5)

Status legend:
- `TESTED SUCCESSFULLY`: Fix implemented and verified by executed unit, static, build, or Playwright API tests.
- `CODE FIXED`: Fix implemented in source/migration and compiled/typechecked cleanly; runtime DB/browser verification still pending.
- `NOT TESTED`: Change not exercised directly by an automated runtime test.
- `BLOCKED BY ENVIRONMENT`: Cannot be executed/verified because PostgreSQL or Playwright Chromium rev `1260` is unavailable.
- `REQUIRES NEW FEATURE DEVELOPMENT`: Architectural/feature gap outside controlled defect remediation.

| Defect ID | Stage | Severity | Area | Status | Notes / Verification |
| --- | --- | --- | --- | --- | --- |
| `FUNC-01` / `DB-01` | 2, 4 | CRITICAL | Reports (`academic_years.is_current`) | `TESTED SUCCESSFULLY` | Replaced with `is_active` in `server/routes/reports.routes.ts`; static assertion in `securityChecks.test.ts` passed; runtime SQL execution `BLOCKED BY ENVIRONMENT`. |
| `SEC-01` | 3 | CRITICAL | Students & Guardians IDOR/ownership | `CODE FIXED` | Scoped via `server/lib/ownershipScope.ts` + migration `013` revokes `students.read` from `parent`. DB execution `BLOCKED BY ENVIRONMENT`. |
| `SEC-02` | 3 | CRITICAL | Exams raw/unpublished data access | `CODE FIXED` | Blocked `student`/`parent` from raw sheets/components/history; filtered schedules to `published`; enforced teacher subject assignment. |
| `SEC-03` | 3 | HIGH | Reports export missing dataset RBAC | `TESTED SUCCESSFULLY` | Enforced `EXPORT_DATASET_PERMISSIONS` on `/api/reports/export/:dataset`; unit-tested mapping in `securityChecks.test.ts`. |
| `SEC-04` | 3 | HIGH | Attendance sheet privacy & scoping | `CODE FIXED` | Blocked `student`/`parent` from sheets; enforced `assertTeacherAssignedToSection`; migration `013` revokes `attendance.read` from `student`/`parent`. |
| `SEC-05` | 3 | HIGH | Section roster & `/students/filters` leakage | `CODE FIXED` | Guarded `GET /sections/:id/students` with `canAccessSectionRoster` + assignment check; blocked `student`/`parent` from `/students/filters`. |
| `SEC-06` | 3 | HIGH | `mustChangePassword` server enforcement | `TESTED SUCCESSFULLY` | Enforced in `requireAuth` returning `403 PASSWORD_CHANGE_REQUIRED`; allowlist unit-tested in `securityChecks.test.ts`. |
| `SEC-07` | 3 | HIGH | File upload base64 & magic-byte validation | `TESTED SUCCESSFULLY` | Strict decoding, magic bytes, MIME-extension check in `server/lib/uploadValidation.ts`; unit-tested in `uploadValidation.test.ts`; wired in `students.routes.ts` & `staff.routes.ts`. |
| `SEC-08` | 3 | HIGH | Auth rate limiter isolation & memory bound | `TESTED SUCCESSFULLY` | `AuthRateLimiter` separates IP spray, IP+account, and high-ceiling account soft buckets with bounded pruning; unit-tested in `rateLimit.test.ts`. Distributed store `REQUIRES NEW FEATURE DEVELOPMENT` for multi-replica scaling. |
| `SEC-09` | 3 | MEDIUM | Admin session inspection privilege check | `CODE FIXED` | Non-`admin` blocked from viewing `admin` account sessions on `GET /api/admin/users/:id/sessions`. |
| `SEC-10` | 3 | MEDIUM | Session rotation on password change | `CODE FIXED` | Rotates session token hash and cookie atomically inside `/change-password` transaction. DB test `BLOCKED BY ENVIRONMENT`. |
| `SEC-11` | 3 | MEDIUM | Announcement duplicate/history scoping | `CODE FIXED` | Restricted to admin/principal, author (or published for duplicate); added `writeAuditLog` on duplicate. |
| `SEC-15` | 3 | MEDIUM | Cross-module data leakage (calendar/fees/library) | `CODE FIXED` | Published-only exam calendar for `student`/`parent`; gated `/finance/categories` & `/structures`; nulled `purchase_price` for unauthorized roles on `/library/copies`. |
| `SEC-16` | 3 | LOW | Missing Zod validation on params/queries | `CODE FIXED` | Added UUID/body Zod validation in `academics.routes.ts`, `exams.routes.ts`, `staff.routes.ts`, and `finance.routes.ts`. |
| `SEC-17` | 3 | LOW | Readiness raw DB error disclosure | `CODE FIXED` | Sanitized in `server/db/pool.ts` when `NODE_ENV === 'production'`; full error logged server-side. |
| `SEC-18` | 3 | LOW | Download filename & cache headers | `TESTED SUCCESSFULLY` | `sanitizeDownloadFilename` unit-tested in `uploadValidation.test.ts`; added `Cache-Control: private, no-store` on student/staff document downloads. |
| `DB-02` | 2 | HIGH | Finance ledger immutability & accounting gaps | `CODE FIXED` (partial) / `REQUIRES NEW FEATURE DEVELOPMENT` (subsystem) | Migration `013` adds `trg_finance_ledger_immutable` and `CHECK ... NOT VALID`. Missing accounting subsystem features (wallets, allocations, dual receipts, vouchers, reconciliation, maker/checker) remain `REQUIRES NEW FEATURE DEVELOPMENT`. |
| `DB-03` | 2 | HIGH | Migration runner lacks advisory lock | `CODE FIXED` | Dedicated client holds `pg_advisory_lock` across `runMigrations()` and unlocks in `finally`. Static-checked in `securityChecks.test.ts`; live DB concurrency `BLOCKED BY ENVIRONMENT`. |
| `DB-04` | 2 | HIGH | Transport shared-vehicle capacity race/bug | `CODE FIXED` | Locks `transport_vehicles` before `transport_routes` and counts active assignments across all active routes sharing `vehicle_id`. DB concurrency `BLOCKED BY ENVIRONMENT`. |
| `DB-05` | 2 | HIGH | Bulk invoice concurrency abort | `CODE FIXED` | Added `pg_advisory_xact_lock` per academic year/billing period + per-student `SAVEPOINT bulk_inv_sp` handling `23505`. DB test `BLOCKED BY ENVIRONMENT`. |
| `DB-06` | 2 | MEDIUM | Academic year activation ignores config | `CODE FIXED` | Serialized with `pg_advisory_xact_lock`, honors `school_settings.allow_multiple_active_academic_years`, migration `013` drops rigid unique partial index. |
| `DB-07` | 2 | HIGH | Floating-point monetary arithmetic | `TESTED SUCCESSFULLY` | Exact `BigInt` minor-unit helpers in `server/lib/money.ts`; unit-tested in `money.test.ts`; applied in `financeRepository.ts`, `libraryRepository.ts`, and `library.routes.ts`. |
| `DB-08` | 2 | MEDIUM | Single invoice academic year mismatch | `CODE FIXED` | Rejects mismatch against student's current active placement (`400 ACADEMIC_YEAR_MISMATCH`). |
| `DB-09` | 2 | MEDIUM | Library fine status out of sync on payment | `CODE FIXED` | Marks linked `library_fines` as `'settled'` when invoice balance hits `0` and reverts to `'invoiced'` if reversal restores positive balance. |
| `DB-10` | 2 | MEDIUM | Reversed invoice ignores overdue status | `CODE FIXED` | Uses PostgreSQL `(due_date < CURRENT_DATE)` to restore `'overdue'` vs `'unpaid'` when reversing to `paid_amount = 0`. |
| `DB-13` | 2 | MEDIUM | External HTTP/SMS dispatch inside DB tx | `CODE FIXED` | Moved `dispatchExternalMessage(...)` outside `withTransaction` in `communicationsRepository.ts`. |
| `DB-14` | 2 | LOW | Missing explicit `admin` grant for `reports.export` | `CODE FIXED` | Added idempotent grant in migration `013`. DB execution `BLOCKED BY ENVIRONMENT`. |
| `DB-15` | 2 | LOW | Overly broad `FOR UPDATE` on section placement | `CODE FIXED` | Narrowed to `FOR UPDATE OF s` in `server/services/academicsService.ts`. |
| `DB-16` | 2 | LOW | `40001`/`40P01` unmapped to retryable 409 | `TESTED SUCCESSFULLY` | Mapped to `409 RETRYABLE_CONFLICT` in `server/lib/errors.ts`; unit-tested in `errors.test.ts`. |
| `DB-17` | 2 | LOW | Unvalidated `academicYearId` on finance structures | `CODE FIXED` | Zod UUID validation added in `server/routes/finance.routes.ts`. |
| `DB-18` | 2 | LOW | Zero-balance invoice cancellation ledger row | `CODE FIXED` | Rejects cancelling zero-balance invoices (`409 INVOICE_ZERO_BALANCE`). |
| `DB-20` | 2 | MEDIUM | Audit log lacks DB immutability trigger | `CODE FIXED` | Added `trg_audit_logs_immutable` (`BEFORE UPDATE OR DELETE`) in migration `013`. DB execution `BLOCKED BY ENVIRONMENT`. |
| `DB-21` | 2 | LOW | Migration duplicate version prefix check | `TESTED SUCCESSFULLY` | Enforced in `loadMigrationFiles()` (`server/db/migrate.ts`); static-checked in `securityChecks.test.ts`. |
| `FUNC-02` | 4 | HIGH | `pageSize=100` dropdown truncation | `REQUIRES NEW FEATURE DEVELOPMENT` | Requires paginated async search pickers across `LibraryView`, `TransportView`, and `ExamsView`. |
| `FUNC-06` | 4 | MEDIUM | Missing dedicated student/parent portal UX | `REQUIRES NEW FEATURE DEVELOPMENT` | APIs are RBAC-scoped, but full self-service portal screens require separate UX scope. |
| `FUNC-09` | 4 | MEDIUM | Unhandled promise rejections in UI | `CODE FIXED` | Added `.catch(...)` error surfacing on `LibraryView` reservation cancel/catalog forms and `TransportView` assignment end. Browser click-test `BLOCKED BY ENVIRONMENT`. |
| `FUNC-10` | 4 | MEDIUM | Bare unprefixed currency amounts in Finance UI | `CODE FIXED` | Added `src/lib/format.ts` (`formatCurrency`) reading `currencySymbol` from `GET /api/settings` in `FinanceView.tsx`. Browser render test `BLOCKED BY ENVIRONMENT`. |
| `FUNC-15` | 4 | LOW | Missing confirmation on destructive row actions | `CODE FIXED` | Added inline Confirm/Keep controls on `LibraryView` reservation cancellation and `TransportView` assignment end. Browser click-test `BLOCKED BY ENVIRONMENT`. |
| Browser E2E | 4 | MEDIUM | Chromium revision `1260` missing (`1247` cached) | `BLOCKED BY ENVIRONMENT` | No browser downloads performed per Stage 5 rules. |
| Live DB E2E | 1–4 | CRITICAL | PostgreSQL unavailable | `BLOCKED BY ENVIRONMENT` | Cannot apply migrations `001`–`013` or execute the 4 DB-gated Playwright suites. |
