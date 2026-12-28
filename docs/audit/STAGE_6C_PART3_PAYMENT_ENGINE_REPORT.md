# SCHOOL MONITOR — Stage 6C (Part 3 of 7)
## Payment Collection, Multi-Invoice Allocation & Accounting Engine Report

**Date:** 28 December 2026  
**Scope:** Backend invoice GL recognition, central payment collection service, multi-invoice and category-wise allocation engine, excess-to-wallet posting, idempotency/concurrency controls, legacy invoice treatment, RBAC/ownership checks, and conversion of legacy direct reversal endpoint to maker/checker request workflow.  
**Migration Policy:** No new migration created; migrations `001`–`015` remain untouched.  
**Deferred Scope:** Dual receipt printing UI/workflow (Part 4), wallet management & full reversal/refund approval execution handlers (Part 5), frontend UI (Part 6), Stage 6D+.

---

### Status Legend
- `PASS`
- `FAIL`
- `BLOCKED`
- `NOT VERIFIED`
- `NOT APPLICABLE`

---

## 1. New Services & Files

| File | Purpose |
| --- | --- |
| `server/lib/financePayments.ts` | Pure BigInt domain helpers & validators (no DB dependency): `buildInvoiceRecognitionLines`, `buildPaymentConfirmationLines`, `buildAllocationJournalLines`, `buildExcessToWalletJournalLines`, `validateMultiInvoiceAllocations`, `computePaymentBalanceSummary`, `computeInvoiceNextStatus`, `sortIdsForDeterministicLocking`, `computeRequestFingerprint`. |
| `server/services/financePaymentService.ts` | Central transactional orchestration service for invoice GL recognition, invoice-cancel GL reversal, multi-invoice payment collection, confirmation verification, standalone allocations, excess-to-wallet credit, balance summaries, ownership-scoped listings/details, and maker/checker payment reversal requests. |
| `server/lib/financePayments.test.ts` | Unit & static verification tests covering multi-invoice/category allocations, conservation invariants, GL journal balance/no-duplicate-revenue rules, legacy invoice rejection, deterministic lock sorting, idempotency fingerprinting, Zod validation, and reversal bypass prevention. |
| `docs/audit/STAGE_6C_PART3_PAYMENT_ENGINE_REPORT.md` | This implementation & verification report. |

---

## 2. Modified Services & Files

| File | Changes |
| --- | --- |
| `shared/schemas/finance.ts` | Added optional `financialAccountId`, `payerName`, `payerRelation`, `idempotencyKey` to `recordPaymentSchema`; added `PAYMENT_STATUSES`, `PAYMENT_SOURCES`, `ACCOUNTING_STATUSES`, `allocationItemInputSchema`, `invoiceAllocationInputSchema`, `collectPaymentSchema`, `confirmPaymentSchema`, `createPaymentAllocationSchema`, `listPaymentsQuerySchema`, `listAllocationsQuerySchema`. |
| `server/repositories/accountingRepository.ts` | Exported existing helpers `nextAccountingSequence`, `resolveFiscalPeriodForDate`, and `createApprovalRequestTx` for reuse by `financePaymentService.ts` (zero behavior change to Stage 6B methods). |
| `server/repositories/financeRepository.ts` | Wired `createInvoiceTx` to call `recognizeInvoiceInGlTx` atomically (marking new invoices `gl_posted`); wired `cancelInvoice` to reverse `recognition_journal_entry_id` when cancelling a `gl_posted` invoice; updated `recordFeePayment` to route `gl_posted` invoices through `collectPayment` (requiring `financialAccountId`) while preserving out-of-GL legacy treatment for `legacy_unposted` invoices; disabled direct `reverseFeePayment` (`409 APPROVAL_REQUIRED`); enriched `getInvoiceDetail` with `accountingStatus`, `recognitionJournalEntryId` (redacted for external viewers), category/remaining item amounts, and merged allocation-based payments. |
| `server/routes/finance.routes.ts` | Mounted Part 3 endpoints with Zod validation, granular RBAC, and student/parent ownership checks; passed `getActor(req)` into invoice/payment/cancel calls; converted `POST /api/finance/payments/:id/reverse` to submit maker/checker approval requests (`202 Accepted`) and added `POST /api/finance/payments/:id/reversal-requests`. |
| `tests/e2e/finance.spec.ts` | Extended unauthenticated `401` and CSRF `403` smoke checks to cover all new Part 3 routes. |

