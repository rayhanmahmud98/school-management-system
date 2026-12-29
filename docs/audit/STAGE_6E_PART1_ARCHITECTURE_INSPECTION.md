# SCHOOL MONITOR — Stage 6E Part 1: Reconciliation & Financial Reporting Architecture Inspection

- **Document Type:** Read-Only Architecture Inspection & Implementation Blueprint (no code, migration, config, dependency, or database modifications performed)
- **Date:** 2026-12-29
- **Latest Existing Migration:** `server/db/migrations/016_account_transfers_expenses.sql` (`16` migrations total: `001`–`016`)
- **Live PostgreSQL Status:** `UNAVAILABLE` (`DATABASE_URL` and `PGHOST` unset; `hasDbEnv: false`)
- **Scope Boundary:** Stage 6E preparation only. Stage 6D is not reopened or re-audited; Stage 6F and Stage 6G are not started.

> **Evidence Labels:**
> - **[CONFIRMED]** — Directly verified in repository source code or SQL migrations.
> - **[MISSING]** — Absent from the current codebase/migrations after direct inspection.
> - **[RECOMMENDED]** — Design recommendation for Stage 6E Part 2+ (not yet implemented).
> - **[ASSUMPTION / DECISION]** — Open policy choice requiring confirmation before coding.

---

## 1. Existing Reconciliation Schema and Migration Findings

### 1.1 Migration Sequence & Runner Conventions **[CONFIRMED]**

- **Latest migration:** `server/db/migrations/016_account_transfers_expenses.sql`.
- **Total migrations present (`server/db/migrations/`):** `001`–`016` (`16` files).
- **Migration runner (`server/db/migrate.ts`):**
  - Reads files matching `/^\d+_.+\.sql$/`, sorts lexicographically with `localeCompare`, and rejects duplicate numeric version prefixes (`migrate.ts:39-51`).
  - Computes SHA-256 checksums and throws on drift for any already-applied migration (`migrate.ts:57, 96-99`) — **migrations `001`–`016` are immutable**.
  - Serializes concurrent runs via `pg_advisory_lock(hashtext('school_monitor_schema_migrations'))` (`migrate.ts:79`).
  - Wraps each migration file in `BEGIN` / `COMMIT` / `ROLLBACK` (`migrate.ts:104-115`), so SQL migration files must **not** include outer `BEGIN;` / `COMMIT;`.
- **Important baseline note:** Although the Stage 6A blueprint proposed placing `reconciliation_sessions` and `reconciliation_items` inside migration `016`, the **actual** `016_account_transfers_expenses.sql` implements only Stage 6D (`expense_categories`, `account_transfers`, `expense_vouchers`, `expense_attachments`, `journal_entry_lines.expense_category_id`, `transfer_reversal`/`expense_reversal` approval types, and 14 Stage 6D permissions). **No reconciliation tables exist in `001`–`016`.**

### 1.2 Existing Reconciliation Hooks Already Present **[CONFIRMED]**

| Object | Location | Existing Support |
| --- | --- | --- |
| `ledger_accounts` code `5800` (`Reconciliation Variance`) | `014_finance_accounting_foundation.sql:134` | Seeded as `expense`, `debit`, `is_system = TRUE`, `is_control_account = FALSE`. |
| `finance_approval_requests.request_type` | `014:262`, preserved in `016:110`, `shared/schemas/finance.ts:172` | Already allows `'reconciliation_adjustment'`. |
| `journal_entries.source_type` | `014:439`, `shared/schemas/finance.ts:159` | Already allows `'reconciliation_adj'`. |
| `financial_account_transactions.source_type` | `014:680` | Already allows `'reconciliation_adj'`. |
| `v_financial_account_balances` view | `014:707-718` | Computes `COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)` per account. |
| Opening-balance reversal hint | `server/repositories/accountingRepository.ts:923` | Explicitly blocks generic reversal of `opening_balance` journals and directs users to approved Stage 6E reconciliation adjustments. |
| `finance_approval_requests` anti-self-approval | `014:289`, `guard_finance_approval_request_mutation` (`014:304-363`) | Enforces `decided_by <> requested_by`, immutable payload hash, one-way lifecycle, and no deletes. |
| `journal_entries` & `journal_entry_lines` guards | `014:466-658` | Append-only triggers, `txid_current()` line-insert lock, deferred balance constraint trigger (`>= 2` lines, exact debit = credit, positive total), closed/soft-closed fiscal period checks, and control-account guard. |

### 1.3 Confirmed Missing Database Structures **[MISSING]**

- `reconciliation_sessions` — **does not exist**.
- `reconciliation_items` — **does not exist**.
- Statement evidence / imported bank statement lines (`reconciliation_statement_lines` and/or `reconciliation_attachments`) — **do not exist**.
- Matching lineage/audit table or columns linking a statement line to one or more `financial_account_transactions` (and preserving unmatch/rematch history) — **do not exist**.
- Reconciliation-specific approval request types if maker/checker completion/reopening are separated from adjustments (`reconciliation_completion`, `reconciliation_reopen`) — **do not exist** in `finance_approval_requests_request_type_check`.
- Reconciliation permissions (`finance.reconciliation.*`) — **none seeded** in `002`, `008`, `014`, `015`, or `016`.
- Sequence prefix `'REC'` in `nextAccountingSequence` (`server/repositories/accountingRepository.ts:39-43`) — only `'JV' | 'APR' | 'TRF' | 'EXP'` exist.
- `decideApprovalRequest` (`accountingRepository.ts:1674-1936`) has **no execution handler** for `'reconciliation_adjustment'`, and `defaultRequiredPermissionForApproval` (`accountingRepository.ts:57-72`) falls through to `'finance.approvals.decide'`.
- `requestJournalReversal` (`accountingRepository.ts:926-932`) and `decideApprovalRequest` (`1755-1761`) block generic reversal of `'transfer'` and `'expense'`, but **do not yet block** generic reversal of `'reconciliation_adj'`.

