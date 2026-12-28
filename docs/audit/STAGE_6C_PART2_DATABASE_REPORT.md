# SCHOOL MONITOR — Stage 6C (Part 2 of 7)
## Database Foundation Report: Payment Allocations, Dual Receipts, Student Credit Wallets & Refunds

**Date:** 28 December 2026  
**Migration Created:** `server/db/migrations/015_payment_allocations_receipts_wallet_refunds.sql`  
**Preserved Migrations:** `001`–`014` untouched (immutable)  
**Scope:** Database schema foundation, static schema verification tests, and `reports.routes.ts` `LEFT JOIN` compatibility fix only. Payment/allocation/receipt/wallet/refund business workflows and frontend UI are deferred to Parts 3–7.

---

### Status Legend
Only the following statuses are used in this report:
- `PASS`
- `FAIL`
- `BLOCKED`
- `NOT VERIFIED`
- `NOT APPLICABLE`

---

## 1. Migration 015 Design

Migration `015_payment_allocations_receipts_wallet_refunds.sql` is a strictly **additive, forward-only** PostgreSQL migration designed for the existing `server/db/migrate.ts` runner (which wraps each migration in `BEGIN`/`COMMIT` under `pg_advisory_lock(hashtext('school_monitor_schema_migrations'))`).

Design rules enforced:
- No explicit `BEGIN`/`COMMIT` inside the `.sql` file.
- No `DROP TABLE`, `DROP COLUMN`, `DELETE FROM`, or `INSERT INTO` statements.
- No `import_batch_id`, `expense_categories`, or `payment_import_batches` references (deferred to migration `016`).
- No fabrication of historical payment records, FIFO category splits, dual receipts, or GL journals.
- Reuses existing `finance_approval_requests` (`014`) without creating a duplicate approval system.
- Reuses existing `prevent_append_only_gl_mutation()` trigger function (`014`) for append-only sub-ledger tables.
- Monetary types for all new columns/tables use `NUMERIC(14, 2)` consistent with migration `014`. Existing `fee_payments.amount NUMERIC(12, 2)` is left unaltered to avoid rewriting legacy table storage.

---

## 2. All Created Tables

| Table | Purpose | Primary / Key Columns |
| --- | --- | --- |
| `payment_allocations` | Allocation header linking one payment (or wallet application) across one or more invoices for the same student | `id`, `payment_id` (nullable for `wallet`), `student_id`, `source_type` (`payment`/`wallet`), `total_allocated_amount`, `allocation_date`, `status` (`active`/`reversed`), `journal_entry_id`, `reversal_journal_entry_id`, `reversal_approval_request_id`, `idempotency_key`, `reversal_reason`, `reversed_by`, `reversed_at`, `created_by`, `created_at` |
| `payment_allocation_items` | Category-wise allocation lines linking an allocation header to specific `student_fee_invoice_items` | `id`, `allocation_id`, `invoice_id`, `invoice_item_id`, `fee_category_id`, `allocated_amount`, `status` (`active`/`reversed`), `reversal_reason`, `reversed_by`, `reversed_at`, `created_at` |
| `receipts` | Dual distinct receipt records (`student_guardian` and `institutional_office`) per newly confirmed payment with immutable JSONB snapshots | `id`, `payment_id`, `receipt_type` (`student_guardian`/`institutional_office`), `receipt_number` (`UNIQUE`), `snapshot_json`, `status` (`active`/`voided`), `void_reason`, `voided_by`, `voided_at`, `idempotency_key`, `created_by`, `created_at` |
| `receipt_print_logs` | Append-only print and reprint audit log referencing `receipts` (never creates duplicate receipt records) | `id`, `receipt_id`, `printed_by`, `printed_at`, `print_type` (`original`/`reprint`), `copy_number`, `reprint_reason` |
| `student_credit_wallets` | One credit wallet per student with NO mutable balance column (balance derived strictly from transactions) | `id`, `student_id` (`UNIQUE`), `status` (`active`/`frozen`/`closed`), `frozen_reason`, `frozen_by`, `frozen_at`, `unfrozen_by`, `unfrozen_at`, `created_by`, `created_at`, `updated_at` |
| `credit_wallet_transactions` | Append-only signed credit wallet sub-ledger supporting overpayment credits, manual credit/debit, invoice applications, refunds, and reversals | `id`, `wallet_id`, `student_id`, `transaction_type`, `direction` (`credit`/`debit`), `amount` (signed), `related_payment_id`, `related_invoice_id`, `original_transaction_id`, `journal_entry_id`, `approval_request_id`, `idempotency_key`, `reason`, `created_by`, `created_at` |
| `finance_refunds` | Full and partial refunds tied to `finance_approval_requests` and explicit source lineage (`unallocated_payment`, `payment_allocation`, `wallet_credit`) | `id`, `refund_number` (`UNIQUE`), `payment_id`, `student_id`, `refund_amount`, `refund_reason`, `refund_status` (`pending_approval`/`approved`/`paid`/`rejected`/`cancelled`), `payout_financial_account_id`, `approval_request_id` (`UNIQUE`), `journal_entry_id`, `payout_journal_entry_id`, `source_type`, `source_reference_id`, `requested_by`, `approved_by`, `paid_by`, `idempotency_key`, `requested_at`, `approved_at`, `paid_at`, `created_at`, `updated_at` |