---

## 3. Payment Workflow

1. **Multi-Invoice Collection (`POST /api/finance/payments/collect`)**:
   - Validates input with `collectPaymentSchema` (one `studentId`, active `financialAccountId`, positive 2-decimal monetary string, `paymentMethod`, `paymentDate`, optional `payerName`/`payerRelation`/`notes`/`idempotencyKey`, optional `allocations[]`, `creditExcessToWallet`).
   - Serializes duplicate `idempotencyKey` via `pg_advisory_xact_lock(hashtext('payment_idem:' || key))`; returns existing payment (`200`) if identical student/account/amount, or `409 IDEMPOTENCY_KEY_CONFLICT` if mismatched.
   - Verifies student exists and `financial_accounts.status = 'active'` under `FOR SHARE`.
   - Inserts `fee_payments` row initially as `legacy_unposted` with `unallocated_amount = amount`, posts confirmation journal (`DR Cash/Bank/MFS / CR 2100`), updates `fee_payments` to `accounting_status = 'gl_posted'` + `journal_entry_id`, inserts `financial_account_transactions` (`direction = 'inflow'`, positive signed amount), and writes single-entry `finance_ledger_entries ('payment_received')` for sub-ledger feed compatibility.
   - If `allocations[]` are provided, executes atomic multi-invoice & category-wise allocation (`DR 2100 / CR 1100`), updates `student_fee_invoices` balances/statuses, syncs `library_fines` (`settled` when balance reaches `0.00`), and decrements `fee_payments.unallocated_amount`.
   - If `creditExcessToWallet === true` and `unallocated_amount > 0`, ensures active `student_credit_wallets` row (under advisory + row lock), posts `DR 2100 / CR 2200`, inserts `credit_wallet_transactions ('overpayment_credit', 'credit')`, moves `unallocated_amount` to `credited_to_wallet_amount`.
   - All steps execute inside a single PostgreSQL transaction; any journal/period/constraint error rolls back the entire payment, allocation, wallet credit, and invoice update atomically.
2. **Legacy Single-Invoice Endpoint (`POST /api/finance/payments`)**:
   - If target invoice is `gl_posted`: requires `financialAccountId` (`400 FINANCIAL_ACCOUNT_REQUIRED` if missing) and delegates atomically to `collectPayment`.
   - If target invoice is `legacy_unposted`: preserves legacy sub-ledger collection without touching GL or `1100 AR`.
3. **Confirmation Verifier (`POST /api/finance/payments/:id/confirm`)**:
   - Idempotent read/verification endpoint confirming status, `glPosted`, and `journalEntryId` without ever issuing duplicate journals or fabricating GL entries for legacy unposted payments.

---

## 4. Invoice Recognition Treatment

- Newly created invoices (`createSingleInvoice`, `generateBulkClassInvoices`, and library fines forwarded via `createInvoiceTx`) atomically invoke `recognizeInvoiceInGlTx`:
  - **Debit:** `1100` — Student Accounts Receivable (total invoice amount, tagged with `student_id`).
  - **Credit:** Mapped revenue account from `fee_categories.ledger_account_id` (grouped deterministically by `(ledgerAccountId, feeCategoryId)`), falling back strictly to `4000` (Fee Revenue) when `category_id` is null or unmapped.
  - Fails loudly if a mapped category account is inactive (`409 LEDGER_ACCOUNT_INACTIVE`) or non-revenue (`400 INVALID_REVENUE_ACCOUNT`), or if no open fiscal period exists for `issueDate` (`400 NO_FISCAL_PERIOD`).
  - Links `student_fee_invoices.recognition_journal_entry_id` and transitions `accounting_status` to `'gl_posted'`.
- Unpaid `gl_posted` invoice cancellations (`cancelInvoice`) post an exact reversal journal (`source_type = 'invoice_cancel'`, `reversal_of_entry_id = recognition_journal_entry_id`).

---

## 5. Legacy Invoice Handling