---

## 2. Missing Schema Requirements (Proposed Migration `017`)

**[RECOMMENDED]** Add a single forward-only migration `server/db/migrations/017_reconciliation_foundation.sql` containing:

1. **`reconciliation_sessions`**
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `session_number TEXT NOT NULL UNIQUE` (`REC-YYYY-NNNNNN`)
   - `financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`
   - `period_start_date DATE NOT NULL`, `statement_date DATE NOT NULL` (`CHECK (statement_date >= period_start_date)`)
   - `statement_opening_balance NUMERIC(14,2) NOT NULL`, `statement_closing_balance NUMERIC(14,2) NOT NULL`
   - `book_opening_balance NUMERIC(14,2) NOT NULL`, `book_closing_balance NUMERIC(14,2) NOT NULL` (snapshotted from `SUM(financial_account_transactions.amount)` as of period boundaries; recomputed and re-verified at submission/completion)
   - `adjusted_statement_balance NUMERIC(14,2)` and `adjusted_book_balance NUMERIC(14,2)` (or computed dynamically/snapshotted at lock)
   - `variance_amount NUMERIC(14,2) NOT NULL` (or generated column `statement_closing_balance - book_closing_balance`)
   - `statement_reference TEXT`, `statement_source TEXT NOT NULL CHECK (statement_source IN ('manual', 'csv_import'))`
   - `statement_file_sha256 TEXT CHECK (statement_file_sha256 IS NULL OR char_length(statement_file_sha256) = 64)`
   - `status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'completed', 'reopened', 'cancelled'))`
   - `exception_reason TEXT` (nullable; required only if authorized exception completion is enabled)
   - `approval_request_id UUID REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`
   - `reopen_approval_request_id UUID REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`
   - `created_by`, `submitted_by`, `approved_by`, `completed_by`, `reopened_by` (`REFERENCES users(id) ON DELETE RESTRICT`), timestamps (`submitted_at`, `approved_at`, `completed_at`, `reopened_at`, `created_at`, `updated_at`), `notes TEXT`
   - **Constraints:** `approved_by IS NULL OR approved_by <> submitted_by`; `completed_at` / `completed_by` required when `status = 'completed'`; `reopen_reason` required when `status = 'reopened'`.
   - **Partial unique index:** Prevent duplicate active sessions for the same `(financial_account_id, period_start_date, statement_date)` where `status IN ('draft', 'in_review', 'approved', 'reopened')` (and prevent overlapping open periods per account via advisory lock + trigger, matching `fiscal_periods` in `014:209-219`).
   - **Immutability trigger:** Block hard `DELETE`; freeze core identity/account/period/statement fields once leaving `draft`; freeze everything on `completed` except controlled transition to `reopened` with distinct checker + reason.

2. **`reconciliation_items`** (representing statement lines, book-only items, matched links, and adjustment items)
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `session_id UUID NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE RESTRICT`
   - `item_origin TEXT NOT NULL CHECK (item_origin IN ('statement', 'book', 'adjustment'))`
   - `statement_line_number INTEGER` (preserved original row order for CSV/manual statements)
   - `account_transaction_id UUID REFERENCES financial_account_transactions(id) ON DELETE RESTRICT`
   - `item_date DATE NOT NULL`
   - `signed_amount NUMERIC(14,2) NOT NULL CHECK (signed_amount <> 0)` (inflow positive, outflow negative, matching `financial_account_transactions.amount`)
   - `external_reference TEXT`, `description TEXT NOT NULL`
   - `item_type TEXT NOT NULL CHECK (item_type IN ('matched', 'unmatched_statement', 'unmatched_book', 'bank_charge', 'interest_income', 'correction', 'other_difference'))`
   - `match_method TEXT CHECK (match_method IS NULL OR match_method IN ('auto_exact', 'manual'))`
   - `resolution_status TEXT NOT NULL DEFAULT 'open' CHECK (resolution_status IN ('open', 'pending_approval', 'adjusted', 'timing_difference', 'resolved', 'exception_accepted'))`
   - `counterpart_ledger_account_id UUID REFERENCES ledger_accounts(id) ON DELETE RESTRICT` (target expense/revenue/asset/liability account for adjustment items)
   - `adjustment_approval_request_id UUID REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`
   - `adjusting_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT`
   - `raw_statement_json JSONB` (immutable original imported/entered bank/MFS line evidence)
   - `matched_by UUID REFERENCES users(id) ON DELETE RESTRICT`, `matched_at TIMESTAMPTZ`, `notes TEXT`, `created_by`, `created_at`, `updated_at`
   - **Unique partial indexes:**
     - `UNIQUE (session_id, account_transaction_id) WHERE account_transaction_id IS NOT NULL AND resolution_status <> 'open'` — **prevents matching the same book transaction twice in one session** (also check cross-session uniqueness against `completed` sessions in service/trigger!).
     - `UNIQUE (adjusting_journal_entry_id) WHERE adjusting_journal_entry_id IS NOT NULL`.
   - **Trigger:** Block hard `DELETE`; freeze `raw_statement_json`, `statement_line_number`, `item_origin`, and `signed_amount` for `'statement'` items; block mutation when parent session is `in_review`, `approved`, or `completed`.

