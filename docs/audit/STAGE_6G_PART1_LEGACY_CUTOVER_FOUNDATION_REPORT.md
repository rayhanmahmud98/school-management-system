# Stage 6G Part 1 — Legacy Financial Cutover Foundation Report

**Date**: 2026-12-30  
**Scope**: Foundation ONLY — schema, pure classification & reconciliation engine, read-only preview service, unified maker/checker approval wiring, API surface, unit/contract tests.  
**Execution Status**: **NOT EXECUTED** (no real historical cutover run, no legacy records mutated, no `/execute` endpoint enabled).  
**PostgreSQL Verification Status**: **NOT VERIFIED** (`DATABASE_URL`/`PGHOST` unset; `GET /api/health/ready` returns `HTTP 503`).

---

## 1. Source Tables Inspected

Inspected migrations `008_fees_finance.sql`, `014_finance_accounting_foundation.sql`, `015_payment_allocations_receipts_wallet_refunds.sql`, `017_reconciliation_foundation.sql`, `018_payment_import_foundation.sql`, and `server/db/migrate.ts`:

| Table | Role in Cutover Foundation | Currently Extracted in Preview Service |
|---|---|---|
| `student_fee_invoices` | Historical fee invoices (`accounting_status`: `legacy_unposted` / `gl_posted` / `verified_legacy`, `recognition_journal_entry_id`) | Yes (`financeLegacyCutoverService.ts`) |
| `student_fee_invoice_items` | Line-item sum consistency and revenue-account category mapping verification | Yes (joined/aggregated for invoice checks) |
| `fee_payments` | Historical payments (`financial_account_id` nullable for pre-014 rows, `accounting_status`, `journal_entry_id`) | Yes (`financeLegacyCutoverService.ts`) |
| `fee_waivers` | Historical waivers/discounts and journal/status evidence | Yes (`financeLegacyCutoverService.ts`) |
| `financial_accounts` | Physical cash/bank/MFS account lookup mapped to GL control codes (`1000`/`1010`/`1020`) | Yes (control-code lookup map) |
| `journal_entries` | Authoritative GL journal check (`source_type = 'legacy_bridge'` and `'opening_balance'` already supported in migration `014`) | Yes (double-count guard) |
| `fiscal_periods` | Open vs closed period check for row-level bridging vs opening-balance routing | Yes (period lookup) |
| `payment_allocations` | Existing invoice allocations schema (`source_record_type` supported in migration `019`) | Schema/enum ready; extractor deferred to Part 2 |
| `student_credit_wallets` / `credit_wallet_transactions` | Student credit wallet balances (`source_record_type` supported in migration `019`) | Schema/enum ready; extractor deferred to Part 2 |
| `finance_refunds` | Refund liabilities (`source_record_type` supported in migration `019`) | Schema/enum ready; extractor deferred to Part 2 |
| `journal_entry_lines` | Double-entry posting structure preserved unchanged | Referenced via existing GL engine |

Migrations `001`–`018` were **not modified**.

---

## 2. Classification Rules

Implemented in `server/lib/legacyCutover.ts` using deterministic, BigInt-safe evaluation and SHA-256 `source_fingerprint` hashing across six exact classifications:

1. **`already_gl_posted`** (`eligibility_status = 'excluded'`) — Record has `accounting_status = 'gl_posted'`, an authoritative `journal_entry_id` / `recognition_journal_entry_id`, an existing `legacy_bridge` journal entry, or already appears in `legacy_cutover_rows` with `processing_status = 'migrated'`.
2. **`ineligible_missing_source_data`** (`eligibility_status = 'excluded'`) — Missing required relational/source evidence (e.g., missing student reference, invalid date, non-positive/missing amount).
3. **`duplicate_source_record`** (`eligibility_status = 'excluded'`) — Duplicate source reference or duplicate SHA-256 `source_fingerprint` within the batch or across already-migrated records.
4. **`requires_manual_review`** (`eligibility_status = 'manual_review'`) — Arithmetic mismatches (e.g., invoice header vs line-item totals), conflicting status signals, or ambiguous source records. Blocks batch reconciliation, approval submission, and execution until resolved.
5. **`opening_balance_required`** (`eligibility_status = 'opening_balance'`) — Valid unposted legacy record where row-level historical GL posting is unsafe or unsupported (e.g., `fee_payment` with `financial_account_id IS NULL`, unmapped revenue categories, or source date outside an open fiscal period).
6. **`eligible_row_level_bridge`** (`eligibility_status = 'eligible'`) — Complete, unposted, non-duplicate record in an open fiscal period with verified account mappings and balanced source amounts ready for future `legacy_bridge` GL posting.

