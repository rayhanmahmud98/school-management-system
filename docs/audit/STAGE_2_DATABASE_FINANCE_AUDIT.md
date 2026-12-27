# School Monitor — Module 12 / Stage 2: Database, Migration & Finance Audit

- **Date:** 2026-12-27
- **Mode:** Strictly read-only static source & SQL analysis
- **Source Code / Migrations Modified:** No
- **Live PostgreSQL Available:** No (`UNAVAILABLE` — no `.env`, `DATABASE_URL`, or `PG*` env vars set)
- **Migrations Executed / Tests Run:** None (cannot execute against a live DB in this environment)

**MASTER SPECIFICATION: NOT FOUND IN PROJECT**

Stage 1 (`docs/audit/STAGE_1_PROJECT_INVENTORY.md`) confirmed that only `README.md` (`# school-management-system`) exists in the repository. Exact Master Specification compliance cannot be verified. The **Finance Requirements Compliance Matrix** in Section 9 uses the checklist supplied in the Stage 2 prompt as a **provisional audit baseline**.

---

## 1. Audit Scope & Limitations

- Inspected all **12 SQL migrations** (`001_initial_auth.sql`–`012_reports_settings.sql`), `server/db/migrate.ts`, `server/db/pool.ts`, `server/lib/errors.ts`.
- Inspected the complete Finance implementation: `shared/schemas/finance.ts`, `server/repositories/financeRepository.ts`, `server/routes/finance.routes.ts`, `src/components/finance/FinanceView.tsx`, `tests/e2e/finance.spec.ts`.
- Cross-checked locking, transactions, SQL interpolation, and cross-module FK/status consistency across `server/repositories/`, `server/services/`, and `server/routes/`.
- **Hard limitation:** Every SQL statement, constraint, lock, and query plan is **VERIFIED FROM SOURCE** only — **NOT VERIFIED AGAINST LIVE DATABASE**. No statement in this report certifies live database readiness.

---

## 2. Stage 1 Inventory References

- Baseline report: `docs/audit/STAGE_1_PROJECT_INVENTORY.md`
- Migrations inspected: 12 (`001`–`012`)
- Repositories: 14 files in `server/repositories/`
- Routers: 17 files in `server/routes/` (plus `server/routes/index.ts`)
- Services: 5 files in `server/services/`

---

## 3. Migration-by-Migration Findings (All 12 Migrations)

No migration contains destructive DDL (`DROP TABLE`, `TRUNCATE`, `DROP COLUMN`, `DELETE FROM`). All are written as additive, idempotent SQL (`IF NOT EXISTS`, `ON CONFLICT ... DO NOTHING`). Live execution remains **NOT TESTED**.