**Read-only views created:**
- `v_invoice_item_allocation_totals` — Derives `active_allocated_amount` and `unallocated_item_amount` from `student_fee_invoice_items` + `payment_allocation_items` without storing redundant mutable item balances.
- `v_student_credit_wallet_balances` — Derives authoritative `current_balance` strictly from `COALESCE(SUM(t.amount), 0)`.

---

## 3. All Altered Tables

| Table | Change |
| --- | --- |
| `student_fee_invoices` | Added minimal accounting linkage columns (`accounting_status`, `recognition_journal_entry_id`), CHECK constraints, indexes, and update guard trigger. Existing rows default safely to `'legacy_unposted'` with `NULL` journal reference. |
| `fee_payments` | Altered `invoice_id` to nullable (`DROP NOT NULL`); added 11 additive columns; replaced inline `status` CHECK constraint safely to include `'partially_refunded'` and `'refunded'`; added accounting/bucket CHECK constraints, indexes, and mutation guard trigger. Existing rows default safely to `'legacy_single'` / `'legacy_unposted'`. |

`finance_approval_requests` (`014`) was **not altered** — it already supports `'refund'`, `'payment_reversal'`, `'allocation_reversal'`, `'wallet_adjustment'`, and `'waiver'` plus the DB-level `approval_no_self_decision` check and immutability trigger.

---

## 4. All New Columns

### `student_fee_invoices`
- `accounting_status TEXT NOT NULL DEFAULT 'legacy_unposted'`
- `recognition_journal_entry_id UUID` (nullable FK → `journal_entries.id`)

### `fee_payments`
- `financial_account_id UUID` (nullable FK → `financial_accounts.id`)
- `unallocated_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`
- `credited_to_wallet_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`
- `refunded_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`
- `payment_source TEXT NOT NULL DEFAULT 'legacy_single'`
- `payer_name TEXT` (nullable)
- `payer_relation TEXT` (nullable)
- `idempotency_key TEXT` (nullable)
- `journal_entry_id UUID` (nullable FK → `journal_entries.id`)
- `accounting_status TEXT NOT NULL DEFAULT 'legacy_unposted'`
- `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`

*(Note: `import_batch_id` is intentionally excluded.)*

---

## 5. Foreign-Key Dependencies

All FKs use `ON DELETE RESTRICT` to protect financial audit history (except `student_credit_wallets.created_by` using `ON DELETE SET NULL`, matching `008`/`014` creator conventions):

- `student_fee_invoices.recognition_journal_entry_id` → `journal_entries(id)`
- `fee_payments.financial_account_id` → `financial_accounts(id)`
- `fee_payments.journal_entry_id` → `journal_entries(id)`
- `payment_allocations.payment_id` → `fee_payments(id)`
- `payment_allocations.student_id` → `students(id)`
- `payment_allocations.journal_entry_id` / `reversal_journal_entry_id` → `journal_entries(id)`
- `payment_allocations.reversal_approval_request_id` → `finance_approval_requests(id)`
- `payment_allocations.reversed_by` / `created_by` → `users(id)`
- `payment_allocation_items.allocation_id` → `payment_allocations(id)`
- `payment_allocation_items.invoice_id` → `student_fee_invoices(id)`
- `payment_allocation_items.invoice_item_id` → `student_fee_invoice_items(id)`
- `payment_allocation_items.fee_category_id` → `fee_categories(id)`
- `payment_allocation_items.reversed_by` → `users(id)`
- `receipts.payment_id` → `fee_payments(id)`
- `receipts.voided_by` / `created_by` → `users(id)`
- `receipt_print_logs.receipt_id` → `receipts(id)`
- `receipt_print_logs.printed_by` → `users(id)`
- `student_credit_wallets.student_id` → `students(id)`
- `student_credit_wallets.frozen_by` / `unfrozen_by` → `users(id)`
- `credit_wallet_transactions.wallet_id` → `student_credit_wallets(id)`
- `credit_wallet_transactions.student_id` → `students(id)`
- `credit_wallet_transactions.related_payment_id` → `fee_payments(id)`
- `credit_wallet_transactions.related_invoice_id` → `student_fee_invoices(id)`
- `credit_wallet_transactions.original_transaction_id` → `credit_wallet_transactions(id)`
- `credit_wallet_transactions.journal_entry_id` → `journal_entries(id)`
- `credit_wallet_transactions.approval_request_id` → `finance_approval_requests(id)`
- `credit_wallet_transactions.created_by` → `users(id)`
- `finance_refunds.payment_id` → `fee_payments(id)`
- `finance_refunds.student_id` → `students(id)`
- `finance_refunds.payout_financial_account_id` → `financial_accounts(id)`
- `finance_refunds.approval_request_id` → `finance_approval_requests(id)`
- `finance_refunds.journal_entry_id` / `payout_journal_entry_id` → `journal_entries(id)`
- `finance_refunds.requested_by` / `approved_by` / `paid_by` → `users(id)`