`assertNoLegacyGlDoubleCount` checks `accountingStatus === 'gl_posted'`, existing `journalEntryId`, `existingMigratedSourceKeys` (`${sourceRecordType}:${sourceRecordId.toLowerCase()}`), and `existingLegacyBridgeJournalIds` (`sourceRecordId.toLowerCase()`, matching `financeLegacyCutoverService.ts` and `classifyLegacyWaiver`).

---

## 3. Cutover Schema (Migration `019_legacy_cutover_foundation.sql`)

Forward-only migration following `server/db/migrate.ts` conventions (no outer `BEGIN`/`COMMIT`, sorted prefix `019`, advisory-lock safe, SHA-256 checksum tracked):

- **RBAC permissions** (`permissions` + `role_permissions`):
  - `finance.cutover.read` (`admin`, `principal`, `accountant`)
  - `finance.cutover.manage` (`admin`, `accountant`)
  - `finance.cutover.approve` (`admin`, `principal`)
  - `finance.cutover.execute` (`admin` only)
  - `student` and `parent` receive **no** cutover permissions.
- **Sequences** (`finance_sequences`): `'CUT:YYYY'` (`CUT-YYYY-000001`) and `'OBC:YYYY'` (`OBC-YYYY-000001`) using `Asia/Dhaka`.
- **Approval constraint extension**: Drops and recreates `finance_approval_requests_request_type_check` preserving all 14 existing values from migrations `014`, `016`, and `017`, adding `'legacy_cutover'` and `'cutover_opening_balance'`.
- **Tables** (dedicated cutover audit tables; `payment_import_batches` is not overloaded):
  - `legacy_cutover_batches` — batch metadata, cutover scope/date, deterministic row counts (sum constraint), BigInt-compatible `NUMERIC(14,2)` reconciliation totals, `is_reconciled` invariant, `no_self_approval` check, active & completed partial unique indexes per `(cutover_type, source_table, cutover_date)`, idempotency index, and `trg_legacy_cutover_batches_guard` blocking deletes, core field edits, and terminal status transitions.
  - `legacy_cutover_rows` — per-record source snapshot, 64-char hex `source_fingerprint`, classification, GL target codes, `target_journal_entry_id`, global partial unique indexes on `(source_record_type, source_record_id)` and `(source_fingerprint)` where `processing_status = 'migrated'`, and `trg_legacy_cutover_rows_guard` blocking deletes and evidence/classification mutations.
  - `legacy_opening_balances` — documented opening balance entries referencing `ledger_accounts`, optional `financial_accounts`, `balance_category`, `direction`, `source_evidence`, `reconciliation_reference`, `source_fingerprint`, partial unique index for active records, `no_self_approval` check, posted-state requirements, and `trg_legacy_opening_balances_guard` enforcing permanent immutability once posted.

---

## 4. Accounting Mapping

Maps legacy records onto the existing chart of accounts without creating a second ledger:

| Record / Scenario | Debit | Credit | Notes |
|---|---|---|---|
| Eligible legacy invoice (`student_fee_invoices`) | `1100` (Student Receivables) | `4000` (Fee Revenue) | Row-level bridge when open period & mapped categories exist |
| Opening-balance legacy invoice (closed/unmapped) | `1100` (Student Receivables) | `3000` (Opening Balance Equity) | Avoids fabricating revenue in closed/unmapped periods |
| Eligible legacy payment with physical account | `1000` (Cash) / `1010` (Bank) / `1020` (MFS) | `2100` (Unallocated Receipts / Customer Control) | Account code derived from `financial_accounts.account_type` (default `1010`) |
| Opening-balance legacy payment (`financial_account_id IS NULL`) | `3000` (Opening Balance Equity) | `2100` (Unallocated Receipts / Customer Control) | Never fabricates historical cash/bank/MFS movement |
| Eligible legacy waiver (`fee_waivers`) | `5900` (Waiver / Discount Expense) | `1100` (Student Receivables) | Only when unposted and in open period |