| # | Migration File | Purpose & Key Objects | Unsafe Destructive DDL? | Static Issues Identified | Live DB Status |
| --- | --- | --- | --- | --- | --- |
| 001 | `server/db/migrations/001_initial_auth.sql` | `pgcrypto`, `users`, `sessions`, `audit_logs` | None | `CREATE EXTENSION pgcrypto` may require superuser/extension privilege on managed PG (`DB-19`); `audit_logs` lacks DB-level immutability trigger (`DB-20`). | NOT VERIFIED |
| 002 | `server/db/migrations/002_users_rbac_audit.sql` | `users` soft-delete/lifecycle columns, `audit_logs` extensions, `roles`, `permissions`, `role_permissions`, seeded defaults | None | Clean `DO $$` guard for `audit_logs_severity_check`. `admin` receives all seeded permissions. | NOT VERIFIED |
| 003 | `server/db/migrations/003_students_guardians_lifecycle.sql` | `student_code_seq`, `students`, `student_enrollments`, `student_lifecycle_events`, `guardians`, `student_guardians`, `student_documents` (`BYTEA`) | None | `student_enrollments` stores text labels (`academic_year`, `class_name`, `section_name`) with no FK initially (later paired with nullable FKs in `005`, `DB-12`). `ON DELETE RESTRICT` properly protects student/guardian history. | NOT VERIFIED |
| 004 | `server/db/migrations/004_teachers_staff.sql` | `staff_code_seq`, `staff_members`, `staff_employment_history`, `staff_qualifications`, `staff_documents` (`BYTEA`) | None | Clean partial unique index `idx_staff_history_single_current` and email uniqueness. | NOT VERIFIED |
| 005 | `server/db/migrations/005_academics_routines.sql` | `academic_years`, `school_classes`, `class_sections`, `subjects`, `class_subjects`, `teacher_assignments`, `class_routines`, nullable FK additions on `student_enrollments` | None | `idx_academic_years_single_active` strictly blocks >1 active year, contradicting `school_settings.allow_multiple_active_academic_years` in `012` (`DB-06`). Dual text+FK columns on `student_enrollments` lack sync CHECK/trigger (`DB-12`). | NOT VERIFIED |
| 006 | `server/db/migrations/006_attendance.sql` | `student_attendance_sessions`, `student_attendance_records`, `staff_attendance_records` | None | Unique `(section_id, attendance_date)` and `(staff_id, attendance_date)`. `student_attendance_records` cascades only from session sheet. | NOT VERIFIED |
| 007 | `server/db/migrations/007_exams_grading.sql` | `grading_scales`, `grading_scale_bands`, `exam_types`, `examinations`, `exam_sections`, `exam_schedules`, `exam_assessment_components`, `exam_marks_entries`, `exam_mark_corrections`, `exam_results`, `exam_result_subjects`, `exam_publication_history` | None | Good `RESTRICT` on marks/results/corrections. `exam_schedules`/`exam_sections`/`exam_assessment_components` cascade from `examinations` (safe only while exams are archived, not deleted). | NOT VERIFIED |
| 008 | `server/db/migrations/008_fees_finance.sql` | `finance_sequences`, `fee_categories`, `fee_structures`, `student_fee_invoices`, `student_fee_invoice_items`, `fee_waivers`, `fee_payments`, `finance_ledger_entries` | None | `finance_ledger_entries` has NO `BEFORE UPDATE OR DELETE` immutability trigger and NO single-sided nonzero debit/credit `CHECK` (`DB-02`). `student_fee_invoices.status` includes `'overdue'` but code never sets it (`DB-10`). Missing accounts/transfers/expenses/allocations/receipts/credit-wallet tables (`DB-02`). | NOT VERIFIED |
| 009 | `server/db/migrations/009_library.sql` | `library_settings`, metadata tables, `library_books`, `library_book_copies`, `library_inventory_adjustments`, `library_loans`, `library_loan_renewals`, `library_reservations`, `library_fines` | None | Strong XOR checks for student/staff borrowers and partial unique `idx_library_loans_single_active_copy`. `library_fines.finance_invoice_id` uses `ON DELETE SET NULL` (minor orphan-link risk if hard-deleted). | NOT VERIFIED |
| 010 | `server/db/migrations/010_transport.sql` | `transport_vehicles`, `transport_routes`, `transport_route_stops`, `transport_assignments`, `transport_maintenance_logs` | None | Good XOR borrower check and single-active-passenger partial unique indexes. `seating_capacity` cannot be enforced across multiple routes sharing one vehicle by current query (`DB-04`). | NOT VERIFIED |
| 011 | `server/db/migrations/011_communications_calendar.sql` | `announcements`, `announcement_audiences`, `announcement_publication_history`, `academic_calendar_events`, `notifications`, `notification_delivery_logs` | None | `announcement_audiences` uses `ON DELETE CASCADE` on target FKs and lacks a `CHECK` requiring the matching FK to be `NOT NULL` per `audience_type` (`DB-11`). | NOT VERIFIED |
| 012 | `server/db/migrations/012_reports_settings.sql` | `reports.export` permission, `school_settings` singleton (`id = 1`), `export_audit_logs` | None | Does not explicitly grant `reports.export` to `admin` in `role_permissions` (`DB-14`). `allow_multiple_active_academic_years` conflicts with `005` (`DB-06`). | NOT VERIFIED |

---

## 4. Migration Runner Assessment (`server/db/migrate.ts`)

| Criterion | Finding | Status |
| --- | --- | --- |
| Numbering & order | Regex `/^\d+_.+\.sql$/`, sorted via `localeCompare` (`001`–`012`). Unpadded 4+ digit numbers would sort incorrectly. | PARTIAL |
| Applied tracking | `schema_migrations(version PK, filename, checksum, applied_at)` using SHA-256 checksums. | PASS (from source) |
| Transactional execution | Each migration SQL + `INSERT INTO schema_migrations` runs inside `withTransaction(...)` (`migrate.ts:83-89`). | PASS (from source) |
| Interrupted / partial failure | PG DDL is transactional, so failed statements roll back cleanly (except `pgcrypto` privilege errors). | NOT VERIFIED |
| Concurrent / double execution | **No `pg_advisory_lock`** guards `runMigrations()` (`DB-03`). Simultaneous deployments can race on DDL and `schema_migrations` PK. | FAIL |
| Checksum drift detection | Rejects modified applied migrations (`migrate.ts:75-79`). | PASS (from source) |
| Destructive DDL guard | None in runner; manual audit verified `001`–`012` contain no destructive statements. | INFORMATIONAL |
| Prefix collision guard | `filename.split('_')[0]` (`migrate.ts:46`) assumes unique numeric prefixes without validating uniqueness. | PARTIAL |
| Rollback (`down`) | Not implemented (forward-only migrations; `DB-21`). | INFORMATIONAL |