- Existing historical invoices remain untouched with `accounting_status = 'legacy_unposted'` and `recognition_journal_entry_id = NULL`.
- No historical journals, receipts, allocations, or revenue entries are fabricated.
- `validateMultiInvoiceAllocations` **rejects** allocating a `gl_posted` payment to any invoice whose `accounting_status !== 'gl_posted'` or `recognition_journal_entry_id IS NULL` (`409 LEGACY_INVOICE_UNRECOGNIZED`), preventing negative `1100 Student Accounts Receivable`.
- Legacy invoices continue to accept single-invoice payments through `POST /api/finance/payments` out-of-GL (`accounting_status = 'legacy_unposted'`), clearly logged in `finance_ledger_entries` and `audit_logs`.
- Standalone GL allocations (`POST /api/finance/payments/:id/allocations`) reject `legacy_unposted` payments (`409 LEGACY_PAYMENT_ALLOCATION_UNSUPPORTED`).

---

## 6. Multi-Invoice Allocation Logic

- Supports allocating one `gl_posted` payment across multiple `gl_posted` invoices belonging strictly to the **same student**.
- Client-supplied balances are never trusted; current `net_amount`, `paid_amount`, `balance_amount`, `status`, `accounting_status`, and item allocation sums are re-queried from PostgreSQL inside the transaction under `ORDER BY id ASC FOR UPDATE` locks.
- Enforces:
  - No duplicate invoice IDs per allocation request (`400 DUPLICATE_INVOICE_ALLOCATION`).
  - No cross-student allocation (`403 CROSS_STUDENT_ALLOCATION_FORBIDDEN`).
  - No allocation to cancelled invoices (`409 INVOICE_CANCELLED`).
  - No invoice over-allocation (`409 ALLOCATION_EXCEEDS_INVOICE_BALANCE`).
  - No payment over-allocation (`409 ALLOCATION_EXCEEDS_PAYMENT`).
  - Exact BigInt minor-unit conservation invariant: `paymentAmount = allocatedAmount + unallocatedAmount + creditedToWalletAmount + refundedAmount`.
  - Preserves `library_fines.status = 'settled'` sync when invoice balance reaches `0.00`.

---

## 7. Category Allocation Logic

- Allocation lines are stored in `payment_allocation_items` referencing verified `student_fee_invoice_items.id` and DB-derived `category_id` (client-supplied categories are ignored).
- Validates: no duplicate `invoiceItemId` (`400 DUPLICATE_ITEM_ALLOCATION`), item belongs to declared invoice (`400 INVALID_INVOICE_ITEM`), `0 < itemAmount <= (billed - activeAllocated)` (`409 ITEM_ALLOCATION_EXCEEDS_BALANCE`), and `SUM(items.amount) === invoiceAllocationAmount` (`400 CATEGORY_ALLOCATION_SUM_MISMATCH`).
- Single-item invoices automatically attribute to that exact verified line item with zero category ambiguity.
- **Migration 015 Schema Constraint Documented (No Silent Modification):** Because `payment_allocation_items.invoice_item_id` is `NOT NULL` and `payment_allocations` has no `invoice_id` column, persisting a multi-item invoice allocation without explicit `items[]` would lose the relational `allocation ↔ invoice` audit link. Accordingly, the transactional service enables `requireItemBreakdownForMultiItem: true` and returns `400 CATEGORY_BREAKDOWN_REQUIRED` when `items[]` is omitted on a multi-item invoice rather than guessing FIFO/pro-rata categories. The pure validator retains `requireItemBreakdownForMultiItem: false` support returning explicit `categoryBreakdownStatus: 'unallocated'` for previews or future schema extensions.

---

## 8. Journal Posting Treatment

| Operation | Debit | Credit | `source_type` | Idempotency Key |
| --- | --- | --- | --- | --- |
| New invoice recognition | `1100` Student AR | Mapped revenue (`40xx` or fallback `4000`) | `invoice` | `invoice_recognition:{invoiceId}` |
| Unpaid `gl_posted` invoice cancel | Mapped revenue (`40xx`/`4000`) | `1100` Student AR | `invoice_cancel` | `invoice_cancel:{invoiceId}` |
| Payment confirmation | Selected Cash/Bank/MFS sub-account | `2100` Unallocated Student Receipts | `payment` | `payment_confirmation:{paymentId}` |
| Multi-invoice allocation (`gl_posted`) | `2100` Unallocated Student Receipts | `1100` Student AR (per invoice) | `allocation` | `payment_allocation:{allocationId}` |
| Excess payment to wallet | `2100` Unallocated Student Receipts | `2200` Student Credit Wallet Liability | `wallet_credit` | `wallet_credit:{paymentId}` |