Opening balance table categories also cover `student_receivables`, `unallocated_receipts`, `student_credit_wallets`, `refund_liabilities`, `financial_account_cash_bank_mfs`, and `offset_opening_equity` (for Part 2 opening balance drafting/posting).

---

## 5. Opening Balance Methodology

Historical records lacking verifiable physical account linkage (such as pre-014 `fee_payments` with `financial_account_id IS NULL`), missing revenue category mappings, or falling inside closed fiscal periods are routed to `opening_balance_required` instead of fabricating backdated bank/cash transactions or mutating closed periods. Each opening balance entry in `legacy_opening_balances` requires documented `source_evidence`, a `reconciliation_reference`, a SHA-256 `source_fingerprint`, an open target `fiscal_period_id`, and independent maker/checker approval prior to GL posting.

---

## 6. Approval Model

Integrated directly with the existing unified `finance_approval_requests` engine in `server/repositories/accountingRepository.ts`:

- `legacy_cutover` and `cutover_opening_balance` map to required permission `finance.cutover.approve`.
- Maker/checker separation is enforced at **both** application level (`server/lib/legacyCutover.ts`) and database level (`CHECK` + triggers) — **even `admin` cannot self-approve** a batch or opening balance they requested.
- `approveLegacyCutoverApprovalTx` transitions the batch to `'approved'` **without** executing GL postings (mirroring `expense_payment`), keeping approval strictly separate from execution.
- `rejectLegacyCutoverApprovalTx` transitions the batch to terminal `'rejected'`.

---

## 7. Reconciliation Requirements

Implemented in `summarizeCutoverPreviewAndReconciliation` (`server/lib/legacyCutover.ts`) and mirrored by `CHECK` constraints in migration `019`:

- All arithmetic uses exact `BigInt` minor units (no floating-point rounding drift).
- `total_rows` must equal the sum of all 6 classification buckets.
- `is_reconciled` can only be `true` when:
  - `variance_amount = 0`,
  - `proposed_debit_total = proposed_credit_total`, and
  - `manual_review_rows = 0`.
- Unreconciled batches cannot be submitted for approval, approved, or executed.

---

## 8. Security & API Surface

Mounted under `/api/finance` (`server/routes/financeLegacyCutover.routes.ts` mounted from `server/routes/finance.routes.ts`):

| Method & Path | Permission | Notes |
|---|---|---|
| `GET /api/finance/cutover/batches` | `finance.cutover.read` | Lists cutover batches |
| `GET /api/finance/cutover/batches/:id` | `finance.cutover.read` | Batch detail + reconciliation summary |
| `GET /api/finance/cutover/batches/:id/rows` | `finance.cutover.read` | Paginated row classifications |
| `GET /api/finance/cutover/opening-balances` | `finance.cutover.read` | Lists opening balance records |
| `POST /api/finance/cutover/preview` | `finance.cutover.manage` | Read-only legacy scan + persists preview batch/rows only (no legacy mutations) |
| `POST /api/finance/cutover/batches/:id/submit-approval` | `finance.cutover.manage` | Submits reconciled batch to unified approval queue |
| `POST /api/finance/cutover/batches/:id/cancel` | `finance.cutover.manage` | Cancels unprocessed draft/previewed batch |

Security controls verified in source & tests:
- Authentication required on every route; CSRF protection (`X-Requested-With`) enforced on state-changing `POST` endpoints.
- `student` and `parent` roles unconditionally denied in **both** route middleware and `assertCutoverPermission` inside every service function before DB access.
- Parameterized SQL exclusively; no `account_number_masked` or raw bank account identifiers projected in preview responses.
- Transactional advisory locking / idempotency guards and immutable audit history triggers.
- **No `/execute` endpoint exists in Part 1**, and the execution gate helper explicitly returns blocked in Part 1.