3. **`reconciliation_match_events`** (append-only matching history)
   - Preserves every match, unmatch, reclassify, and timing-difference decision (`session_id`, `item_id`, `account_transaction_id`, `action`, `reason`, `actor_user_id`, `created_at`), protected by `prevent_append_only_gl_mutation()` from `014:503`.

4. **Optional `reconciliation_attachments`** (if PDF/CSV bank statements are stored in PostgreSQL `BYTEA`, mirroring `expense_attachments` in `016` and `server/lib/uploadValidation.ts` — max 8 MB, `BYTEA` length CHECK, SHA-256 checksum, no hard delete).

5. **Safe constraint extension on `finance_approval_requests`**
   - Drop-and-recreate `finance_approval_requests_request_type_check` (same pattern as `016:95-115`) preserving all 12 existing types and adding `'reconciliation_completion'` and `'reconciliation_reopen'` (if maker/checker completion/reopening use the unified queue — recommended!).

6. **Seeded RBAC permissions** (Section 9) and optional ledger accounts decision:
   - **[ASSUMPTION / DECISION]** Migration `014` seeded only `5800` (`Reconciliation Variance`, expense). Bank charges and interest income adjustments can either reuse user-selected active non-control `expense`/`revenue` accounts or add system accounts (e.g. `5810 Bank & MFS Charges`, `4100 Interest & Miscellaneous Income`). Confirm before writing `017`.

---

## 3. Existing Financial Account Transaction Conventions **[CONFIRMED]**

From `014_finance_accounting_foundation.sql:662-718` and `server/repositories/accountingRepository.ts:1030-1411`:

- **Table:** `financial_account_transactions` (append-only; `trg_fin_acct_tx_immutable` blocks `UPDATE`/`DELETE`).
- **Signed amount convention:** `fin_acct_tx_signed_amount` CHECK enforces `direction = 'inflow' AND amount > 0` or `direction = 'outflow' AND amount < 0` (`014:688-691`).
- **Authoritative balance rule:** `COALESCE(SUM(amount), 0)` (`v_financial_account_balances`, `014:707-718`; `listFinancialAccounts`, `accountingRepository.ts:1053`; `getFinancialAccountStatement`, `1366-1369`). `financial_accounts.opening_balance` is **historical metadata only** and is never added to `SUM(amount)`.
- **Uniqueness constraint:** `UNIQUE (financial_account_id, source_type, source_id)` (`014:694-695`).
  - **Critical Stage 6E implication:** When posting multiple `reconciliation_adj` transactions for the same account within one reconciliation session, **`source_id` MUST be `reconciliation_items.id` (or `adjusting_journal_entry.id`), NOT `reconciliation_sessions.id`**, or PostgreSQL will reject the second adjustment with `23505`.
- **Running balance ordering:** `ORDER BY t.transaction_date ASC, t.created_at ASC, t.id ASC` (`accountingRepository.ts:1368`).
- **Opening-balance safeguard:** Generic journal reversal already blocks `source_type = 'opening_balance'` (`accountingRepository.ts:923, 1748-1754`).
- **Row locking & monetary math:** Services lock `financial_accounts` rows `FOR UPDATE` (sorted by `id ASC` when locking multiple accounts) and compute balances using `BigInt` minor units (`server/lib/money.ts`: `toMinorUnits`, `fromMinorUnits`).
- **Credit wallet note:** `credit_wallet_transactions.amount` in `015:714-728` also uses signed amounts (`direction = 'credit' AND amount > 0` or `direction = 'debit' AND amount < 0`) via `wallet_tx_signed_amount`.

---

## 4. Reconciliation Workflow Design Recommendations **[RECOMMENDED]**

Preserve single-account, period-bounded reconciliation with explicit state transitions:

1. **Draft Creation (`draft`)**
   - User selects an active (or inactive, with historical transactions) `financial_account_id`, `period_start_date`, `statement_date`, `statement_opening_balance`, and `statement_closing_balance`.
   - System acquires an account-scoped lock, snapshots `book_opening_balance` (sum of `financial_account_transactions.amount` `< period_start_date`) and `book_closing_balance` (`<= statement_date`), and loads book transactions within the period (plus prior unresolved timing differences).
   - Warns if `statement_opening_balance` differs from the prior completed session's `statement_closing_balance`.

2. **Statement Entry / Import**
   - Supports manual entry of statement lines or **strict RFC-4180 CSV import** (zero new npm dependencies — same strategy as Stage 6A Section 13), storing immutable `raw_statement_json` + SHA-256 hash.
   - Optional PDF/image bank statement evidence upload (reusing `server/lib/uploadValidation.ts` + route-scoped `12mb` JSON parser only on the attachment endpoint).

3. **Matching & Discrepancy Classification**
   - **Auto-match suggestion:** Exact `(date within tolerance, signed_amount, normalized external_reference)` preview — never silently commits without user confirmation or records `match_method = 'auto_exact'`.
   - **Manual match / unmatch:** Writes an append-only row to `reconciliation_match_events` with actor, timestamp, and reason.
   - **Unmatched book transactions:** Tagged `unmatched_book` (typically `timing_difference` such as outstanding cheques / deposits in transit, carried forward into next session).
   - **Unmatched statement entries:** Tagged `unmatched_statement`, `bank_charge`, `interest_income`, `correction`, or `other_difference`.

