# SCHOOL MONITOR — Stage 6D Part 1: Architecture Inspection
## Account Transfers & Expense Management

**Stage:** Stage 6D — Part 1 of 7 (Inspection & Preparation Only)  
**Date:** 29 December 2026  
**Scope:** Read-only architecture inspection; zero code, migration, dependency, or database modifications  
**Stack:** React 19, TypeScript, Tailwind CSS, Lucide React, Vite, State-based navigation (`AppShell.tsx`), Express 5, PostgreSQL (native `pg`, parameterized SQL), Zod, Playwright  
**Migrations Inspected:** `001`–`015` (with detailed inspection of `004`, `008`, `014`, `015`)  
**Expected Next Migration (NOT created in Part 1):** `016_account_transfers_expenses.sql`

> **Environment Access Limitation:** No live PostgreSQL database is configured in this runtime. All schema, trigger, constraint, and index findings below are **CONFIRMED** from migration SQL source files only. Live database execution, trigger behavior, and authenticated browser behavior are **NOT VERIFIED**.

---

## Status Legend

- **CONFIRMED** — Verified directly in repository source files (migrations, services, routes, schemas, or UI).
- **NOT FOUND** — Searched repository and absent; does not exist yet.
- **NOT VERIFIED** — Cannot be verified without a live PostgreSQL instance or authenticated browser session.
- **REQUIRES IMPLEMENTATION** — Must be designed and built in Stage 6D Parts 2–7.

---

## 1. Existing Financial Account Schema (`CONFIRMED` from `014_finance_accounting_foundation.sql`)

### `financial_accounts` (`014:367–415`) — `CONFIRMED`
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `UUID` | PK, `gen_random_uuid()` |
| `code` | `TEXT` | NOT NULL, unique lower-case index `idx_financial_accounts_code_lower` |
| `name` | `TEXT` | NOT NULL |
| `account_type` | `TEXT` | `CHECK (account_type IN ('cash', 'bank', 'mfs'))` |
| `ledger_account_id` | `UUID` | NOT NULL, UNIQUE FK → `ledger_accounts(id) ON DELETE RESTRICT` |
| `provider_name` | `TEXT` | Nullable (bank or MFS provider) |
| `account_number_masked` | `TEXT` | Nullable; masked at write time via `maskAccountNumber()` |
| `branch_name` | `TEXT` | Nullable |
| `opening_balance` | `NUMERIC(14,2)` | NOT NULL DEFAULT 0, `CHECK (>= 0)` — **historical metadata only** |
| `opening_balance_date` | `DATE` | NOT NULL |
| `allow_negative_balance` | `BOOLEAN` | NOT NULL DEFAULT `FALSE` (overdraft policy already exists!) |
| `status` | `TEXT` | `CHECK (status IN ('active', 'inactive', 'archived'))` |
| `created_by` | `UUID` | Nullable FK → `users(id) ON DELETE SET NULL` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | Managed timestamps |

- **Immutability trigger (`trg_financial_accounts_guard`, `014:390–415`):** Blocks `DELETE` and forbids changing `code`, `account_type`, `ledger_account_id`, `opening_balance`, or `opening_balance_date`.
- **Ledger mapping convention (`accountingRepository.ts:1084–1124`):** Creating a financial account automatically inserts a dedicated `ledger_accounts` child row under `1000` (cash), `1010` (bank), or `1020` (mfs) with code `${parentCode}.${code.toUpperCase()}`, `account_type = 'asset'`, `normal_balance = 'debit'`, `is_system = FALSE`, `is_control_account = TRUE`.
- **Account lifecycle:** `createFinancialAccount`, `updateFinancialAccount` (name, provider, masked number, branch, `allowNegativeBalance`, status `active`/`inactive`/`archived`), `listFinancialAccounts`, and `getFinancialAccountStatement` all exist in `server/repositories/accountingRepository.ts:1010–1391`.

---

## 2. Financial Account Balance & Transaction Conventions (`CONFIRMED`)

- **Table `financial_account_transactions` (`014:662–704`):** Append-only sub-ledger with trigger `trg_fin_acct_tx_immutable` calling `prevent_append_only_gl_mutation()` (blocks all `UPDATE` and `DELETE`).
- **Direction & sign constraint (`fin_acct_tx_signed_amount`, `014:688–691`):**
  - `direction = 'inflow'` **must** have `amount > 0`
  - `direction = 'outflow'` **must** have `amount < 0`
  - Helper: `signedAccountTransactionAmount(direction, amount)` in `server/lib/financeAccounting.ts:265`.