---

## 5. Database Schema & Integrity Assessment

### Strong Protections Verified in Source
- Primary keys use `gen_random_uuid()` UUIDs; singleton configs enforce `CHECK (id = 1)`.
- Case-insensitive uniqueness enforced via expression unique indexes (`LOWER(email)`, `LOWER(admission_number)`, `LOWER(code)`, `LOWER(isbn)`, `LOWER(accession_number)`).
- Historical record preservation widely enforced via `ON DELETE RESTRICT` on students, staff, enrollments, lifecycle events, marks, results, invoices, payments, waivers, loans, and transport assignments.
- XOR `CHECK` constraints enforce `student` vs `staff` borrower/passenger exclusivity in `009` and `010`.
- Single-active-row partial unique indexes enforce: one current enrollment (`idx_student_enrollments_single_current`), one active roll number per section, one primary guardian per student, one current staff history entry, one active copy loan (`idx_library_loans_single_active_copy`), one active transport assignment per student/staff.
- Monetary columns use `NUMERIC(12, 2)` (never `REAL`/`DOUBLE PRECISION`).

### Schema & Integrity Gaps Identified
- **`DB-01` (CRITICAL):** `server/routes/reports.routes.ts:62` references `academic_years.is_current`, which does not exist (`005_academics_routines.sql:38` defines `is_active`).
- **`DB-02` (CRITICAL):** `finance_ledger_entries` (`008_fees_finance.sql:154-175`) lacks DB-level `BEFORE UPDATE OR DELETE` immutability triggers and lacks a `CHECK` requiring strictly one nonzero side (`debit_amount > 0` XOR `credit_amount > 0`).
- **`DB-06` (HIGH):** `idx_academic_years_single_active` (`005:53-55`) contradicts `school_settings.allow_multiple_active_academic_years` (`012:29`).
- **`DB-11` (MEDIUM):** `announcement_audiences` (`011:71-81`) cascades deletes on targeting FKs and has no `CHECK` linking `audience_type` to required FK columns.
- **`DB-12` (MEDIUM):** `student_enrollments` mixes legacy text fields (`003`) with nullable FK columns (`005`) without DB-level consistency checks.
- **`DB-20` (INFORMATIONAL):** `audit_logs` has no DB-level `BEFORE UPDATE OR DELETE` immutability trigger.

---

## 6. Constraint & Index Findings

- **Well-indexed paths:** User email/role/active, audit logs timestamp/event/severity/target, student name/status/admission/cohort, staff lookups, class routines teacher/room/section slots, attendance dates, finance invoice student/status & payment invoice/date, library accession/book/loans/due date, notifications `(user_id, is_read, created_at DESC)`.
- **Missing / weak constraints:**
  - `finance_ledger_entries`: no single-sided nonzero debit/credit `CHECK`, no immutability trigger.
  - `announcement_audiences`: no `CHECK` ensuring target FK matches `audience_type`.
  - `student_fee_invoice_items`: no FK or check reconciling `SUM(amount)` against `student_fee_invoices.subtotal_amount` (app-code only).
  - `fee_waivers`: no DB check reconciling `SUM(amount)` against `student_fee_invoices.discount_amount`.
  - `fee_payments`: no DB check reconciling `SUM(amount) WHERE status='completed'` against `student_fee_invoices.paid_amount`.
  - `exam_marks_entries`: no DB check enforcing `marks_obtained <= component.full_marks` (app-code only).

---

## 7. Transaction & Concurrency Assessment

Static scan verified **0 occurrences** of direct `query(...)` accidentally invoked inside `withTransaction(async (client) => ...)` blocks across `server/`. `server/db/pool.ts:81-108` correctly issues `BEGIN`, `COMMIT`, `ROLLBACK` on error, and releases the client in `finally`.

