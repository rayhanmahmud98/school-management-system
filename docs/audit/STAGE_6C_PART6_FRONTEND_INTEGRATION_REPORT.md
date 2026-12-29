# SCHOOL MONITOR — Stage 6C Part 6 Report
## Complete Finance Interface Integration, Payment Workflows & UX

**Date:** 29 December 2026  
**Scope:** Stage 6C — Part 6 of 7 (Frontend integration & targeted read/filter extensions)  
**Migrations modified:** None (migrations `001`–`015` preserved untouched)  
**New dependencies added:** None (React 19, TypeScript, Tailwind CSS, Lucide React, state-based navigation preserved; no React Router, no ORM)

---

## 1. Summary of Changes

### Backend extensions (strictly additive, read-only / parameterized SQL)
- `shared/schemas/finance.ts` — Extended `listPaymentsQuerySchema` with optional `paymentMethod`, `financialAccountId`, `minAmount`, and `maxAmount`.
- `server/services/financePaymentService.ts` — Updated `listPayments` to honor the new filters (redacting `financialAccountId` filter and financial account metadata for `student`/`parent`) and return `financialAccountId`, `financialAccountCode`, `financialAccountName`, and `financialAccountMasked` for staff.
- `server/repositories/accountingRepository.ts` — Extended `getAccountingOverview()` with a segregated `stage6c` metrics object computed from real parameterized SQL queries (GL payment count/total, unallocated receipts, wallet liability balance & count, pending/paid refunds, payment reversals, and grouped active `cash`/`bank`/`mfs` account summaries). Legacy operational fee sub-ledger totals remain completely separated.

### Pure client calculation helpers & DTOs
- `src/components/finance/financeCalculations.ts` — Pure BigInt minor-unit preview helpers (`parseMoneyToMinor`, `formatMinorToDecimal`, `computeCollectionPreview`, `computeWalletApplicationPreview`). Previews are informational only; server-side validation and SQL locking remain authoritative.
- `src/components/finance/types.ts` — Extended `AccountingOverviewData` with optional `stage6c` block and added typed DTOs for student pickers, outstanding invoices/items, payment list/detail, collection results, and allocation audit list/detail.

### Frontend panels created / enhanced
- `src/components/finance/PaymentCollectionPanel.tsx` (new) — Multi-invoice and optional expandable category/item allocation workflow, student picker (class/section/roll/outstanding/wallet), active masked Cash/Bank/MFS financial account picker (`<optgroup>`), `creditExcessToWallet` option, live BigInt preview, pre-confirmation modal, per-draft idempotency key, and post-confirmation card jumping directly to dual receipts or payment history.
- `src/components/finance/PaymentHistoryPanel.tsx` (new) — Full filter bar (search, status, method, account for staff, date range, min/max amount), pagination, Payment Detail modal with disposition summary, allocations/category breakdown, post-hoc allocation form for GL-posted unallocated payments, refund history, receipt jump link, and maker/checker reversal request modal (no direct bypass).
- `src/components/finance/AllocationsPanel.tsx` (new) — Staff-only allocations audit log (`GET /api/finance/allocations`) with status/date filters, pagination, and drill-down Allocation Detail modal.
- `src/components/finance/PaymentReversalsPanel.tsx` (new) — Completed-payment reversal request form (`POST /api/finance/payments/:id/reversal-requests`), reversal queue (`GET /api/finance/approvals?requestType=payment_reversal`), status badges, and maker/checker Approve & Execute / Reject controls delegating to `/api/finance/payment-reversals/:id/approve` and `/reject` (hidden for requester, including `admin`).
- `src/components/finance/FinanceOverviewPanel.tsx` (updated) — Segregated **GL-Recognized Totals & Liquid Accounts** (with Cash/Bank/MFS summaries), **Stage 6C GL Receipts, Wallets, Refunds & Reversals**, and clearly labeled **Legacy Operational Fee Sub-Ledger** with full `OverviewTargetTab` quick navigation.
- `src/components/finance/ApprovalsPanel.tsx` (updated) — Added request Detail modal and status badges.
- `src/components/finance/WalletsPanel.tsx` (enhanced) — Added class/section display on student picker & summary card, live `computeWalletApplicationPreview` remaining wallet/invoice balance preview with inline validation, confirmation modals before applying wallet credit or submitting manual adjustment requests, and related student refund history (`GET /api/finance/students/:studentId/refunds`).
- `src/components/finance/RefundsPanel.tsx` (enhanced) — Replaced raw UUID text inputs with real student search/picker (`/api/students`), GL-posted payment picker (`/api/finance/payments?studentId=...`), single-invoice active allocation picker (`/api/finance/payments/:id/allocations`), and wallet credit transaction picker (`/api/finance/students/:id/wallet/transactions`). Auto-populates `sourceReferenceId` per backend contract (`unallocated_payment` → `payment.id`, `payment_allocation` → `payment_allocations.id`, `wallet_credit` → `credit_wallet_transactions.id` where `direction === 'credit'` and not `reversal`). Displays server-calculated `remainingRefundableAmount` and derived wallet balance/status.
- `src/components/finance/ReceiptsPanel.tsx` (verified, unchanged) — Dual copy switching (`RCP-SG` / `RCP-IO`), immutable snapshots, A4-friendly print view (`print:hidden` controls), original print vs mandatory-reason reprint with `DUPLICATE / REPRINT` watermark, and staff-only print history already matched Part 6 contracts.
- `src/components/finance/FinanceView.tsx` (updated) — Integrated all Stage 6C tabs (`overview`, `invoices`, `collect`, `payments`, `allocations`, `receipts`, `wallets`, `refunds`, `reversals`, `structures`, `accounts`, `ledger`, `periods`, `approvals`, `reports`) with strict RBAC gating and seamless `onOpenReceipts` / `onOpenPaymentsHistory` jump callbacks.