4. **Adjustment Posting (Strictly via Maker/Checker)**
   - For `bank_charge`, `interest_income`, `correction`, or `other_difference` requiring book impact, maker creates a `reconciliation_adjustment` approval request targeting `reconciliation_items.id`.
   - Upon distinct checker approval inside a single transaction:
     - Locks session (must be `draft` or `reopened`), item, and `financial_account` `FOR UPDATE`.
     - Posts a balanced `journal_entries` row (`source_type = 'reconciliation_adj'`, `source_id = item.id`, `idempotency_key = 'reconciliation_adj:' || item.id`):
       - **Bank charge / shortage / outflow:** `DR expense/variance account` (e.g., `5800` or user-selected active non-control `5xxx`) / `CR financial_account.ledger_account_id`.
       - **Interest / overage / inflow:** `DR financial_account.ledger_account_id` / `CR revenue/misc income` (or approved variance account).
     - Inserts matching signed row into `financial_account_transactions` (`source_type = 'reconciliation_adj'`, `source_id = item.id`).
     - Updates item to `resolution_status = 'adjusted'` with `adjusting_journal_entry_id`.
     - Enforces `allow_negative_balance` on outflow adjustments.
   - Respects fiscal period rules: `closed` periods reject posting; `soft_closed` requires `finance.periods.override` (`school_monitor.allow_soft_closed_posting = 'true'`).

5. **Submission & Maker/Checker Review (`draft` / `reopened` → `in_review`)**
   - Recomputes `book_closing_balance` and variance live under lock.
   - Blocks submission if any item is still `open` or `pending_approval`.
   - Blocks submission if adjusted book balance ≠ adjusted statement balance **unless** an explicit documented exception reason is attached (and requires distinct exception approval per policy).
   - Creates `reconciliation_completion` approval request targeting `reconciliation_sessions.id`.

6. **Approval & Completion/Lock (`in_review` → `approved` → `completed`)**
   - Distinct checker (`decided_by <> submitted_by`, no `admin` self-approval bypass) approves completion.
   - Completion (`finance.reconciliation.complete`) atomically re-verifies zero unresolved items and balanced figures under lock, snapshots final balances, marks session `completed` (immutable), and locks linked items and `reconciliation_match_events`.

7. **Controlled Reopening (`completed` → `reopened`)**
   - Maker submits `reconciliation_reopen` request with mandatory reason (`>= 3` chars).
   - Distinct checker approves; session transitions to `reopened` **without altering prior adjustments, journals, or match history**. Any correction creates new adjusting journals and re-runs submission/approval/completion.

8. **Generic Journal Reversal Guard**
   - Extend `requestJournalReversal` (`accountingRepository.ts:926-932`) and `decideApprovalRequest` (`1755-1761`) to also block `source_type = 'reconciliation_adj'` with `409 GENERIC_REVERSAL_FORBIDDEN`, so `financial_account_transactions` and `reconciliation_items` cannot desynchronize.

---

## 5. Maker/Checker Integration Requirements

- **Reuse `finance_approval_requests` (`014:251-363`)** — do **not** create a second approval table.
- **Add dispatch handlers in `decideApprovalRequest` (`accountingRepository.ts:1674-1936`)** for:
  - `reconciliation_adjustment` (approve → atomic GL + account tx + item update; reject → revert item to `'open'` with audit log).
  - `reconciliation_completion` (approve → transition session `in_review` → `approved`, or atomically `completed` if single-step completion is chosen — **[ASSUMPTION / DECISION]**; reject → revert session to `draft` with notes).
  - `reconciliation_reopen` (approve → transition `completed` → `reopened`).
- **Update `defaultRequiredPermissionForApproval` (`accountingRepository.ts:57-72`):**
  - `'reconciliation_adjustment'` → `'finance.reconciliation.adjust'` (or `'finance.reconciliation.approve'`)
  - `'reconciliation_completion'` → `'finance.reconciliation.approve'`
  - `'reconciliation_reopen'` → `'finance.reconciliation.reopen'`
- **Self-approval & payload integrity:** Automatically enforced by existing `evaluateApprovalDecision()` (`server/lib/financeAccounting.ts`), `computeCanonicalPayloadHash()`, and DB constraint `approval_no_self_decision`.
- **Dual-path alignment:** Mirror Stage 6D's lesson — UI action helpers in Stage 6E must enforce **exact** permission matching (no fallback permissions) so buttons never appear for actions `evaluateApprovalDecision()` will reject.
- **Concurrency safety:** Every approval execution locks `finance_approval_requests` (`FOR UPDATE`), `reconciliation_sessions` (`FOR UPDATE`), `reconciliation_items` (`FOR UPDATE`), and `financial_accounts` (`FOR UPDATE`), and uses `idempotency_key = 'reconciliation_adj:' || item.id` to guarantee zero double-posting.

---

## 6. Financial Reporting Source-of-Truth Analysis