| Workflow | Locking Mechanism Found | Static Assessment |
| --- | --- | --- |
| Invoice/receipt sequence (`financeRepository.ts:22-35`) | `INSERT ... ON CONFLICT DO NOTHING` + atomic `UPDATE finance_sequences SET last_value = last_value + 1 RETURNING` | Safe against duplicate numbers; holds row lock until commit (bulk invoicing contention risk). |
| Payment recording (`financeRepository.ts:668-765`) | `SELECT ... FROM student_fee_invoices WHERE id = $1 FOR UPDATE` | Safe against concurrent overpayment/lost balance update on same invoice. |
| Payment reversal (`financeRepository.ts:767-836`) | Locks `fee_payments FOR UPDATE`, then `student_fee_invoices FOR UPDATE` | Safe against double reversal. Lock order differs from `recordFeePayment` (invoice-only); standardize invoice-first if multi-table flows grow. |
| Bulk class invoicing (`financeRepository.ts:297-372`) | **No lock** before `existingSet` query | **HIGH (`DB-05`)**: concurrent bulk runs race on `idx_fee_invoices_unique_period` and abort entire batch with `409`. |
| Student section placement (`academicsService.ts:896-945`) | `INNER JOIN school_classes ... FOR UPDATE` then `students FOR UPDATE` | Safe against over-capacity; **LOW (`DB-15`)**: over-locks `school_classes` row instead of `FOR UPDATE OF s`. |
| Library book issue (`libraryRepository.ts:385-419`) | `library_book_copies FOR UPDATE` + `pg_advisory_xact_lock(hashtext('lib_borrow:...'))` + unique partial index | Strong protection against double-issue and exceeding borrower quota. |
| Transport assignment (`transport.routes.ts:191-222`) | Locks `transport_routes FOR UPDATE` + `transport_vehicles FOR UPDATE` | **HIGH (`DB-04`)**: counts `WHERE route_id = $1`, missing shared-vehicle occupancy across multiple routes. |
| Exam schedule conflict (`examsRepository.ts:276`) | `pg_advisory_xact_lock(hashtext('exam_schedule:...'))` | Safe per date (static); live test required. |
| External message dispatch (`communicationsRepository.ts:258-296`) | Runs `await dispatchExternalMessage(...)` inside `withTransaction` | **MEDIUM (`DB-13`)**: holds DB connection open during external HTTP I/O once providers are configured. |
| DB migration runner (`migrate.ts:66-96`) | **No advisory lock** | **HIGH (`DB-03`)**: concurrent migration runs race on startup. |

**Bottom line on concurrency:** Row-locking and advisory locking are thoughtfully applied in single-invoice payments, library circulation, and exam scheduling, **but** static inspection found concrete gaps in `migrate.ts`, bulk invoicing, shared-vehicle transport capacity, external dispatch transactions, and error mapping (`40001`/`40P01` unmapped in `server/lib/errors.ts`). Live concurrent load testing on PostgreSQL is still required.

---

## 8. SQL Security & Query Quality Assessment

- **Parameterized SQL:** All inspected queries across `server/repositories/`, `server/services/`, and `server/routes/` use `$1`, `$2`, ... bound parameters.
- **Dynamic `ORDER BY` allowlists:** Checked all 4 dynamic sort builders (`adminUserRepository.ts:77`, `studentRepository.ts:130,244`, `staffRepository.ts:172`, `libraryRepository.ts:168`) — all map user input through explicit allowlist objects.
- **Dynamic `WHERE` / `SET`:** Built from hardcoded SQL fragments referencing parameterized `$n` placeholders.
- **Pagination:** Zod-validated with upper bounds (`pageSize <= 100` in finance/communications/etc.); CSV exports in `reports.routes.ts` capped at `LIMIT 5000` with formula-injection neutralization (CWE-1236).
- **Defects found:**
  - `server/routes/reports.routes.ts:62`: references nonexistent column `academic_years.is_current` (**CRITICAL `DB-01`**).
  - `server/routes/finance.routes.ts:63-70`: `req.query.academicYearId` not Zod-validated before querying (**LOW `DB-17`**).
  - `server/repositories/financeRepository.ts:13-15,189,615,697,726,792` & `libraryRepository.ts:728`: JavaScript floating-point monetary arithmetic (`Number.EPSILON` rounding) instead of integer cents or SQL `NUMERIC` (**HIGH `DB-07`**).

---

## 9. Finance Requirements Compliance Matrix (Provisional Checklist)

> Baseline note: Because `MASTER SPECIFICATION: NOT FOUND IN PROJECT`, this matrix evaluates the provisional checklist in the Stage 2 prompt against actual source files (`008_fees_finance.sql`, `shared/schemas/finance.ts`, `financeRepository.ts`, `finance.routes.ts`, `FinanceView.tsx`, `finance.spec.ts`, `reports.routes.ts`).