- **Already-supported `source_type` values (`014:669–682`):**
  - Existing used: `'opening_balance'`, `'payment'`, `'payment_reversal'`, `'refund'`
  - **Pre-seeded for Stage 6D:** `'transfer_out'`, `'transfer_in'`, `'transfer_reversal'`, `'expense_payment'`, `'expense_reversal'`
  - Reserved later: `'reconciliation_adj'`
- **Uniqueness index (`idx_fin_acct_tx_source_unique`, `014:694–695`):**
  - `UNIQUE (financial_account_id, source_type, source_id)` — cleanly prevents duplicate inflows/outflows per account and operation.
  - Because `source_account_id <> destination_account_id`, a transfer reversal can safely write `transfer_reversal` against both distinct `financial_account_id` rows using `source_id = transfer.id` (still guarded by single-reversal state transition).
- **Authoritative balance invariant (`v_financial_account_balances`, `014:707–718`):**
  - `COALESCE(SUM(t.amount), 0)::NUMERIC(14,2) AS current_balance`
  - Opening balance (`opening_balance > 0`) is posted **once** as an `'opening_balance'` journal (`DR account ledger / CR 3000 Institutional Opening Equity`) and **once** as an `'inflow'` transaction (`accountingRepository.ts:1152–1202`).
  - **Never add `financial_accounts.opening_balance` again.**

---

## 3. Existing Ledger, Fiscal Period & Journal Architecture (`CONFIRMED`)

- **`ledger_accounts` (`014:50–156`):**
  - Types: `'asset'`, `'liability'`, `'equity'`, `'revenue'`, `'expense'`.
  - Normal balance constraint: `asset`/`expense` = `'debit'`; `liability`/`equity`/`revenue` = `'credit'`.
  - Trigger `trg_ledger_accounts_guard`: blocks deleting system accounts and blocks altering `account_type`/`normal_balance` or system identity fields.
  - Seeded expense accounts:
    - `5000` — Operating Expenses (`expense`, `debit`, `is_system = TRUE`, `is_control_account = FALSE`)
    - `5800` — Reconciliation Variance (`expense`, `debit`, `is_system = TRUE`, `is_control_account = FALSE`)
    - `5900` — Fee Waivers & Scholarships (`expense`, `debit`, `is_system = TRUE`, `is_control_account = FALSE`)
  - Seeded equity/asset controls: `1000` Cash on Hand, `1010` Bank Accounts, `1020` MFS, `1100` Student AR, `2100` Unallocated Student Receipts, `2200` Student Credit Wallet Liability, `2300` Refunds Payable, `3000` Institutional Opening Equity.
- **`fiscal_periods` (`014:168–248`):**
  - July 1 – June 30 monthly periods, default timezone `'Asia/Dhaka'`.
  - Statuses: `'open'`, `'soft_closed'`, `'closed'`.
  - Concurrency-safe overlap guard via `pg_advisory_xact_lock`. No `DELETE` allowed.
- **`journal_entries` (`014:418–519`):**
  - Append-only (`trg_journal_entries_immutable`).
  - **Already includes** `source_type` values `'transfer'` and `'expense'` (`014:437–438`) plus `'manual_reversal'`.
  - `idempotency_key` UNIQUE column.
  - Single reversal constraint: `idx_journal_entries_single_reversal` (`UNIQUE (reversal_of_entry_id) WHERE reversal_of_entry_id IS NOT NULL`).
  - Fiscal period enforcement trigger (`guard_journal_entry_insert`): blocks `closed`, requires `SET LOCAL school_monitor.allow_soft_closed_posting = 'true'` for `soft_closed`.