| Report | Currently Implemented? | Authoritative Source of Truth | Current Source / Exact Gap |
| --- | --- | --- | --- |
| **Trial Balance** | **Partial** (`GET /api/finance/ledger/trial-balance`, `accountingRepository.ts:962-1024`) | `journal_entry_lines` + `journal_entries` + `ledger_accounts` | Supports `asOf` and `periodId` with `BigInt` minor units. **Missing:** `from` date range (opening/period/closing), account-type subtotals, CSV export. |
| **General Ledger (Account Ledger)** | **Partial** (`GET /api/finance/ledger/journals` & `/:id`) | `journal_entry_lines` + `journal_entries` | Lists journal headers with filters. **Missing:** per-account chronological ledger with opening balance, running balance, and closing balance. |
| **Journal Register** | **Yes (basic)** (`GET /api/finance/ledger/journals`, `ChartOfAccountsPanel.tsx`) | `journal_entries` + `journal_entry_lines` | Paginated register exists. **Missing:** CSV export and printable register view. |
| **Income & Expenditure Statement** | **[MISSING]** | `journal_entry_lines` where `account_type IN ('revenue', 'expense')` | Not implemented. Must support `from`/`to` or `periodId`, strictly excluding `legacy_unposted` operational rows and labeling cutover scope. |
| **Balance Sheet** | **[MISSING]** | `journal_entry_lines` cumulative `<= asOf` where `account_type IN ('asset', 'liability', 'equity')` + current-period net surplus/deficit | Not implemented. Must balance `Assets = Liabilities + Equity + Net Surplus/Deficit`. |
| **Cash & Bank Account Statements** | **Yes (backend)** (`GET /api/finance/accounts/:id/transactions`, `accountingRepository.ts:1330-1411`) | `financial_account_transactions` (`SUM(t.amount) OVER (...)`) | Backend supports `from`/`to`. **Missing:** UI date filters, opening/closing summary header, CSV export in `FinancialAccountsPanel.tsx`. |
| **Financial Account Balances** | **Yes** (`GET /api/finance/accounts`, `v_financial_account_balances`) | `SUM(financial_account_transactions.amount)` | Consistent. Should add reconciliation status column (last reconciled date/variance) in Stage 6E. |
| **Fee Revenue by Category** | **[MISSING]** | `journal_entry_lines` (`fee_category_id`, `account_type = 'revenue'`) | `fee_category_id` column already exists on `journal_entry_lines` (`014:532`). Need GL query (`credit - debit` on `4xxx` grouped by category) + clear separation from legacy `student_fee_invoice_items`. |
| **Expense Totals by Category** | **[MISSING]** | `journal_entry_lines` (`expense_category_id`, `account_type = 'expense'`) | `expense_category_id` added in `016` and populated by Stage 6D payout/reversal. Ready for GL reporting (`debit - credit` grouped by `expense_categories`). |
| **Student Receivables** | **Operational only (mixed)** | Operational: `student_fee_invoices.balance_amount`; GL: account `1100` | Currently mixes `legacy_unposted` and `gl_posted` invoices! Needs segregated report + aging buckets (`0–30`, `31–60`, `61–90`, `90+`) + GL `1100` variance check. |
| **Unallocated Receipts** | **Overview metric only** (`accountingRepository.ts:2096-2107`) | GL `2100` cross-checked vs `SUM(fee_payments.unallocated_amount)` | Currently reads operational column only — not GL `2100` directly. |
| **Student Credit Wallet Liabilities** | **Overview metric only** (`accountingRepository.ts:2108-2113`) | GL `2200` cross-checked vs `SUM(credit_wallet_transactions.amount)` | Currently reads sub-ledger sum while labeling it `"Wallet Liability (2200)"` in `FinanceOverviewPanel.tsx:283`! |
| **Refund Liabilities** | **Overview metric only** (`accountingRepository.ts:2114-2126`) | GL `2300` cross-checked vs `finance_refunds` (`refund_status = 'approved'`) | Currently aggregates `'pending_approval'` AND `'approved'` operational rows — not GL `2300`. |
| **Financial Reconciliation Summaries** | **[MISSING]** | `reconciliation_sessions` + `reconciliation_items` + automated GL integrity query | Requires `017` tables and read-only multi-way integrity diagnostic (`GL debits = credits`, `account sub-ledger = linked 10xx GL`, `wallet tx = 2200`, `unallocated = 2100`, `AR gl_posted = 1100`). |

---

## 7. Legacy vs GL Reporting Risks **[CONFIRMED]**

1. **Mixed `legacy_unposted` and `gl_posted` aggregation:**
   - `getAccountingOverview()` (`accountingRepository.ts:2025-2040`) labels its `student_fee_invoices` query as `legacySubLedger` (`"Pre-cutover student billing totals"` in `FinanceOverviewPanel.tsx:330-335`), **but omits `WHERE accounting_status = 'legacy_unposted'`**.
   - Meanwhile, `createInvoiceTx()` (`financeRepository.ts:403-456`) marks newly issued invoices `accounting_status = 'gl_posted'`, posts a GL recognition journal entry, **AND** still inserts a row into `finance_ledger_entries` (`418-430`).
   - Same mixed aggregation appears in `getFinanceSummaryReport()` (`financeRepository.ts:1351-1368`) and `GET /api/reports/overview` (`server/routes/reports.routes.ts:79-85`).
   - **Risk:** Comparing `legacySubLedger` side-by-side with GL totals double-counts new `gl_posted` invoices/payments mentally (or in downstream exports) unless explicitly filtered by `accounting_status`.

2. **Sub-ledger figures presented with GL account labels:**
   - `FinanceOverviewPanel.tsx:283` labels `walletLiabilityBalance` as `"Wallet Liability (2200)"`, though `accountingRepository.ts:2109-2112` queries `credit_wallet_transactions`, not `journal_entry_lines` for code `2200`.
   - `unallocatedReceiptsAmount` (`accountingRepository.ts:2102`) reads `fee_payments.unallocated_amount`, not GL `2100`.
   - `refundsPendingAmount` (`accountingRepository.ts:2121-2122`) includes `pending_approval` (not yet a posted liability) plus `approved`, rather than GL `2300`.
   - **Risk:** Any bug causing sub-ledger/GL drift would be hidden instead of surfaced on the Overview dashboard.

