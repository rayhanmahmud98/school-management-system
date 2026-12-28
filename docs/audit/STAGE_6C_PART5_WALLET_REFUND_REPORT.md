# SCHOOL MONITOR — Stage 6C Part 5 Report
## Student Credit Wallet, Refunds, Payment Reversals & Maker/Checker Execution

**Date:** 28 December 2026  
**Status:** Code & static/unit/non-auth smoke verification **complete**; live PostgreSQL & authenticated browser workflows **NOT VERIFIED / BLOCKED** (no PostgreSQL database configured in this runtime).  
**Migration policy:** Forward-only preserved; migrations `001`–`015` untouched. No migration `016` created.

---

## 1. Architecture & Files Added / Updated

Preserves the existing stack (React 19, TypeScript, Tailwind CSS, Lucide React, Express 5, PostgreSQL native `pg`, parameterized SQL, Zod, state-driven navigation — no React Router, ORM, or second accounting/approval engine).

### Added
- `server/lib/financeWalletRefund.ts` — Pure domain helpers: canonical ledger codes (`2300` Refunds Payable, `5900` Fee Waivers & Scholarships), dual-key RBAC helper (`hasPart5Permission`), yearly refund sequence formatter (`RFD:YYYY` → `RFD-YYYY-NNNNNN`), derived signed-sum wallet balance calculation (`BigInt` minor units), debit/freeze/close guards, wallet-to-invoice validation, refund source availability & payment disposition summary, and balanced double-entry journal builders.
- `server/services/financeWalletService.ts` — Transactional wallet reads, freeze/unfreeze, atomic wallet-to-invoice application (advisory + row locks, idempotency key, GL isolation), manual wallet adjustment approval requests (requires explicit active non-control counterpart account), transaction reversal requests, and approval execution callbacks.
- `server/services/financeRefundService.ts` — Payment refund disposition summary, refund request creation (`pending_approval`, deducts existing committed refunds to block over-refunding), two-step maker/checker approval accrual (`approved`), rejection, separate payout execution (`paid` / `executed`), and list/detail queries.
- `server/services/financeApprovalExecutionService.ts` — Unified atomic maker/checker executor handling all five types: `refund` (returns `markExecuted: false` so approval stays `approved` until payout executes), `payment_reversal`, `allocation_reversal`, `wallet_adjustment`, and `waiver`, plus rejection handling.
- `server/routes/financeWalletRefund.routes.ts` — Dedicated Express router mounted inside `server/routes/finance.routes.ts`.
- `src/components/finance/WalletsPanel.tsx` — Student search, derived wallet balance display, freeze/unfreeze modal, GL-only invoice application form, manual adjustment request form (explicit counterpart selector), and immutable transaction ledger with reversal request modal.
- `src/components/finance/RefundsPanel.tsx` — Status filter, refund request form with live payment disposition lookup, approve/reject controls (hidden from requester), and separate payout execution modal selecting an active Cash/Bank/MFS account.
- `server/lib/financeWalletRefund.test.ts` — Unit and static wiring/security tests (`node:test`).

### Updated
- `shared/schemas/finance.ts` — Added Part 5 enums and Zod validation schemas (`freezeWalletSchema`, `unfreezeWalletSchema`, `applyWalletToInvoiceSchema`, `requestWalletAdjustmentSchema`, `requestWalletTxReversalSchema`, `createRefundRequestSchema`, `listRefundsQuerySchema`, `decideRefundSchema`, `rejectRefundSchema`, `executeRefundSchema`).
- `server/repositories/accountingRepository.ts` — Updated `decideApprovalRequest` to read `amount::text` and delegate `refund`, `payment_reversal`, `allocation_reversal`, `wallet_adjustment`, and `waiver` execution (plus refund rejection) to `financeApprovalExecutionService.ts`.
- `server/routes/finance.routes.ts` — Mounted `financeWalletRefundRouter`.
- `src/components/finance/types.ts` — Added `StudentWalletSummaryDto`, `WalletTransactionItemDto`, `RefundListItemDto`, and `PaymentRefundDispositionDto`.
- `src/components/finance/FinanceView.tsx` — Added `Wallets` / `My wallet` and `Refunds` / `My refunds` tabs, mounted `<WalletsPanel />` and `<RefundsPanel />`, and updated the payment reversal notice and modal copy to reflect the `202` maker/checker approval submission workflow.
- `src/components/finance/ApprovalsPanel.tsx` — Added reminder note when a `refund` approval is `approved` and awaiting separate payout execution in the Refunds tab.
- `tests/e2e/finance.spec.ts` — Extended unauthenticated `401` and CSRF `403` smoke checks to cover all 17 new Part 5 endpoints.

---

## 2. Accounting Treatment (Double-Entry, Balanced `BigInt` Minor Units)

| Workflow | Entry | Debit | Credit | Notes |
|---|---|---|---|---|
| Wallet → Invoice application | Immediate (atomic) | `2200` Student Credit Wallet Liability | `1100` Student Accounts Receivable | GL-posted invoices only; writes `payment_allocations` (`source_type='wallet'`), items, and invoice balance update |
| Manual wallet adjustment | On checker approval | Explicit counterpart (credit) / `2200` (debit) | `2200` (credit) / Explicit counterpart (debit) | Never invents revenue/expense accounts; control accounts rejected |
| Refund accrual (Step 1) | On checker approval | `2100` Unallocated / `2200` Wallet / `1100` AR | `2300` Refunds Payable | Approval stays `approved`; reserves source balance |
| Refund payout (Step 2) | Separate execute action | `2300` Refunds Payable | Selected Cash/Bank/MFS ledger | Writes `financial_account_transactions` outflow; marks refund `paid` and approval `executed` |
| Waiver execution | On checker approval | `5900` Fee Waivers & Scholarships | `1100` Student Accounts Receivable | Records `fee_waivers` and updates invoice net/balance/status |
| Payment reversal | On checker approval | Reversing confirmation JE & account outflow | Original cash/bank/MFS side reversed | Blocks committed refunds; claws back overpayment wallet credit if balance suffices; reverses active allocations; preserves payment, receipts, and print logs |

