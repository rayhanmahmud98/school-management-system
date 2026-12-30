# SCHOOL MONITOR — Stage 6F Part 1 Report
## CSV Import Foundation & Payment Import Architecture

**Date:** 2026-12-30  
**Scope:** CSV-only payment import foundation (database migration `018`, strict RFC-4180 parser, dry-run preview, atomic all-or-nothing execution reusing `collectPaymentTx`, RBAC-gated API routes, unit & contract tests).  
**Excluded:** XLSX/ExcelJS, ORMs, second payment engine, second general ledger, external payment gateways, frontend UI (deferred to subsequent Stage 6F part), and Stage 6G legacy cutover.

---

## 1. Reused Existing Infrastructure

Zero duplicate CSV, hashing, payment, receipt, or accounting engines were introduced:

| Concern | Reused Module / Export |
| --- | --- |
| Byte safety & CSV/UTF-8/XSS/ZIP/EXE checks | `assertSafeCsvBytes` (`server/lib/financeReconciliation.ts`) |
| RFC-4180 CSV parser | `parseRfc4180Csv` (`server/lib/financeReconciliation.ts`) |
| Header normalization & cell sanitization | `normalizeHeader`, `sanitizeStatementTextCell` (`server/lib/financeReconciliation.ts`) |
| Strict calendar date parser | `parseStatementDateStrict` (`server/lib/financeReconciliation.ts`) |
| SHA-256 hex digest | `computeReconSha256Hex` (`server/lib/financeReconciliation.ts`) |
| Base64 decoding & safe filename | `decodeBase64Strict`, `sanitizeDownloadFilename` (`server/lib/uploadValidation.ts`) |
| Exact BigInt minor-unit money math | `toMinorUnits`, `fromMinorUnits` (`server/lib/money.ts`) |
| Payment confirmation, GL posting, account tx, dual receipts, idempotency, audit | Extracted `collectPaymentTx` (`server/services/financePaymentService.ts`) |
| Audit logging | `writeAuditLog` (`server/repositories/userRepository.ts`) |
| Batch sequencing | `finance_sequences` (`IMP:YYYY` → `IMP-YYYY-000001`) |

Four existing internal helpers in `server/lib/financeReconciliation.ts` were minimally exported with zero behavior change.

---

## 2. Database Foundation — Migration `018_payment_import_foundation.sql`

Forward-only migration preserving migrations `001`–`017` and all historical financial data (no `DROP TABLE`, `DROP COLUMN`, `DELETE FROM`, `TRUNCATE`, or outer `BEGIN`/`COMMIT`):

- **RBAC permissions & default grants:**
  - `finance.imports.read` → `admin`, `principal`, `accountant`
  - `finance.imports.create` → `admin`, `accountant`
  - `finance.imports.execute` → `admin`, `accountant`
- **Sequence seed:** `finance_sequences` key `'IMP:' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Dhaka', 'YYYY')`.
- **`payment_import_batches`:**
  - `batch_number` (`UNIQUE`), `original_filename`, `csv_sha256` (`CHAR(64)` hex check), `financial_account_id`, `import_date`, `fiscal_period_code`, `default_payment_method`.
  - Exact `NUMERIC(14,2)` `total_valid_amount` (non-negative check).
  - Row counts check: `total_rows = valid_rows + invalid_rows + duplicate_rows`.
  - `status IN ('previewed', 'blocked', 'executed', 'failed', 'cancelled')`.
  - All-or-nothing DB invariant `payment_import_batches_executed_all_valid`: `status <> 'executed' OR (invalid_rows = 0 AND duplicate_rows = 0 AND valid_rows > 0 AND executed_at IS NOT NULL)`.
  - Unique `idempotency_key` (partial) and unique `(financial_account_id, csv_sha256) WHERE status = 'executed'`.
  - Immutability trigger `guard_payment_import_batch_mutation()` blocks `DELETE`, core field edits, and transitions out of terminal `executed`/`cancelled`.
- **`payment_import_rows`:**
  - `batch_id`, `row_number` (`>= 2`), `raw_data JSONB`, `student_identifier`, `resolved_student_id`, `payment_amount NUMERIC(14,2) (> 0)`, `payment_date`, `payment_method`, `external_reference`, `payer_name`, `payer_relation`, `notes`.
  - `validation_status IN ('valid', 'invalid', 'duplicate')`, `validation_errors JSONB`, `duplicate_fingerprint CHAR(64)`.
  - `processing_status IN ('pending', 'committed', 'rolled_back', 'skipped_blocked')`, `payment_id`, `receipt_number`.
  - Constraints: `UNIQUE (batch_id, row_number)`, `payment_import_rows_committed_requires_payment`.
  - Immutability trigger `guard_payment_import_row_mutation()` blocks `DELETE`, evidence edits, and modifying `payment_id` once linked.