3. **Zero fabricated historical entries:**
   - `legacy_unposted` invoices and pre-cutover `fee_payments` have no GL journal entries in the current codebase. Stage 6E reports **must not** fabricate historical journals; instead, display `GL-Posted` statements strictly from `journal_entries`/`journal_entry_lines` and present `legacy_unposted` balances separately (with an explicit cutover footnote) until an authorized Stage 6G/bridge migration is verified against live data.

4. **Revenue recognition vs cash collection:**
   - GL reports must distinguish **accrual-basis Fee Revenue** (`4xxx` credited on invoice recognition) from **cash-basis Collections** (`10xx` debited on payment receipt) and **unallocated liabilities** (`2100`/`2200`).

---

## 8. Existing Frontend Components and Gaps

### Existing Reusable Components **[CONFIRMED]**

- **Navigation (`src/components/finance/FinanceView.tsx`):** State-based horizontal tab bar (no React Router) with 18 tabs including `overview`, `accounts`, `transfers`, `expense_categories`, `expenses`, `ledger`, `periods`, `approvals`, and `reports` (`Legacy reports`).
- **Overview (`FinanceOverviewPanel.tsx`):** Displays segregated GL totals, account-type summaries, Stage 6C metrics, and legacy totals, with `Refresh` and `onNavigate` shortcuts.
- **Chart of Accounts & Trial Balance (`ChartOfAccountsPanel.tsx`):** Sub-tabs `coa`, `journals`, `trial-balance`; includes `asOf` date picker for trial balance and journal reversal date input.
- **Financial Accounts (`FinancialAccountsPanel.tsx`):** Lists cash/bank/MFS accounts with `SUM(amount)` balance disclaimer and expandable transaction statement drawer (currently lacks `from`/`to` UI inputs even though the backend supports them).
- **Approvals (`ApprovalsPanel.tsx`):** Unified queue with exact-permission gating via `canDecideApprovalUi` (`stage6dHelpers.ts`).
- **CSV Export (`src/components/reports/ReportsSettingsView.tsx` + `server/routes/reports.routes.ts`):** Reuses `GET /api/reports/export/:dataset` with CWE-1236 formula neutralization, `export_audit_logs`, and `EXPORT_DATASET_PERMISSIONS` (`server/lib/accessControl.ts`). Note: `payments` export already uses `LEFT JOIN student_fee_invoices` (`reports.routes.ts:183`).
- **Formatting & currency:** `formatCurrency` (`src/lib/format.ts`) driven by `/api/settings` `currencySymbol`; `labelize` (`src/components/finance/types.ts`).

### Missing Frontend Interfaces **[MISSING]**

- `ReconciliationPanel.tsx` — session list/filter, open-session form (account + period + statement opening/closing balances), manual line entry & CSV preview/import, matching workspace (auto-match suggestions, manual match/unmatch, timing differences, adjustment request modal), exception documentation, submit/approve/complete/reopen actions, and statement evidence attachment upload/download.
- `AccountingReportsPanel.tsx` (replacing or complementing the legacy-only `reports` tab) — date-range / fiscal-period selector, account selector, Trial Balance (with period activity + CSV export), General Ledger per-account running statement, Journal Register export, Income & Expenditure Statement, Balance Sheet, Fee Revenue by Category (GL), Expense Totals by Category (GL), Student Receivables Aging (`legacy_unposted` vs `gl_posted` toggle + GL `1100` check), Reconciliation Summaries, and Automated Multi-Way GL Integrity Diagnostic.
- `FinancialAccountsPanel.tsx` enhancements — `from`/`to` date inputs on account statement drawer, CSV download button, and last-reconciled status.
- `ApprovalsPanel.tsx` / `stage6dHelpers.ts` (or shared `financePermissionHelpers.ts`) — exact-permission UI gating for `reconciliation_adjustment`, `reconciliation_completion`, and `reconciliation_reopen`.

---

## 9. RBAC and Audit Requirements

### 9.1 Existing Reusable Permissions **[CONFIRMED]**

From migrations `002`, `008`, `014`, and `016` (note: migration `015` adds zero permissions; Stage 6C Part 5 alias strings like `finance.payment.reverse.request` are mapped in `server/lib/financeWalletRefund.ts` rather than seeded):

- `finance.read`, `finance.reports.read`, `reports.export` — reusable for viewing GL, Trial Balance, financial statements, and authorized CSV exports.
- `finance.accounts.read` — reusable for selecting accounts and inspecting account statements.
- `finance.expenses.reports.read` — reusable for expense category summaries.
- `finance.approvals.request`, `finance.approvals.decide` — approval queue entry/review (note: `decide` does **not** bypass granular `required_permission`).
- `finance.periods.override` — required for posting `reconciliation_adj` into a `soft_closed` fiscal period.
- **Strict isolation:** `student` and `parent` roles MUST continue receiving `403 FORBIDDEN` on all reconciliation and internal accounting report endpoints.

### 9.2 Minimum New Permissions Recommended for Migration `017` **[RECOMMENDED]**

