# SCHOOL MONITOR — Stage 6C (Part 1 of 7)
## Existing Finance Architecture Inspection & Implementation Preparation

**Status:** Inspection & preparation only — NO source code, migrations, configuration, or database state modified  
**Date:** 28 December 2026  
**Scope:** Multi-invoice & category-wise payment allocations, dual receipt generation, student credit wallets, payment refunds, and payment reversals  
**Migration Policy:** Forward-only; migrations `001`–`014` remain immutable; migration `015` NOT created in this part

### Status Legend
- **CONFIRMED** — Directly verified in project source files / SQL migrations.
- **NOT FOUND** — Searched and absent from the project.
- **NOT VERIFIED** — Cannot be verified statically (live PostgreSQL is unavailable; runtime behavior untested).
- **REQUIRES IMPLEMENTATION** — Missing capability required for Stage 6C.

---

### Verification & Access Limitations

| Item | Status | Notes |
| --- | --- | --- |
| Project source files & SQL migrations (`001`–`014`) | CONFIRMED | Inspected directly via read/search tools. |
| Original Master Specification | NOT FOUND | Previously reported missing; do not claim full master-spec compliance. |
| Live PostgreSQL database (`pg_catalog`, applied migrations, row counts, trigger execution) | NOT VERIFIED | PostgreSQL connection is not configured in this environment. |
| `finance_ledger_single_sided_nonzero` validation status (`013`) | NOT VERIFIED | Added as `NOT VALID`; requires staging SQL check for legacy `0.00` rows. |
| React Router dependency | NOT FOUND | `package.json` contains **no** `react-router` package. Navigation uses React state (`activeNav`) inside `src/components/AppShell.tsx` (lines 55, 96, 332–333) mounted by `src/App.tsx`. Preserve existing state-based navigation unless explicitly directed otherwise. |

**Confirmed Tech Stack (`package.json`)**:
- Frontend: React `^19.3.1`, TypeScript `^7.1.2`, Tailwind CSS `^4.3.5`, Lucide React `^1.96.0`, Vite `^8.4.6`. (**React Router: NOT FOUND**.)
- Backend: Node.js, Express `^5.3.0`, TypeScript, `pg` `^8.23.1`, `zod` `^4.6.7`, `cookie-parser` `^1.4.7`, `dotenv` `^18.0.10`, `tsx` `^4.23.16`.
- Testing: `@playwright/test` `^1.66.1`, `node:test` (`server/lib/*.test.ts`).

---

## 1. Existing Database Schema Findings

All tables below were verified directly in `server/db/migrations/008_fees_finance.sql`, `009_library.sql`, `013_stage5_integrity_and_rbac_hardening.sql`, and `014_finance_accounting_foundation.sql`. Live database state is **NOT VERIFIED**.

