# SCHOOL MONITOR — STAGE 6E PART 5 REPORT
## Financial Statements, GL Reporting & Integrity Diagnostics

**Status:** Source implementation complete; unit/contract/SSR tests, TypeScript checks, production build, unauthenticated route auth checks, and unauthenticated browser smoke check passed. Live PostgreSQL and authenticated E2E testing are **NOT VERIFIED** because PostgreSQL is not configured in this environment (`DATABASE_URL`/`PGHOST` unset; `/api/health/ready` returns `HTTP 503`).

---

## 1. Scope Completed

Implemented the Stage 6E Part 5 financial reporting subsystem and fixed the demonstrated legacy-vs-GL reporting defects without modifying migrations `001`–`017`, introducing an ORM, adding XLSX dependencies, adding mock data, or adding auto-repair logic.

## 2. Schema Verification

- No changes made to migrations `001`–`017`.
- Verified existing schema supports all required reports:
  - `student_fee_invoices.accounting_status` (`legacy_unposted` | `gl_posted` | `verified_legacy`), `recognition_journal_entry_id`.
  - `fee_payments.accounting_status`, `journal_entry_id`, `financial_account_id`, `unallocated_amount`.
  - `journal_entries` (`status = 'posted'`), `journal_entry_lines` (`fee_category_id`, `expense_category_id`, `financial_account_id`).
  - `financial_account_transactions` (signed append-only sub-ledger; allowed `source_type` values confirmed from `014_finance_accounting_foundation.sql`: `'expense_payment'`, `'expense_reversal'`, `'reconciliation_adj'`, etc.).
  - `credit_wallet_transactions`, `finance_refunds`, `expense_vouchers`, `reconciliation_adjustments`.

## 3. Legacy vs. GL Double-Counting & Labeling Fixes

- **`server/repositories/accountingRepository.ts` — `getAccountingOverview()`**:
  - Isolated `legacySubLedger` strictly to `accounting_status = 'legacy_unposted'`.
  - Added separate `glPostedInvoices` summary (`accounting_status = 'gl_posted'`).
  - Added authoritative `glControlBalances` queried directly from posted `journal_entry_lines` (`1100`, `2100`, `2200`, `2300`, `4000` tree, `5000` tree excl. `5800`, and `5800`).
  - Filtered GL summary totals by `je.status = 'posted'`.
  - Marked `stage6c` explicitly with `dataSource: 'operational_sub_ledger'` and split `refundsPendingApproval*` vs `refundsApprovedPayable*`.
- **`server/repositories/financeRepository.ts` — `getFinanceSummaryReport()`**:
  - Filtered invoice/payment summary queries strictly to `accounting_status = 'legacy_unposted'`.
  - Filtered `recentLedger` (`finance_ledger_entries`) to exclude `gl_posted` records.
  - Returned `accountingBasis: 'legacy_unposted'` alongside separate `glPostedSeparateSummary`.
- **`server/routes/reports.routes.ts` — `GET /api/reports/overview`**:
  - Isolated `finance` strictly to `accounting_status = 'legacy_unposted'` with `financeAccountingBasis: 'legacy_unposted'`.
  - Added separate `financeGlPosted` object.
  - Replaced local CSV helpers with shared `buildCsv` from `server/lib/csvExport.ts`.

## 4. Pure Financial Calculation & Export Utilities

- **`server/lib/financeReports.ts`** (new): Exact BigInt minor-unit helpers for natural balance side, signed debit/credit splits, Trial Balance (opening/period/closing + imbalance detection), General Ledger running balances, accrual Income & Expenditure (strictly excluding balance-sheet accounts), Balance Sheet (no fabricated opening equity; unclosed accumulated surplus broken out separately), receivables aging buckets (`current`, `days_1_30`, `days_31_60`, `days_61_90`, `days_90_plus`), and integrity diagnostic summaries.
- **`server/lib/csvExport.ts`** (new): Shared RFC 4180 CSV serializer with CWE-1236 formula neutralization (`^[=+\-@\t\r]` prefixed with `'`).

## 5. Backend Services & API Routes