| Permission Code | Purpose | `admin` | `principal` | `accountant` | `student`/`parent` |
| --- | --- | :---: | :---: | :---: | :---: |
| `finance.reconciliation.read` | View reconciliation sessions, items, statements, summaries | Y | Y | Y | — |
| `finance.reconciliation.manage` | Create draft sessions, import/enter statement lines, match/unmatch, tag timing differences, upload evidence, submit for review | Y | — | Y | — |
| `finance.reconciliation.adjust` | Request (and/or authorize) reconciliation adjusting journal entries | Y | Y | Y | — |
| `finance.reconciliation.approve` | **Checker:** Approve/reject reconciliation adjustments & completion requests (distinct from maker) | Y | Y | — | — |
| `finance.reconciliation.complete` | Lock and mark an approved reconciliation session as `completed` | Y | Y | — | — |
| `finance.reconciliation.reopen` | Approve controlled reopening of a `completed` reconciliation session | Y | Y | — | — |

*(Reuses `finance.reports.read` for viewing Trial Balance, General Ledger, Journal Register, Income & Expenditure, and Balance Sheet instead of introducing redundant statement-view permissions unless stakeholder separation of reporting roles is requested.)*

### 9.3 Required Audit Events (`audit_logs`) **[RECOMMENDED]**

Log actor, timestamp, IP, user agent, target entity ID, and non-sensitive structured context (never raw bank account numbers) inside the same transaction via `writeAuditLog`:

- `reconciliation_session_created`, `reconciliation_session_cancelled`
- `reconciliation_statement_imported` (row count, SHA-256 hash, source type)
- `reconciliation_attachment_uploaded`, `reconciliation_attachment_downloaded`, `reconciliation_attachment_archived`
- `reconciliation_item_matched`, `reconciliation_item_unmatched`, `reconciliation_item_classified`
- `reconciliation_adjustment_requested`, `reconciliation_adjustment_approved`, `reconciliation_adjustment_rejected`, `reconciliation_adjustment_posted` (journal entry ID/number, account tx ID)
- `reconciliation_session_submitted`, `reconciliation_session_approved`, `reconciliation_session_rejected`
- `reconciliation_session_completed` (final balances, variance, exception flag if any)
- `reconciliation_reopen_requested`, `reconciliation_session_reopened` (mandatory reason)
- `report_csv_exported` (already emitted by `reports.routes.ts:269-278` — reuse for new datasets)

---

## 10. Proposed Migration Sequence

1. **`017_reconciliation_foundation.sql`** (Stage 6E Part 2)
   - Additive permissions & role grants (`student`/`parent` zero grants).
   - `reconciliation_sessions`, `reconciliation_items`, `reconciliation_match_events`, optional `reconciliation_attachments`.
   - Extend `finance_approval_requests_request_type_check` preserving all 12 existing values + adding `reconciliation_completion`, `reconciliation_reopen`.
   - Immutability triggers, cross-state checks, partial unique indexes, `ON DELETE RESTRICT` FKs, no outer `BEGIN;`/`COMMIT;`.
2. **Do not modify** migrations `001`–`016`.
3. **Defer any legacy GL backfill bridge** (`legacy_unposted` → `legacy_bridge` journals) to a separate audited migration after live staging PostgreSQL inspection — never bundle fabricated backfills into Stage 6E.

---

## 11. Proposed Backend Implementation Sequence

1. **Pure Domain Helpers & Schemas (Stage 6E Part 3a):**
   - Extend `shared/schemas/finance.ts` (reconciliation statuses, item types, approval request types, Zod schemas for sessions/items/matching/adjustments/reports) and `shared/schemas/settings.ts` (new export datasets).
   - Create `server/lib/financeReconciliation.ts` (state machine transitions, `BigInt` reconciliation balance math, exact auto-match scoring, CSV RFC-4180 parser, exact-permission helpers) + unit tests.
   - Create `server/lib/financeReports.ts` (pure aggregation helpers for Balance Sheet balancing, Income & Expenditure surplus, aging bucket calculation, GL-vs-sub-ledger variance checks) + unit tests.
2. **Accounting Repository & Approval Engine Extensions (Stage 6E Part 3b):**
   - Add `'REC'` prefix to `nextAccountingSequence`.
   - Extend `defaultRequiredPermissionForApproval` and `decideApprovalRequest` for `reconciliation_adjustment`, `reconciliation_completion`, `reconciliation_reopen` (approve & reject).
   - Block generic `journal_reversal` on `source_type = 'reconciliation_adj'`.
3. **Services (Stage 6E Part 3c):**
   - `server/services/financeReconciliationService.ts` (CRUD, statement CSV import, matching/unmatching, adjustment approval requests/execution, submit/approve/complete/reopen, attachment pipeline reusing `uploadValidation.ts`).
   - `server/services/financeReportingService.ts` (Trial Balance w/ period range, General Ledger account statement, Income & Expenditure, Balance Sheet, Fee Revenue by Category, Expense Totals by Category, Student Receivables Aging segregated by `accounting_status`, Reconciliation Summary, Multi-Way GL Integrity Diagnostic).
4. **Routes & Exports (Stage 6E Part 3d):**
   - `server/routes/financeReconciliation.routes.ts` and `server/routes/financeReports.routes.ts` mounted inside `finance.routes.ts` behind `requireAuth` + unconditional `student`/`parent` block.
   - Optional `server/app.ts` bypass + route-scoped `12mb` JSON parser solely for `POST /api/finance/reconciliation/sessions/:id/attachments`.
   - Extend `reports.routes.ts` (`EXPORT_DATASET_PERMISSIONS` + `fetchDatasetRows`) for new CSV datasets (keeping `reports.export` + module permission dual-check and CWE-1236 neutralization).