- **`journal_entry_lines` (`014:523–658`):**
  - Append-only (`trg_journal_lines_immutable`).
  - Same-transaction insert guard (`v_entry_txid <> txid_current()`).
  - Control account guard: requires `SET LOCAL school_monitor.allow_control_account_posting = 'true'` when posting to any account with `is_control_account = TRUE` (which includes every financial account's dedicated GL sub-account!).
  - Deferred commit-time balance trigger: requires `>= 2` lines and exact `SUM(debit_amount) = SUM(credit_amount) > 0`.
  - **Explicit Stage 6D placeholder (`014:522`):** `NOTE: expense_category_id is intentionally omitted in 014; add in migration 016 after expense_categories exists.`
- **Central posting helper (`accountingRepository.ts`):** `postJournalEntryTx(client, input, meta)` handles idempotency lookup, fiscal period resolution, deterministic ledger account locking, `validateJournalLines`, `SET LOCAL` flags, `JV-YYYY-NNNNNN` sequencing, header+line inserts, and audit logging. **Stage 6D must reuse `postJournalEntryTx` and must NOT build a second accounting engine.**
- **Also inspected (`008` & `015`):** `fee_payments`, `payment_allocations`, `student_credit_wallets`, `credit_wallet_transactions`, and `finance_refunds` do not require changes in Stage 6D. All Stage 6C tables remain isolated from transfers and expenses.

---

## 4. Existing Approval Architecture (`CONFIRMED`)

- **Table `finance_approval_requests` (`014:251–363`):**
  - **Already includes** `request_type` values `'account_transfer'` (`014:260`) and `'expense_payment'` (`014:261`)!
  - Status lifecycle: `'pending'` → `'approved'` | `'rejected'` | `'cancelled'`; `'approved'` → `'executed'` (one-way).
  - Integrity guarantees:
    - `payload_hash` (SHA-256 canonical JSON verified before decision).
    - DB `CHECK` constraint `approval_no_self_decision (decided_by IS NULL OR decided_by <> requested_by)`.
    - DB trigger `trg_finance_approvals_guard` blocks modifying submitted business fields, blocks self-approval, blocks terminal edits, blocks `DELETE`.
    - Application guard `evaluateApprovalDecision` (`server/lib/financeAccounting.ts:326–374`) checks `actorUserId === requestedBy` **before** role/permission checks — **strictly zero Super Admin bypass**.
- **Current dispatch gap (`accountingRepository.ts:1719–1849`) — `REQUIRES IMPLEMENTATION`:**
  - `decideApprovalRequest()` currently executes: `journal_reversal`, `fiscal_period_reopen` (inline), and `refund`, `payment_reversal`, `allocation_reversal`, `wallet_adjustment`, `waiver` (via `executeApprovedPart5RequestTx`).
  - `'account_transfer'` and `'expense_payment'` are **not wired yet** (nor their rejection hooks to mark `account_transfers.status = 'rejected'` / `expense_vouchers.status = 'rejected'`).
  - Also note `defaultRequiredPermissionForApproval()` (`accountingRepository.ts:57–64`) currently returns `'finance.approvals.decide'` for everything except `'fiscal_period_reopen'`. Stage 6D should verify how granular approval permissions (`finance.transfers.approve`, `finance.expenses.approve`) interact with `'finance.approvals.decide'` using the existing dual-key pattern from `server/lib/financeWalletRefund.ts:44–74`.

---

## 5. Existing Account Transfer Support

- Schema enums & placeholders (`finance_approval_requests.request_type = 'account_transfer'`, `journal_entries.source_type = 'transfer'`, `financial_account_transactions.source_type` `'transfer_out'`/`'transfer_in'`/`'transfer_reversal'`): **CONFIRMED**.
- `account_transfers` table: **NOT FOUND** — **REQUIRES IMPLEMENTATION** in `016`.
- Transfer service, pure helper, routes, Zod schemas, approval execution handler, reversal workflow, and UI panel: **NOT FOUND** — **REQUIRES IMPLEMENTATION**.

---

## 6. Existing Expense Support

- Schema enums & placeholders (`ledger_accounts` `5000 Operating Expenses`, `finance_approval_requests.request_type = 'expense_payment'`, `journal_entries.source_type = 'expense'`, `financial_account_transactions.source_type` `'expense_payment'`/`'expense_reversal'`, comment in `014:522` for `journal_entry_lines.expense_category_id`): **CONFIRMED**.
- `expense_categories`, `expense_vouchers`, `expense_attachments` tables: **NOT FOUND** — **REQUIRES IMPLEMENTATION** in `016`.
- Expense services, pure helpers, routes, Zod schemas, attachment upload/download endpoints, approval execution handler, reversal/payment workflow, reporting integration, and UI panels: **NOT FOUND** — **REQUIRES IMPLEMENTATION**.
- **Existing Attachment Validation Pattern (`CONFIRMED`):**
  - `server/lib/uploadValidation.ts` already provides `decodeBase64Strict`, `detectMimeFromMagicBytes`, `sanitizeDownloadFilename`, `hasMatchingExtension`, `validateUploadedFile`, and `ALLOWED_DOCUMENT_MIMES` (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`).
  - `003_students_guardians_lifecycle.sql` and `004_teachers_staff.sql` store protected documents directly in PostgreSQL as `content_bytes BYTEA NOT NULL` with `file_size_bytes <= 5242880` (5 MB max), ephemeral-safe and without local filesystem risks.
  - **Critical Express middleware finding (`server/app.ts:49–56`, `CONFIRMED`):** Global JSON limit is `1mb` except `/^\/api\/(students|staff)\/[^/]+\/(photo|documents)\/?$/`. `students.routes.ts:64` and `staff.routes.ts:51` mount `express.json({ limit: '8mb' })` locally. **Stage 6D MUST add the expense attachment upload path to `server/app.ts:51` and attach an `8mb` JSON parser locally on that route**, otherwise PDF/image uploads > ~750 KB will fail with `413`.

---

## 7. Existing API & Repository Integration Points (`CONFIRMED`)

- **API mount:** `server/routes/index.ts:33` mounts `financeRouter` at `/api/finance`.
- **Finance sub-routers (`server/routes/finance.routes.ts:475–478`):**
  - `financeRouter.use(financeWalletRefundRouter);`
  - `financeRouter.use(financeAccountingRouter);`
  - Stage 6D should mount a new `financeTransferExpenseRouter` inside `finance.routes.ts` (before or alongside `financeAccountingRouter`), inheriting `requireAuth` and rejecting `student`/`parent` roles unconditionally (matching `financeAccounting.routes.ts:88–98`).
- **Sequencing:** `finance_sequences` table (`008:34–37`) + `nextAccountingSequence` (`accountingRepository.ts:39–55`). Extend sequence prefixes for `'TRF'` (transfers) and `'EXP'` (expense vouchers), formatted `TRF-YYYY-NNNNNN` and `EXP-YYYY-NNNNNN`.
- **Money helpers:** `server/lib/money.ts` (`toMinorUnits`, `fromMinorUnits`, `addMoney`, `subtractMoney`, `sumMoney`, `minorUnitsToNumber`) using `BigInt` minor units.
- **Audit logging:** `writeAuditLog(client, ...)` in `server/repositories/userRepository.ts`.
- **Transactions:** `withTransaction(async (client) => ...)` in `server/db/pool.ts`.
- **Overview endpoint:** `getAccountingOverview()` (`accountingRepository.ts:1925–2109`) can be extended additively with a `stage6d` metrics block (pending transfers, executed transfer volume, pending expense vouchers, paid expenses total, expense count).
- **Reports & exports:** `server/routes/reports.routes.ts` and `EXPORT_DATASET_PERMISSIONS` in `server/lib/accessControl.ts:7–15` can optionally add `'expenses'` and `'account-transfers'` export datasets (mapped to granular Stage 6D / `finance.reports.read` permissions).
- **Shared Zod schemas:** `shared/schemas/finance.ts` already defines `JOURNAL_SOURCE_TYPES` (includes `'transfer'`, `'expense'`) and `APPROVAL_REQUEST_TYPES` (includes `'account_transfer'`, `'expense_payment'`).

---

## 8. Existing Finance Frontend Structure (`CONFIRMED`)

- **Navigation shell:** `src/components/AppShell.tsx:37,333` renders `<FinanceView currentUser={user} />` using React state (no React Router).
- **Main view:** `src/components/finance/FinanceView.tsx` (1840 lines) manages 15 tabs via `FinanceTab` union (`overview`, `invoices`, `collect`, `payments`, `allocations`, `receipts`, `wallets`, `refunds`, `reversals`, `structures`, `accounts`, `ledger`, `periods`, `approvals`, `reports`).
- **Existing components to integrate/reuse (`src/components/finance/`):**
  - `FinanceOverviewPanel.tsx` — add `transfers`/`expenses` to `OverviewTargetTab` and display Stage 6D KPI cards.
  - `FinancialAccountsPanel.tsx` — displays active accounts, masked account numbers, opening balance metadata note, and statements; can include a quick shortcut to **Transfer Funds** tab.
  - `ApprovalsPanel.tsx` — already renders `APPROVAL_REQUEST_TYPES` (`account_transfer`, `expense_payment` already appear in dropdown filters!) and blocks self-approval visually + server-side.
  - `types.ts` — shared frontend TypeScript DTOs (`labelize`, `AccountingOverviewData`, `FinancialAccountItem`, etc.).
  - API client: `apiRequest` / `ApiClientError` from `src/lib/api.ts` (handles CSRF header automatically).
  - Currency formatting: `formatCurrency` from `src/lib/format.ts`.
  - Permission checks: `can(currentUser, perm)` from `src/lib/permissions.ts`.

---

## 9. Required Migration 016 Dependencies (`CONFIRMED`)

Migration `016_account_transfers_expenses.sql` will depend on:
- `users(id)` (`001`/`002`)
- `permissions` & `role_permissions` (`002`)
- `finance_sequences` (`008`)
- `ledger_accounts(id)` + seeded `5000 Operating Expenses` (`014`)
- `fiscal_periods(id)` (`014`)
- `finance_approval_requests(id)` (`014`)
- `financial_accounts(id)` (`014`)
- `journal_entries(id)` & `journal_entry_lines` (`014`)
- `financial_account_transactions` (`014`)
- `prevent_append_only_gl_mutation()` helper function (`014:503–509`)

Migrations `001`–`015` must remain completely unmodified.

---

## 10. Recommended Database Tables & Constraints for Migration 016 (`REQUIRES IMPLEMENTATION`)

1. **Additive RBAC seed (`permissions` & `role_permissions`):** See Section 12.
2. **`expense_categories`:**
   - `id UUID PK`, `code TEXT UNIQUE (LOWER(code))`, `name TEXT NOT NULL`, `ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT`, `description TEXT`, `status TEXT CHECK (status IN ('active', 'inactive')) DEFAULT 'active'`, `created_by`, `created_at`, `updated_at`.
   - Guard trigger: block `DELETE` (use `inactive` status instead) and validate mapped `ledger_account_id` is `account_type = 'expense'` and `is_control_account = FALSE` (and active on creation).
3. **`ALTER TABLE journal_entry_lines ADD COLUMN IF NOT EXISTS expense_category_id UUID REFERENCES expense_categories(id) ON DELETE RESTRICT`** + partial index (`WHERE expense_category_id IS NOT NULL`), fulfilling the deferred note in `014:522`.
4. **`account_transfers`:**
   - `id UUID PK`, `transfer_number TEXT NOT NULL UNIQUE`, `source_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `destination_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `amount NUMERIC(14,2) NOT NULL CHECK (amount > 0)`, `transfer_date DATE NOT NULL`, `external_reference TEXT`, `reason TEXT NOT NULL CHECK (char_length(btrim(reason)) >= 3)`, `status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'executed', 'rejected', 'cancelled', 'reversed'))`, `approval_request_id UUID NOT NULL UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `reversal_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_reason TEXT`, `requested_by UUID NOT NULL REFERENCES users(id)`, `approved_by UUID REFERENCES users(id)`, `executed_by UUID REFERENCES users(id)`, `reversed_by UUID REFERENCES users(id)`, `idempotency_key TEXT`, `requested_at`, `approved_at`, `executed_at`, `reversed_at`, `created_at`, `updated_at`.
   - Constraints: `CHECK (source_account_id <> destination_account_id)`, `CHECK (approved_by IS NULL OR approved_by <> requested_by)`, executed/reversed metadata completeness checks, partial unique index on `idempotency_key`.
   - Guard trigger: block `DELETE`, freeze submitted business columns after insert, enforce one-way lifecycle transitions, enforce no self-approval.