- **`server/services/financeReportingService.ts`** (new):
  - `getGeneralLedgerReport`: Posted GL lines per ledger account with exact BigInt opening, running, and closing balances + pagination.
  - `getJournalRegisterReport`: Posted journals with date/source/search filters, reversal links, `createdByName`, and `postedByName`.
  - `getIncomeExpenditureReport`: Accrual-basis posted GL revenue & expense statement.
  - `getBalanceSheetReport`: Cumulative posted GL Assets, Liabilities, Equity, unclosed accumulated surplus/deficit, balance check, and historical limitation note (never fabricates opening equity).
  - `getFeeRevenueReport`: Posted GL revenue by ledger account & fee category + separate `legacy_unposted` invoice block.
  - `getExpenseReport`: Posted GL expenses by ledger account, expense category, and financial account outflow (`source_type IN ('expense_payment', 'expense_reversal', 'reconciliation_adj')`, fully parameterized SQL) + separate operational voucher pipeline clearly distinguishing pending approval / approved unpaid from posted expenditure.
  - `getReceivablesAndLiabilitiesReport`: Posted GL `1100`, `2100`, `2200`, `2300`, `5800` vs operational sub-ledger comparisons & variances + segregated aging for `gl_posted` vs `legacy_unposted` invoices.
  - `runFinancialIntegrityDiagnostics`: Strictly read-only (9 checks; `autoRepairPerformed: false`); distinguishes expected `legacy_unposted` state (`info`, `isLegacyExpected: true`) from critical/warning defects.
- **`server/repositories/accountingRepository.ts`**:
  - Enhanced `getTrialBalance({ from?, asOf?, periodId? })` with opening/period/closing Dr/Cr columns, differences, and `isBalanced`, keeping backwards-compatible fields.
  - Enhanced `getFinancialAccountStatement` with `statementPeriod` (`openingBalance`, `periodMovement`, `closingBalance` derived solely from `SUM(amount)`), `inflowAmount`, `outflowAmount`, and `sourceId`.
- **`server/routes/financeReports.routes.ts`** (new, mounted in `server/routes/finance.routes.ts`):
  - `GET /api/finance/reports/general-ledger`
  - `GET /api/finance/reports/journal-register`
  - `GET /api/finance/reports/income-expenditure`
  - `GET /api/finance/reports/balance-sheet`
  - `GET /api/finance/reports/fee-revenue`
  - `GET /api/finance/reports/expenses`
  - `GET /api/finance/reports/receivables-liabilities`
  - `GET /api/finance/reports/integrity-diagnostics`
  - `GET /api/finance/reports/:report/export` (requires **both** `reports.export` and `finance.reports.read`; logs `export_audit_logs` + `writeAuditLog('report_csv_exported')`; sets `nosniff` and attachment headers).
  - Unconditionally rejects `student` and `parent` roles (`403 FORBIDDEN`).
- **`shared/schemas/finance.ts`**: Extended `trialBalanceQuerySchema` with `from` and added Zod validation schemas for all new report endpoints and export keys.

## 6. Issues Caught & Fixed During Part 5