---

## 12. Proposed Frontend Implementation Sequence

1. **Permission & Type Layer:** Extend `src/components/finance/types.ts` and add exact-permission reconciliation UI helpers.
2. **Reconciliation Workspace (`ReconciliationPanel.tsx`):** Session list, create session, manual/CSV statement import, matching board, adjustment modal, submit/approve/complete/reopen controls, evidence attachment controls.
3. **Accounting Reports Workspace (`AccountingReportsPanel.tsx`):** Date-range/period/account filters, Trial Balance, per-account General Ledger, Journal Register, Income & Expenditure, Balance Sheet, Revenue & Expense by Category, Receivables Aging (`legacy_unposted` vs `gl_posted`), Reconciliation Summaries, Multi-Way Integrity Diagnostic, and CSV exports.
4. **Existing Panel Enhancements:** Add `from`/`to` filters + CSV export to `FinancialAccountsPanel.tsx`; clarify `FinanceOverviewPanel.tsx` labels so operational sub-ledger metrics are not labeled as raw GL `2100`/`2200`/`2300` balances (or switch them to display both GL and sub-ledger variance); wire new `reconciliation` and `financial_reports` tabs in `FinanceView.tsx`.
5. **Approval Queue Integration:** Add `reconciliation_adjustment`, `reconciliation_completion`, and `reconciliation_reopen` metadata/labels and exact-permission checks to `ApprovalsPanel.tsx`.

---

## 13. Files Inspected

- **Docs:** `docs/audit/STAGE_6A_FINANCE_ARCHITECTURE_BLUEPRINT.md`, `docs/audit/STAGE_6D_PART2_DATABASE_REPORT.md`, `docs/audit/STAGE_6D_PART3_BACKEND_REPORT.md`, `docs/audit/STAGE_6D_PART5_FINAL_INTEGRATION_REPORT.md`.
- **Database & migrations:** `server/db/migrate.ts`, `server/db/migrations/` (directory listing), `002_users_rbac_audit.sql` (permission grep), `008_fees_finance.sql` (permission grep), `014_finance_accounting_foundation.sql` (full read), `015_payment_allocations_receipts_wallet_refunds.sql` (targeted inspection), `016_account_transfers_expenses.sql` (targeted inspection).
- **Backend:** `server/repositories/accountingRepository.ts` (key sections), `server/repositories/financeRepository.ts` (`createInvoiceTx` & `getFinanceSummaryReport`), `server/routes/finance.routes.ts`, `server/routes/financeAccounting.routes.ts`, `server/routes/reports.routes.ts`, `server/lib/accessControl.ts`, `shared/schemas/finance.ts` (enums), `shared/schemas/settings.ts`.
- **Frontend:** `src/components/finance/` (directory listing), `src/components/finance/FinanceView.tsx`, `src/components/finance/FinanceOverviewPanel.tsx`, `src/components/finance/ChartOfAccountsPanel.tsx` (grep), `src/components/finance/FinancialAccountsPanel.tsx` (grep), `src/components/finance/ApprovalsPanel.tsx` (grep), `src/components/reports/ReportsSettingsView.tsx` (grep).

---

## 14. PostgreSQL Availability and Verification Limitations

- **PostgreSQL unavailable:** `DATABASE_URL` and `PGHOST` are not configured (`hasDbEnv: false`).
- **Not verified at runtime:** Live execution of migrations `001`–`016`, trigger behavior, constraint checks, `v_financial_account_balances`, concurrent locking, and any actual database row states (`legacy_unposted` vs `gl_posted` counts).
- All findings in this document are **source-level only**.

---

## 15. Explicit Implementation Boundaries for Stage 6E Part 2

Stage 6E Part 2 (Database Foundation) should **ONLY**:

1. Create `server/db/migrations/017_reconciliation_foundation.sql` with `reconciliation_sessions`, `reconciliation_items`, `reconciliation_match_events`, optional `reconciliation_attachments` (per decision on statement evidence), `finance_approval_requests_request_type_check` extension, and minimal `finance.reconciliation.*` permissions + role grants (zero grants to `student`/`parent`).
2. Add static contract tests (`server/lib/migration017.test.ts`) and ensure existing migration tests remain compatible with `>= 17` files.
3. Produce `docs/audit/STAGE_6E_PART2_DATABASE_REPORT.md`.

Stage 6E Part 2 must **NOT**:
- Modify migrations `001`–`016`.
- Add fabricated historical journal entries or legacy GL backfill data.
- Build reconciliation backend services, routes, reporting endpoints, or frontend panels (deferred to Parts 3–4).
- Install an ORM or third-party spreadsheet/CSV parser.
- Begin Stage 6F (batch payment import) or Stage 6G (cutover/backfill).

---

### Decisions to Confirm Before Stage 6E Part 2
1. Should migration `017` include `reconciliation_attachments` (PostgreSQL `BYTEA`, max 8 MB, mirroring `expense_attachments`) for storing original bank/MFS statements?
2. Should bank charges and interest income adjustments use user-selected active non-control `5xxx`/`4xxx` accounts, or should `017` also seed dedicated system accounts (e.g., `5810` Bank/MFS Charges, `4100` Interest Income)?
3. Should reconciliation completion remain strictly zero-unresolved-difference only, or allow an authorized documented-exception workflow?