5. **`expense_vouchers`:**
   - `id UUID PK`, `voucher_number TEXT NOT NULL UNIQUE`, `category_id UUID NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT`, `expense_date DATE NOT NULL`, `description TEXT NOT NULL CHECK (char_length(btrim(description)) >= 3)`, `amount NUMERIC(14,2) NOT NULL CHECK (amount > 0)`, `payee_name TEXT NOT NULL CHECK (char_length(btrim(payee_name)) >= 2)`, `payee_contact TEXT`, `payment_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `payment_method TEXT CHECK (payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other'))`, `external_reference TEXT`, `notes TEXT`, `status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'paid', 'rejected', 'cancelled', 'reversed'))`, `approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `reversal_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_reason TEXT`, `created_by UUID NOT NULL REFERENCES users(id)`, `submitted_by UUID REFERENCES users(id)`, `approved_by UUID REFERENCES users(id)`, `paid_by UUID REFERENCES users(id)`, `reversed_by UUID REFERENCES users(id)`, `idempotency_key TEXT`, `submitted_at`, `approved_at`, `paid_at`, `reversed_at`, `created_at`, `updated_at`.
   - Constraints: `CHECK (approved_by IS NULL OR (submitted_by IS NULL OR approved_by <> submitted_by))` AND `CHECK (approved_by IS NULL OR approved_by <> created_by)` *(if creator must differ from approver — confirm exact rule in Part 2: recommended `submitted_by` defaults to `created_by` and `approved_by <> requested_by` on `finance_approval_requests`)*, paid metadata requires `payment_account_id`, `journal_entry_id`, `paid_by`, `paid_at`.
   - Guard trigger: block `DELETE`, freeze core business fields once leaving `'draft'`, enforce valid status transitions, prevent editing `'paid'`/`'reversed'` vouchers.
   - Partial unique index on `idempotency_key`.
6. **`expense_attachments`:**
   - Matches `staff_documents` / `student_documents` pattern (`004:164–193`):
   - `id UUID PK`, `voucher_id UUID NOT NULL REFERENCES expense_vouchers(id) ON DELETE RESTRICT`, `original_filename TEXT NOT NULL`, `mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp'))`, `file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 5242880)`, `content_bytes BYTEA NOT NULL`, `checksum_sha256 TEXT NOT NULL`, `uploaded_by UUID NOT NULL REFERENCES users(id)`, `archived_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
   - Guard trigger: block hard `DELETE` (archive instead; block archiving on `'paid'`/`'reversed'` vouchers if retention policy requires strict immutability — recommended: block archiving once voucher is `'pending_approval'`, `'approved'`, `'paid'`, or `'reversed'`).

> **Note on `finance_approval_requests.request_type`:** Migration `014:254–267` already includes `'account_transfer'` and `'expense_payment'`. For **transfer reversals** and **expense reversals**, Part 2 should either add `'transfer_reversal'` / `'expense_reversal'` via a safe constraint replacement in `016`, OR reuse `'journal_reversal'` with dedicated typed dispatch — **recommended:** add `'transfer_reversal'` and `'expense_reversal'` cleanly to `finance_approval_requests_request_type_check` in `016` so approval queue filtering, audit logs, and RBAC are explicit and unambiguous (never use generic journal reversal, which would skip `financial_account_transactions` and voucher/transfer status updates!).

---

## 11. Accounting Treatment (`REQUIRES IMPLEMENTATION`)

### A. Account Transfer (e.g., BDT 10,000 Bank A → Bank B)
1. **On creation (maker):** Insert `account_transfers` (`status = 'pending_approval'`) + `finance_approval_requests` (`request_type = 'account_transfer'`). **Zero GL or balance change.**
2. **On approval & execution (distinct checker):**
   - Lock source and destination `financial_accounts` rows **in sorted UUID order** (`sortIdsForDeterministicLocking`) to prevent deadlocks!
   - Re-verify both accounts have `status = 'active'` and `source_account_id <> destination_account_id`.
   - Re-verify `SUM(financial_account_transactions.amount)` for source account `>= amount` unless `source.allow_negative_balance === true`.
   - Post journal (`source_type = 'transfer'`, `source_id = transfer.id`, `allowControlAccounts: true`, `idempotencyKey = 'transfer:' + transfer.id`):
     - `DR` Destination financial account's `ledger_account_id` — `10,000.00` (`financial_account_id = destination.id`)
     - `CR` Source financial account's `ledger_account_id` — `10,000.00` (`financial_account_id = source.id`)
   - Insert two `financial_account_transactions` rows:
     - Source: `direction = 'outflow'`, `amount = -10000.00`, `source_type = 'transfer_out'`, `source_id = transfer.id`
     - Destination: `direction = 'inflow'`, `amount = +10000.00`, `source_type = 'transfer_in'`, `source_id = transfer.id`
   - Update `account_transfers` → `status = 'executed'`, link `journal_entry_id`, `approved_by`, `executed_by`.
   - Mark `finance_approval_requests` → `'executed'`.
   - **Income/expense impact: ZERO.**
3. **On approved transfer reversal (maker/checker):**
   - Lock both accounts in sorted UUID order; check destination has sufficient balance unless `destination.allow_negative_balance === true`.
   - Post reversing journal (`source_type = 'manual_reversal'`, `reversal_of_entry_id = transfer.journal_entry_id`, `idempotencyKey = 'transfer_rev:' + transfer.id`).
   - Insert two `financial_account_transactions` rows with `source_type = 'transfer_reversal'`, `source_id = transfer.id`:
     - Source: `direction = 'inflow'`, `amount = +amount`
     - Destination: `direction = 'outflow'`, `amount = -amount`
   - Mark `account_transfers` → `'reversed'` preserving all history.

### B. Expense Voucher Payment (e.g., BDT 5,000 utility bill from Bank A)
1. **Draft creation:** Insert `expense_vouchers` (`status = 'draft'`) with optional `expense_attachments`. **Zero GL or balance change.**
2. **Submit for approval (maker):** Verify category is `'active'`, payment account (if chosen) is `'active'`, create `finance_approval_requests` (`request_type = 'expense_payment'`), transition voucher to `'pending_approval'`. **Zero GL or balance change.**
3. **Approve (distinct checker):** Transition voucher to `'approved'` and approval request to `'approved'` (keeping it `'approved'` until payout execution — identical to the two-step refund pattern in `accountingRepository.ts:1835–1842`!). **Zero GL or balance change.** *(Note: prevents recognizing an expense before payment actually succeeds!)*
4. **Execute payment (authorized payer):**
   - Lock voucher and selected `financial_account` (`FOR UPDATE`).
   - Re-verify voucher `status = 'approved'` (never double-pay), category `ledger_account` is active non-control `expense`, payment account is `'active'`, and sufficient balance unless `allow_negative_balance === true`.
   - Post journal (`source_type = 'expense'`, `source_id = voucher.id`, `allowControlAccounts: true`, `idempotencyKey = 'expense_pay:' + voucher.id`):
     - `DR` Expense category's `ledger_account_id` — `5,000.00` (`expense_category_id = voucher.category_id`)
     - `CR` Payment account's `ledger_account_id` — `5,000.00` (`financial_account_id = payment_account.id`)
   - Insert one `financial_account_transactions` row: `direction = 'outflow'`, `amount = -5000.00`, `source_type = 'expense_payment'`, `source_id = voucher.id`.
   - Transition voucher → `'paid'`, approval request → `'executed'`.
5. **Approved expense reversal (if needed, maker/checker):**
   - Post reversing journal (`source_type = 'manual_reversal'`, `reversal_of_entry_id = voucher.journal_entry_id`).
   - Insert `financial_account_transactions` inflow (`source_type = 'expense_reversal'`, `source_id = voucher.id`).
   - Transition voucher → `'reversed'` preserving original history.

---

## 12. Security & RBAC Requirements (`REQUIRES IMPLEMENTATION`)

Seed granular permissions in `016` (additive to `008` & `014`):
- `finance.transfers.read` — View account transfers & details
- `finance.transfers.create` — Submit maker requests for transfers
- `finance.transfers.approve` — Approve/reject transfers (distinct user)
- `finance.transfers.execute` — Execute approved transfers *(if separated from approve)*
- `finance.transfers.reverse` — Request/approve transfer reversals
- `finance.expenses.categories.manage` — Create/edit/deactivate expense categories
- `finance.expenses.read` — View expense vouchers & summaries
- `finance.expenses.create` — Create/edit/submit draft expense vouchers
- `finance.expenses.approve` — Approve/reject expense vouchers (distinct user)
- `finance.expenses.pay` — Execute payment for approved vouchers
- `finance.expenses.reverse` — Request/approve expense reversals
- `finance.expenses.attachments.read` — Download/view voucher attachments
- `finance.expenses.attachments.manage` — Upload/archive draft voucher attachments
- `finance.expenses.reports.read` — View expense reports & exports

**Mandatory security controls:**
- Unconditional `403` for `student` and `parent` roles across all Stage 6D routes and attachments (matching `financeAccounting.routes.ts:88–98`).
- Dual-key RBAC compatibility check so existing seeded `accountant`/`principal`/`admin` grants work seamlessly while enforcing granular permissions when assigned.
- Strict maker/checker: requester cannot approve/reject own transfer, expense, or reversal — **no Super Admin bypass, no monetary threshold bypass**.
- Attachment security: validate via `validateUploadedFile` (magic-byte check, strict base64, MIME + extension match, max 5 MB), store in PostgreSQL `BYTEA`, serve downloads with `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` + `sanitizeDownloadFilename`, check `finance.expenses.attachments.read` on every download request.
- CSRF enforcement: automatically inherited via `/api` middleware in `server/app.ts:61`.
- Masking: always return `account_number_masked` (never raw account numbers).

---

## 13. Potential Financial Integrity Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Deadlock on concurrent opposite transfers (A→B and B→A) | Lock `financial_accounts` rows strictly in sorted UUID order (`sortIdsForDeterministicLocking`). |
| Double-spending source account balance via race condition | Lock source `financial_accounts` row `FOR UPDATE` before computing `SUM(t.amount)` inside the same transaction. |
| Double payment of an approved expense voucher | Lock `expense_vouchers` row `FOR UPDATE`, require `status = 'approved'`, enforce unique `idempotency_key` and `idx_fin_acct_tx_source_unique`. |
| Generic `journal_reversal` bypassing transfer/expense sub-ledgers | Block `source_type IN ('transfer', 'expense')` from generic `requestJournalReversal()` in `accountingRepository.ts` (matching `'opening_balance'` guard at line 906) and require dedicated transfer/expense reversal workflows. |
| Expense recognized before payment execution | Keep approval separate from payout; post `DR Expense / CR Cash/Bank/MFS` strictly during payment execution. |
| Overdraft bypass via `allow_negative_balance` misconfig | Default `allow_negative_balance = FALSE`; check explicitly inside locked transaction and log warning audit event if negative balance occurs on an opted-in account. |
| Attachment upload `413 Payload Too Large` | Add expense attachment upload path to `server/app.ts:51` bypass regex and attach `express.json({ limit: '8mb' })` locally on that route. |
| Opening balance double-counting | Always query `SUM(financial_account_transactions.amount)` / `v_financial_account_balances`; never add `financial_accounts.opening_balance`. |
| Hard deletion of historical vouchers/categories/attachments | Block `DELETE` via DB triggers; use `'inactive'` / `'cancelled'` / `'reversed'` / `archived_at`. |

---

## 14. Exact Existing Files to Modify (in Stage 6D Parts 2–7)

- `server/app.ts` — Add expense attachment upload route pattern to the `1mb` JSON parser bypass at line 51.
- `shared/schemas/finance.ts` — Add Stage 6D enums (transfer/expense statuses, reversal request types if added) and Zod schemas.
- `server/repositories/accountingRepository.ts`:
  - Extend `nextAccountingSequence` prefix union with `'TRF' | 'EXP'`.
  - Dispatch `'account_transfer'`, `'expense_payment'` (and reversal types) in `decideApprovalRequest()` + rejection hooks.
  - Guard `requestJournalReversal()` against reversing `'transfer'` / `'expense'` journals directly via generic reversal.
  - Add `expenseCategoryId` optional support to `postJournalEntryTx` / `getJournalEntryDetail`.
  - Add `stage6d` summary block to `getAccountingOverview()`.
- `server/lib/financeAccounting.ts` — Add optional `expenseCategoryId` on `JournalLineCandidate` / `ValidatedJournalLine` (preserving backward compatibility).
- `server/routes/finance.routes.ts` — Mount `financeTransferExpenseRouter`.
- `server/lib/accessControl.ts` & `server/routes/reports.routes.ts` — Optional expense & transfer export datasets.
- `src/components/finance/types.ts` — Add Stage 6D TypeScript types & extend `AccountingOverviewData`.
- `src/components/finance/FinanceOverviewPanel.tsx` — Extend `OverviewTargetTab` and render Stage 6D summary cards.
- `src/components/finance/FinancialAccountsPanel.tsx` — Optional **Transfer Funds** shortcut button.
- `src/components/finance/FinanceView.tsx` — Add `transfers` and `expenses` tabs (and `expense-categories` / reports integration) preserving state-based navigation.

---

## 15. Proposed New Files (in Stage 6D Parts 2–7)

- `server/db/migrations/016_account_transfers_expenses.sql` (Part 2)
- `server/lib/migration016.test.ts` (Part 2)
- `server/lib/financeTransfersExpenses.ts` (pure business rules, RBAC matrix, journal builders, lifecycle guards) (Part 3)
- `server/lib/financeTransfersExpenses.test.ts` (Part 3)
- `server/services/financeTransferService.ts` (Part 3)
- `server/services/financeExpenseService.ts` (Part 4)
- `server/routes/financeTransferExpense.routes.ts` (Part 5)
- `src/components/finance/AccountTransfersPanel.tsx` (Part 6)
- `src/components/finance/ExpensesPanel.tsx` (Part 6)
- `src/components/finance/ExpenseCategoriesPanel.tsx` (Part 6 — or embedded sub-tab inside `ExpensesPanel.tsx`)
- `server/lib/financeStage6dIntegration.test.ts` (Part 7)

---

## 16. Recommended Implementation Sequence for Parts 2–7

- **Part 2 — Database Foundation:** Create `016_account_transfers_expenses.sql` (`expense_categories`, `journal_entry_lines.expense_category_id`, `account_transfers`, `expense_vouchers`, `expense_attachments`, RBAC permissions & grants, request_type constraint update for transfer/expense reversals, triggers & indexes) + `migration016.test.ts`.
- **Part 3 — Account Transfers Engine:** Create pure helper `financeTransfersExpenses.ts` (transfer + expense rules, journal builders, dual-key RBAC), `financeTransferService.ts`, and wire transfer approval/rejection/reversal execution in `accountingRepository.ts`.
- **Part 4 — Expense Categories, Vouchers, Attachments & Payout Engine:** Create `financeExpenseService.ts` (category CRUD, voucher draft/submit/approve/pay/cancel/reverse, `BYTEA` attachment upload/download/archive reusing `uploadValidation.ts`), wire `postJournalEntryTx` `expenseCategoryId` and expense approval/rejection/reversal execution, and guard generic `requestJournalReversal()`.
- **Part 5 — API Routes, Validation & Reporting:** Add Zod schemas in `shared/schemas/finance.ts`, create `financeTransferExpense.routes.ts` (with local `8mb` JSON parser on attachment upload + `server/app.ts` bypass), mount in `finance.routes.ts`, extend `getAccountingOverview()` and optional expense/transfer report endpoints.
- **Part 6 — Frontend UI Integration:** Create `AccountTransfersPanel.tsx` and `ExpensesPanel.tsx` (categories, vouchers, attachment upload/download, approval submission, payout execution, reversal requests, expense reports), wire into `FinanceView.tsx` and `FinanceOverviewPanel.tsx`.
- **Part 7 — Final Integration, Regression Fixes & Completion Report:** Cross-service invariant & SQL contract audit, regression tests, TypeScript/lint/build verification, Playwright API smoke tests, and `STAGE_6D_PART7_FINAL_IMPLEMENTATION_REPORT.md` (explicitly noting live PostgreSQL status).

---

*Stage 6D Part 1 inspection complete. No code, migrations, dependencies, or database records were modified. Awaiting Stage 6D Part 2.*