- **Additive extension on `fee_payments`:**
  - Column `import_batch_id UUID REFERENCES payment_import_batches(id) ON DELETE RESTRICT` + partial index `idx_fee_payments_import_batch`.
  - Expanded `fee_payments_payment_source_check` to `('legacy_single', 'direct_multi', 'wallet_topup', 'batch_import')`.
  - Trigger `guard_fee_payment_import_batch_link()` prevents modifying `import_batch_id` after creation.

---

## 3. Strict CSV Validation Rules (`server/lib/paymentImportCsv.ts`)

- Limits: `PAYMENT_IMPORT_MAX_CSV_BYTES = 2 MB`, `PAYMENT_IMPORT_MAX_ROWS = 2000`.
- Upload validation rejects non-`.csv` extensions, ZIP/XLSX (`PK`) and EXE (`MZ`) signatures, binary magic bytes, null bytes, invalid UTF-8, empty files, and HTML/XML/script markup; strips UTF-8 BOM and sanitizes path traversal filenames.
- Preserves UTF-8 / Bengali Unicode text in student/payer names, references, and notes while collapsing embedded whitespace/newlines cleanly via `sanitizeStatementTextCell`.
- Rejects empty headers, normalized duplicate headers, and missing required columns (`student_identifier`/`student_code`/`admission_number`/`student_id`, `amount`/`payment_amount`/`paid_amount`, `payment_date`/`date`/`txn_date`/`transaction_date`/`paid_date`).
- Checks exact row column count, strict positive money formatting (rejects `0`, negatives, scientific notation, currency symbols, malformed comma grouping, `>2` decimals), and strict calendar dates (`YYYY-MM-DD` / `DD/MM/YYYY`).
- Computes deterministic SHA-256 duplicate fingerprints: keyed by `(financialAccountId, normalized externalReference)` when reference is present (matching `idx_fee_payments_ref_unique`), else `(financialAccountId, studentIdentifier, paymentAmount, paymentDate)`.

---

## 4. Dry-Run Preview & All-or-Nothing Execution (`server/services/financePaymentImportService.ts`)

- **Dry-run preview (`previewPaymentImportBatch`):**
  - Validates active `financial_accounts` row (`FOR SHARE`).
  - Resolves students safely via parameterized SQL (`id`, `LOWER(btrim(student_code))`, `LOWER(btrim(admission_number))`), flagging missing or ambiguous (`>1`) matches as `invalid`.
  - Detects DB duplicate references against non-reversed `fee_payments` for the target account and detects previously `executed` batches with the same `(financial_account_id, csv_sha256)`.
  - Persists only `payment_import_batches`, `payment_import_rows`, and `audit_logs` (`payment_import_previewed`). Zero writes to `fee_payments`, `receipts`, `journal_entries`, `financial_account_transactions`, or `credit_wallet_transactions`.
- **Atomic execution (`executePaymentImportBatch`):**
  - Requires explicit `confirmExecution: true` and matching `expectedCsvSha256`.
  - Locks batch `FOR UPDATE`, supports idempotent replay via `executeIdempotencyKey`, enforces `evaluateBatchExecutionReadiness`, acquires `pg_advisory_xact_lock('pay_import_exec:<account>:<sha>')`, re-checks duplicate executed batches, locks `financial_accounts` `FOR SHARE`, locks rows `FOR UPDATE`, and revalidates every row and DB external reference.
  - Invokes `collectPaymentTx` for each row inside **one shared PostgreSQL transaction** with `paymentSource: 'batch_import'`, `importBatchId: batch.id`, `allocations: []`, `creditExcessToWallet: false`, and deterministic `idempotencyKey: import:<batchId>:row:<rowNumber>`.
  - On any failure after preflight lock, PostgreSQL rolls back all financial writes and a separate post-rollback transaction updates batch `status = 'failed'`, safe `failure_reason`, rows `processing_status = 'rolled_back'`, and writes `audit_logs` (`payment_import_failed`).
- **Cancellation (`cancelPaymentImportBatch`):** Only `previewed`/`blocked` batches can transition to `cancelled`; records reason and `payment_import_cancelled` audit event.