| # | Area | Requirement | Status | Evidence / Gap |
| --- | --- | --- | --- | --- |
| 1 | 6.1 | Fee categories (full CRUD) | PARTIAL | `GET/POST /categories` exist (`finance.routes.ts:48-61`); no edit/archive endpoint or UI. |
| 2 | 6.1 | Class-based fee structures (full CRUD) | PARTIAL | `GET/POST /structures` exist; no edit/archive; `academicYearId` query param not Zod-validated (`DB-17`). |
| 3 | 6.1 | Student-specific adjustments / waivers | PASS | `fee_waivers` + `POST /invoices/:id/waivers` + UI form (`FinanceView.tsx:788-833`). |
| 4 | 6.1 | Single invoice generation | PARTIAL | `POST /invoices` exists, no UI form in `FinanceView.tsx`; skips `sec.academic_year_id === input.academicYearId` check (`DB-08`). |
| 5 | 6.1 | Bulk class invoicing | PARTIAL | `POST /invoices/bulk` + UI exist; unlocked `existingSet` races under concurrency (`DB-05`). |
| 6 | 6.1 | Duplicate-safe numbering & period uniqueness | NOT VERIFIED | `finance_sequences` + `idx_fee_invoices_unique_period` present in source; requires live PG concurrency test. |
| 7 | 6.1 | Invoice status & balance invariants | PARTIAL | DB CHECK constraints exist; `'overdue'` status never transitioned by code (`DB-10`). |
| 8 | 6.1 | Invoice correction & cancellation rules | PARTIAL | `POST /invoices/:id/cancel` exists (unpaid only, no UI button); allows cancelling 100%-waived `0.00` balance invoices (`DB-18`). |
| 9 | 6.2 | Manual & partial payment collection | PASS | `POST /payments` locks invoice `FOR UPDATE`; allows multiple partial payments per invoice. |
| 10 | 6.2 | Multi-invoice payment allocation | FAIL | `fee_payments.invoice_id` is single `NOT NULL` FK; no multi-invoice payment model. |
| 11 | 6.2 | Category-wise payment allocation | FAIL | No `payment_allocations` table or per-category allocation logic. |
| 12 | 6.2 | Over-allocation / overpayment prevention | NOT VERIFIED | `amt > balance` + `CHECK (balance_amount >= 0)` in source; requires live PG race test. |
| 13 | 6.2 | Authorized payment corrections & reversals | PARTIAL | Full reversal supported (`POST /payments/:id/reverse`); no payment correction/edit workflow. |
| 14 | 6.3 | Sequential unique receipt numbering | NOT VERIFIED | `RCP-YYYY-000001` via `finance_sequences` + `UNIQUE`; requires live PG concurrency test. |
| 15 | 6.3 | Distinct student/guardian vs. office receipt records | FAIL | No `receipts` table; only `receipt_number` on `fee_payments`. |
| 16 | 6.3 | Printable receipt with signature/authorization blocks | PARTIAL | `window.print()` prints invoice + receipt list; no dedicated receipt template or signature fields. |
| 17 | 6.3 | Historical receipt preservation after reversal | PASS | `fee_payments` retains row with `status='reversed'`, reason, actor, timestamp. |
| 18 | 6.4 | Student credit wallet, overpayments & credit application | FAIL | No wallet table; overpayments strictly rejected. |
| 19 | 6.4 | Unused credit refund & wallet reconciliation | FAIL | Not implemented. |
| 20 | 6.5 | Cash / Bank / MFS accounts & balances | FAIL | Only `payment_method` text enum on `fee_payments`; no accounts table. |
| 21 | 6.5 | Inter-account transfers, auth & reconciliation | FAIL | Not implemented. |
| 22 | 6.6 | Expense categories, vouchers & approvals | FAIL | Not implemented. |
| 23 | 6.6 | Expense account balance impact & reports | FAIL | Not implemented. |
| 24 | 6.7 | Full payment reversal with reason & audit trail | PASS | `reverseFeePayment` preserves original row, restores balance, writes ledger reversal + `critical` audit log. |
| 25 | 6.7 | Partial payment reversal | FAIL | Not implemented; full reversal only. |
| 26 | 6.7 | Cash-out refund workflow linked to account | FAIL | Not implemented. |
| 27 | 6.8 | DB-enforced append-only ledger (triggers) | FAIL | No `BEFORE UPDATE OR DELETE` trigger on `finance_ledger_entries` (`DB-02`). |
| 28 | 6.8 | Single-sided positive debit/credit CHECK & FK linkage | PARTIAL | FKs present; no CHECK enforcing single-sided nonzero amount; `cancelInvoice` can write `0.00`. |
| 29 | 6.8 | Reconciliation vs. financial account balances | FAIL | No accounts table or reconciliation endpoint/job. |
| 30 | 6.9 | Maker/checker & separation of duties | FAIL | Both `accountant` and `principal` can apply waivers directly without dual approval; no self-approval checks; no refund/expense/transfer approval workflows. |
| 31 | 6.9 | Audit logging of financial mutations | PASS | All mutating finance functions call `writeAuditLog` inside the DB transaction. |
| 32 | 6.10 | Batch payment entry / spreadsheet import + dry-run | FAIL | Not implemented. |
| 33 | 6.10 | SQL-aggregated financial summary & method report | PASS | `getFinanceSummaryReport` aggregates from live SQL tables (no frontend totals). |
| 34 | 6.10 | Date-range, category, account, expense & refund reports | FAIL | Summary endpoint has no date-range filter, category breakdown, account/expense/refund reports. |
| 35 | 6.10 | Finance CSV export accuracy & formula safety | PARTIAL | Module 11 exports `invoices`/`payments` safely (5,000-row cap); no date-range/ledger/category export. |
| 36 | 6.11 | Student/guardian backend ownership scoping | PASS | `buildFinanceOwnershipClause` scopes `GET /invoices` and `GET /invoices/:id` by user/guardian links. |
| 37 | 6.11 | End-to-end IDOR verification (students/parents/roles) | NOT VERIFIED | Source enforces ownership + permissions; no authenticated multi-role tests executed. |
| 38 | 6.11 | Least-privilege fee category/structure reads | PARTIAL | `GET /categories` and `GET /structures` require only `finance.read`, allowing students/parents to inspect all classes' fee structures. |

