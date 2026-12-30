# SCHOOL MONITOR — Stage 6F Part 2 Report
## Payment Import Processing & API Integration

**Date:** 2026-12-30  
**Scope:** Backend completion of the CSV payment import lifecycle, richer duplicate/conflict detection, student locking, sanitized error handling, row inspection and processing results API endpoints, defense-in-depth RBAC, and Stage 6F Part 2 tests.  
**Excluded:** Frontend CSV import UI (deferred), XLSX/ExcelJS support, ORMs, second payment/accounting engine, modifications to migrations `001`–`018`, and Stage 6G legacy cutover.

---

## 1. Lifecycle Implementation

All 11 lifecycle stages reuse the exact batch and row states defined in migration `018` (`payment_import_batches.status`: `previewed`, `blocked`, `executed`, `failed`, `cancelled`; `payment_import_rows.validation_status`: `valid`, `invalid`, `duplicate`; `processing_status`: `pending`, `committed`, `rolled_back`, `skipped_blocked`):

1. **Upload CSV:** Base64 CSV payload validated by `validatePaymentImportCsvUpload` (route-scoped `4 MB` JSON parser bypassed from the global `1 MB` limit).
2. **Parse & validate:** Strict RFC-4180 parsing (`parsePaymentImportCsv`) preserving UTF-8/Bengali text, validating required headers, duplicate headers, exact row column counts, positive money formats, and strict calendar dates.
3. **Dry-run preview:** `previewPaymentImportBatch` resolves students (`id`, `LOWER(btrim(student_code))`, `LOWER(btrim(admission_number))`), checks same-account and cross-account reference conflicts, checks unreferenced duplicate candidates, and checks prior executed CSV hashes. Zero writes to `fee_payments`, `receipts`, `journal_entries`, `financial_account_transactions`, or `credit_wallet_transactions`.
4. **Immutable batch & row persistence:** Writes `payment_import_batches` (`IMP-YYYY-XXXXXX`), `payment_import_rows`, and `audit_logs` (`payment_import_previewed`).
5. **Review validation results:** Exposed via batch detail, paginated/filtered rows endpoint, single-row inspection endpoint, and results summary endpoint.
6. **Confirm import:** Requires `confirmExecution: true` and matching `expectedCsvSha256` on `POST /api/finance/imports/payments/batches/:id/execute`.
7. **Revalidate all records:** Inside a single PostgreSQL transaction, locks batch `FOR UPDATE OF b`, acquires advisory lock `pay_import_exec:<account>:<sha>`, checks prior executed batches, locks `financial_accounts` `FOR SHARE`, locks all batch rows `FOR UPDATE`, locks all referenced `students` `ORDER BY id ASC FOR SHARE`, re-checks duplicate external references (same-account and cross-account), and re-checks unreferenced duplicate candidates.
8. **Atomic execution:** Invokes `collectPaymentTx` for every row sequentially inside **one** PostgreSQL transaction (`paymentSource: 'batch_import'`, `importBatchId: batch.id`, deterministic per-row idempotency key `import:<batchId>:row:<rowNumber>`).
9. **Row-to-payment linking:** Updates each row to `processing_status = 'committed'`, `payment_id`, and `receipt_number`.
10. **Batch completion or rollback history:** Marks batch `executed` (hydrating `executed_by_name` and `resolved_student_code` plus `resultSummary`) or, on any post-preflight failure, rolls back all financial writes and records `status = 'failed'`, safe `failure_reason`, rows `processing_status = 'rolled_back'`, and `audit_logs` (`payment_import_failed`) in a separate post-rollback transaction.
11. **Retrieve history & results:** Full list, detail, row-level, and result-summary endpoints.

---

## 2. API Endpoints

Mounted under `/api/finance` (`server/routes/financePaymentImports.routes.ts`), inheriting `requireAuth` and CSRF protection:

| Method & Path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/finance/imports/payments/batches` | `finance.imports.read` | Paginated batch list with `status`, `financialAccountId`, `from`, `to` filters |
| `GET /api/finance/imports/payments/batches/:id` | `finance.imports.read` | Full batch detail, rows, and computed `resultSummary` |
| `GET /api/finance/imports/payments/batches/:id/rows` | `finance.imports.read` | Paginated row list with optional `validationStatus` and `processingStatus` filters |
| `GET /api/finance/imports/payments/batches/:id/rows/:rowNumber` | `finance.imports.read` | Single-row validation error & link detail (scoped to both `batch_id` and `row_number`) |
| `GET /api/finance/imports/payments/batches/:id/results` | `finance.imports.read` | Execution/validation summary (`successfulPaymentReferences`, `failedRowReferences`, `errorSummaries`, counts, timestamps) |
| `POST /api/finance/imports/payments/preview` | `finance.imports.create` | Dry-run CSV validation & batch creation (`4 MB` route-scoped JSON body limit) |
| `POST /api/finance/imports/payments/batches/:id/execute` | `finance.imports.execute` | Confirmed atomic all-or-nothing execution |
| `POST /api/finance/imports/payments/batches/:id/cancel` | `finance.imports.create` | Cancel unprocessed (`previewed`/`blocked`) batch with required reason |

---

## 3. Transaction & Rollback Behavior

- Fixed `resolveFiscalPeriodCode` by removing a bare `catch` block that could silently swallow a DB error and leave the PostgreSQL transaction in an aborted `25P02` state.
- `executePaymentImportBatch` runs all locking, revalidation, `collectPaymentTx` calls, row updates, batch status transition, and `payment_import_executed` audit log inside one `withTransaction(...)` call.
- On any error after preflight lock, PostgreSQL aborts and rolls back all financial writes; a separate post-rollback transaction marks `payment_import_batches.status = 'failed'`, updates `pending` rows to `rolled_back`, and logs `payment_import_failed`.
- `buildImportBatchResultSummary` enforces that non-`executed` (including `failed`/`rolled_back`) batches always report `committedCount = 0` and `successfulPaymentReferences = []`.
- `mapPaymentImportExecutionError` sanitizes PostgreSQL errors (`23505`, `23503`, `23514`, `22P02`, `40001`, `40P01`, `55000`, `42P01`) and unexpected runtime errors into consistent `AppError` responses with no SQL text or stack traces exposed.
- Idempotency protection: batch row lock (`FOR UPDATE OF b`), advisory transaction lock (`pay_import_exec:<account>:<sha>`), per-row `collectPaymentTx` idempotency key (`import:<batchId>:row:<rowNumber>`), DB partial unique index `idx_payment_import_batches_executed_sha_unique`, and optional `executeIdempotencyKey` replay check.

**Note:** True ACID rollback and concurrency serialization require a live PostgreSQL instance and are explicitly marked **NOT VERIFIED** below.

---

## 4. Duplicate & Conflict Detection

- **In-file duplicates:** Fingerprint keyed by `(financialAccountId, normalized externalReference)` when reference is present, else `(financialAccountId, studentIdentifier, paymentAmount, paymentDate)`.
- **Legitimate repeated amounts:** Identical amounts across different students or different dates are allowed (verified by unit test).
- **Repeated file imports:** Blocked via `(financial_account_id, csv_sha256)` check against `status = 'executed'` batches in both preview and execute, backed by migration `018` partial unique index.
- **Existing payment reference conflicts (`describeExistingPaymentReferenceConflict`):** Checks non-reversed `fee_payments` across **all** financial accounts and explicitly reports:
  - same-account duplicate references with any conflicting `student`, `amount`, or `payment_date` fields;
  - cross-account reference conflicts (`financial_account`, plus any other conflicting fields).
- **Unreferenced duplicate candidates (`loadExistingNoRefPaymentsTx`):** Flags incoming rows without `external_reference` that match an existing non-reversed payment on the same `(financial_account_id, student_id, amount, payment_date)`, instructing the operator to supply a unique `external_reference` if it is a distinct payment.
- No duplicate rows are silently discarded; every duplicate/conflict is preserved in `payment_import_rows` with actionable error explanations and blocks all-or-nothing execution.

---

## 5. Payment Accounting Integration

All payment creation is routed solely through `collectPaymentTx` (`server/services/financePaymentService.ts`):

- Preserves selected `financialAccountId`, `paymentMethod`, resolved `studentId`, `referenceNumber`, `paymentDate`, `payerName`, `payerRelation`, and `notes`.
- Reuses `nextReceiptSequence`, `buildPaymentConfirmationLines` (`DR Cash/Bank/MFS / CR 2100 Unallocated Student Receipts`), `postJournalEntryTx`, `financial_account_transactions`, `finance_ledger_entries`, `executePaymentAllocationTx` (when allocations are supplied), `buildExcessToWalletJournalLines` / `credit_wallet_transactions` (when wallet credit is requested), `issueDualReceiptsForPaymentTx`, and `audit_logs` (`fee_payment_collected`).
- Zero independent `INSERT INTO fee_payments`, `receipts`, `journal_entries`, or `credit_wallet_transactions` statements exist in `financePaymentImportService.ts`.
- **Schema boundary note:** Migration `018` `payment_import_rows` does not include `invoice_id` or `credit_excess_to_wallet` columns; imported bank/MFS payments post cleanly as `unallocated` GL receipts (`allocations: []`, `creditExcessToWallet: false`) ready for allocation via the existing Stage 6C allocation workflow (which enforces invoice/category-level allocation rules). No change to migrations `001`–`018` was required.

---

## 6. Receipt & Journal Behavior

- Each CSV row invokes `collectPaymentTx` exactly once with a deterministic per-row idempotency key, guaranteeing at most one confirmed `fee_payments` record per row.
- Each committed row generates sequential receipt number `RCP-YYYY-XXXXXX`, both distinct dual receipts (`student_guardian` and `institutional_office`), and a balanced confirmation journal entry (`DR Cash/Bank/MFS / CR 2100`).
- `payment_import_rows.payment_id` and `receipt_number` link back to the resulting payment, and `fee_payments.import_batch_id` links back to the batch (immutable after creation).

---

## 7. RBAC & Security

- Uses exact migration `018` permission codes: `finance.imports.read`, `finance.imports.create`, `finance.imports.execute`.
- `student` and `parent` roles are unconditionally blocked (`403 FORBIDDEN`) in both route middleware **and** defense-in-depth `assertStaffImportActor` inside every exported service function (verified by direct unit tests before any DB call).
- Unpermitted staff and read-only `principal` users are denied write/execute/cancel operations (`403 FORBIDDEN`).
- Row inspection queries scope strictly by `WHERE r.batch_id = $1 AND r.row_number = $2`.
- All queries use parameterized SQL (`$1`, `$2`, ...).
- Sensitive account fields (e.g., `account_number_masked`) are never selected or returned; DTOs expose only `financialAccountId`, `financialAccountCode`, and `financialAccountName`.
- CSRF protection confirmed live (`POST /api/finance/imports/payments/preview` without `X-Requested-With` returned `HTTP 403`).

---

## 8. Tests & Exact Results

**Command:** `npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`  
**Result:** `210/210` passed, `0` failed, `0` skipped (`32` suites, duration `11462 ms`).

Added `tests/unit/stage6fPart2PaymentImport.test.ts` (9 tests, clearly separated from live DB verification):
1. Pure unit test: legitimate repeated amounts across students/dates are not flagged as duplicates.
2. Pure unit test: `describeExistingPaymentReferenceConflict` detects exact same-account duplicates, conflicting `student`/`amount`/`payment_date`, and cross-account reference conflicts.
3. Pure unit test: `buildImportBatchResultSummary` reports executed payment refs, prevents failed/rolled-back batches from reporting committed payments, and groups blocked error summaries.
4. Pure unit test: `mapPaymentImportExecutionError` maps `23505`, `23503`, `23514`, `22P02`, `40001`, `40P01`, `55000`, `42P01`, and unknown errors safely without leaking SQL/stack traces.
5. Pure unit test: `listPaymentImportRowsQuerySchema` and `paymentImportRowParamsSchema` validation bounds & UUID enforcement.
6. Direct service RBAC test: all 8 exported service functions deny `student`, `parent`, and unpermitted `teacher` (`403 FORBIDDEN`) before any DB call; read-only `principal` denied create/execute/cancel.
7. Contract test: deterministic locking order (`FOR UPDATE OF b`, advisory lock, account `FOR SHARE`, students `ORDER BY id ASC FOR SHARE`), no bare `catch` in `resolveFiscalPeriodCode`, batch+row scoping, no `account_number_masked`, no direct financial table inserts in import service.
8. Contract test: `collectPaymentTx` preserves GL posting, account tx, allocation, wallet credit, sequential receipts, dual receipts, and audit logging.
9. Contract test: all 8 API routes present, `getActor(req)` passed to every service call, and migration chain ends at `018_payment_import_foundation.sql`.

---

## 9. Build, Typecheck & Live HTTP Checks

- **TypeScript (`lint_applet` → `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`):** Passed.
- **Production build (`compile_applet`):** Succeeded.
- **Dev server restart (`restart_dev_server`):** Succeeded.
- **Live HTTP checks (`http://localhost:3000`):**
  - `GET /` → `HTTP 200`
  - `GET /api/finance/imports/payments/batches` (unauthenticated) → `HTTP 401`
  - `GET /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001` (unauthenticated) → `HTTP 401`
  - `GET /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001/rows` (unauthenticated) → `HTTP 401`
  - `GET /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001/rows/2` (unauthenticated) → `HTTP 401`
  - `GET /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001/results` (unauthenticated) → `HTTP 401`
  - `POST /api/finance/imports/payments/preview` (unauthenticated, with CSRF header) → `HTTP 401`
  - `POST /api/finance/imports/payments/preview` (missing `X-Requested-With`) → `HTTP 403`
  - `POST /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001/execute` (unauthenticated, with CSRF header) → `HTTP 401`
  - `POST /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001/cancel` (unauthenticated, with CSRF header) → `HTTP 401`
  - `GET /api/health/ready` → `HTTP 503`

---

## 10. PostgreSQL Verification Status

**Status: `NOT VERIFIED` (PostgreSQL unavailable in this environment; `/api/health/ready` returns `HTTP 503`).**

The following require a live PostgreSQL staging database with a verified backup before production release:
- Applying migration `018_payment_import_foundation.sql` and verifying triggers/partial unique indexes.
- End-to-end execution of preview → review → execute → results → cancel flows against live tables.
- Mid-batch failure rollback atomicity (verifying zero partial `fee_payments`, `receipts`, `journal_entries`, or `financial_account_transactions` remain) and post-rollback failure-history persistence.
- Concurrent `POST /batches/:id/execute` serialization under `FOR UPDATE OF b` and `pg_advisory_xact_lock`.
- Real authenticated HTTP tests across `admin`, `accountant`, `principal`, `teacher`, `student`, and `parent` sessions.

---

## 11. Remaining Limitations

- **Frontend UI not yet built** (backend-only scope for Part 2).
- **No per-row invoice allocation column in CSV yet** (migration `018` stores unallocated bank/MFS collection rows; invoices are allocated via the existing Stage 6C allocation workflow after import).
- **No XLSX support** (CSV-only by approved scope).
- **Playwright authenticated flow not executed** (no live PostgreSQL session available).
