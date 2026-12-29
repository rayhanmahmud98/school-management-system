# SCHOOL MONITOR — Stage 6D Part 2: Database Foundation Report
## Account Transfers, Expense Categories, Expense Vouchers & Attachments

**Stage:** Stage 6D — Part 2 of 7 (Database Foundation Only)  
**Date:** 29 December 2026  
**Migration Created:** `server/db/migrations/016_account_transfers_expenses.sql`  
**Static Tests Added:** `server/lib/migration016.test.ts` (and updated `server/lib/migration015.test.ts:30` from exact count `15` to `>= 15` for forward-only compatibility)  
**Scope:** Additive SQL migration and static validation tests only; no backend execution services or frontend UI implemented

---

## Status Legend

- **PASS** — Verified successfully with executed static/unit/build checks.
- **FAIL** — Defect found and not resolved.
- **BLOCKED** — Cannot be executed in this environment due to missing live PostgreSQL.
- **NOT VERIFIED** — Not tested against a live PostgreSQL instance or runtime flow.
- **NOT APPLICABLE** — Outside Part 2 scope.

---

## 1. Migration 016 Details

- **Path:** `server/db/migrations/016_account_transfers_expenses.sql`
- **Ordering:** Sequential 16th migration after `015_payment_allocations_receipts_wallet_refunds.sql`.
- **Policy:** Forward-only, additive, idempotent DDL (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`, `DROP TRIGGER IF EXISTS` before `CREATE TRIGGER`). No `BEGIN;`/`COMMIT;` wrappers (managed by the migration runner).
- **Reused Foundations from `014` (NOT duplicated):** `financial_accounts`, `financial_account_transactions` (including `transfer_out`, `transfer_in`, `transfer_reversal`, `expense_payment`, `expense_reversal`), `journal_entries` (`transfer`, `expense`, `manual_reversal`), `finance_approval_requests` (`account_transfer`, `expense_payment`), `ledger_accounts`, `fiscal_periods`, and `prevent_append_only_gl_mutation()`.

---

## 2. Tables Created

| Table | Purpose | Status |
| --- | --- | --- |
| `expense_categories` | Maps institutional expense categories to eligible active non-control `expense` ledger accounts | `PASS` (static) |
| `account_transfers` | Tracks maker/checker transfers between distinct active cash/bank/MFS accounts with reversal lineage and no mutable balance column | `PASS` (static) |
| `expense_vouchers` | Tracks full expense lifecycle (`draft` → `pending_approval` → `approved` → `paid` → `reversed`, plus `rejected`/`cancelled`) | `PASS` (static) |
| `expense_attachments` | Stores protected binary supporting evidence in PostgreSQL `BYTEA` (max 8 MB) matching existing document storage conventions | `PASS` (static) |

---

## 3. Columns Added to Existing Tables

| Table | Column | Definition | Status |
| --- | --- | --- | --- |
| `journal_entry_lines` | `expense_category_id` | Nullable `UUID REFERENCES expense_categories(id) ON DELETE RESTRICT` (fulfilling deferred note from `014:522`) | `PASS` (static) |

---

## 4. Constraints & Triggers

- **`expense_categories`:**
  - `status IN ('active', 'inactive')`
  - Trigger `trg_expense_categories_guard`: blocks `DELETE`, freezes `code`, and validates on INSERT / mapping change / reactivation that `ledger_account_id` is an active, non-control `expense` account.
- **`account_transfers`:**
  - `amount > 0`
  - `reason` non-empty (`char_length(btrim(reason)) >= 3`)
  - `status IN ('pending_approval', 'executed', 'rejected', 'cancelled', 'reversed')`
  - `account_transfers_distinct_accounts`: `source_account_id <> destination_account_id`
  - `account_transfers_no_self_approval`: `approved_by IS NULL OR approved_by <> requested_by`
  - `account_transfers_executed_metadata` & `account_transfers_reversed_metadata`
  - Trigger `trg_account_transfers_guard`: blocks `DELETE`, locks submitted business fields, enforces one-way lifecycle and distinct checker, blocks terminal edits.
- **`expense_vouchers`:**
  - `amount > 0`, mandatory `description` (>= 3 chars) and `payee_name` (>= 2 chars)
  - `payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other')`
  - `status IN ('draft', 'pending_approval', 'approved', 'rejected', 'paid', 'cancelled', 'reversed')`
  - `expense_vouchers_no_self_approval`, `expense_vouchers_pending_metadata`, `expense_vouchers_approved_metadata`, `expense_vouchers_paid_metadata`, `expense_vouchers_reversed_metadata`
  - Trigger `trg_expense_vouchers_guard`: blocks `DELETE`, enforces active category on insert & submission, allows core field edits only while `status = 'draft'`, locks submitted fields thereafter, enforces lifecycle transitions and distinct checker.
- **`expense_attachments`:**
  - `mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')`
  - `file_size_bytes > 0 AND file_size_bytes <= 8388608` (8 MB max)
  - `checksum_sha256` length `= 64`
  - `expense_attachments_filename_safe`: rejects `/`, `\`, and `..`
  - Trigger `trg_expense_attachments_guard`: blocks hard `DELETE`, verifies `octet_length(content_bytes) = file_size_bytes` on insert, permits inserts only on `draft`/`pending_approval`/`approved` vouchers, freezes content/metadata, and blocks archiving once voucher enters `pending_approval`/`approved`/`paid`/`reversed`.
- **`finance_approval_requests`:**
  - Safely replaced `finance_approval_requests_request_type_check` to preserve all existing types (`account_transfer`, `expense_payment`, etc.) and add `transfer_reversal` and `expense_reversal`.
- **Aggregate balance note:** No row-level CHECK constraints are used for aggregate account balances (enforced transactionally in Part 3/4 services under `FOR UPDATE` row locks).

---

## 5. Indexes

- `expense_categories`: `idx_expense_categories_code_lower` (unique), `idx_expense_categories_name_lower` (unique), `idx_expense_categories_status`, `idx_expense_categories_ledger_account`
- `journal_entry_lines`: `idx_journal_lines_expense_category` (partial `WHERE expense_category_id IS NOT NULL`)
- `account_transfers`: `idx_account_transfers_idempotency` (unique partial), `idx_account_transfers_journal_unique` (unique partial), `idx_account_transfers_reversal_je_unique` (unique partial), `idx_account_transfers_source`, `idx_account_transfers_destination`, `idx_account_transfers_status_date`, `idx_account_transfers_date`
- `expense_vouchers`: `idx_expense_vouchers_idempotency` (unique partial), `idx_expense_vouchers_journal_unique` (unique partial), `idx_expense_vouchers_reversal_je_unique` (unique partial), `idx_expense_vouchers_category`, `idx_expense_vouchers_status_date`, `idx_expense_vouchers_date`, `idx_expense_vouchers_payee_lower`, `idx_expense_vouchers_financial_account` (partial)
- `expense_attachments`: `idx_expense_attachments_voucher` (partial `WHERE archived_at IS NULL`)

---

## 6. Foreign Keys

All financial foreign keys use `ON DELETE RESTRICT` to protect auditability and prevent orphaned accounting history (nullable creator/updater user references on `expense_categories` follow `014`'s `ON DELETE SET NULL` convention):
- `expense_categories.ledger_account_id` → `ledger_accounts(id)`
- `journal_entry_lines.expense_category_id` → `expense_categories(id)`
- `account_transfers.source_account_id` / `destination_account_id` → `financial_accounts(id)`
- `account_transfers.approval_request_id` / `reversal_approval_request_id` → `finance_approval_requests(id)`
- `account_transfers.journal_entry_id` / `reversal_journal_entry_id` → `journal_entries(id)`
- `account_transfers.requested_by` / `approved_by` / `executed_by` / `reversed_by` → `users(id)`
- `expense_vouchers.category_id` → `expense_categories(id)`
- `expense_vouchers.financial_account_id` → `financial_accounts(id)`
- `expense_vouchers.approval_request_id` / `reversal_approval_request_id` → `finance_approval_requests(id)`
- `expense_vouchers.journal_entry_id` / `reversal_journal_entry_id` → `journal_entries(id)`
- `expense_vouchers.created_by` / `requested_by` / `approved_by` / `paid_by` / `reversed_by` → `users(id)`
- `expense_attachments.voucher_id` → `expense_vouchers(id)`
- `expense_attachments.uploaded_by` → `users(id)`

---

## 7. Approval Integration & RBAC

- Reuses `finance_approval_requests` with no duplicate approval table.
- Extends `request_type` only with `transfer_reversal` and `expense_reversal` (preserving `account_transfer` and `expense_payment` from `014`).
- Seeds 14 additive Stage 6D permissions (`finance.transfers.read/create/approve/execute/reverse`, `finance.expenses.categories.manage/read/create/approve/pay/reverse`, `finance.expenses.attachments.read/manage`, `finance.expenses.reports.read`) granted only to `admin`, `principal`, and `accountant` (`ON CONFLICT DO NOTHING`) — **zero grants to `student` or `parent`**.
- Note: Actual approval execution dispatch and rejection hooks are deferred to Parts 3–4 as instructed.

---

## 8. Expense Attachment Storage Design

- Stores validated binary files directly in PostgreSQL `BYTEA` (`expense_attachments.content_bytes`) matching `003_students_guardians_lifecycle.sql` and `004_teachers_staff.sql`.
- Maximum binary size: **8 MB (`8,388,608` bytes)**.
- Allowed formats: `application/pdf`, `image/jpeg`, `image/png`, `image/webp`.
- Runtime upload routes (Part 4/5) must reuse `server/lib/uploadValidation.ts` (`validateUploadedFile`) for strict base64 decoding, magic-byte inspection, MIME+extension matching, SHA-256 checksum calculation, filename sanitization, and auth-checked download responses (`Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`).

---

## 9. Request-Body Size Strategy (`server/app.ts` Integration Plan)

- `server/app.ts:49–56` keeps the global `express.json({ limit: '1mb' })` intact for all unrelated APIs.
- For Part 5 backend route implementation:
  1. Extend the bypass check in `server/app.ts:51` to skip the global 1 MB parser **only** on `POST /api/finance/expenses/:id/attachments` (regex: `/^\/api\/finance\/expenses\/[^/]+\/attachments\/?$/`).
  2. Attach a locally scoped JSON parser (`express.json({ limit: '12mb' })`) directly ahead of validation/handler on that single upload route in `financeTransferExpense.routes.ts` (note: an **8 MB** raw binary expands to ~10.67 MB in base64 plus JSON metadata, so `12mb` is required to accept valid 8 MB files without widening any other route).
  3. **Order guarantee:** Because the `app.ts` bypass skips `defaultJsonParser` before `apiRouter` executes, the route-local `12mb` parser receives the unconsumed request stream exclusively for expense attachment uploads.
- `server/app.ts` was **NOT** modified in Part 2 (prepared and documented for Part 5).

---

## 10. Historical Compatibility

- Migrations `001`–`015` remain untouched.
- Existing `journal_entry_lines` rows receive `expense_category_id = NULL` with no retroactive mutation or trigger disruption.
- Existing `financial_accounts`, `financial_account_transactions`, `fee_payments`, `student_credit_wallets`, and `finance_refunds` remain intact.
- No fabricated historical transfers, expense categories, vouchers, or ledger entries were inserted.

---

## 11. Migration Safety

- Zero `DROP TABLE`, `DROP COLUMN`, `DELETE FROM`, `TRUNCATE`, `BEGIN;`, or `COMMIT;` statements (`PASS` via `migration016.test.ts`).
- `INSERT INTO` restricted strictly to `permissions` and `role_permissions` (`ON CONFLICT DO NOTHING`).
- All new tables, columns, indexes, and triggers use idempotent guards.

---

## 12. Tests & Verification Executed

| Check | Command / Tool | Status | Details |
| --- | --- | --- | --- |
| Migration 016 static tests | `npx --yes tsx --test server/lib/migration016.test.ts` (within full suite) | `PASS` | All 7 tests in `migration016.test.ts` passed |
| Full unit & contract test suite | `npx --yes tsx --test server/lib/*.test.ts` | `PASS` | `95/95` passed (`0` failed, `0` skipped, `16` suites, `2609.11ms`) |
| TypeScript & lint | `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | `PASS` | Exit code `0`, no errors |
| Production build | `compile_applet` (`vite build`) | `PASS` | Build succeeded |
| Live PostgreSQL migration run | N/A | `BLOCKED` | No PostgreSQL instance configured |
| Backend transfer/expense execution | N/A | `NOT APPLICABLE` | Deferred to Parts 3–4 |
| Frontend UI integration | N/A | `NOT APPLICABLE` | Deferred to Part 6 |

---

## 13. PostgreSQL Verification Status

- Static SQL inspection and automated contract tests: `PASS`
- Live PostgreSQL execution of `016_account_transfers_expenses.sql`: `BLOCKED`
- Live trigger enforcement (`trg_expense_categories_guard`, `trg_account_transfers_guard`, `trg_expense_vouchers_guard`, `trg_expense_attachments_guard`): `NOT VERIFIED`

---

## 14. Known Limitations

1. No live PostgreSQL database is available in this runtime; SQL syntax, constraint evaluation, and PL/pgSQL trigger behavior must be executed against a staging PostgreSQL database before production use.
2. `migration015.test.ts` previously asserted `files.length === 15`; updated to `files.length >= 15` so forward-only additive migrations pass while preserving `001`–`015` ordering assertions.
3. Base64 overhead for 8 MB binary files requires a `12mb` route-local JSON parser on the Part 5 upload route (documented in Section 9).
4. Backend services, routes, approval dispatch handlers, and UI panels are intentionally not yet implemented (deferred to Parts 3–6).

---

*Stage 6D Part 2 database foundation complete at source level. Waiting for Stage 6D Part 3.*