**Matrix Totals (38 Provisional Requirements):** **PASS: 7** | **PARTIAL: 11** | **FAIL: 16** | **NOT VERIFIED: 4**

---

## 10. Cross-Module Database Consistency Findings

- **Students ↔ Enrollments ↔ Academics (`DB-12`):** Dual text (`academic_year`, `class_name`, `section_name`) + nullable FK columns on `student_enrollments` risk drift if updated independently.
- **Finance ↔ Academics (`DB-08`):** `createSingleInvoice` does not verify that `input.academicYearId` matches the student's active enrollment `academic_year_id`.
- **Library Fines ↔ Finance Invoices (`DB-09`):** `forwardFineToFinance` (`libraryRepository.ts:745-763`) properly reuses `createInvoiceTx` inside one transaction (no competing ledger), **but** `financeRepository.ts:recordFeePayment` never updates `library_fines.status` from `'invoiced'` to `'settled'` when paid.
- **Reports ↔ Academics (`DB-01`):** `server/routes/reports.routes.ts:62` queries nonexistent `academic_years.is_current`.
- **Settings ↔ Academics (`DB-06`):** `school_settings.allow_multiple_active_academic_years` contradicts `idx_academic_years_single_active`.
- **Transport ↔ Fleet (`DB-04`):** Shared vehicles across multiple routes bypass seating-capacity enforcement.
- **Communications ↔ Academics/Roles (`DB-11`):** `ON DELETE CASCADE` on `announcement_audiences` can erase targeting rules when referenced rows are removed.
- **Staff ↔ Payroll/Expenses:** No payroll or staff expense module exists (consistent with absence of expenses in Finance).
- **Users ↔ Audit Logs:** `actor_user_id` uses `ON DELETE SET NULL`, preserving audit rows if a user were ever deleted.

---

## 11. Critical & High-Risk Defects

| ID | Severity | Status | File & Line | Evidence & Impact | Recommended Remediation | Live PG Verification? |
| --- | --- | --- | --- | --- | --- | --- |
| `DB-01` | CRITICAL | FAIL | `server/routes/reports.routes.ts:62` | Queries `academic_years WHERE is_current = TRUE`; schema (`005:38`) defines `is_active`. `GET /api/reports/overview` will crash with PG error `42703`. | Change `is_current = TRUE` to `is_active = TRUE`. | Yes |
| `DB-02` | CRITICAL | FAIL | `server/db/migrations/008_fees_finance.sql:154-175` | `finance_ledger_entries` lacks DB-level immutability trigger (`BEFORE UPDATE OR DELETE`) and single-sided nonzero debit/credit `CHECK`. Also missing accounts/transfers/expenses/allocations/receipts/credit-wallet tables. | Add new forward migration with immutability trigger raising exception, strict debit/credit XOR check, and missing accounting tables before production finance use. | Yes |
| `DB-03` | HIGH | FAIL | `server/db/migrate.ts:66-96` | `runMigrations()` has no `pg_advisory_lock`; concurrent deployment starts race on DDL and `schema_migrations`. | Acquire session-level `pg_advisory_lock` around migration execution and release in `finally`. | Yes |
| `DB-04` | HIGH | FAIL | `server/routes/transport.routes.ts:210-214` | Counts active passengers `WHERE route_id = $1`, ignoring other active routes sharing `route.vehicle_id`. | Join `transport_routes` and count active assignments across all active routes sharing `vehicle_id`. | Yes |
| `DB-05` | HIGH | PARTIAL | `server/repositories/financeRepository.ts:333-368` | Unlocked `existingSet` pre-check; concurrent bulk runs hit unique index `idx_fee_invoices_unique_period` and abort entire tx (`409`). | Lock class/year advisory key or use savepoints / `ON CONFLICT DO NOTHING` per student invoice. | Yes |
| `DB-06` | HIGH | FAIL | `005_academics_routines.sql:53-55`, `012_reports_settings.sql:29` | Hard partial unique index contradicts `school_settings.allow_multiple_active_academic_years`. | Either remove the setting toggle or replace the hard index with policy-enforced locking in `academicsService.ts`. | Yes |
| `DB-07` | HIGH | PARTIAL | `financeRepository.ts:13-15,189,615,697,726,792`, `libraryRepository.ts:728` | Floating-point JS math with `Number.EPSILON` rounding risks penny drift on edge cases. | Perform monetary arithmetic in integer minor units (`BigInt`/cents) or directly in PostgreSQL `NUMERIC`. | Yes |