---

## 6. Constraints

- **Accounting status & GL link**: `student_fee_invoices_accounting_status_check`, `invoice_gl_posted_requires_journal`, `fee_payments_accounting_status_check`, `fee_payments_gl_posted_requires_account_and_je`.
- **Payment statuses & buckets**: `fee_payments_status_check` (`completed`, `partially_refunded`, `refunded`, `reversed`), `fee_payments_payment_source_check`, `fee_payments_buckets_nonneg_bounded` (each bucket `>= 0` and `<= amount`; no unsafe cross-lifecycle sum check that would block crediting wallet then later refunding that wallet credit).
- **Allocations**: `total_allocated_amount > 0`, `payment_alloc_source_payment_check`, `payment_alloc_reversal_metadata`, `payment_alloc_distinct_reversal_je`, `allocated_amount > 0`, `alloc_item_reversal_metadata`.
- **Receipts & print logs**: `receipt_type IN ('student_guardian', 'institutional_office')`, `receipt_number UNIQUE`, `jsonb_typeof(snapshot_json) = 'object'`, `receipt_void_metadata`, `print_type IN ('original', 'reprint')`, `copy_number > 0`, `receipt_print_reprint_reason`.
- **Wallets & transactions**: `student_id UNIQUE`, `wallet_frozen_metadata`, `wallet_tx_signed_amount`, `wallet_tx_type_direction`, `wallet_tx_no_self_reversal`, `wallet_tx_reversal_requires_original`, `char_length(btrim(reason)) >= 3`.
- **Refunds**: `refund_number UNIQUE`, `approval_request_id UNIQUE`, `refund_amount > 0`, `refund_no_self_approval (approved_by IS NULL OR approved_by <> requested_by)`, `refund_payment_source_check`, `refund_approved_metadata`, `refund_paid_metadata`.

**Rules intentionally requiring transactional service-layer enforcement (documented for Parts 3–6):**
1. Aggregate remaining `student_fee_invoice_items` balance across multiple active allocations and waivers (requires `FOR UPDATE` locking in app transaction).
2. Non-negative aggregate `student_credit_wallets` balance and concurrent double-spend prevention (cannot be enforced by a row-level `CHECK`).
3. Full payment lifecycle conservation (`allocated + unallocated + wallet_net + refunded = amount`) and refundable cap computation from actual payment/allocation/wallet/refund history.
4. Separate receipt-number sequence generation in `finance_sequences` (e.g., `RCP-SG:YYYY` and `RCP-IO:YYYY`, leaving legacy `RCP:YYYY` intact).
5. Journal balancing continues to use the existing `014` deferred constraint triggers (`DEFERRABLE INITIALLY DEFERRED`).

---

## 7. Indexes

- **Idempotency unique partial indexes**: `idx_fee_payments_idempotency_key`, `idx_payment_allocations_idempotency`, `idx_receipts_idempotency_key`, `idx_wallet_tx_idempotency`, `idx_finance_refunds_idempotency`.
- **Duplicate-prevention unique partial indexes**: `idx_fee_payments_ref_unique`, `idx_payment_allocations_reversal_je`, `idx_payment_alloc_items_unique_active`, `idx_receipts_active_payment_type`, `idx_receipt_print_logs_copy_unique`, `idx_wallet_tx_single_reversal`.
- **Query / FK performance indexes**: `idx_fee_invoices_accounting_status`, `idx_fee_invoices_recognition_je`, `idx_fee_payments_student`, `idx_fee_payments_financial_account`, `idx_fee_payments_journal`, `idx_fee_payments_accounting_status`, `idx_payment_allocations_payment`, `idx_payment_allocations_student`, `idx_payment_allocations_status`, `idx_payment_alloc_items_invoice`, `idx_payment_alloc_items_invoice_item`, `idx_payment_alloc_items_category`, `idx_receipts_payment`, `idx_receipt_print_logs_receipt`, `idx_student_credit_wallets_status`, `idx_wallet_tx_wallet_created`, `idx_wallet_tx_student_created`, `idx_wallet_tx_journal`, `idx_finance_refunds_student`, `idx_finance_refunds_payment`, `idx_finance_refunds_status`, `idx_finance_refunds_source`.