---

## 2. Key Contract Correction Found During Part 6

Inspection of `server/services/financeRefundService.ts` confirmed that for `sourceType === 'wallet_credit'`, the backend validates `sourceReferenceId` against `credit_wallet_transactions.id` (`direction === 'credit'` and `transaction_type !== 'reversal'`), **not** `studentId`. `RefundsPanel.tsx` was implemented to load and require selection of a valid unreversed wallet credit transaction rather than passing `studentId`.

---

## 3. Verification Results

| Check | Command / Tool | Result |
|---|---|---|
| Unit & static contract tests | `npx --yes tsx --test server/lib/*.test.ts` | **PASS** — 76 / 76 tests (14 suites) |
| Production build | `compile_applet` | **PASS** — Build succeeded |
| TypeScript check (client + server) | `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | **PASS** |
| Dev server restart | `restart_dev_server` | **PASS** |
| Playwright unauth/CSRF smoke tests | `npx playwright test tests/e2e/finance.spec.ts tests/e2e/reports-settings.spec.ts` | **PASS** — 6 / 6 tests (includes new filtered `GET /api/finance/payments?...` 401 check) |

---

## 4. Not Verified / Blocked (Honest Disclosure)

Because **no live PostgreSQL database** is configured in this runtime environment:

- Live PostgreSQL query execution for extended `listPayments` filters and `getAccountingOverview().stage6c` is **NOT VERIFIED / BLOCKED**.
- Authenticated multi-role end-to-end browser workflows (admin, principal, accountant, clerk/cashier, student, parent) across payment collection, dual receipt printing/reprinting, wallet application/freeze/adjustment, two-step refund approval & payout execution, and maker/checker payment reversal are **NOT VERIFIED / BLOCKED**.
- Visual/responsive rendering inside an authenticated session (`FinanceView` with live data) is **NOT VERIFIED / BLOCKED**.

---

## 5. Security & Integrity Controls Preserved

- No fabricated financial data or mock API fallbacks.
- Legacy operational fee sub-ledger and GL-recognized balances remain strictly separated.
- No direct payment reversal bypass exists in the UI (maker/checker only; self-approval hidden even for `admin`).
- Staff-only tabs (`overview`, `collect`, `allocations`, `reversals`, `structures`, `accounts`, `ledger`, `periods`, `approvals`, `reports`) are hidden and unmounted for `student` and `parent` roles; backend RBAC remains authoritative.
- Financial accounts are displayed strictly using masked account numbers.
- No changes made to migrations `001`–`015`.

---

## 6. Next Stage

Stage 6C Part 6 is complete. Stopping here for **Stage 6C Part 7** (final verification/integration review & Stage 6C sign-off).