---

## 12. Medium- & Low-Risk Findings

| ID | Severity | Status | File & Line | Evidence & Impact | Recommended Remediation | Live PG Verification? |
| --- | --- | --- | --- | --- | --- | --- |
| `DB-08` | MEDIUM | PARTIAL | `financeRepository.ts:265-275` | `createSingleInvoice` omits `sec.academic_year_id === input.academicYearId` check. | Reject mismatch with `400 ACADEMIC_YEAR_MISMATCH`. | Yes |
| `DB-09` | MEDIUM | FAIL | `libraryRepository.ts:760`, `financeRepository.ts:730` | Paying a library-fine invoice never sets `library_fines.status = 'settled'`. | Update linked `library_fines` inside `recordFeePayment` transaction when invoice balance reaches `0`. | Yes |
| `DB-10` | MEDIUM | PARTIAL | `financeRepository.ts:795`, `008:88-90` | `overdue` status is never set; reversal ignores `due_date < CURRENT_DATE`. | Compute overdue status cleanly in queries or update on reversal/scheduled job. | Yes |
| `DB-11` | MEDIUM | PARTIAL | `011_communications_calendar.sql:71-81` | `ON DELETE CASCADE` on targeting FKs and no `CHECK` matching `audience_type` to FK column. | Switch to `RESTRICT` or archive-only policy and add `CHECK` per `audience_type`. | Yes |
| `DB-12` | MEDIUM | PARTIAL | `003:93-112`, `005:205-215` | Legacy text + nullable FK columns on `student_enrollments` lack consistency constraint. | Backfill and enforce non-null FKs or read strictly via FKs in future migration. | Yes |
| `DB-13` | MEDIUM | PARTIAL | `communicationsRepository.ts:258-296` | Awaits external provider call inside DB transaction. | Perform external HTTP calls outside DB transaction; write queued/result status in short tx. | Yes |
| `DB-14` | LOW | PARTIAL | `012_reports_settings.sql:9-12` | `admin` omitted from explicit `role_permissions` seed for `reports.export`. | Add `('admin', 'reports.export')` in a forward migration for RBAC matrix parity. | Yes |
| `DB-15` | LOW | PARTIAL | `academicsService.ts:906-910` | `FOR UPDATE` locks both `class_sections` and `school_classes` unnecessarily. | Change to `FOR UPDATE OF s` and standardize lock order (`section` -> `student`). | Yes |
| `DB-16` | LOW | PARTIAL | `server/lib/errors.ts:36-80` | `40001` (serialization failure) and `40P01` (deadlock) unmapped (return generic `500`). | Map both to `409 RETRYABLE_CONFLICT` with safe logging. | Yes |
| `DB-17` | LOW | PARTIAL | `finance.routes.ts:63-70` | `academicYearId` query param not Zod-validated; `finance.read` exposes all fee structures to students/parents. | Validate with `z.string().uuid().optional()`; restrict structure listing if policy requires. | No |
| `DB-18` | LOW | PARTIAL | `financeRepository.ts:860-875` | `cancelInvoice` permits cancelling `0.00`-balance waived invoices, inserting `0.00` credit ledger row. | Reject cancellation if `balance_amount = 0` or skip zero-amount ledger entry. | Yes |
| `DB-19` | INFORMATIONAL | NOT VERIFIED | `001_initial_auth.sql:4` | `CREATE EXTENSION IF NOT EXISTS pgcrypto` may require elevated privileges on managed PG. | Verify extension availability or confirm PG 13+ built-in `gen_random_uuid()`. | Yes |
| `DB-20` | INFORMATIONAL | PARTIAL | `001:36-44`, `002:18-32` | `audit_logs` has no DB-level `BEFORE UPDATE OR DELETE` immutability trigger. | Add trigger + revoke `UPDATE`/`DELETE` from app DB role in production. | Yes |
| `DB-21` | INFORMATIONAL | INFORMATIONAL | `server/db/migrate.ts:46` | Forward-only runner with no prefix collision check. | Enforce unique numeric prefixes in CI and document forward-only rollback procedure. | No |