---

## 5. Accounting Boundary (`collectPaymentTx`)

- Extracted `collectPaymentTx(client, input, actor, meta)` in `server/services/financePaymentService.ts` with optional `importBatchId?: string | null`.
- Kept `collectPayment` as `return withTransaction((client) => collectPaymentTx(client, input, actor, meta));` so existing single-payment collection behavior is unchanged.
- `import_batch_id` is written on the initial `INSERT INTO fee_payments` (satisfying `fee_payments` immutability triggers from migration `015`).

---

## 6. API Routes & Security (`server/routes/financePaymentImports.routes.ts`)

Mounted under `/api/finance` (with global `requireAuth` and CSRF protection already active in `server/app.ts` / `server/routes/finance.routes.ts`):

- `GET /api/finance/imports/payments/batches` (`finance.imports.read`)
- `GET /api/finance/imports/payments/batches/:id` (`finance.imports.read`)
- `POST /api/finance/imports/payments/preview` (`finance.imports.create`, route-scoped `express.json({ limit: '4mb' })` bypassed from `1mb` default in `server/app.ts`)
- `POST /api/finance/imports/payments/batches/:id/execute` (`finance.imports.execute`)
- `POST /api/finance/imports/payments/batches/:id/cancel` (`finance.imports.create`)

`student` and `parent` roles are unconditionally blocked (`403 FORBIDDEN`) in both route middleware and `hasStage6fImportPermission`.

---

## 7. Files Created / Modified

**Created:**
- `server/db/migrations/018_payment_import_foundation.sql`
- `server/lib/paymentImportCsv.ts`
- `server/services/financePaymentImportService.ts`
- `server/routes/financePaymentImports.routes.ts`
- `tests/unit/stage6fPart1PaymentImport.test.ts`
- `docs/audit/STAGE_6F_PART1_CSV_IMPORT_FOUNDATION_REPORT.md`

**Modified:**
- `server/lib/financeReconciliation.ts` (exported 4 existing helpers)
- `shared/schemas/finance.ts` (added `'batch_import'` to `PAYMENT_SOURCES` and Stage 6F Zod schemas/types)
- `server/services/financePaymentService.ts` (extracted `collectPaymentTx`, added optional `importBatchId`)
- `server/app.ts` (bypassed default `1mb` JSON parser for `/api/finance/imports/payments/preview`)
- `server/routes/finance.routes.ts` (mounted `financePaymentImportsRouter`)
- `server/lib/migration017.test.ts` (relaxed hardcoded `files.length === 17` to `>= 17` with strict sequential prefix check)

---

## 8. Verification Results

- **Unit & contract test suite (`npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`):** `201/201` passed, `0` failed (`32` suites).
- **TypeScript (`lint_applet` → `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`):** Passed.
- **Production build (`compile_applet`):** Succeeded.
- **Dev server restart (`restart_dev_server`):** Succeeded.
- **Live unauthenticated HTTP checks (`http://localhost:3000`):**
  - `GET /api/finance/imports/payments/batches` → `HTTP 401`
  - `GET /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001` → `HTTP 401`
  - `POST /api/finance/imports/payments/preview` → `HTTP 401`
  - `POST /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001/execute` → `HTTP 401`
  - `POST /api/finance/imports/payments/batches/00000000-0000-4000-8000-000000000001/cancel` → `HTTP 401`
  - `GET /api/health/ready` → `HTTP 503 Service Unavailable`

---

## 9. Explicitly NOT VERIFIED (Environment Limitation)

PostgreSQL is unavailable in this environment (`DATABASE_URL`/`PGHOST` unset; `/api/health/ready` returns `HTTP 503`). Therefore, the following are **NOT VERIFIED** against a live database and must be executed in staging with a verified backup before production use:

- Live application of migration `018_payment_import_foundation.sql` (including triggers, partial unique indexes, and `fee_payments_payment_source_check` replacement).
- Live end-to-end execution of `previewPaymentImportBatch`, `executePaymentImportBatch`, and `cancelPaymentImportBatch` against real PostgreSQL tables.
- Real PostgreSQL atomic rollback behavior under mid-batch failure (e.g. duplicate reference collision on row N) and separate post-rollback failure-history persistence.
- Concurrent execution advisory-lock serialization (`pg_advisory_xact_lock`) and idempotent replay under simultaneous requests.
- Authenticated RBAC enforcement for `accountant`, `principal`, `admin`, `student`, and `parent` sessions.