### Legacy Isolation Guardrail
Migration `015` requires `payout_journal_entry_id IS NOT NULL` when `finance_refunds.refund_status = 'paid'`. Refunds targeting legacy non-GL payments/allocations are explicitly rejected with `409 LEGACY_REFUND_REQUIRES_GL_CUTOVER` rather than fabricating GL journals.

---

## 3. Dual-Key RBAC Mapping (No Migration `016`)

`hasPart5Permission(role, permissions, action)` honors both granular Part 5 permission strings and existing DB-seeded permissions from migrations `008`/`014`:

- `wallet.read` ↔ `finance.read` (only permission available to `student`/`parent`, with student ownership enforced server-side)
- `wallet.freeze` ↔ `finance.accounts.manage` | `finance.payments.refund`
- `wallet.adjust.request` ↔ `finance.approvals.request` | `finance.payments.record`
- `wallet.adjust.approve` ↔ `finance.approvals.decide`
- `wallet.apply` ↔ `finance.payments.record`
- `wallet.refund.request` / `finance.refund.request` ↔ `finance.approvals.request` | `finance.payments.refund`
- `wallet.refund.approve` / `finance.refund.approve` ↔ `finance.approvals.decide`
- `wallet.refund.execute` / `finance.refund.execute` ↔ `finance.payments.refund` | `finance.accounts.manage`
- `finance.payment.reverse.request` ↔ `finance.approvals.request` | `finance.payments.refund`
- `finance.payment.reverse.approve` ↔ `finance.approvals.decide`
- `finance.payment.reverse.execute` ↔ `finance.approvals.decide` | `finance.payments.refund`

---

## 4. Security, Concurrency & Maker/Checker Controls

- **Strict Maker/Checker:** `evaluateApprovalDecision` blocks self-approval and self-rejection (`403 SELF_APPROVAL_FORBIDDEN`) with **no Super Admin bypass**, backed by database constraints on `finance_approval_requests` and `finance_refunds`.
- **No Direct Reversal Bypass:** All `/payment-reversals/:id/*` endpoints delegate to `decideApprovalRequest`.
- **Derived Wallet Balance:** Calculated strictly from immutable `credit_wallet_transactions` signed amounts (no mutable balance column).
- **Concurrency Locks:** Uses `pg_advisory_xact_lock` (`student_wallet:`, `wallet_apply_idem:`, `refund_idem:`) plus `FOR UPDATE` row locks on payments, allocations, invoices, wallets, refunds, and approval requests.
- **CSRF & Auth Ordering:** Every state-changing endpoint enforces CSRF (`403 CSRF_CHECK_FAILED`) before session authentication (`401 UNAUTHENTICATED`).

---

## 5. Verification Results

### Passed (Executed)
- **Typecheck & Lint (`npm run lint` / `tsc --noEmit` frontend + server):** PASSED (0 errors after fixing `WalletsPanel.tsx` union narrowing and aligning `computeInvoiceNextStatus` arguments to `{ nextPaidMinor, nextBalanceMinor, isPastDue }` in `financeApprovalExecutionService.ts`, `financeRefundService.ts`, and `financeWalletService.ts`).
- **Build (`compile_applet` / Vite + `tsc`):** PASSED.
- **Unit & Static Integration Tests (`npx --yes tsx --test server/lib/*.test.ts`):** `66/66` PASSED (0 failed), including new `server/lib/financeWalletRefund.test.ts` (wallet balance/freeze/close/over-debit/cross-student/legacy-invoice checks, refund sequences & double-refund prevention, balanced journal builders for all entries, self-approval admin block, dual-key RBAC matrix, Zod schemas, and static locking/route wiring checks).
- **Playwright Non-Auth Smoke Suite (`finance.spec.ts`, `reports-settings.spec.ts`):** `6/6` PASSED (`1.4s`) against restarted dev server, covering `401` and CSRF `403` enforcement on all existing and new Part 5 endpoints.

### NOT VERIFIED / BLOCKED
- **Live PostgreSQL Integration & Concurrency Testing:** **BLOCKED** — no PostgreSQL database is configured in this runtime environment. The following remain unverified against a live database: migration `015` triggers (`wallet_tx_single_reversal`, `wallet_tx_insert_guard`, `refund_paid_metadata`, `guard_finance_approval_request_mutation`), advisory/row lock contention under concurrent requests, idempotency key replay behavior, and full end-to-end SQL execution of wallet/refund/reversal/waiver postings.
- **Authenticated End-to-End Browser Workflows:** **BLOCKED** — requires live PostgreSQL and two distinct authenticated user accounts to exercise maker/checker UI flows, wallet freezing/application, refund approval/payout, and payment reversal in a browser.

---

## 6. Minor Follow-Up Notes
- `server/services/financeRefundService.ts` passes `params.studentId` as the unused `actorUserId` argument to `lockOrCreateWalletTx(..., { createIfMissing: false })`; harmless since `createIfMissing: false` never inserts, and safe to tidy in a later pass if desired.
- Next stage: **Stage 6C Part 6** (not started).