**Defect Totals (21 Findings):** **CRITICAL: 2** | **HIGH: 5** | **MEDIUM: 6** | **LOW: 5** | **INFORMATIONAL: 3**

---

## 13. Requirements That Cannot Be Verified Without PostgreSQL

- Clean sequential execution of migrations `001` through `012`, re-run idempotency, and checksum drift rejection.
- Trigger/constraint/FK/CHECK enforcement on live inserts/updates/deletes.
- Concurrent race tests: parallel `recordFeePayment` on same invoice, parallel `reverseFeePayment`, parallel `generateBulkClassInvoices`, parallel library copy checkout, parallel section placement, parallel shared-vehicle transport assignment, parallel `migrate.ts` startup.
- Exact `pg` query plans, index usage, `EXPLAIN ANALYZE` performance, and lock contention under load.
- Live RBAC & IDOR verification across seeded `admin`, `principal`, `teacher`, `accountant`, `staff`, `student`, and `parent` accounts.
- `GET /api/reports/overview` and CSV export streaming against populated tables.
- Original Master Specification traceability (`MASTER SPECIFICATION: NOT FOUND IN PROJECT`).

---

## 14. Recommended Remediation Priority

1. **Immediate (Before first live DB run):** Fix `DB-01` (`is_current` -> `is_active` in `reports.routes.ts`), `DB-03` (advisory lock in `migrate.ts`), `DB-04` (shared-vehicle capacity query), `DB-08` (`academicYearId` enrollment check), `DB-16` (`40001`/`40P01` mapping).
2. **Before Finance Production Sign-off:** Resolve `DB-02` (forward migration for ledger immutability trigger + debit/credit CHECK + missing accounting tables required by the school's actual scope), `DB-05` (concurrency-safe bulk invoicing), `DB-07` (integer-cent or SQL `NUMERIC` arithmetic), `DB-09` (library fine settlement sync), `DB-10` (overdue status logic), and decide on maker/checker, credit wallet, receipts, expenses, and transfers per the real Master Specification once supplied.
3. **Hardening:** `DB-06`, `DB-11`, `DB-12`, `DB-13`, `DB-14`, `DB-15`, `DB-17`, `DB-18`, `DB-20`, plus least-privilege DB role separating migrations from runtime app (`REVOKE UPDATE, DELETE ON finance_ledger_entries, audit_logs`).

---

## 15. Required Future Live-Database Verification Procedures

1. Provision an isolated PostgreSQL 15+ test database (do not use production data).
2. Run `npm run db:migrate` twice; verify 12 rows in `schema_migrations`, zero errors, and idempotent second run (`npm run db:status` shows all `[applied]`).
3. Verify `GET /api/reports/overview` succeeds (after fixing `DB-01`) and returns accurate aggregates matching manual SQL counts.
4. Run concurrency stress scripts (e.g., 10 parallel requests): same-invoice payments, double payment reversal, bulk class invoicing, library copy checkout, section placement at `capacity - 1`, and shared-vehicle transport assignment.
5. Verify DB-level immutability rejects `UPDATE`/`DELETE` on `finance_ledger_entries` and `audit_logs` once triggers/grants are added.
6. Run authenticated multi-role IDOR checks verifying `student` and `parent` receive `404`/`403` for other students' invoices/payments/reports.
7. Test `pg_dump` / restore round-trip and confirm checksum parity across all tables.

---

## 16. Overall Stage 2 Result

**Result: FAIL (Not Production-Ready for Database/Finance)**

Static inspection found **2 CRITICAL** defects (`DB-01` guaranteed runtime crash on `reports.routes.ts:62`, `DB-02` unguarded ledger and missing core finance subsystems), **5 HIGH** defects (`DB-03`–`DB-07`), and **16 FAIL** items on the provisional Finance checklist (mostly absent subsystems: multi-invoice/category allocations, distinct dual receipts, credit wallet, accounts/transfers, expenses/vouchers, partial reversals, maker/checker approvals, batch payment imports, advanced date/category reporting, and DB-level ledger triggers). No live PostgreSQL environment is available, so **none** of the 12 migrations or runtime DB behaviors have been verified against PostgreSQL.