1. **`getExpenseReport` SQL parameterization & `source_type` defect**: Replaced string-interpolated date/UUID filters in the `byFinancialAccount` query with parameterized `$1/$2/$3` bindings, changed invalid `'expense'` to `'expense_payment'` (matching migration `014`'s `CHECK` constraint), and simplified the outflow sum expression to `COALESCE(SUM(-ft.amount), 0)`.
2. **DTO field mismatches caught before build**: Aligned `AccountingReportsPanel.tsx` aging bucket keys (`days_1_30`, `days_31_60`, `days_61_90`, `days_90_plus`) and diagnostic summary keys (`totalFindings`, `criticalCount`, `warningCount`, `infoCount`, `legacyExpectedCount`, `isHealthy`) to exact `server/lib/financeReports.ts` output shapes.
3. **Route schema import names**: Corrected `financeReports.routes.ts` to import `listJournalsQuerySchema` and `listAccountTransactionsQuerySchema` from `shared/schemas/finance.ts`.
4. **Legacy static contract test**: Updated `server/lib/financeFrontendContracts.test.ts` to assert the updated segregated overview section headings and confirm the misleading `"Wallet Liability (2200)"` label was removed.

## 7. Frontend Integration

- **`src/components/finance/types.ts`**: Extended `AccountingOverviewData` with `glPostedInvoices`, `glControlBalances`, `cutoverStatus: 'segregated_legacy_and_gl'`, and refund approval/payable splits.
- **`src/components/finance/FinanceOverviewPanel.tsx`**: Added **Authoritative GL Control Balances (Posted Journal Lines)** (`1100`, `2100`, `2200`, `2300`, `4000+`, `5000+`, `5800`), added separate **GL-Posted Invoices** section, renamed `"Wallet Liability (2200)"` to `"Wallet Sub-Ledger Balance"`, split `"Pending Approval Refunds (Not Posted)"` from approved payable refunds, and labeled legacy section explicitly as `legacy_unposted` only.
- **`src/components/finance/AccountingReportsPanel.tsx`** (new): Integrated all 10 reports (`Trial balance`, `General ledger`, `Journal register`, `Income & expenditure`, `Balance sheet`, `Account statements`, `Fee revenue`, `Expense reports`, `Receivables & liabilities`, `Integrity diagnostics`) with filters, pagination, journal detail dialog, accounting-basis notes, loading/empty/error states, and permission-gated CSV downloads reusing `downloadAttachmentBlob`.
- **`src/components/finance/FinanceView.tsx`**: Added `Financial reports` tab gated by `!isStudentOrParent && canReadReports`, clarified existing tab as `Legacy unposted reports`, and displayed `glPostedSeparateSummary` separately when loaded.

## 8. Security & Audit Controls

- Parameterized SQL only (`pg` `$1`, `$2`, ...); zero string interpolation of user input.
- Server-side Zod validation on all report queries and export keys.
- Explicit `student` and `parent` role denial (`403`) on all `/api/finance/reports/*` routes.
- Dual permission enforcement (`reports.export` + `finance.reports.read`) on CSV exports, with transactional audit inserts into both `export_audit_logs` and `audit_logs`.
- CWE-1236 formula injection neutralization via shared `server/lib/csvExport.ts`.
- Read-only integrity diagnostics (`autoRepairPerformed: false`).

## 9. Tests Added & Updated

- **`tests/unit/stage6ePart5Reports.test.ts`** (14 tests):
  - Natural balance rules & BigInt arithmetic.
  - Balanced & imbalanced Trial Balance (opening/period/closing Dr/Cr).
  - General Ledger running balances across postings and reversals.
  - Accrual Income & Expenditure excluding balance-sheet accounts.
  - Balance Sheet equation, unclosed surplus breakout, and no fabricated equity.
  - Receivables aging buckets (`current` through `days_90_plus`).
  - Integrity diagnostics summary separating expected legacy `info` from `critical`.
  - CWE-1236 CSV formula neutralization & RFC 4180 quoting.
  - Backend SQL isolation (`legacy_unposted`), parameterization, `'expense_payment'`, read-only diagnostics, and dual-permission/student-parent RBAC contracts.
  - `FinanceView` SSR tab gating for `accountant` vs `student`/`parent`.
- **`server/lib/financeFrontendContracts.test.ts`**: Updated overview segregation assertion to verify authoritative GL control balances and absence of the mislabeled `"Wallet Liability (2200)"` label.

## 10. Verification Executed

| Check | Result |
|---|---|
| `npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts` | **PASS** (`187/187` tests, `32` suites, `0` failed) |
| `compile_applet` (`tsc` + `vite build`) | **PASS** (Build succeeded) |
| `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | **PASS** (0 errors) |
| `restart_dev_server` | **PASS** |
| HTTP unauthenticated checks (`GET /api/health/live`) | **PASS** (`200`) |
| HTTP unauthenticated checks (`GET /api/health/ready`) | **EXPECTED `503`** (PostgreSQL unset) |
| HTTP unauthenticated checks on all 8 new JSON report routes + `/trial-balance/export` | **PASS** (all returned `401`) |
| `playwright-cli` unauthenticated smoke check on `http://localhost:3000` | **PASS** (rendered PostgreSQL config screen, 0 console errors, 0 warnings) |

## 11. Not Verified / Environmental Limitations

- **NOT VERIFIED**: Live PostgreSQL execution of the new report SQL queries, `EXPLAIN` plans, pagination accuracy on real DB rows, or `export_audit_logs` inserts (`DATABASE_URL`/`PGHOST` are not configured in this sandbox).
- **NOT VERIFIED**: Authenticated Playwright E2E flows across all 10 report tabs, journal detail modal, and live CSV file downloads.
- **NOT VERIFIED**: Real-database comparison between `legacy_unposted` and `gl_posted` totals on populated school records.

## 12. Remaining Known Limitations

- CSV exports currently cap row counts (`200` GL lines, `100` journals, `100` account statement transactions) per request; larger institutional exports should be queued asynchronously if needed in a future stage.
- Opening-equity cutover and migration of historical `legacy_unposted` invoices remain intentionally unperformed until an approved cutover stage (per architecture rules).

## 13. Stop Point

Stage 6E Part 5 is complete at source level. No Stage 6F or Stage 6G work has been started.