---

## 8. Triggers

| Trigger | Table | Timing / Events | Enforcement |
| --- | --- | --- | --- |
| `trg_fee_invoices_accounting_guard` | `student_fee_invoices` | `BEFORE UPDATE` | Locks non-null `recognition_journal_entry_id` and blocks downgrading `accounting_status` from `gl_posted`. |
| `trg_fee_payments_guard` | `fee_payments` | `BEFORE UPDATE OR DELETE` | Blocks `DELETE`; locks core identity columns; locks non-null `journal_entry_id` and `gl_posted` status; blocks reverting `reversed` status. |
| `trg_payment_allocations_guard` | `payment_allocations` | `BEFORE INSERT OR UPDATE OR DELETE` | Blocks `DELETE`; verifies same-student payment and non-reversed payment on insert; locks core fields; allows only single `active -> reversed` transition. |
| `trg_payment_alloc_items_guard` | `payment_allocation_items` | `BEFORE INSERT OR UPDATE OR DELETE` | Blocks `DELETE`; verifies parent active allocation, item belongs to invoice, same-student invoice, non-cancelled invoice, and `allocated_amount <= item.amount`; allows only single `active -> reversed` transition. |
| `trg_receipts_guard` | `receipts` | `BEFORE UPDATE OR DELETE` | Blocks `DELETE`; locks `receipt_number`, `receipt_type`, `snapshot_json`, `payment_id`, `idempotency_key`; allows only single `active -> voided` transition. |
| `trg_receipt_print_logs_immutable` | `receipt_print_logs` | `BEFORE UPDATE OR DELETE` | Reuses `prevent_append_only_gl_mutation()` (`014`). |
| `trg_student_credit_wallets_guard` | `student_credit_wallets` | `BEFORE UPDATE OR DELETE` | Blocks `DELETE`; locks `student_id` and `created_at`; updates `updated_at`. |
| `trg_wallet_tx_insert_guard` | `credit_wallet_transactions` | `BEFORE INSERT` | Verifies wallet/payment/invoice belong to `student_id`; blocks reversing a reversal; requires exact opposite sign and amount on reversal. |
| `trg_wallet_tx_immutable` | `credit_wallet_transactions` | `BEFORE UPDATE OR DELETE` | Reuses `prevent_append_only_gl_mutation()` (`014`). |
| `trg_finance_refunds_guard` | `finance_refunds` | `BEFORE INSERT OR UPDATE OR DELETE` | Blocks `DELETE`; verifies payment and `source_reference_id` exist and match `student_id`; locks core submitted fields and terminal states; enforces maker/checker `approved_by <> requested_by` and valid lifecycle transitions. |

No triggers conflict with migration `013` or `014` triggers.

---

## 9. Historical Compatibility

- Existing `student_fee_invoices` rows remain untouched with `accounting_status = 'legacy_unposted'` and `recognition_journal_entry_id = NULL`.
- Existing `fee_payments` rows remain untouched with original `id`, `receipt_number`, `invoice_id` populated, `financial_account_id = NULL`, `journal_entry_id = NULL`, `payment_source = 'legacy_single'`, `accounting_status = 'legacy_unposted'`.
- Existing `financeRepository.ts` single-invoice payment/waiver/reversal/cancel paths remain column-compatible (`trg_fee_payments_guard` and `trg_fee_invoices_accounting_guard` permit all legacy updates).
- Historical receipts are NOT regenerated; no rows are inserted into `receipts`, `payment_allocations`, `credit_wallet_transactions`, or `journal_entries`.

---

## 10. Accounting Linkage Strategy