- Revenue is recognized strictly once (at invoice issuance), never duplicated at payment confirmation or allocation.
- All journals post through `postJournalEntryTx` (open/authorized soft-closed fiscal period check, BigInt balance validation, deferred DB balance triggers, `allowControlAccounts: true` strictly inside service logic, `writeAuditLog`).

---

## 9. Idempotency Controls

- `collectPayment`: advisory lock `payment_idem:{key}` + unique partial index `idx_fee_payments_idempotency_key` + payload consistency check (`studentId`, `financialAccountId`, `amount`).
- `createPaymentAllocation`: advisory lock `alloc_idem:{key}` + unique partial index `idx_payment_allocations_idempotency` + payment-ownership check.
- Journals: deterministic `idempotencyKey` per invoice, payment, allocation, cancel, and wallet credit.
- Wallet transactions: deterministic `wallet_overpay:{paymentId}` idempotency key.
- Reversal requests: blocks duplicate pending `'payment_reversal'` requests for the same payment (`409 REVERSAL_REQUEST_PENDING`).

---

## 10. Concurrency Safeguards

- All multi-table writes execute inside `withTransaction()` (`BEGIN`/`COMMIT`/`ROLLBACK` with `mapPgError` mapping `40001`/`40P01` to `409 RETRYABLE_CONFLICT` and `55000` to `409 STATE_CONFLICT`).
- Row lock ordering:
  - `financial_accounts`: `FOR SHARE`.
  - `fee_payments`: `FOR UPDATE`.
  - `student_fee_invoices`: deduplicated lexicographical sort (`sortIdsForDeterministicLocking`) + `ORDER BY id ASC FOR UPDATE`.
  - `student_credit_wallets`: `pg_advisory_xact_lock('student_wallet:' || studentId)` + `FOR UPDATE`.
- Zero JavaScript floating-point arithmetic is used in payment/allocation/journal math (`server/lib/money.ts` BigInt minor units throughout; canonical `::numeric` strings passed to PostgreSQL).

---

## 11. RBAC & Ownership Controls

| Route | Permission / Access Rule | Student / Parent |
| --- | --- | --- |
| `GET /api/finance/students/:studentId/outstanding-invoices` | `finance.read` + `assertStudentAccess` | Own / linked child only (GL codes redacted) |
| `GET /api/finance/payments` | `finance.read` + `buildFinanceOwnershipClause` | Own / linked child only (internal account/staff redacted) |
| `GET /api/finance/payments/:id` | `finance.read` + `buildFinanceOwnershipClause` | Own / linked child only (internal account/JE/staff redacted) |
| `GET /api/finance/payments/:id/balance-summary` | `finance.read` + `buildFinanceOwnershipClause` | Own / linked child only |
| `GET /api/finance/payments/:id/allocations` | `finance.read` + `buildFinanceOwnershipClause` | Own / linked child only (JE redacted) |
| `GET /api/finance/allocations/:id` | `finance.read` + `buildFinanceOwnershipClause` | Own / linked child only (JE redacted) |
| `GET /api/finance/allocations` | `finance.read` + (`finance.reports.read` or `finance.payments.record`) | Blocked (`403 FORBIDDEN`) |
| `POST /api/finance/payments/collect` | `finance.payments.record` | Blocked (`403`) |
| `POST /api/finance/payments/:id/confirm` | `finance.payments.record` | Blocked (`403`) |
| `POST /api/finance/payments/:id/allocations` | `finance.payments.record` | Blocked (`403`) |
| `POST /api/finance/payments/:id/reverse` | `finance.payments.refund` or `finance.approvals.request` (staff only) | Blocked (`403`) — submits approval request (`202`) |
| `POST /api/finance/payments/:id/reversal-requests` | `finance.payments.refund` or `finance.approvals.request` (staff only) | Blocked (`403`) — submits approval request (`202`) |

All state-changing endpoints pass through existing global CSRF verification before authentication.

---

## 12. Legacy Reversal Endpoint Changes