### 1.1 `fee_payments` (`008_fees_finance.sql:130–151`) — **CONFIRMED**
- **Columns**:
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `receipt_number TEXT NOT NULL UNIQUE`
  - `invoice_id UUID NOT NULL REFERENCES student_fee_invoices(id) ON DELETE RESTRICT`
  - `student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT`
  - `amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0)`
  - `payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other'))`
  - `reference_number TEXT`
  - `payment_date DATE NOT NULL DEFAULT CURRENT_DATE`
  - `status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'reversed'))`
  - `notes TEXT`, `reversal_reason TEXT`, `reversed_by UUID REFERENCES users(id) ON DELETE SET NULL`, `reversed_at TIMESTAMPTZ`, `received_by UUID REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Indexes**: `idx_fee_payments_invoice (invoice_id, created_at DESC)`, `idx_fee_payments_date (payment_date DESC)`.
- **Triggers**: **NOT FOUND** (no immutability trigger).
- **Stage 6C Gaps (`REQUIRES IMPLEMENTATION`)**:
  - `invoice_id` is **`NOT NULL`** — prevents multi-invoice or unallocated/advance payments.
  - Missing `financial_account_id` FK to `financial_accounts(id)`.
  - Missing `unallocated_amount`, `credited_to_wallet_amount`, `refunded_amount` tracking columns.
  - Missing `payment_source`, `payer_name`, `payer_relation`, `idempotency_key`, `journal_entry_id`.
  - `status` CHECK excludes `'partially_refunded'` / `'refunded'` if tracked on header.
  - Numeric width is `NUMERIC(12, 2)` while `014` GL tables use `NUMERIC(14, 2)`.
  - No `idx_fee_payments_student` or duplicate reference index exists.

### 1.2 `student_fee_invoices` (`008_fees_finance.sql:74–105`) — **CONFIRMED**
- **Columns**: `id`, `invoice_number (UNIQUE)`, `student_id (FK students RESTRICT)`, `academic_year_id (FK academic_years RESTRICT)`, `class_id (FK school_classes RESTRICT)`, `billing_period`, `issue_date DATE`, `due_date DATE`, `subtotal_amount NUMERIC(12,2)`, `discount_amount NUMERIC(12,2)`, `net_amount NUMERIC(12,2)`, `paid_amount NUMERIC(12,2)`, `balance_amount NUMERIC(12,2)`, `status CHECK ('unpaid','partial','paid','overdue','cancelled')`, `notes`, `created_by`, `created_at`, `updated_at`.
- **CHECK Constraints**: `invoice_due_gte_issue (due_date >= issue_date)`, `invoice_discount_lte_subtotal (discount_amount <= subtotal_amount)`, `invoice_net_equation (net_amount = subtotal_amount - discount_amount)`, `invoice_balance_equation (balance_amount = net_amount - paid_amount)`.
- **Indexes**: `idx_fee_invoices_student (student_id, issue_date DESC)`, `idx_fee_invoices_status (status, due_date)`, `idx_fee_invoices_unique_period UNIQUE (student_id, academic_year_id, LOWER(billing_period)) WHERE status <> 'cancelled'`.
- **Triggers**: **NOT FOUND**.
- **Stage 6C Note**: No `journal_entry_id` or accrual marker exists on `student_fee_invoices` — historical and current invoices have **no** GL posting link.

### 1.3 `student_fee_invoice_items` (`008_fees_finance.sql:107–113`) — **CONFIRMED**
- **Columns**: `id UUID PK`, `invoice_id UUID NOT NULL REFERENCES student_fee_invoices(id) ON DELETE CASCADE`, `category_id UUID REFERENCES fee_categories(id) ON DELETE SET NULL`, `description TEXT NOT NULL`, `amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0)`.
- **Indexes / Constraints / Triggers**: Only PK and FK (`ON DELETE CASCADE`). **No** `paid_amount` / `allocated_amount` / `discount_amount` / `balance_amount` columns, **no** index on `invoice_id` or `category_id`.
- **Stage 6C Gap (`REQUIRES IMPLEMENTATION`)**: Category-wise allocation requires linking allocations to `student_fee_invoice_items.id` (and deriving or tracking line-item remaining balance against `item.amount` and any future line-level waivers).

### 1.4 `fee_categories` (`008_fees_finance.sql:40–53`, extended in `014:159–165`) — **CONFIRMED**
- **Columns**: `id UUID PK`, `name`, `code`, `frequency CHECK ('monthly','term','annual','one_time')`, `description`, `status CHECK ('active','archived')`, `created_by`, `created_at`, plus additive columns from `014`: `ledger_account_id UUID REFERENCES ledger_accounts(id) ON DELETE RESTRICT` (nullable), `updated_at TIMESTAMPTZ`.
- **Indexes**: `idx_fee_categories_code_lower UNIQUE (LOWER(code))`, `idx_fee_categories_ledger_account (ledger_account_id) WHERE ledger_account_id IS NOT NULL`.
- **Note**: `fee_categories.ledger_account_id` is nullable; unmapped categories fall back conceptually to `4000` (Fee Revenue). Library fines forwarded via `server/repositories/libraryRepository.ts:758` currently pass `categoryId: null`.

### 1.5 `finance_ledger_entries` (`008_fees_finance.sql:154–178`, hardened in `013:25–56`) — **CONFIRMED**
- **Columns**: `id`, `entry_date DATE`, `student_id`, `invoice_id`, `payment_id`, `waiver_id`, `entry_type CHECK ('invoice_issued','waiver_applied','payment_received','payment_reversed','invoice_cancelled')`, `debit_amount NUMERIC(12,2) >= 0`, `credit_amount NUMERIC(12,2) >= 0`, `description`, `recorded_by`, `created_at`.
- **Constraints / Triggers**:
  - `trg_finance_ledger_immutable` (`013:34–37`) blocks `UPDATE`/`DELETE` (`ERRCODE '55000'`).
  - `finance_ledger_single_sided_nonzero` (`013:49–54`) added **`NOT VALID`** (requires single-sided positive debit or credit).
- **Indexes**: `idx_finance_ledger_created`, `idx_finance_ledger_student`.
- **Note**: Single-entry legacy sub-ledger only. Does NOT reference `journal_entries`, allocations, wallet, or refunds.

### 1.6 `ledger_accounts` (`014_finance_accounting_foundation.sql:50–156`) — **CONFIRMED**
- **Columns**: `id`, `code`, `name`, `account_type CHECK ('asset','liability','equity','revenue','expense')`, `normal_balance CHECK ('debit','credit')`, `parent_id (self FK RESTRICT)`, `is_system`, `is_control_account`, `is_active`, `description`, `created_by`, `created_at`, `updated_at`.
- **Constraint**: `ledger_accounts_normal_balance_check` (`asset`/`expense` → `debit`; `liability`/`equity`/`revenue` → `credit`).
- **Indexes**: `idx_ledger_accounts_code_lower UNIQUE`, `idx_ledger_accounts_type_active`, `idx_ledger_accounts_parent`.
- **Trigger**: `trg_ledger_accounts_guard` blocks DELETE of system accounts and locks core identity fields (`code`, `account_type`, `normal_balance`, `is_system`, `is_control_account`).
- **Seeded System Accounts Relevant to Stage 6C** (`014:121–156`):
  - `1000` Cash on Hand (`asset`, control), `1010` Bank Accounts (`asset`, control), `1020` Mobile Financial Services (`asset`, control)
  - `1100` Student Accounts Receivable (`asset`, control)
  - `2100` Unallocated Student Receipts (`liability`, control)
  - `2200` Student Credit Wallet Liability (`liability`, control)
  - `2300` Refunds Payable (`liability`, control)
  - `3000` Institutional Opening Equity (`equity`, non-control)
  - `4000` Fee Revenue (`revenue`), `4010` Tuition, `4020` Admission & Registration, `4030` Examination, `4040` Transport Revenue, `4050` Library Fines Revenue
  - `5000` Operating Expenses, `5800` Reconciliation Variance, `5900` Fee Waivers & Scholarships

### 1.7 `journal_entries` (`014_finance_accounting_foundation.sql:418–519`) — **CONFIRMED**
- **Columns**: `id`, `entry_number UNIQUE`, `entry_date DATE`, `fiscal_period_id (FK RESTRICT)`, `source_type`, `source_id UUID NOT NULL`, `description`, `status CHECK (status = 'posted')`, `reversal_of_entry_id (self FK RESTRICT)`, `approval_request_id (FK finance_approval_requests RESTRICT)`, `idempotency_key UNIQUE`, `created_txid BIGINT DEFAULT txid_current()`, `created_by`, `approved_by`, `created_at`.
- **`source_type` CHECK ALREADY INCLUDES Stage 6C values**: `'opening_balance'`, `'manual_adjustment'`, `'manual_reversal'`, `'invoice'`, `'waiver'`, `'invoice_cancel'`, `'payment'`, `'allocation'`, `'wallet_credit'`, `'wallet_apply'`, `'wallet_adjust'`, `'refund'`, `'transfer'`, `'expense'`, `'reconciliation_adj'`, `'legacy_bridge'`.
- **Indexes**: `idx_journal_entries_single_reversal UNIQUE (reversal_of_entry_id) WHERE reversal_of_entry_id IS NOT NULL`, `idx_journal_entries_date`, `idx_journal_entries_source (source_type, source_id)`, `idx_journal_entries_period`.
- **Triggers**:
  - `trg_journal_entries_insert_guard` enforces date inside period, rejects `closed`, rejects `soft_closed` unless `school_monitor.allow_soft_closed_posting = 'true'`, forces `created_txid := txid_current()`.
  - `trg_journal_entries_immutable` blocks `UPDATE`/`DELETE`.
  - `trg_journal_entry_balance_header` (`DEFERRABLE INITIALLY DEFERRED`) validates `line_count >= 2`, `total_debit > 0`, `total_debit = total_credit`.

### 1.8 `journal_entry_lines` (`014_finance_accounting_foundation.sql:523–658`) — **CONFIRMED**
- **Columns**: `id`, `journal_entry_id (FK RESTRICT)`, `line_number SMALLINT > 0`, `ledger_account_id (FK RESTRICT)`, `debit_amount NUMERIC(14,2)`, `credit_amount NUMERIC(14,2)`, `student_id (nullable FK students RESTRICT)`, `financial_account_id (nullable FK financial_accounts RESTRICT)`, `fee_category_id (nullable FK fee_categories RESTRICT)`, `memo`, `created_at`.
- **Constraint**: `journal_line_single_sided_positive`.
- **Indexes**: `idx_journal_lines_entry_number UNIQUE (journal_entry_id, line_number)`, `idx_journal_lines_account`, `idx_journal_lines_student`, `idx_journal_lines_fin_account`, `idx_journal_lines_fee_category`.
- **Triggers**:
  - `trg_journal_lines_insert_guard` verifies `v_entry_txid = txid_current()` (blocks appending lines to committed headers), requires `is_active = TRUE`, rejects `is_control_account = TRUE` unless `school_monitor.allow_control_account_posting = 'true'`.
  - `trg_journal_lines_immutable` blocks `UPDATE`/`DELETE`.
  - `trg_journal_entry_balance_lines` (`DEFERRABLE INITIALLY DEFERRED`).
- **Note**: Does **not** carry `invoice_id`, `invoice_item_id`, `payment_id`, or `allocation_id` FKs; tracing goes through `journal_entries.(source_type, source_id)` and dedicated Stage 6C tables.

### 1.9 `financial_accounts` (`014_finance_accounting_foundation.sql:367–415`) — **CONFIRMED**
- **Columns**: `id`, `code`, `name`, `account_type CHECK ('cash','bank','mfs')`, `ledger_account_id UNIQUE FK ledger_accounts(id) RESTRICT`, `provider_name`, `account_number_masked`, `branch_name`, `opening_balance NUMERIC(14,2)` *(historical metadata only)*, `opening_balance_date DATE`, `allow_negative_balance BOOLEAN DEFAULT FALSE`, `status CHECK ('active','inactive','archived')`, `created_by`, `created_at`, `updated_at`.
- **Indexes**: `idx_financial_accounts_code_lower UNIQUE`, `idx_financial_accounts_type_status`.
- **Trigger**: `trg_financial_accounts_guard` blocks `DELETE` and locks `code`, `account_type`, `ledger_account_id`, `opening_balance`, `opening_balance_date`.
- **Sub-account pattern**: Each financial account automatically owns a dedicated `is_control_account = TRUE` asset sub-account under `1000`/`1010`/`1020` (`accountingRepository.ts:1110–1124`).

### 1.10 `financial_account_transactions` (`014_finance_accounting_foundation.sql:662–718`) — **CONFIRMED**
- **Columns**: `id`, `financial_account_id (FK RESTRICT)`, `journal_entry_id (FK RESTRICT)`, `transaction_date DATE`, `direction CHECK ('inflow','outflow')`, `amount NUMERIC(14,2)`, `source_type`, `source_id UUID NOT NULL`, `external_reference`, `description`, `recorded_by`, `created_at`.
- **Constraint**: `fin_acct_tx_signed_amount` (`inflow` → `amount > 0`; `outflow` → `amount < 0`). Authoritative balance = `SUM(amount)` (exposed via `v_financial_account_balances`); never add `opening_balance` again.
- **`source_type` CHECK ALREADY INCLUDES Stage 6C values**: `'opening_balance'`, `'payment'`, `'payment_reversal'`, `'refund'`, `'transfer_out'`, `'transfer_in'`, `'transfer_reversal'`, `'expense_payment'`, `'expense_reversal'`, `'reconciliation_adj'`.
- **Indexes**: `idx_fin_acct_tx_source_unique UNIQUE (financial_account_id, source_type, source_id)`, `idx_fin_acct_tx_account_date`, `idx_fin_acct_tx_journal`.
- **Trigger**: `trg_fin_acct_tx_immutable` blocks `UPDATE`/`DELETE`.

### 1.11 `finance_approval_requests` (`014_finance_accounting_foundation.sql:251–363`) — **CONFIRMED**
- **Columns**: `id`, `request_number UNIQUE`, `request_type`, `target_type`, `target_id`, `amount NUMERIC(14,2)`, `reason (>=3 chars)`, `payload_json JSONB`, `payload_hash (len 64 SHA-256)`, `status CHECK ('pending','approved','rejected','cancelled','executed')`, `requested_by (FK users RESTRICT)`, `requested_at`, `decided_by (FK users RESTRICT)`, `decided_at`, `decision_reason`, `required_permission DEFAULT 'finance.approvals.decide'`, `supersedes_request_id`, `executed_at`, `executed_by`, `execution_result_json`, `created_at`, `updated_at`.
- **`request_type` CHECK ALREADY INCLUDES Stage 6C values**: `'refund'`, `'payment_reversal'`, `'allocation_reversal'`, `'wallet_adjustment'`, `'account_transfer'`, `'expense_payment'`, `'reconciliation_adjustment'`, `'waiver'`, `'journal_reversal'`, `'fiscal_period_reopen'`.
- **CHECK Constraints**: `approval_no_self_decision (decided_by IS NULL OR decided_by <> requested_by)`, `approval_decided_by_required`, `approval_decided_at_required`, `approval_reject_reason_required`.
- **Trigger**: `trg_finance_approvals_guard` blocks `DELETE`, locks submitted business columns & `payload_hash`, locks terminal states (`rejected`, `cancelled`, `executed`), enforces single `approved → executed` transition, blocks self-approval at DB level.

### 1.12 Related Existing Tables & Stage 6C Tables Status
- `finance_sequences` (`008:34–37`): `seq_key TEXT PRIMARY KEY, last_value BIGINT NOT NULL DEFAULT 0` — **CONFIRMED**.
- `fee_waivers` (`008:116–127`): invoice-level only, no `invoice_item_id`, no `approval_request_id`, no `journal_entry_id` — **CONFIRMED**.
- `library_fines` (`009:247–273`): links to `student_fee_invoices(id)` via `finance_invoice_id` — **CONFIRMED**.
- `payment_allocations`, `payment_allocation_items`, `receipts` (dual), `receipt_print_logs`, `student_credit_wallets`, `credit_wallet_transactions`, `finance_refunds` — **NOT FOUND** (`REQUIRES IMPLEMENTATION` in migration `015`).

---

## 2. Existing Finance Service Architecture

**Important Structural Fact**: Dedicated service files `accountingService.ts` and `approvalService.ts` are **NOT FOUND**. All orchestration currently lives in repositories + pure helper modules:

| Layer | File | Status | Responsibility |
| --- | --- | --- | --- |
| DB pool & tx | `server/db/pool.ts` | CONFIRMED | `query()`, `withTransaction(fn)` (BEGIN/COMMIT/ROLLBACK + `mapPgError`), `checkDatabaseReadiness()` (checks `001`–`012` only). |
| Error mapping | `server/lib/errors.ts` | CONFIRMED | `AppError`, `mapPgError` (`23505`, `23503`, `23514`, `22P02`, `23P01`, `55000`, `40001`/`40P01`, `42P01`). |
| Money math | `server/lib/money.ts` | CONFIRMED | BigInt fixed-point minor-unit helpers (scale `100n`): `toMinorUnits`, `fromMinorUnits`, `minorUnitsToNumber`, `addMoney`, `subtractMoney`, `sumMoney`, `compareMoney`, `maxZeroMoney`, `formatPgNumeric`. |
| Accounting pure logic | `server/lib/financeAccounting.ts` | CONFIRMED | `DEFAULT_FISCAL_TIMEZONE ('Asia/Dhaka')`, `PARENT_CONTROL_ACCOUNT_BY_TYPE`, `generateFiscalYearPeriods`, `assertFiscalPeriodPostable`, `validateJournalLines` (BigInt), `buildReversalLines`, `signedAccountTransactionAmount`, `computeAccountBalanceFromTransactions`, `maskAccountNumber`, `computeCanonicalPayloadHash`, `evaluateApprovalDecision` (blocks self-approval even for `admin`), `buildSequenceKey('JV' \| 'APR', isoDate)`. |
| Legacy Finance repo | `server/repositories/financeRepository.ts` | CONFIRMED | Categories, structures, `createInvoiceTx` (reused by `libraryRepository.ts:748`), single & bulk invoices, `applyFeeWaiver`, `recordFeePayment`, `reverseFeePayment`, `cancelInvoice`, `getFinanceSummaryReport`, `buildFinanceOwnershipClause`. |
| Accounting repo | `server/repositories/accountingRepository.ts` | CONFIRMED | Chart of Accounts, fiscal periods, `postJournalEntryTx`, `createManualJournalEntry`, `requestJournalReversal`, `getTrialBalance`, financial accounts + statement (`SUM(amount) OVER ...`), `createApprovalRequest`, `decideApprovalRequest`, `cancelApprovalRequest`, `getAccountingOverview`. |
| Audit logging | `server/repositories/userRepository.ts:118–150` | CONFIRMED | `writeAuditLog(client \| null, { actorUserId, eventType, targetType, targetId, severity, ipAddress, userAgent, metadata })` inserting into append-only `audit_logs`. |
| Routes | `server/routes/finance.routes.ts` | CONFIRMED | Legacy CRUD, invoices, waivers, payments, reversals; mounts `financeAccountingRouter` at line 222. |
| Accounting routes | `server/routes/financeAccounting.routes.ts` | CONFIRMED | All Stage 6B endpoints under `/api/finance/*`; middleware (lines 88–98) **unconditionally blocks `student`/`parent`**. |
| Shared schemas | `shared/schemas/finance.ts` | CONFIRMED | Zod schemas for legacy finance + Stage 6B accounting foundation (`moneyStringOrNumberSchema` already defined line 174). |
| Cross-module callers | `server/repositories/libraryRepository.ts:748` | CONFIRMED | Calls `createInvoiceTx` with `categoryId: null`. |
| Cross-module reports | `server/routes/reports.routes.ts:79–85, 161–192` | CONFIRMED | `/api/reports/overview` sums `student_fee_invoices`; `/api/reports/export/payments` runs `INNER JOIN student_fee_invoices i ON i.id = p.invoice_id` (line 183). |

---

## 3. Existing Payment Workflow (`CONFIRMED`)

Current payment collection is **single-invoice, legacy-only, non-GL**:

1. **API**: `POST /api/finance/payments` (`finance.routes.ts:200–208`), permission `finance.payments.record`, validated by `recordPaymentSchema` (`shared/schemas/finance.ts:107–114`: `invoiceId`, `amount`, `paymentMethod`, `referenceNumber`, `paymentDate`, `notes`).
2. **Repository**: `recordFeePayment()` (`financeRepository.ts:873–983`) inside `withTransaction`:
   - Locks `student_fee_invoices` row with `FOR UPDATE`.
   - Rejects `cancelled` invoices and payments where `amtMinor > balanceMinor` (no overpayment, no unallocated funds, no wallet credit).
   - Generates sequential receipt via `nextSequence(client, 'RCP')` (`RCP-YYYY-000001`).
   - Inserts 1 row into `fee_payments` (with `invoice_id` NOT NULL, no `financial_account_id`, no `idempotency_key`).
   - Updates `student_fee_invoices` (`paid_amount`, `balance_amount`, `status`).
   - If `nextBalanceMinor === 0n`, settles linked `library_fines` rows (`status = 'settled'`).
   - Inserts 1 single-entry credit row (`payment_received`) into `finance_ledger_entries`.
   - Calls `writeAuditLog` (`fee_payment_recorded`).
   - **Does NOT** call `postJournalEntryTx`, does **NOT** insert into `financial_account_transactions`, does **NOT** create `payment_allocations` or dual `receipts`, does **NOT** touch `student_credit_wallets`.
3. **Current Reversal**: `POST /api/finance/payments/:id/reverse` (`finance.routes.ts:210–219`) → `reverseFeePayment()` (`financeRepository.ts:985–1080`):
   - **Bypasses maker/checker** (`finance_approval_requests` is never checked).
   - Allows any single `admin` or `principal` (`finance.payments.refund`) to reverse immediately with no second distinct checker.
   - Flips `fee_payments.status = 'reversed'`, decrements `student_fee_invoices.paid_amount`, recomputes status (`paid`/`partial`/`unpaid`/`overdue`), reopens `library_fines` (`invoiced`) if `nextBalanceMinor > 0n`, writes legacy `payment_reversed` debit row to `finance_ledger_entries`, writes critical audit log.
   - **Does NOT** reverse GL journals or insert `financial_account_transactions` outflows.

---

## 4. Existing Journal Posting Workflow (`CONFIRMED`)

- Implemented via `postJournalEntryTx(client, input, meta)` (`accountingRepository.ts:506–646`).
- **Currently invoked ONLY in 3 places** (confirmed by repo-wide grep):
  1. `createManualJournalEntry` (`accountingRepository.ts:661`) — `sourceType: 'manual_adjustment'`, `allowControlAccounts: false`.
  2. `createFinancialAccount` (`accountingRepository.ts:1155`) — `sourceType: 'opening_balance'`, `allowControlAccounts: true`.
  3. `decideApprovalRequest` (`accountingRepository.ts:1757`) — `sourceType: 'manual_reversal'` for `journal_reversal` requests only, `allowControlAccounts: true`.
- **Does invoice creation post a GL journal?** **NO (`CONFIRMED`).** `createInvoiceTx` (`financeRepository.ts:343–420`), `applyFeeWaiver` (`786–871`), `cancelInvoice` (`1082–1139`), `recordFeePayment` (`873–983`), and `reverseFeePayment` (`985–1080`) do **not** call `postJournalEntryTx`.
- **Key Mechanics to Reuse**:
  - Idempotency check on `journal_entries.idempotency_key` before posting.
  - Fiscal period resolution via `resolveFiscalPeriodForDate()` (fails `400 NO_FISCAL_PERIOD` if period not generated; enforces `closed` and `soft_closed` rules).
  - Deterministic account lookup sorted by `id ASC` + `validateJournalLines()` using BigInt minor units.
  - Transaction-local session variables `SET LOCAL school_monitor.allow_control_account_posting = 'true'` (required to post to `1000`/`1010`/`1020`/sub-accounts, `1100`, `2100`, `2200`, `2300`) and `SET LOCAL school_monitor.allow_soft_closed_posting = 'true'`.
  - Sequential numbering via `nextAccountingSequence(client, 'JV', input.entryDate)` using `finance_sequences`.
  - Audit logging via `writeAuditLog`.
- **Gap in `decideApprovalRequest`** (`accountingRepository.ts:1718–1811`): Atomic execution handlers exist **only** for `'journal_reversal'` and `'fiscal_period_reopen'`. Execution handlers for `'refund'`, `'payment_reversal'`, `'allocation_reversal'`, `'wallet_adjustment'`, and `'waiver'` are **`REQUIRES IMPLEMENTATION`**.
- **Gap in `buildSequenceKey`** (`financeAccounting.ts:376`): Currently accepts only `'JV' | 'APR'`. Must be extended for Stage 6C prefixes (e.g. payment receipt / allocation receipt / refund / wallet).

---

## 5. Existing Invoice Balance Update Logic (`CONFIRMED`)

All invoice balance updates occur exclusively inside `server/repositories/financeRepository.ts`:

| Function | Line Range | Mutation | Locking | Arithmetic | Side Effects |
| --- | --- | --- | --- | --- | --- |
| `createInvoiceTx` | `343–420` | Inserts `paid_amount=0, balance_amount=subtotal, status='unpaid'` | Sequence row lock | `sumMoney` + `toMinorUnits` → `minorUnitsToNumber` | Inserts `student_fee_invoice_items`, `finance_ledger_entries ('invoice_issued')`, audit log. |
| `applyFeeWaiver` | `786–871` | Increases `discount_amount`, decreases `net_amount` & `balance_amount`, sets `paid`/`partial`/`unpaid` | `SELECT ... FOR UPDATE` on invoice | `addMoney` / `subtractMoney` → JS `Number()` | Inserts `fee_waivers`, `finance_ledger_entries ('waiver_applied')`, audit log. **No maker/checker, no GL, no `library_fines` check.** |
| `recordFeePayment` | `873–983` | Increases `paid_amount`, decreases `balance_amount`, sets `paid`/`partial` | `SELECT ... FOR UPDATE` on invoice | `addMoney` / `subtractMoney` → JS `Number()` | Updates `library_fines` to `'settled'` if balance `0`, inserts `finance_ledger_entries ('payment_received')`, audit log. |
| `reverseFeePayment` | `985–1080` | Decreases `paid_amount` (floored at 0), increases `balance_amount`, recomputes `paid`/`partial`/`unpaid`/`overdue` | `FOR UPDATE` on payment, then invoice | `subtractMoney` / `maxZeroMoney` → `minorUnitsToNumber` / `Number()` | Reopens `library_fines` to `'invoiced'` if balance `> 0`, inserts `finance_ledger_entries ('payment_reversed')`, critical audit log. |
| `cancelInvoice` | `1082–1139` | Sets `status='cancelled'` (requires `paid_amount=0` and `balance_amount>0`) | `FOR UPDATE` on invoice | `toMinorUnits` / `fromMinorUnits` | Inserts `finance_ledger_entries ('invoice_cancelled')`, audit log. **Does not update `library_fines`.** |

Note: `financeRepository.ts` converts BigInt results back to JS `Number` for DB writes in several places (`minorUnitsToNumber`, `Number(nextPaidStr)`). Stage 6C must pass exact `fromMinorUnits()` strings into `::numeric` SQL parameters (matching `accountingRepository.ts`).

---

## 6. Existing RBAC Permissions (`CONFIRMED`)

### 6.1 Permissions Existing in Migrations `002`, `008`, `014`

| Permission Code | Source | `admin` | `principal` | `accountant` | `student` / `parent` |
| --- | --- | :---: | :---: | :---: | :---: |
| `finance.read` | `002:102` | Yes | Yes | Yes | Yes (row-scoped) |
| `finance.write` | `002:103` | Yes | No | Yes | No |
| `finance.structures.manage` | `008:6` | Yes | No | Yes | No |
| `finance.invoices.manage` | `008:7` | Yes | No | Yes | No |
| `finance.payments.record` | `008:8` | Yes | No | Yes | No |
| `finance.waivers.manage` | `008:9` | Yes | Yes | Yes | No |
| `finance.payments.refund` | `008:10` | Yes | Yes | No | No |
| `finance.reports.read` | `008:11` | Yes | Yes | Yes | No |
| `finance.accounts.read` | `014:25` | Yes | Yes | Yes | No |
| `finance.accounts.manage` | `014:26` | Yes | No | No | No |
| `finance.approvals.request` | `014:27` | Yes | Yes | Yes | No |
| `finance.approvals.decide` | `014:28` | Yes | Yes | No | No |
| `finance.periods.manage` | `014:29` | Yes | No | No | No |
| `finance.periods.override` | `014:30` | Yes | No | No | No |
| `finance.settings.manage` | `014:31` | Yes | No | No | No |

### 6.2 RBAC Gaps & Constraints (`REQUIRES IMPLEMENTATION`)
- `finance.allocations.*`, `finance.receipts.*`, `finance.wallets.*`, `finance.refunds.request`, `finance.refunds.payout` are **NOT FOUND** in `014` (only proposed in Stage 6A blueprint, not seeded).
- `hasPermission` and `requirePermission` (`server/middleware/auth.ts:74–100`) grant `admin` unconditional access — **critical**: maker/checker enforcement in `evaluateApprovalDecision` (`financeAccounting.ts:344–350`) and DB constraint `approval_no_self_decision` MUST remain the authoritative gate preventing `admin` self-approval.
- `defaultRequiredPermissionForApproval` (`accountingRepository.ts:57–64`) maps only `'fiscal_period_reopen'` to `'finance.periods.manage'` and all others to `'finance.approvals.decide'`. Stage 6C should verify whether `'payment_reversal'`/`'refund'` require `'finance.payments.refund'` or `'finance.approvals.decide'` (both held by `admin` and `principal`).
- `financeAccountingRouter` middleware (`financeAccounting.routes.ts:88–98`) unconditionally rejects `student`/`parent`. Any Stage 6C student/parent-facing read endpoints (own dual `student_guardian` receipts, own credit wallet balance/history) MUST be mounted on `finance.routes.ts` with `buildFinanceOwnershipClause` (`financeRepository.ts:46–58`).

---

## 7. Existing Finance Frontend Structure (`CONFIRMED`)

Navigation: `src/components/AppShell.tsx` (`activeNav === 'finance'`, gated by `can(user, 'finance.read')`). **No React Router.**

Files inside `src/components/finance/`:
- `FinanceView.tsx` (1,631 lines) — Tab shell: `overview`, `invoices`, `structures`, `accounts`, `ledger`, `periods`, `approvals`, `reports`.
  - Contains invoice list/search/filter, `SingleInvoiceForm` toggle, bulk generation form, **single-invoice detail panel** with inline payment form (`lines 967–1017`), inline waiver form (`lines 1037–1082`), payment reversal modal (`lines 1545–1584`), cancel invoice modal (`lines 1585–1627`), and `window.print()` invoice/receipt dump (`line 885`).
  - Note: `payAmount`, `waiverAmount`, and `SingleInvoiceForm` submit JS `Number(...)` values.
- `FinanceOverviewPanel.tsx` (177 lines) — Segregated **New Double-Entry General Ledger** vs **Legacy Fee Sub-Ledger** cards; explicit `"Foundation only"` banner.
- `SingleInvoiceForm.tsx` (329 lines) — Student search via `/api/students?search=...&status=active&pageSize=15`, multi-line invoice builder with client decimal preview (`sumDecimalStrings`). **Pattern reusable for Stage 6C multi-invoice payment collector.**
- `FinancialAccountsPanel.tsx` — Cash/bank/MFS account list, create/edit/archive, statement drawer.
- `ChartOfAccountsPanel.tsx` — COA manager, journal list/detail, manual non-control journal form, reversal request modal, trial balance.
- `FiscalPeriodsPanel.tsx` — July–June period generation, soft-close/close, maker/checker reopen request.
- `ApprovalsPanel.tsx` (279 lines) — Queue filters, approve/reject modal with mandatory rejection reason, explicit self-approval warning (`line 187`), cancel own pending request.
- `types.ts` (236 lines) — Shared client DTOs, `labelize()`, `sumDecimalStrings()` (uses JS `Number`, not BigInt — should switch to `BigInt` for safety on large amounts).

**Reusable Components / Patterns**:
- Inline error/notice banners (`rose-50` / `emerald-50`), modal backdrop pattern (`fixed inset-0 z-50 bg-slate-900/40`), `tabular-nums font-mono` currency cells, `formatCurrency(val, currencySymbol)` from `src/lib/format.ts`, `apiRequest` / `ApiClientError` from `src/lib/api.ts`, `can()` from `src/lib/permissions.ts`, print styles (`print:hidden`, `print:border-slate-400`), school header/logo/footer settings from `GET /api/settings` (`shared/schemas/settings.ts`).

**Frontend Gaps (`REQUIRES IMPLEMENTATION`)**:
- Multi-invoice payment & allocation collector UI (selecting one student, choosing financial account, splitting across invoices and fee categories, handling unallocated/wallet excess).
- Dual receipt viewer & print layouts (Payment Receipt vs Allocation Receipt; distinct `institutional_office` vs `student_guardian` copies, print audit log).
- Student credit wallet balance, ledger, and apply-to-invoice UI.
- Refund request, payout execution (maker/checker), and payment/allocation reversal request UI replacing direct one-step reversal.

---

## 8. Exact Files That Will Need Modification (Parts 2–7)

| File | Reason for Modification |
| --- | --- |
| `shared/schemas/finance.ts` | Add Zod schemas/types for multi-invoice payments, category allocations, dual receipts, wallet credit/apply/adjust, refunds, and allocation/payment reversal requests (using `moneyStringOrNumberSchema`). |
| `server/lib/financeAccounting.ts` | Extend `buildSequenceKey` prefixes (receipts/allocations/refunds/wallets); add pure BigInt allocation, wallet balance, and refund-source tracing validators. |
| `server/repositories/accountingRepository.ts` | Add atomic execution handlers in `decideApprovalRequest()` for `'payment_reversal'`, `'allocation_reversal'`, `'wallet_adjustment'`, `'refund'` (and `'waiver'` if moved under maker/checker in Stage 6C); export `resolveFiscalPeriodForDate` and `nextAccountingSequence` if reused by new services. |
| `server/repositories/financeRepository.ts` | Return `categoryId`, `categoryName`, and `ledgerAccountCode` on `getInvoiceDetail()` items; expose reusable student invoice locking/balance helper using `fromMinorUnits()` strings; preserve legacy compatibility for existing `008` single-invoice payments; update `reverseFeePayment` to reject GL-backed Stage 6C payments directly (routing them through maker/checker). |
| `server/routes/finance.routes.ts` | Mount Stage 6C endpoints; route ownership-scoped student/parent read endpoints for receipts (`student_guardian` only) and wallet balance; gate direct `/payments/:id/reverse` away from GL-backed payments (or enforce maker/checker). |
| `server/routes/financeAccounting.routes.ts` | Wire internal staff-only accounting endpoints for allocations, refunds, wallet adjustments, and approval-backed reversals (if split from `finance.routes.ts`). |
| `server/routes/reports.routes.ts` | **CRITICAL (`line 183`)**: Change `INNER JOIN student_fee_invoices i ON i.id = p.invoice_id` to `LEFT JOIN` **in the same step as making `fee_payments.invoice_id` nullable**, otherwise multi-invoice/unallocated payments disappear from CSV export. Update `/overview` / payment export columns carefully. |
| `src/components/finance/types.ts` | Add Stage 6C TypeScript DTOs; upgrade `sumDecimalStrings()` to use `BigInt` instead of JS `Number`. |
| `src/components/finance/FinanceView.tsx` | Add tabs/entry points for Payment Collection/Receipts and Student Credit Wallets; update `Invoices & payments` detail panel to show allocations, dual receipts, linked refunds, and route reversals to maker/checker approval requests. |
| `src/components/finance/FinanceOverviewPanel.tsx` | Reflect Stage 6C GL KPIs (e.g., Unallocated Receipts `2100`, Student Wallet Liability `2200`, Refunds Payable `2300`) while keeping legacy vs GL strictly separated. |
| `src/components/finance/ApprovalsPanel.tsx` | Render structured payload details for `refund`, `payment_reversal`, `allocation_reversal`, `wallet_adjustment` requests. |
| `tests/e2e/finance.spec.ts` | Add unauthenticated (401) and CSRF (403) smoke checks for all new Stage 6C routes (plus authenticated flows once DB is available). |

*(No edits to `001`–`014` migrations, `server/db/pool.ts` readiness check, or `libraryRepository.ts` unless explicitly scoped — note library fine category mapping `4050` recommendation under Risks.)*

---

## 9. Exact New Files Required (Parts 2–7)

1. `server/db/migrations/015_finance_allocations_receipts_wallets.sql` — Forward-only Stage 6C schema & immutability triggers.
2. `server/lib/financeStage6c.ts` — Pure BigInt domain validators (multi-invoice allocation math, category-wise split checks, wallet sign invariants, refund source-tracing breakdown, dual receipt integrity rules).
3. `server/lib/financeStage6c.test.ts` — `node:test` unit tests for all pure Stage 6C invariants.
4. `server/lib/migration015.test.ts` — Static structural & policy assertions on migration `015` (forward-only, no fabricated legacy GL data, immutability triggers, unique constraints).
5. `server/repositories/paymentAllocationRepository.ts` — Multi-invoice payment receipt (`DR Cash/Bank/MFS / CR 2100`), category-wise allocation (`DR 2100 / CR 1100`), allocation reversal, dual receipt issuance & print logging, payment reversal execution.
6. `server/repositories/walletRefundRepository.ts` — Student credit wallet (`credit`/`apply`/`adjust` against `2100`/`2200`/`1100`), traced refund request/approval/payout (`2300` / original payment-allocation-wallet history), account outflow recording.
7. `server/routes/financeStage6c.routes.ts` — Dedicated route module (staff-only + explicit RBAC; student/parent read-only scoped routes mounted separately on `finance.routes.ts`).
8. `src/components/finance/MultiPaymentCollector.tsx` — One-student multi-invoice + category-wise payment collector, financial account picker, live BigInt split preview, excess-to-wallet / unallocated choice.
9. `src/components/finance/ReceiptsPanel.tsx` — Dual receipt viewer & printable templates (`Payment Receipt` vs `Allocation Receipt`, `institutional_office` vs `student_guardian` copies, school header from `/api/settings`, reprint audit counter).
10. `src/components/finance/WalletsAndRefundsPanel.tsx` — Student credit wallet ledger, apply-wallet-to-invoices form, wallet adjustment request, and source-traced refund request/payout UI.

---

## 10. Migration 015 Dependency Plan

Migration `015_finance_allocations_receipts_wallets.sql` depends exclusively on `001`–`014` (`users`, `students`, `fee_categories`, `student_fee_invoices`, `student_fee_invoice_items`, `fee_payments`, `ledger_accounts`, `journal_entries`, `financial_accounts`, `financial_account_transactions`, `finance_approval_requests`).

**Dependency-Safe Creation Order**:
1. **Optional Additive Permissions** (only if needed beyond `008`/`014`, e.g., `finance.wallets.manage`, `finance.receipts.reprint`, `finance.allocations.manage`) + grants to `admin`/`principal`/`accountant` (zero grants to `student`/`parent`/`teacher`/`staff`).
2. **Additive Extensions to `fee_payments`** (backward-compatible; **no legacy row fabrication**):
   - `ALTER COLUMN invoice_id DROP NOT NULL` *(MUST ship with `reports.routes.ts:183` `LEFT JOIN` fix).*
   - Add nullable/defaulted columns: `financial_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT`, `unallocated_amount NUMERIC(14,2) NOT NULL DEFAULT 0`, `credited_to_wallet_amount NUMERIC(14,2) NOT NULL DEFAULT 0`, `refunded_amount NUMERIC(14,2) NOT NULL DEFAULT 0`, `payment_source TEXT NOT NULL DEFAULT 'legacy_single' CHECK (payment_source IN ('legacy_single','direct_multi','wallet_topup','import'))`, `payer_name TEXT`, `payer_relation TEXT`, `idempotency_key TEXT UNIQUE`, `is_gl_posted BOOLEAN NOT NULL DEFAULT FALSE`.
   - Expand `status` CHECK to include `'partially_refunded'`, `'refunded'` (preserving `'completed'`, `'reversed'`).
   - Add `idx_fee_payments_student (student_id, payment_date DESC)` and unique partial index on `(financial_account_id, LOWER(reference_number)) WHERE reference_number IS NOT NULL AND status <> 'reversed'`.
   - **Legacy preservation rule**: Existing `008` rows keep `invoice_id` populated, `financial_account_id = NULL`, `journal_entry_id = NULL`, `payment_source = 'legacy_single'`, `is_gl_posted = FALSE`. **Zero fake allocations, dual receipts, or GL entries are backfilled.**
3. **`payment_allocations`** (payment → invoice, single-student enforced by trigger checking `payment.student_id = invoice.student_id`):
   - Links `payment_id`, `invoice_id`, `student_id`, `allocated_amount NUMERIC(14,2) > 0`, `allocation_date DATE`, `status CHECK ('active','reversed')`, `source_type CHECK ('payment','wallet')`, `journal_entry_id`, `approval_request_id`, `reversal_journal_entry_id`, `reversed_by`, `reversed_at`, `reversal_reason`, `created_by`, `created_at`.
   - Append-only mutation guard (allow only `active -> reversed` transition with reversal metadata; block `DELETE` and amount changes).
4. **`payment_allocation_items`** (allocation → `student_fee_invoice_items` + `fee_category_id`):
   - Links `allocation_id`, `invoice_item_id`, `fee_category_id (nullable)`, `amount NUMERIC(14,2) > 0`, `created_at`.
   - Append-only trigger (block `UPDATE`/`DELETE`).
5. **`student_credit_wallets`** (1 row per student, `student_id UNIQUE`) + **`credit_wallet_transactions`** (append-only signed sub-ledger):
   - Authoritative balance = `SUM(credit_wallet_transactions.amount)` (inflow `> 0`, outflow `< 0`); **no** stale mutable balance trusted without transaction sum.
   - `source_type`: `'overpayment_credit'`, `'manual_credit'`, `'wallet_apply'`, `'wallet_apply_reversal'`, `'refund'`, `'adjustment_in'`, `'adjustment_out'`.
   - Unique idempotency key / source uniqueness + `journal_entry_id NOT NULL` FK + append-only trigger (`prevent_append_only_gl_mutation()`).
6. **`receipts`** (dual distinct records) + **`receipt_print_logs`** (append-only reprint trail):
   - `receipt_kind CHECK ('payment_receipt','allocation_receipt')`.
   - `copy_type CHECK ('institutional_office','student_guardian')`.
   - `receipt_number UNIQUE`, `payment_id`, optional `allocation_id`, `student_id`, `amount NUMERIC(14,2) > 0`, `snapshot_json JSONB`, `issued_by`, `issued_at`, `status CHECK ('active','voided')`.
   - Unique partial index enforcing at most 1 active `(payment_id, receipt_kind, copy_type)` (or `(allocation_id, receipt_kind, copy_type)` for allocation receipts).
   - Append-only guard (only `active -> voided` allowed).
7. **`finance_refunds`** + **`finance_refund_sources`** (explicit refund lineage):
   - `finance_refunds`: `refund_number UNIQUE`, `student_id`, `payment_id (nullable if pure wallet refund with traced sources)`, `financial_account_id`, `refund_amount NUMERIC(14,2) > 0`, `refund_method`, `refund_date DATE`, `status CHECK ('pending_approval','approved_pending_payout','paid','rejected','cancelled')`, `approval_request_id UNIQUE`, `payable_journal_entry_id`, `payout_journal_entry_id`, `reason`, `requested_by`, `approved_by`, `paid_by`, `paid_at`.
   - `finance_refund_sources`: enforces tracing each refund line back to `source_type CHECK ('unallocated_payment','payment_allocation','wallet_credit')`, `source_id UUID`, `original_payment_id`, `invoice_id (nullable)`, `invoice_item_id (nullable)`, `fee_category_id (nullable)`, `amount NUMERIC(14,2) > 0`, **so refund accounting deterministically credits/debits the exact original accounts (`2100`, `1100`, or `2200` → `2300` → Cash/Bank/MFS) instead of a blind generic debit.**
8. **Optional read-only views**: `v_student_wallet_balances`, `v_invoice_item_balances`.
9. **Check Migration `015` Exclusions**: No `expense_categories`, `expense_vouchers`, `account_transfers`, `reconciliation_sessions`, `payment_import_batches` (deferred to `016`), and no legacy GL backfill (`017`).

---

## 11. Potential Data-Integrity Risks

1. **Silent CSV Export Data Loss (`CRITICAL`)**: `server/routes/reports.routes.ts:183` uses `INNER JOIN student_fee_invoices i ON i.id = p.invoice_id`. Dropping `NOT NULL` on `fee_payments.invoice_id` without switching to `LEFT JOIN` silently drops multi-invoice and advance payments from exports.
2. **Cross-Student / Sibling Mixing**: Without a DB trigger AND service check asserting `payment.student_id = invoice.student_id` and `allocation.student_id = invoice_item.invoice.student_id`, a crafted request could pay a sibling's invoice from another student's payment.
3. **Concurrent Over-Allocation / Double-Spend**: Parallel requests against the same `fee_payments`, `student_fee_invoices`, or `student_credit_wallets` rows require deterministic `FOR UPDATE` lock ordering (`ORDER BY id ASC` for multi-invoice sets) plus `pg_advisory_xact_lock` on wallet spend.
4. **Numeric Precision Drift**: `008` uses `NUMERIC(12,2)` while `014` uses `NUMERIC(14,2)`; `financeRepository.ts` converts BigInt results to JS `Number` in multiple writes, and `src/components/finance/types.ts:222` (`sumDecimalStrings`) uses JS `Number`. Stage 6C must use BigInt minor units end-to-end and pass canonical `fromMinorUnits()` strings to PostgreSQL `::numeric`.
5. **Library Fines Sync**: `recordFeePayment` (`financeRepository.ts:946–953`) and `reverseFeePayment` (`1046–1053`) update `library_fines.status` based on invoice balance. Stage 6C allocations, wallet applications, and allocation reversals MUST preserve that exact `settled` ↔ `invoiced` sync!
6. **Direct Reversal Bypass**: Legacy `POST /api/finance/payments/:id/reverse` skips `finance_approval_requests` completely. Once Stage 6C GL-backed payments exist, that endpoint MUST reject GL-backed payments (`409 APPROVAL_REQUIRED`) so reversal can only execute via maker/checker.
7. **Unvalidated `finance_ledger_single_sided_nonzero` (`013`)**: Do not attempt `VALIDATE CONSTRAINT` in `015`; defer to `017` after staging audit of legacy `0.00` rows.

---

## 12. Potential Accounting Risks

1. **Un-Journaled Invoices vs. Allocation Credits (`CRITICAL`)**:
   - **Fact (`CONFIRMED`)**: Neither historical nor newly created invoices currently post `DR 1100 / CR 4xxx`.
   - **Risk**: If Stage 6C posts `DR 2100 / CR 1100` when allocating a payment to an invoice that never posted `DR 1100`, account `1100 (Student Accounts Receivable)` goes **credit (negative)** and revenue (`4000`–`4050`) is **zero** in the GL.
   - **Required Design Decision Before Part 2/3**: Explicitly define cutover rule for **newly created** invoices (start accrual posting `DR 1100 / CR 4xxx` on invoice creation and `DR 5900 / CR 1100` on waiver / reversal on cancel) **separately** from **historical un-journaled** invoices (never fabricate fake history; prevent `DR 2100 / CR 1100` allocation postings against pre-cutover un-journaled invoices without explicit bridge/cutover policy in Stage 6G).
2. **Double Revenue Recognition**:
   - Revenue is recognized **only** when a post-cutover invoice is issued (`DR 1100 / CR 4xxx`).
   - Payment receipt (`DR 10xx / CR 2100`), invoice allocation (`DR 2100 / CR 1100`), wallet credit (`DR 2100 / CR 2200`), and wallet application (`DR 2200 / CR 1100`) MUST **never** credit `4xxx` revenue accounts.
3. **Blind Refund Accounting**:
   - Refunding unallocated cash reverses `2100` (`DR 2100 / CR 2300` on approval, then `DR 2300 / CR 10xx` on payout).
   - Refunding wallet balance debits `2200` (`DR 2200 / CR 2300`, then `DR 2300 / CR 10xx`).
   - Refunding an already-allocated payment MUST first reverse the allocation (`DR 1100 / CR 2100`, restoring invoice balance) and then debit `2100` (`DR 2100 / CR 2300`, then `DR 2300 / CR 10xx`) — traced via `finance_refund_sources`.
4. **Closed Fiscal Period Postings**:
   - Reversing a payment or allocation from an earlier closed month MUST post the reversing journal in the **current open** fiscal period (never alter closed period totals or unlock closed periods silently).
5. **Library Fine Revenue Mapping Gap**:
   - `libraryRepository.ts:758` sends `categoryId: null` when forwarding fines to Finance. Before Stage 6C auto-posts invoice revenue journals, Library Fines should map to the seeded `4050 Library Fines Revenue` fee category (or explicit fallback documented).
6. **Financial Account Balance Invariant**:
   - Every cash/bank/MFS inflow (`payment`) and outflow (`payment_reversal`, `refund`) MUST write BOTH a balanced `journal_entries` record AND exactly one signed `financial_account_transactions` row referencing that `journal_entry_id`. Never add `opening_balance`.
7. **Historical Payment Integrity**:
   - Never fabricate `financial_account_id`, `journal_entries`, or FIFO category splits for pre-Stage-6C `008` rows. Legacy rows stay labeled `legacy_single` / `is_gl_posted = FALSE`.

---

## 13. Recommended Implementation Sequence for Parts 2–7

| Part | Deliverable | Key Gate Before Next Part |
| --- | --- | --- |
| **Part 1** *(Complete)* | Architecture inspection & report (`docs/audit/STAGE_6C_PART1_ARCHITECTURE_INSPECTION.md`). | Resolve cutover rule for **new invoice accrual (`DR 1100 / CR 4xxx`) vs. legacy un-journaled invoices**. |
| **Part 2** | **Migration `015` + Pure Domain Logic**: Create `015_finance_allocations_receipts_wallets.sql`, `shared/schemas/finance.ts` extensions, `server/lib/financeStage6c.ts`, `financeAccounting.ts` sequence prefixes, `reports.routes.ts:183` `LEFT JOIN` fix, and unit tests (`financeStage6c.test.ts`, `migration015.test.ts`). | `node:test`, `typecheck`, `build` pass; migration `015` reviewed for forward-only safety & zero legacy fabrication. |
| **Part 3** | **Multi-Invoice Payments & Category Allocations Backend**: Implement `paymentAllocationRepository.ts` (receive payment `DR 10xx / CR 2100`, allocate `DR 2100 / CR 1100` across same-student invoices & line items, deterministic `FOR UPDATE` locking, `library_fines` settle sync, `idempotency_key`, BigInt exact strings) + API routes + `financeRepository.ts` line-item category details. | Unit & API smoke tests pass; legacy single-invoice flow preserved without regressions. |
| **Part 4** | **Dual Receipts Backend & Printable Templates**: Distinct `payment_receipt` & `allocation_receipt` records (`institutional_office` & `student_guardian` copies), immutable snapshots, `receipt_print_logs` audit counter, student/parent ownership-scoped read route (`student_guardian` only). | IDOR & uniqueness constraints verified statically (and in DB once PG available). |
| **Part 5** | **Student Credit Wallet Backend**: `credit_wallet_transactions` (`DR 2100 / CR 2200` on overpayment credit; `DR 2200 / CR 1100` on wallet apply; maker/checker `wallet_adjustment` execution handler in `decideApprovalRequest`), student/parent read-only wallet route. | BigInt wallet-to-GL `2200` invariant unit-tested; no self-approval possible. |
| **Part 6** | **Source-Traced Refunds & Maker/Checker Reversals Backend**: `finance_refunds` + `finance_refund_sources`, `payment_reversal` & `allocation_reversal` & `refund` execution handlers inside `decideApprovalRequest`, `2300 Refunds Payable` two-step approve→payout, block legacy one-step `/payments/:id/reverse` for GL-backed payments, `library_fines` reopen sync, closed-period safe reversal dates. | Exact refund-lineage journal rules verified by unit tests; maker/checker strictly enforced (no admin bypass). |
| **Part 7** | **Modular Frontend UI, Integration & Final Verification**: Build `MultiPaymentCollector.tsx`, `ReceiptsPanel.tsx`, `WalletsAndRefundsPanel.tsx`; wire into `FinanceView.tsx`, `FinanceOverviewPanel.tsx`, `ApprovalsPanel.tsx`; upgrade `sumDecimalStrings` to BigInt; extend `tests/e2e/finance.spec.ts`; run `node:test`, `typecheck`, `build`, Playwright smoke tests, and security audit. Explicitly report live PG & authenticated UI as `NOT VERIFIED` if PostgreSQL remains unavailable. | Clean build, lint, unit tests, and non-auth Playwright suite green; honest readiness summary delivered. |