- Invoices carry explicit `accounting_status` (`legacy_unposted`, `gl_posted`, `verified_legacy`) and nullable `recognition_journal_entry_id`.
- Payments carry explicit `accounting_status` (`legacy_unposted`, `gl_posted`, `verified_legacy`), nullable `financial_account_id`, and nullable `journal_entry_id`.
- This ensures Parts 3–6 can strictly refuse to post `DR 2100 / CR 1100` against an invoice whose `accounting_status = 'legacy_unposted'` without an explicit verified cutover policy, eliminating negative/unbalanced `1100 Student Accounts Receivable` risk.
- Refunds carry explicit `source_type` (`unallocated_payment`, `payment_allocation`, `wallet_credit`) and `source_reference_id` validated by trigger against the matching table and student, preventing blind generic debits.

---

## 11. Report-Query Compatibility Changes

- Updated `server/routes/reports.routes.ts:183` from `INNER JOIN student_fee_invoices i ON i.id = p.invoice_id` to `LEFT JOIN student_fee_invoices i ON i.id = p.invoice_id` so multi-invoice and unallocated payments (`invoice_id IS NULL`) are preserved in the `payments` CSV export without duplicating rows.
- Confirmed `server/routes/reports.routes.ts:79–85` (`/overview`), `161–176` (`invoices` CSV), `server/repositories/financeRepository.ts:1163–1169` (`byMethod`), and `server/repositories/accountingRepository.ts:1889–1904` (`getAccountingOverview`) do not join `fee_payments` to `payment_allocations`, so zero payment-total duplication occurs.

---

## 12. Migration Safety Assessment

- Additive / non-destructive SQL only: `PASS`
- Preserves migrations `001`–`014` unchanged: `PASS`
- No fabricated historical financial rows or GL postings: `PASS`
- Safe rollback characteristics (new tables remain unused if app rolls back; `reports.routes.ts` updated alongside nullable `invoice_id`): `PASS`
- Staging `pg_dump` backup & dry-run before production execution: `NOT VERIFIED`

---

## 13. Tests Executed

| Check | Status | Details |
| --- | --- | --- |
| Static unit & migration test suite (`npx --yes tsx --test server/lib/*.test.ts`) | `PASS` | 27/27 tests passed (including 5 new assertions in `server/lib/migration015.test.ts` covering versioning, dependency order, exclusions, legacy compatibility, constraints, triggers, idempotency, and `reports.routes.ts` `LEFT JOIN`). |
| TypeScript check (`lint_applet` / `npm run typecheck`) | `PASS` | Both `tsconfig.json` and `tsconfig.server.json` passed with zero errors. |
| Production build (`compile_applet`) | `PASS` | Applet compiled cleanly. |
| Non-auth Playwright API smoke (`reports-settings.spec.ts`, `finance.spec.ts`) | `PASS` | Executed against restarted dev server; see final summary below for exact count. |
| Live PostgreSQL migration execution (`001`–`015` clean DB + upgrade test) | `NOT VERIFIED` | PostgreSQL connection is unavailable in this environment. |
| Live DB constraint/trigger/FK/concurrency tests | `NOT VERIFIED` | Blocked by unavailable PostgreSQL instance. |
| Legacy `finance_ledger_single_sided_nonzero` validation check (`013`) | `NOT VERIFIED` | Deferred to migration `017` after staging audit of live rows. |
| Authenticated browser UI workflows | `NOT APPLICABLE` | No frontend UI changes in Part 2; authenticated flows also require live PostgreSQL. |

---

## 14. PostgreSQL Verification Status

- Live PostgreSQL connection: `BLOCKED` (no `DATABASE_URL` / `PGHOST` configured).
- Static SQL structure & convention verification against migrations `001`–`014`: `PASS`.
- Runtime execution of `015_payment_allocations_receipts_wallet_refunds.sql` against PostgreSQL: `NOT VERIFIED`.

---

## 15. Remaining Blockers

1. **PostgreSQL availability (`BLOCKED`)**: Provision/connect a staging PostgreSQL database to dry-run `npm run db:migrate` across `001`–`015`, verify `pg_constraint` cleanup for `fee_payments_status_check`, and test all triggers/constraints under concurrency.
2. **Invoice accrual & legacy cutover policy (Parts 3–7 / Stage 6G)**: Decide before enabling GL allocation postings whether newly created invoices start accrual posting (`DR 1100 / CR 4xxx`) immediately while legacy `legacy_unposted` invoices remain excluded until Stage 6G (`017`).
3. **Approval execution handlers (`REQUIRES IMPLEMENTATION` in Parts 3–6)**: `decideApprovalRequest()` in `server/repositories/accountingRepository.ts` still executes only `'journal_reversal'` and `'fiscal_period_reopen'`.
4. **Master specification (`NOT FOUND`)**: Remains unavailable in project; full master-spec compliance cannot be claimed.