- `POST /api/finance/payments/:id/reverse` **no longer executes direct reversals**.
- `reverseFeePayment()` in `server/repositories/financeRepository.ts` now unconditionally throws `AppError(409, 'APPROVAL_REQUIRED', ...)` so no internal caller can bypass maker/checker.
- Both `POST /api/finance/payments/:id/reverse` and `POST /api/finance/payments/:id/reversal-requests` now invoke `requestPaymentReversal()`, creating a `'payment_reversal'` request in `finance_approval_requests` and returning `202 Accepted`. Original payment, invoice, and journal rows remain untouched until second-user approval execution is completed in Part 5.

---

## 13. Tests Executed

| Check | Status | Details |
| --- | --- | --- |
| Unit & static tests (`npx --yes tsx --test server/lib/*.test.ts`) | `PASS` | **34/34 tests passed**, 0 failed (includes 7 new suites/assertions in `server/lib/financePayments.test.ts`). |
| TypeScript check (`lint_applet` / `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | `PASS` | Zero errors after adding missing `listPaymentAllocations` import in `server/routes/finance.routes.ts`. |
| Production build (`compile_applet`) | `PASS` | Applet compiled cleanly. |
| Non-auth Playwright API/CSRF smoke (`tests/e2e/finance.spec.ts`, `tests/e2e/reports-settings.spec.ts`) | `PASS` | **6/6 passed** in 1.3s against restarted dev server (all new Part 3 endpoints enforce CSRF `403` and auth `401`). |
| Live PostgreSQL integration, trigger, rollback & concurrency tests | `NOT VERIFIED` | PostgreSQL database is unavailable in this environment (`BLOCKED`). |
| Authenticated browser / API E2E workflows (admin/accountant/parent/student) | `NOT VERIFIED` | Blocked by unavailable PostgreSQL instance. |

---

## 14. PostgreSQL Verification Status

- Live PostgreSQL connection: `BLOCKED` (no `DATABASE_URL` / `PGHOST` configured).
- Transaction rollback under forced GL failure, DB trigger enforcement across `014`/`015`, advisory lock contention, and concurrent row-lock deadlock testing: `NOT VERIFIED` until a staging PostgreSQL database is connected.

---

## 15. Known Limitations

1. **PostgreSQL runtime verification (`BLOCKED`)**: Unit tests verify pure BigInt math, journal structures, validation rules, and static route wiring, but live DB execution of `createInvoiceTx`, `collectPayment`, `createPaymentAllocation`, and `requestPaymentReversal` requires a PostgreSQL instance.
2. **Invoice waivers on `gl_posted` invoices**: `applyFeeWaiver` (`financeRepository.ts`) still updates only the legacy sub-ledger without posting `DR 5900 / CR 1100` or enforcing maker/checker (scheduled separately; waivers on `gl_posted` invoices will cause `1100 AR` drift until waiver GL + maker/checker integration is completed).
3. **Payment reversal execution**: `requestPaymentReversal()` creates pending `finance_approval_requests` rows, but `decideApprovalRequest()` does not yet execute `'payment_reversal'` or `'allocation_reversal'` atomically (scheduled for Stage 6C Part 5).
4. **Multi-item invoice unallocated category persistence**: Under migration `015`, `payment_allocation_items.invoice_item_id` is `NOT NULL` and `payment_allocations` has no `invoice_id` column, so multi-item invoice allocations currently require explicit `items[]` summing to the invoice allocation amount (`400 CATEGORY_BREAKDOWN_REQUIRED`).
5. **Dual receipts & print logs**: `receipts` and `receipt_print_logs` issuance/reprint workflows are intentionally deferred to Stage 6C Part 4.
6. **Student credit wallet application/adjustment & refund payout workflows**: Only overpayment excess crediting (`DR 2100 / CR 2200` + `overpayment_credit` wallet tx) is implemented in Part 3; wallet application, adjustments, and refunds are deferred to Part 5.
7. **Frontend UI**: Existing `FinanceView.tsx` still calls legacy `POST /api/finance/payments` without a `financialAccountId` selector; new `gl_posted` invoices will return `400 FINANCIAL_ACCOUNT_REQUIRED` until Part 6 adds the financial account picker and multi-invoice payment UI.