---

## 9. Tests & Exact Verification Results

### Fixes Completed During Final Verification
1. `server/lib/legacyCutover.ts` (`assertNoLegacyGlDoubleCount`, line 172): Changed `existingLegacyBridgeJournalIds.has(key)` to `existingLegacyBridgeJournalIds.has(params.sourceRecordId.toLowerCase())` so it matches both `financeLegacyCutoverService.ts` and `classifyLegacyWaiver`.
2. `tests/unit/stage6fPart2PaymentImport.test.ts` (line 436): Updated static migration assertion from `migrationFiles.at(-1) === '018_payment_import_foundation.sql'` to verify `018_payment_import_foundation.sql` remains present at index `17` as an unmodified prefix, allowing forward-only migrations `019+`.

### Executed Commands & Results
- **Unit & Contract Test Suite**: `npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`
  - **Result**: `229/229` passed, `0` failed, `36` suites (`8.9s`).
  - Stage 6G Part 1 tests (`tests/unit/stage6gPart1LegacyCutover.test.ts`): `9/9` passed (7 classification/reconciliation/RBAC/gate tests + 2 migration/architecture contract tests).
  - *Note*: These are unit and static contract tests only. They do **not** prove live PostgreSQL migration execution or end-to-end DB transactions.
- **Production Build**: `compile_applet`
  - **Result**: `PASS` (`Build succeeded - the applet is compiled`).
- **Typecheck / Lint**: `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`)
  - **Result**: `PASS`.
- **Dev Server Smoke Check** (after `restart_dev_server`, against `http://127.0.0.1:3000`):
  - `GET /api/health/ready` → `503` (PostgreSQL unavailable)
  - `GET /api/finance/cutover/batches` → `401`
  - `GET /api/finance/cutover/batches/00000000-0000-4000-8000-000000000001` → `401`
  - `GET /api/finance/cutover/batches/00000000-0000-4000-8000-000000000001/rows` → `401`
  - `GET /api/finance/cutover/opening-balances` → `401`
  - `POST /api/finance/cutover/preview` (with `X-Requested-With`) → `401`
  - `POST /api/finance/cutover/preview` (without `X-Requested-With`) → `403`
  - `POST /api/finance/cutover/batches/:id/submit-approval` (with `X-Requested-With`) → `401`
  - `POST /api/finance/cutover/batches/:id/cancel` (with `X-Requested-With`) → `401`
  - `POST /api/finance/cutover/batches/:id/execute` (with `X-Requested-With`) → `401` (no `/execute` route registered)

---

## 10. PostgreSQL Verification Status

**NOT VERIFIED.** PostgreSQL is unavailable in this environment (`DATABASE_URL`/`PGHOST` unset; `/api/health/ready` returns `HTTP 503`). Migration `019_legacy_cutover_foundation.sql` has not been applied to a live PostgreSQL instance, and live preview queries, approval triggers, constraint rejections, partial unique indexes, and advisory locks remain to be verified against a real staging PostgreSQL database with a verified backup before any execution stage.

---

## 11. Remaining Limitations

- **No live PostgreSQL execution or dry run** performed (DB unavailable in environment).
- **No `/execute` posting endpoint** enabled in Part 1 (intentionally locked behind the Part 1 guard).
- **No Cutover frontend UI** implemented yet (planned for a later part after backend execution/opening-balance drafting).
- **Extended source extractors** for `payment_allocations`, `student_credit_wallets`, `finance_refunds`, and standalone `financial_accounts` opening balances are represented in the migration `019` schema and enum contracts, but preview extraction currently focuses on `student_fee_invoices`, `student_fee_invoice_items`, `fee_payments`, and `fee_waivers`.
- **Opening balance creation/editing/submission endpoints** (`POST /api/finance/cutover/opening-balances`) remain to be added alongside Part 2 cutover execution workflows.
