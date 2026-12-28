# SCHOOL MONITOR — STAGE 6A
## Finance Accounting Subsystem: Architecture, Gap Analysis & Implementation Blueprint

- **Document Status:** Architecture & Planning Only (no code, migration, config, dependency, or DB changes made)
- **Date:** 2026-12-28
- **Master Specification Status:** `NOT FOUND IN PROJECT` (verified by repository search; only `README.md` and `docs/audit/*` exist)
- **Baseline:** Provisional Requirements Baseline supplied in Stage 6A prompt
- **Database Environment Status:** PostgreSQL `UNAVAILABLE` (all existing SQL/code observations are verified from source only, not live execution)
- **Migrations Policy:** Forward-only. Existing migrations `001`–`013` are immutable and remain untouched.

> **Convention throughout this document:**
> - **[EXISTING]** denotes tables, columns, permissions, endpoints, or UI elements confirmed directly in repository source files.
> - **[PROPOSED]** denotes net-new schema, permissions, endpoints, workflows, or UI views designed for Stage 6B+.

---

## 1. Existing Implementation Inventory

### 1.1 Database Schema & Migrations

| File | Finance-Relevant Objects **[EXISTING]** | Key Integrity & Gaps Observed in Source |
| --- | --- | --- |
| `server/db/migrations/002_users_rbac_audit.sql` | `roles` (`admin`, `principal`, `teacher`, `accountant`, `staff`, `student`, `parent`), `permissions`, `role_permissions`, `audit_logs` | Role catalog has a CHECK restricting role codes to the 7 system roles (`002:40-42`). `finance.read` and legacy `finance.write` seeded here. |
| `server/db/migrations/008_fees_finance.sql` | `finance_sequences`, `fee_categories`, `fee_structures`, `student_fee_invoices`, `student_fee_invoice_items`, `fee_waivers`, `fee_payments`, `finance_ledger_entries`; 6 granular permissions (`finance.structures.manage`, `finance.invoices.manage`, `finance.payments.record`, `finance.waivers.manage`, `finance.payments.refund`, `finance.reports.read`) | Monetary columns use `NUMERIC(12,2)`. Invoices enforce equation CHECKs (`net_amount = subtotal_amount - discount_amount`, `balance_amount = net_amount - paid_amount`), `UNIQUE (student_id, academic_year_id, LOWER(billing_period)) WHERE status <> 'cancelled'`. **`fee_payments.invoice_id` is `NOT NULL`**, preventing multi-invoice payments. No receipts table, allocations table, credit wallets, financial accounts, transfers, expenses, refunds, reconciliations, approvals, or batch imports. `finance_ledger_entries` is a single-entry student sub-ledger, not a double-entry general ledger. |
| `server/db/migrations/009_library.sql` | `library_fines.finance_invoice_id UUID REFERENCES student_fee_invoices(id) ON DELETE SET NULL` (`009:259`) | Library fines bridge into student invoices via `forwardFineToFinance` (`libraryRepository.ts:708-765`) calling `createInvoiceTx`. |
| `server/db/migrations/012_reports_settings.sql` | `school_settings` singleton (`currency_code`, `currency_symbol`, `timezone`, `date_format`), `reports.export`, `export_audit_logs` | Provides currency metadata consumed by `FinanceView.tsx`. |
| `server/db/migrations/013_stage5_integrity_and_rbac_hardening.sql` | `trg_finance_ledger_immutable`, `finance_ledger_single_sided_nonzero` (`CHECK ... NOT VALID`), `trg_audit_logs_immutable`, explicit `admin` grant for `reports.export` | Append-only DB protection added in Stage 5; `NOT VALID` CHECK awaits live staging audit of historical rows before `VALIDATE CONSTRAINT`. |

### 1.2 Backend Code & Validation

| File | Current Implementation **[EXISTING]** | Key Observations |
| --- | --- | --- |
| `shared/schemas/finance.ts` | Zod schemas: `createFeeCategorySchema`, `createFeeStructureSchema`, `createSingleInvoiceSchema`, `generateBulkInvoicesSchema`, `applyWaiverSchema`, `recordPaymentSchema`, `reversePaymentSchema`, `cancelInvoiceSchema`, `listInvoicesQuerySchema`. Enums: `FEE_FREQUENCIES`, `INVOICE_STATUSES`, `PAYMENT_METHODS` (`cash`, `bank_transfer`, `cheque`, `card`, `mobile_money`, `other`), `WAIVER_TYPES`. | No edit/archive schemas, no allocation/wallet/account/transfer/expense/refund/reconciliation/approval/import schemas. |
| `server/lib/money.ts` | Exact `BigInt` minor-unit helpers (`toMinorUnits`, `fromMinorUnits`, `minorUnitsToNumber`, `addMoney`, `subtractMoney`, `sumMoney`, `compareMoney`, `maxZeroMoney`, `formatPgNumeric`). | Unit-tested in Stage 5 (2 decimal places). Reusable for all Stage 6B+ accounting math. |
| `server/lib/accessControl.ts` | `canViewAllFeeStructures`, `EXPORT_DATASET_PERMISSIONS` (`invoices`/`payments` -> `finance.reports.read`). | No maker/checker helper yet. |
| `server/repositories/financeRepository.ts` | `nextSequence('INV' \| 'RCP')`, `buildFinanceOwnershipClause`, `listFeeCategories`, `createFeeCategory`, `listFeeStructures`, `createFeeStructure`, `createInvoiceTx`, `createSingleInvoice`, `generateBulkClassInvoices` (advisory lock + `SAVEPOINT bulk_inv_sp`), `listInvoices`, `getInvoiceDetail`, `applyFeeWaiver`, `recordFeePayment` (syncs `library_fines` to `'settled'`), `reverseFeePayment` (restores `'overdue'`/`'unpaid'` and reopens `library_fines` to `'invoiced'`), `cancelInvoice` (blocks zero-balance cancel), `getFinanceSummaryReport`. | Minor cleanup noted: `cancelInvoice` line 963 passes `Number(inv.balance_amount)` (safe because `cancelBalanceMinor > 0n`, should switch to `fromMinorUnits` for style consistency). Single-invoice-only payment FK. `listInvoices`/`getInvoiceDetail` enforce student/parent ownership. |
| `server/routes/finance.routes.ts` | Mounted at `/api/finance` (`server/routes/index.ts:33`). Endpoints: `GET/POST /categories`, `GET/POST /structures`, `GET /reports/summary`, `GET/POST /invoices`, `POST /invoices/bulk`, `GET /invoices/:id`, `POST /invoices/:id/waivers`, `POST /invoices/:id/cancel`, `POST /payments`, `POST /payments/:id/reverse`. | Enforces `requireAuth`, `requirePermission`, `canViewAllFeeStructures` on `/categories` & `/structures`, and Zod validation on `academicYearId`. |
| `server/routes/reports.routes.ts` | `GET /api/reports/overview` (sums non-cancelled invoices) and `GET /api/reports/export/:dataset` (`invoices`, `payments`, 5,000-row cap, CWE-1236 formula neutralization). | **Important compatibility coupling:** `reports.routes.ts:183` uses `INNER JOIN student_fee_invoices i ON i.id = p.invoice_id`. Any change making `fee_payments.invoice_id` nullable **must** update that join to `LEFT JOIN`. |
| `server/app.ts` | Default JSON body limit `1mb` (`app.ts:49`). Pattern for larger uploads uses route-scoped `express.json({ limit: '8mb' })` (`students.routes.ts:64`, `staff.routes.ts:51`). | Relevant for expense supporting document uploads (`BYTEA`) and CSV import payloads. |
| `package.json` | Dependencies: `express@5`, `pg@8`, `zod@4`, `react@19`, `lucide-react`, `tailwindcss@4`, `tsx`. **No CSV/XLSX parser library installed.** | Recommend zero-dependency strict RFC-4180 CSV parser for initial batch import; defer XLSX until a maintained package is approved. |

### 1.3 Frontend & Tests

| File | Current Implementation **[EXISTING]** | Key Observations |
| --- | --- | --- |
| `src/components/AppShell.tsx` | Single Finance nav entry (`FINANCE_NAV`: `{ key: 'finance', label: 'Fees & finance', permission: 'finance.read' }`, `AppShell.tsx:95-97`). | Sub-navigation uses horizontal tabs inside `FinanceView.tsx`. |
| `src/components/finance/FinanceView.tsx` | 3 tabs: `invoices` (`Invoices & payments` / `My fee invoices`), `structures` (`Categories & structures`), `reports` (`Reports & ledger`). Uses `formatCurrency` with `currencySymbol` from `GET /api/settings`. Has bulk generate form, invoice detail drawer/card, record payment form, apply waiver form, reverse payment modal, `window.print()` button. | Missing UI for: single invoice creation, invoice cancel button, category/structure edit/archive, dedicated printable dual receipts, allocations, wallets, accounts, transfers, expenses, refunds, reconciliation, batch import, approval queue, date-range reports. |
| `tests/e2e/finance.spec.ts` | 3 unauthenticated/CSRF API smoke tests covering existing `/api/finance/*` routes. | No DB-backed integration/concurrency/IDOR tests executed yet (PostgreSQL unavailable). |

---

## 2. Provisional Requirements Matrix

> **Note:** Because the original master specification is **`NOT FOUND IN PROJECT`**, the table below classifies the **24-item Provisional Requirements Baseline** from the Stage 6A brief.

| # | Provisional Requirement | Classification | Evidence / Exact Gap |
| --- | --- | --- | --- |
| 1 | Fee categories and class fee structures | `PARTIALLY IMPLEMENTED` | `GET/POST /categories` & `/structures` exist; missing `PATCH`/edit, archive, and UI controls for updating/archiving. |
| 2 | Student invoices | `ALREADY IMPLEMENTED` | `student_fee_invoices` + `student_fee_invoice_items` with equation CHECKs, unique period index, listing, detail view. (Invoice cancel UI button missing; overdue status computed only on reversal/report filter.) |
| 3 | Single and bulk invoicing | `PARTIALLY IMPLEMENTED` | Both `POST /invoices` and `POST /invoices/bulk` exist (with Stage 5 advisory lock & savepoints); **single-invoice creation UI is missing** in `FinanceView.tsx`. |
| 4 | Manual payment collection | `ALREADY IMPLEMENTED` | `POST /payments` with row-locked invoice balance validation and `payment_method` enum. (Missing link to an actual `financial_account`.) |
| 5 | Partial payments | `ALREADY IMPLEMENTED` | `recordFeePayment` allows any `0 < amount <= balance_amount`, transitions invoice to `'partial'`. |
| 6 | Multiple payments against invoices | `ALREADY IMPLEMENTED` | Multiple `fee_payments` rows allowed per `invoice_id`. |
| 7 | Payment allocation across multiple invoices | `MISSING` | `fee_payments.invoice_id` is single `NOT NULL` FK; no `payment_allocations` table. |
| 8 | Explicit category-wise allocations | `MISSING` | No `payment_allocation_items` or link to `student_fee_invoice_items`/`fee_categories`. |
| 9 | Distinct institutional and student/guardian receipts | `MISSING` | Only `fee_payments.receipt_number` exists; no separate receipt records for `student_guardian` vs `institutional_office`. |
| 10 | Receipt numbering and printable receipts | `PARTIALLY IMPLEMENTED` | Sequential `RCP-YYYY-000001` exists (`finance_sequences`), but only `window.print()` of invoice card exists — no dedicated printable receipt template, signature blocks, or reprint log. |
| 11 | Credit wallet | `MISSING` | No wallet account or transaction-history tables. |
| 12 | Overpayment management | `MISSING` | `recordFeePayment` strictly rejects `amount > balance_amount` (`400 PAYMENT_EXCEEDS_BALANCE`). |
| 13 | Cash, bank, and MFS accounts | `MISSING` | Only free-enum `payment_method` exists; no `financial_accounts` entity or balances. |
| 14 | Account-to-account transfers | `MISSING` | No transfer tables, approval flow, or reversal logic. |
| 15 | Expense categories and expense vouchers | `MISSING` | No expense categories, vouchers, supporting docs, or payout tracking. |
| 16 | Expense approval workflows | `MISSING` | No approval queue or state machine for expenses. |
| 17 | Refunds and payment reversals | `PARTIALLY IMPLEMENTED` | Full payment reversal (`POST /payments/:id/reverse`) exists and preserves historical rows; **missing** partial reversals, cash-out refund records linked to accounts, allocation reversals, credit refunds, expense reversals, and transfer reversals. |
| 18 | Append-only financial ledger | `PARTIALLY IMPLEMENTED` | `finance_ledger_entries` has `trg_finance_ledger_immutable` (`013`), **but** is single-entry student sub-ledger only — lacks double-entry general ledger (`journal_entries` + `journal_entry_lines`) and balanced-entry enforcement. (`013` CHECK is `NOT VALID` until DB backfill audit.) |
| 19 | Account reconciliation | `MISSING` | No reconciliation sessions, statement balances, discrepancy items, or adjustment workflows. |
| 20 | Maker/checker authorization | `MISSING` | Both `accountant` and `principal` execute waivers directly; no generic approval request engine or self-approval prohibition (`requested_by <> decided_by`). |
| 21 | Financial reports | `PARTIALLY IMPLEMENTED` | `GET /api/finance/reports/summary` provides overall billed/collected/outstanding + method totals + recent 100 ledger rows, and Module 11 exports `invoices`/`payments` CSV. Missing date-range filters, category/class/account/expense/refund reports, trial balance, cashbook, wallet aging, and ledger exports. |
| 22 | Batch payment import | `MISSING` | No CSV import, column mapping, dry-run preview, row error log, approval, or idempotent batch commit. |
| 23 | Financial audit trails | `NEEDS VERIFICATION` | Code calls `writeAuditLog` inside every mutating `financeRepository.ts` transaction and `013` adds `trg_audit_logs_immutable`. Requires live PostgreSQL test and extension to all new Stage 6B+ mutations. |
| 24 | Student/guardian financial privacy | `NEEDS VERIFICATION` | Code enforces `buildFinanceOwnershipClause` on `/invoices` & `/invoices/:id` and `canViewAllFeeStructures` on `/categories` & `/structures` (Stage 5). Requires authenticated multi-role IDOR tests against PostgreSQL and extension to new receipts/wallets/refunds endpoints. |

**Baseline Totals (24 items):** `ALREADY IMPLEMENTED: 3` | `PARTIALLY IMPLEMENTED: 6` | `MISSING: 13` | `NEEDS VERIFICATION: 2`

---

## 3. Accounting Model Recommendation

### 3.1 Core Architectural Decision: Hybrid Coexistence (Operational Sub-Ledger + True Double-Entry General Ledger)

Rather than discarding `008_fees_finance.sql` or building a parallel duplicate finance system, School Monitor should evolve into a **single authoritative, double-entry General Ledger backed by operational sub-ledgers**:

1. **Preserve all existing operational tables (`008`)** as the historical record: `fee_categories`, `fee_structures`, `student_fee_invoices`, `student_fee_invoice_items`, `fee_waivers`, `fee_payments`, `finance_sequences`.
2. **Preserve `finance_ledger_entries` (`008` + `013` immutability trigger)** as a **legacy/frozen read-only student statement history** once double-entry journal posting is active (dual-write during a short transition window only if needed by existing reports; recommended: keep reading historical pre-cutover rows via a unified view or backfill a summarized/per-row journal bridge in migration `017` after staging audit).
3. **Adopt a compact Double-Entry General Ledger** (`ledger_accounts`, `journal_entries`, `journal_entry_lines`) specifically tailored for a school ERP — **no multi-currency, no tax-engine bloat, no inventory COGS** unless stakeholders request them.
4. **Extend `fee_payments` in place** (make `invoice_id` nullable for multi-invoice/wallet-only payments while keeping it populated for single-invoice backward compatibility) rather than creating a second competing payment table.
5. **Maintain derived/cached balances only where justified for locking & query speed**, backed by immutable transaction logs and SQL reconciliation checks:
   - `student_fee_invoices.paid_amount` & `balance_amount`: retained for fast invoice listing and `FOR UPDATE` locking, reconciled against active `payment_allocations` + `wallet_applications`.
   - `student_credit_wallets`: **no mutable balance column as source of truth** (balance computed from `SUM(signed_amount)` on immutable `credit_wallet_transactions`; optional cached column rejected to eliminate drift risk, or materialized only via view).
   - `financial_accounts`: balance computed strictly from `opening_balance + SUM(signed_amount)` on immutable `financial_account_transactions` (with a row lock on `financial_accounts` during debits to enforce non-negative cash/MFS/bank overdraft rules!).

### 3.2 Evaluation & Justification of Proposed Entities

Every requested entity was evaluated against the existing schema — **no gratuitous tables are included**:

| Proposed Entity | Needed? | Architectural Justification |
| --- | --- | --- |
| `ledger_accounts` (Chart of Accounts) | **YES** | Required for true double-entry posting, trial balance, and mapping fee categories/financial accounts/expenses to standard Assets/Liabilities/Equity/Revenue/Expense accounts. |
| `fiscal_periods` | **YES (lightweight)** | Prevents silent backdating into closed months/years; integrates cleanly with `academic_years`. |
| `journal_entries` + `journal_entry_lines` | **YES** | Core append-only, balanced double-entry General Ledger replacing the single-entry limitation of `finance_ledger_entries` going forward. |
| `financial_accounts` | **YES** | Replaces the flat `payment_method` enum with real Cash/Bank/MFS accounts linked 1:1 to an Asset `ledger_account`. |
| `financial_account_transactions` | **YES** | Append-only cash/bank/MFS movement ledger enabling accurate account statements and bank reconciliation without scanning unrelated tables. |
| `account_transfers` | **YES** | Explicit header linking source account, destination account, approval status, reversal link, and journal entry. |
| `fee_payments` (extend existing) | **EXTEND** | Reuse existing table (`invoice_id` nullable; add `financial_account_id`, `idempotency_key`, `unallocated_amount`, `payment_source`, `payer_name`, `payer_type`, `approval_request_id`). Avoids duplicating payment records. |
| `payment_allocations` | **YES** | Connects one `fee_payment` to 1..N `student_fee_invoices`, enabling multi-invoice payments, unallocated remainder tracking, and allocation-level reversals. |
| `payment_allocation_items` | **YES** | Connects a `payment_allocation` to explicit `student_fee_invoice_items` / `fee_categories`, satisfying category-wise collection reporting and targeted partial reversals. *(Separate from `payment_allocations` because an invoice has multiple fee line items.)* |
| `receipts` + `receipt_print_logs` | **YES** | Two distinct receipt **records** per payment (`student_guardian` vs `institutional_office`), each with its own sequential number, issuance snapshot, void/reversed state, and reprint audit log. |
| `student_credit_wallets` + `credit_wallet_transactions` | **YES** | One wallet header per student (locking target & owner link) + immutable transaction ledger (overpayment credit, manual adjustment, invoice application, credit refund, reversal). No mutable source-of-truth balance column. |
| `expense_categories` + `expense_vouchers` + `expense_attachments` | **YES** | Full expense lifecycle separate from student invoicing. `expense_approvals` is folded into the **unified `finance_approval_requests` table** instead of building a duplicate approval table! |
| `finance_refunds` | **YES** | Distinct cash-out/credit-out refund records (full/partial invoice payment refund or credit wallet refund) referencing original payment/wallet + payout `financial_account` + approval. |
| `finance_reversals` | **OPTIONAL — REJECT AS SEPARATE GOD TABLE** | Rather than a polymorphic `finance_reversals` table with weak FKs, each reversible domain (`fee_payments`, `payment_allocations`, `account_transfers`, `expense_vouchers`, `journal_entries`) stores explicit self-referencing `reversed_by_id` / `reversal_of_id` or status + mandatory reason, and posts a reversing `journal_entry` with `reversal_of_entry_id`. Stronger referential integrity! |
| `reconciliation_sessions` + `reconciliation_items` | **YES** | Tracks statement date, expected book balance, statement balance, variance, item-by-item matching/discrepancies, and approved adjusting entries (replaces generic `reconciliation_adjustments` by linking approved discrepancy items directly to an adjusting `journal_entry_id`). |
| `finance_approval_requests` | **YES (unified)** | Single reusable maker/checker queue for waivers, refunds, reversals, credit adjustments, transfers, expenses, reconciliation adjustments, and batch imports — enforcing `requested_by <> decided_by` at DB level! Replaces separate `expense_approvals`, `transfer_approvals`, etc. |
| `payment_import_batches` + `payment_import_rows` | **YES** | Stores uploaded CSV metadata, SHA-256 file hash (idempotency), dry-run status, approval link, and row-level validation/error/committed-payment outcomes (`payment_import_rows` serves both staging preview and error log — avoids a redundant `batch_import_errors` table). |

---

## 4. Proposed Database Schema

All monetary columns use **`NUMERIC(14, 2)`** for new accounting aggregates (`journal_entry_lines`, `financial_accounts.opening_balance`, `reconciliation_sessions`) and **`NUMERIC(12, 2)`** for transactional rows matching `008` (or standardized `NUMERIC(14, 2)` on all new tables for generous institutional headroom without precision loss). All PKs use `UUID DEFAULT gen_random_uuid()`. All historical records use `ON DELETE RESTRICT` (never `CASCADE` on financial facts). All timestamps use `TIMESTAMPTZ NOT NULL DEFAULT NOW()`; business dates use `DATE`.

### 4.1 Chart of Accounts & Fiscal Periods

#### `ledger_accounts` **[PROPOSED]**
- **Purpose:** Hierarchical Chart of Accounts for double-entry posting.
- **PK:** `id UUID`
- **Columns:** `code TEXT NOT NULL`, `name TEXT NOT NULL`, `account_type TEXT NOT NULL` (`'asset' | 'liability' | 'equity' | 'revenue' | 'expense'`), `normal_balance TEXT NOT NULL` (`'debit' | 'credit'`), `parent_id UUID NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT`, `is_system BOOLEAN NOT NULL DEFAULT FALSE`, `is_control_account BOOLEAN NOT NULL DEFAULT FALSE` (blocks direct manual journal postings on AR/Cash/Wallet control accounts), `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `description TEXT NULL`, `created_by UUID REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ`.
- **Unique:** `UNIQUE (LOWER(code))`.
- **CHECK:** `(account_type IN ('asset','expense') AND normal_balance = 'debit') OR (account_type IN ('liability','equity','revenue') AND normal_balance = 'credit')`.
- **Indexes:** `(account_type, is_active)`, `(parent_id)`.
- **Audit / Deletion:** Audited on create/update/deactivate; `ON DELETE RESTRICT` everywhere; no hard delete.

**Default Seeded System Accounts (immutable codes):**
- `1000` Cash on Hand (Asset, control) — parent for cash `financial_accounts`
- `1010` Bank Accounts (Asset, control) — parent for bank `financial_accounts`
- `1020` Mobile Financial Services / MFS (Asset, control) — parent for MFS `financial_accounts`
- `1100` Student Accounts Receivable (Asset, control)
- `1150` Unallocated Payment Clearing (Liability/Suspense? Classified under `2100` below so credit balances are natural)
- `2100` Unallocated Student Receipts / Clearing (Liability, control)
- `2200` Student Credit Wallet Liability (Liability, control)
- `2300` Refunds Payable (Liability, control) — used when refund approved before cash payout (if two-step)
- `3000` Institutional Opening Equity / Retained Fund (Equity)
- `4000` Fee Revenue (Revenue) — default fallback; each `fee_categories` row optionally maps to a `4xxx` sub-account (`4010 Tuition`, `4020 Admission`, `4030 Exam`, `4040 Transport`, `4050 Library Fines`, etc.)
- `4900` Waivers & Scholarships (Contra-Revenue? Stored as `expense` `5900` or dedicated `revenue` adjustment with explicit debit posting — recommend **`5900` Fee Waivers & Scholarships (Expense)** so `normal_balance` CHECK stays strictly consistent!)
- `5000` Operating Expenses (Expense) — parent for `expense_categories`
- `5800` Reconciliation Variance / Cash Over-Short (Expense)

#### `fiscal_periods` **[PROPOSED]**
- **Purpose:** Date-bounded accounting periods preventing accidental posting into closed months/years.
- **PK:** `id UUID`
- **Columns:** `code TEXT NOT NULL` (e.g. `2026-01`), `name TEXT NOT NULL`, `academic_year_id UUID NULL REFERENCES academic_years(id) ON DELETE RESTRICT`, `start_date DATE NOT NULL`, `end_date DATE NOT NULL`, `status TEXT NOT NULL DEFAULT 'open'` (`'open' | 'soft_closed' | 'closed'`), `closed_at TIMESTAMPTZ NULL`, `closed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ`.
- **Unique:** `UNIQUE (LOWER(code))`, plus `EXCLUDE USING gist (daterange(start_date, end_date, '[]') WITH &&)` (requires `btree_gist` — evaluate privilege in staging; fallback: advisory-lock overlap check in service layer matching `academicsService.ts`!).
- **CHECK:** `end_date >= start_date`, `status IN ('open','soft_closed','closed')`.
- **Indexes:** `(start_date, end_date)`, `(status)`.

### 4.2 Double-Entry General Ledger

#### `journal_entries` **[PROPOSED]**
- **Purpose:** Append-only journal header linking every financial event to balanced debit/credit lines.
- **PK:** `id UUID`
- **Columns:** `entry_number TEXT NOT NULL UNIQUE` (`JV-YYYY-000001`), `entry_date DATE NOT NULL`, `fiscal_period_id UUID NOT NULL REFERENCES fiscal_periods(id) ON DELETE RESTRICT`, `source_type TEXT NOT NULL` (`'invoice' | 'waiver' | 'invoice_cancel' | 'payment' | 'allocation' | 'wallet_credit' | 'wallet_apply' | 'wallet_adjust' | 'refund' | 'transfer' | 'expense' | 'reconciliation_adj' | 'opening_balance' | 'legacy_bridge' | 'manual_reversal'`), `source_id UUID NOT NULL`, `description TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'posted'` (`'posted'`), `reversal_of_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `idempotency_key TEXT NULL UNIQUE`, `created_by UUID REFERENCES users(id) ON DELETE SET NULL`, `approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **Unique:** `UNIQUE (entry_number)`, `UNIQUE (idempotency_key)` (when non-null), partial unique `UNIQUE (reversal_of_entry_id) WHERE reversal_of_entry_id IS NOT NULL` (prevents reversing the same journal twice!).
- **Indexes:** `(entry_date DESC)`, `(source_type, source_id)`, `(fiscal_period_id, entry_date)`.
- **Triggers:** `BEFORE UPDATE OR DELETE` immutability trigger (exceptions forbidden — corrections must post a new reversing entry); `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` checking `SUM(debit_amount) = SUM(credit_amount)` and `COUNT(*) >= 2` and `SUM(debit_amount) > 0` at `COMMIT`!
- **Audit / Deletion:** Immutable; `ON DELETE RESTRICT`.

#### `journal_entry_lines` **[PROPOSED]**
- **Purpose:** Individual debit or credit line belonging to a `journal_entries` header.
- **PK:** `id UUID`
- **Columns:** `journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `line_number SMALLINT NOT NULL`, `ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT`, `debit_amount NUMERIC(14,2) NOT NULL DEFAULT 0`, `credit_amount NUMERIC(14,2) NOT NULL DEFAULT 0`, `student_id UUID NULL REFERENCES students(id) ON DELETE RESTRICT`, `financial_account_id UUID NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `fee_category_id UUID NULL REFERENCES fee_categories(id) ON DELETE RESTRICT`, `expense_category_id UUID NULL REFERENCES expense_categories(id) ON DELETE RESTRICT`, `memo TEXT NULL`.
- **Unique:** `UNIQUE (journal_entry_id, line_number)`.
- **CHECK:** `((debit_amount > 0 AND credit_amount = 0) OR (credit_amount > 0 AND debit_amount = 0))`, `debit_amount >= 0`, `credit_amount >= 0`, `line_number > 0`.
- **Indexes:** `(ledger_account_id, journal_entry_id)`, `(student_id) WHERE student_id IS NOT NULL`, `(financial_account_id) WHERE financial_account_id IS NOT NULL`, `(fee_category_id) WHERE fee_category_id IS NOT NULL`.
- **Triggers:** `BEFORE UPDATE OR DELETE` immutability trigger.

### 4.3 Financial Accounts & Transfers

#### `financial_accounts` **[PROPOSED]**
- **Purpose:** Physical cash boxes, bank accounts, and Mobile Financial Service (MFS: bKash/Nagad/Rocket/etc.) wallets.
- **PK:** `id UUID`
- **Columns:** `code TEXT NOT NULL`, `name TEXT NOT NULL`, `account_type TEXT NOT NULL` (`'cash' | 'bank' | 'mfs'`), `ledger_account_id UUID NOT NULL UNIQUE REFERENCES ledger_accounts(id) ON DELETE RESTRICT`, `provider_name TEXT NULL` (e.g. bank or MFS name), `account_number_masked TEXT NULL` (**never store raw bank PINs/secrets; mask display**), `branch_name TEXT NULL`, `opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0`, `opening_balance_date DATE NOT NULL`, `allow_negative_balance BOOLEAN NOT NULL DEFAULT FALSE`, `status TEXT NOT NULL DEFAULT 'active'` (`'active' | 'inactive' | 'archived'`), `created_by UUID REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
- **Unique:** `UNIQUE (LOWER(code))`, `UNIQUE (ledger_account_id)`.
- **CHECK:** `opening_balance >= 0`, `account_type IN ('cash','bank','mfs')`, `status IN ('active','inactive','archived')`.
- **Status Transitions:** `active -> inactive -> archived` (never delete if transactions exist).

#### `financial_account_transactions` **[PROPOSED]**
- **Purpose:** Append-only sub-ledger of every cash/bank/MFS inflow and outflow for fast balance calculation and bank reconciliation.
- **PK:** `id UUID`
- **Columns:** `financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `transaction_date DATE NOT NULL`, `direction TEXT NOT NULL` (`'inflow' | 'outflow'`), `amount NUMERIC(14,2) NOT NULL`, `source_type TEXT NOT NULL` (`'opening_balance' | 'payment' | 'payment_reversal' | 'refund' | 'transfer_out' | 'transfer_in' | 'transfer_reversal' | 'expense_payment' | 'expense_reversal' | 'reconciliation_adj'`), `source_id UUID NOT NULL`, `external_reference TEXT NULL`, `description TEXT NOT NULL`, `recorded_by UUID REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **Unique:** `UNIQUE (financial_account_id, source_type, source_id)` (prevents duplicate account posting for the same source operation!).
- **CHECK:** `amount > 0`, `direction IN ('inflow','outflow')`.
- **Indexes:** `(financial_account_id, transaction_date DESC, created_at DESC)`, `(source_type, source_id)`.
- **Triggers:** `BEFORE UPDATE OR DELETE` immutability trigger.

#### `account_transfers` **[PROPOSED]**
- **Purpose:** Inter-account movements (e.g., Cash Box -> Bank Deposit, MFS -> Bank Settlement).
- **PK:** `id UUID`
- **Columns:** `transfer_number TEXT NOT NULL UNIQUE` (`TRF-YYYY-000001`), `from_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `to_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `amount NUMERIC(14,2) NOT NULL`, `transfer_date DATE NOT NULL`, `reference_number TEXT NULL`, `reason TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'pending_approval'` (`'pending_approval' | 'completed' | 'rejected' | 'reversed'`), `approval_request_id UUID NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE SET NULL`, `reversal_reason TEXT NULL`, `requested_by UUID REFERENCES users(id) ON DELETE SET NULL`, `completed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `reversed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `completed_at TIMESTAMPTZ NULL`, `reversed_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ`.
- **CHECK:** `from_account_id <> to_account_id`, `amount > 0`, `status IN ('pending_approval','completed','rejected','reversed')`.
- **Status Transitions:** `pending_approval -> completed | rejected`; `completed -> reversed` (requires approved reversal + reversing journal + opposite account transactions).
- **Indexes:** `(status, transfer_date DESC)`, `(from_account_id)`, `(to_account_id)`.

### 4.4 Payments, Allocations & Dual Receipts

#### Extensions to Existing `fee_payments` **[EXISTING -> EXTEND IN `014`]**
- Keep all existing columns intact!
- `ALTER COLUMN invoice_id DROP NOT NULL` (nullable for multi-invoice or wallet-only payments; single-invoice legacy payments continue populating it for backward compatibility).
- Add columns (all additive & nullable or defaulted):
  - `financial_account_id UUID NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT` (nullable for historical `008` rows; required at API layer for all new cash/bank/MFS payments).
  - `unallocated_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unallocated_amount >= 0)` (tracks portion not yet allocated to an invoice/wallet).
  - `credited_to_wallet_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (credited_to_wallet_amount >= 0)` (portion transferred to student credit wallet).
  - `refunded_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0)` (cumulative cash/bank/MFS refunds issued against this payment).
  - `payment_source TEXT NOT NULL DEFAULT 'manual'` (`'manual' | 'batch_import' | 'wallet_settlement'`).
  - `payer_name TEXT NULL`, `payer_relation TEXT NULL`.
  - `idempotency_key TEXT NULL` (unique when non-null).
  - `import_batch_id UUID NULL REFERENCES payment_import_batches(id) ON DELETE RESTRICT`.
  - `journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`.
- Add `CHECK`: `status IN ('completed', 'partially_reversed', 'reversed')` (extend existing `CHECK` carefully via drop-and-add in `014` — additive enum expansion, safe for existing rows).
- Add `CHECK`: `refunded_amount <= amount`, `unallocated_amount + credited_to_wallet_amount <= amount`.
- Add **Unique Index:** `UNIQUE (idempotency_key) WHERE idempotency_key IS NOT NULL`; plus partial duplicate guard index option: `(student_id, financial_account_id, amount, payment_date, LOWER(reference_number)) WHERE reference_number IS NOT NULL AND status <> 'reversed'`.

#### `payment_allocations` **[PROPOSED]**
- **Purpose:** Allocates a `fee_payment` across 1..N `student_fee_invoices`.
- **PK:** `id UUID`
- **Columns:** `payment_id UUID NOT NULL REFERENCES fee_payments(id) ON DELETE RESTRICT`, `invoice_id UUID NOT NULL REFERENCES student_fee_invoices(id) ON DELETE RESTRICT`, `allocated_amount NUMERIC(12,2) NOT NULL`, `status TEXT NOT NULL DEFAULT 'active'` (`'active' | 'reversed'`), `journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_reason TEXT NULL`, `allocated_by UUID REFERENCES users(id) ON DELETE SET NULL`, `reversed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `allocated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `reversed_at TIMESTAMPTZ NULL`.
- **CHECK:** `allocated_amount > 0`, `status IN ('active','reversed')`.
- **Unique:** Partial unique index `UNIQUE (payment_id, invoice_id) WHERE status = 'active'` *(prevents duplicate active allocation lines for the same payment+invoice; reversed line stays preserved for history)*.
- **Indexes:** `(payment_id, status)`, `(invoice_id, status)`.
- **Audit / Deletion:** Never deleted; reversed via status + reason + reversing journal.

#### `payment_allocation_items` **[PROPOSED]**
- **Purpose:** Explicit category-wise / line-item breakdown of each `payment_allocation`.
- **PK:** `id UUID`
- **Columns:** `allocation_id UUID NOT NULL REFERENCES payment_allocations(id) ON DELETE RESTRICT`, `invoice_item_id UUID NOT NULL REFERENCES student_fee_invoice_items(id) ON DELETE RESTRICT`, `fee_category_id UUID NULL REFERENCES fee_categories(id) ON DELETE RESTRICT`, `amount NUMERIC(12,2) NOT NULL`, `status TEXT NOT NULL DEFAULT 'active'` (`'active' | 'reversed'`), `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **CHECK:** `amount > 0`, `status IN ('active','reversed')`.
- **Unique:** `UNIQUE (allocation_id, invoice_item_id)`.
- **Indexes:** `(fee_category_id, status)`, `(invoice_item_id, status)`.
- **Note:** Existing `student_fee_invoice_items.invoice_id` has `ON DELETE CASCADE` (`008:109`). With `payment_allocation_items.invoice_item_id` using `ON DELETE RESTRICT`, PostgreSQL safely blocks accidental invoice hard deletion once any allocation exists!

#### `receipts` **[PROPOSED]**
- **Purpose:** Two distinct, immutable official receipt records per payment (`student_guardian` copy and `institutional_office` copy).
- **PK:** `id UUID`
- **Columns:** `receipt_number TEXT NOT NULL UNIQUE` (`RCP-STU-YYYY-000001` or `RCP-OFF-YYYY-000001`), `receipt_type TEXT NOT NULL` (`'student_guardian' | 'institutional_office'`), `payment_id UUID NOT NULL REFERENCES fee_payments(id) ON DELETE RESTRICT`, `student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT`, `amount NUMERIC(12,2) NOT NULL`, `issued_date DATE NOT NULL`, `status TEXT NOT NULL DEFAULT 'issued'` (`'issued' | 'superseded' | 'reversed' | 'cancelled'`), `snapshot_json JSONB NOT NULL` (frozen payer/student/class/allocations/account/school-header snapshot at issuance — guarantees reprints match the original even after student promotion or school rename!), `prepared_by_name TEXT NULL`, `authorized_by_name TEXT NULL`, `received_by_signature_label TEXT NULL`, `void_reason TEXT NULL`, `issued_by UUID REFERENCES users(id) ON DELETE SET NULL`, `voided_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `voided_at TIMESTAMPTZ NULL`.
- **Unique:** `UNIQUE (receipt_number)`, partial unique `UNIQUE (payment_id, receipt_type) WHERE status = 'issued'` *(strictly at most one active Student/Guardian receipt and one active Institutional/Office receipt per payment!)*.
- **CHECK:** `amount > 0`, `receipt_type IN ('student_guardian','institutional_office')`, `status IN ('issued','superseded','reversed','cancelled')`.
- **Indexes:** `(student_id, issued_date DESC)`, `(payment_id)`.

#### `receipt_print_logs` **[PROPOSED]**
- **Purpose:** Immutable audit log of every print/reprint action (original vs copy watermark tracking).
- **PK:** `id UUID`, `receipt_id UUID NOT NULL REFERENCES receipts(id) ON DELETE RESTRICT`, `copy_number INTEGER NOT NULL` (`1` = Original, `2+` = Duplicate/Reprint), `printed_by UUID REFERENCES users(id) ON DELETE SET NULL`, `ip_address TEXT NULL`, `printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **Unique:** `UNIQUE (receipt_id, copy_number)`.
- **Trigger:** `BEFORE UPDATE OR DELETE` immutability trigger.

### 4.5 Student Credit Wallet

#### `student_credit_wallets` **[PROPOSED]**
- **Purpose:** One wallet identity / lock anchor per student (**no mutable balance column as source of truth**).
- **PK:** `id UUID`
- **Columns:** `student_id UUID NOT NULL UNIQUE REFERENCES students(id) ON DELETE RESTRICT`, `status TEXT NOT NULL DEFAULT 'active'` (`'active' | 'frozen'`), `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `updated_at TIMESTAMPTZ`.

#### `credit_wallet_transactions` **[PROPOSED]**
- **Purpose:** Append-only ledger of all wallet movements. Current balance is `COALESCE(SUM(signed_amount), 0)` where inflows (`credit`) are `+amount` and outflows (`debit`) are `-amount`.
- **PK:** `id UUID`
- **Columns:** `wallet_id UUID NOT NULL REFERENCES student_credit_wallets(id) ON DELETE RESTRICT`, `student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT`, `transaction_type TEXT NOT NULL` (`'overpayment_credit' | 'manual_credit_adjustment' | 'manual_debit_adjustment' | 'applied_to_invoice' | 'credit_refund' | 'reversal'`), `direction TEXT NOT NULL` (`'credit' | 'debit'`), `amount NUMERIC(12,2) NOT NULL`, `signed_amount NUMERIC(12,2) GENERATED ALWAYS AS (CASE WHEN direction = 'credit' THEN amount ELSE -amount END) STORED`, `payment_id UUID NULL REFERENCES fee_payments(id) ON DELETE RESTRICT`, `invoice_id UUID NULL REFERENCES student_fee_invoices(id) ON DELETE RESTRICT`, `refund_id UUID NULL REFERENCES finance_refunds(id) ON DELETE RESTRICT`, `approval_request_id UUID NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_of_tx_id UUID NULL REFERENCES credit_wallet_transactions(id) ON DELETE RESTRICT`, `idempotency_key TEXT NULL UNIQUE`, `reason TEXT NOT NULL`, `recorded_by UUID REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **CHECK:** `amount > 0`, `direction IN ('credit','debit')`, type-direction pairing CHECK (`overpayment_credit`/`manual_credit_adjustment` => `'credit'`; `applied_to_invoice`/`credit_refund`/`manual_debit_adjustment` => `'debit'`).
- **Unique:** `UNIQUE (idempotency_key) WHERE idempotency_key IS NOT NULL`, partial unique `UNIQUE (reversal_of_tx_id) WHERE reversal_of_tx_id IS NOT NULL`.
- **Indexes:** `(wallet_id, created_at DESC)`, `(student_id, created_at DESC)`.
- **Trigger:** `BEFORE UPDATE OR DELETE` immutability trigger.

### 4.6 Expenses & Supporting Documents

#### `expense_categories` **[PROPOSED]**
- **PK:** `id UUID`
- **Columns:** `code TEXT NOT NULL`, `name TEXT NOT NULL`, `ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT`, `requires_approval_above NUMERIC(14,2) NOT NULL DEFAULT 0`, `status TEXT NOT NULL DEFAULT 'active'` (`'active' | 'archived'`), `description TEXT NULL`, `created_by UUID REFERENCES users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ`.
- **Unique:** `UNIQUE (LOWER(code))`.

#### `expense_vouchers` **[PROPOSED]**
- **PK:** `id UUID`
- **Columns:** `voucher_number TEXT NOT NULL UNIQUE` (`EXP-YYYY-000001`), `category_id UUID NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT`, `financial_account_id UUID NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT` (selected prior to payout), `payee_name TEXT NOT NULL`, `payee_reference TEXT NULL`, `expense_date DATE NOT NULL`, `payment_date DATE NULL`, `amount NUMERIC(14,2) NOT NULL`, `description TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'draft'` (`'draft' | 'pending_approval' | 'approved' | 'rejected' | 'paid' | 'reversed' | 'cancelled'`), `approval_request_id UUID NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_reason TEXT NULL`, `created_by UUID REFERENCES users(id) ON DELETE SET NULL`, `approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `paid_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `reversed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `approved_at TIMESTAMPTZ NULL`, `paid_at TIMESTAMPTZ NULL`, `reversed_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
- **CHECK:** `amount > 0`, `status IN ('draft','pending_approval','approved','rejected','paid','reversed','cancelled')`, `(status <> 'paid' OR (financial_account_id IS NOT NULL AND payment_date IS NOT NULL AND journal_entry_id IS NOT NULL))`.
- **Status Transitions:** `draft -> pending_approval | cancelled`; `pending_approval -> approved | rejected`; `rejected -> draft` (corrected & resubmitted); `approved -> paid | cancelled`; `paid -> reversed`.
- **Indexes:** `(status, expense_date DESC)`, `(category_id, expense_date DESC)`, `(financial_account_id) WHERE financial_account_id IS NOT NULL`.

#### `expense_attachments` **[PROPOSED]**
- Follows existing `student_documents` / `staff_documents` pattern (`BYTEA`, validated strictly via `server/lib/uploadValidation.ts` — JPEG/PNG/WebP/PDF magic bytes, filename sanitization, max 5 MB, `Cache-Control: private, no-store`).
- **PK:** `id UUID`, `voucher_id UUID NOT NULL REFERENCES expense_vouchers(id) ON DELETE RESTRICT`, `original_filename TEXT NOT NULL`, `mime_type TEXT NOT NULL`, `file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 5242880)`, `sha256_hash TEXT NOT NULL`, `content BYTEA NOT NULL`, `uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL`, `uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.

### 4.7 Refunds

#### `finance_refunds` **[PROPOSED]**
- **Purpose:** Tracks actual money/credit returned to a student/guardian (distinct from non-cash invoice payment reversals).
- **PK:** `id UUID`
- **Columns:** `refund_number TEXT NOT NULL UNIQUE` (`RFD-YYYY-000001`), `refund_type TEXT NOT NULL` (`'payment_refund_full' | 'payment_refund_partial' | 'credit_wallet_refund'`), `student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT`, `payment_id UUID NULL REFERENCES fee_payments(id) ON DELETE RESTRICT`, `wallet_id UUID NULL REFERENCES student_credit_wallets(id) ON DELETE RESTRICT`, `financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `amount NUMERIC(12,2) NOT NULL`, `refund_date DATE NOT NULL`, `reference_number TEXT NULL`, `reason TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'pending_approval'` (`'pending_approval' | 'approved' | 'rejected' | 'paid' | 'reversed'`), `approval_request_id UUID NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `reversal_journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `idempotency_key TEXT NULL UNIQUE`, `requested_by UUID REFERENCES users(id) ON DELETE SET NULL`, `approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `paid_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `approved_at TIMESTAMPTZ NULL`, `paid_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ`.
- **CHECK:** `amount > 0`, XOR target check (`(refund_type IN ('payment_refund_full','payment_refund_partial') AND payment_id IS NOT NULL AND wallet_id IS NULL) OR (refund_type = 'credit_wallet_refund' AND wallet_id IS NOT NULL AND payment_id IS NULL)`).
- **Indexes:** `(student_id, refund_date DESC)`, `(status)`, `(payment_id) WHERE payment_id IS NOT NULL`.

### 4.8 Reconciliation

#### `reconciliation_sessions` **[PROPOSED]**
- **PK:** `id UUID`
- **Columns:** `session_number TEXT NOT NULL UNIQUE` (`REC-YYYY-000001`), `financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `statement_date DATE NOT NULL`, `period_start_date DATE NOT NULL`, `book_balance NUMERIC(14,2) NOT NULL`, `statement_balance NUMERIC(14,2) NOT NULL`, `variance_amount NUMERIC(14,2) GENERATED ALWAYS AS (statement_balance - book_balance) STORED`, `status TEXT NOT NULL DEFAULT 'draft'` (`'draft' | 'in_review' | 'approved' | 'closed'`), `notes TEXT NULL`, `approval_request_id UUID NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `created_by UUID REFERENCES users(id) ON DELETE SET NULL`, `approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `closed_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
- **CHECK:** `statement_date >= period_start_date`.
- **Unique:** Partial unique `UNIQUE (financial_account_id, statement_date) WHERE status <> 'closed'` *(prevents duplicate open sessions for same account/date)*.

#### `reconciliation_items` **[PROPOSED]**
- **PK:** `id UUID`
- **Columns:** `session_id UUID NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE RESTRICT`, `account_transaction_id UUID NULL REFERENCES financial_account_transactions(id) ON DELETE RESTRICT`, `external_ref TEXT NULL`, `item_date DATE NOT NULL`, `amount NUMERIC(14,2) NOT NULL`, `item_type TEXT NOT NULL` (`'matched' | 'unmatched_bank' | 'outstanding_book' | 'fee_or_interest' | 'discrepancy'`), `resolution_status TEXT NOT NULL DEFAULT 'open'` (`'open' | 'adjusted' | 'timing_difference' | 'resolved'`), `adjusting_journal_entry_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT`, `notes TEXT NULL`, `created_at TIMESTAMPTZ`.

### 4.9 Unified Maker/Checker Approval Queue

#### `finance_approval_requests` **[PROPOSED]**
- **PK:** `id UUID`
- **Columns:** `request_number TEXT NOT NULL UNIQUE` (`APR-YYYY-000001`), `request_type TEXT NOT NULL` (`'waiver' | 'refund' | 'payment_reversal' | 'allocation_reversal' | 'wallet_adjustment' | 'transfer' | 'expense_voucher' | 'expense_reversal' | 'reconciliation_adjustment' | 'batch_payment_import'`), `target_type TEXT NOT NULL`, `target_id UUID NOT NULL`, `amount NUMERIC(14,2) NULL`, `summary TEXT NOT NULL`, `payload_json JSONB NOT NULL` (frozen proposed mutation snapshot for checker review), `status TEXT NOT NULL DEFAULT 'pending'` (`'pending' | 'approved' | 'rejected' | 'cancelled' | 'executed'`), `requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`, `decided_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT`, `decision_notes TEXT NULL`, `requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `decided_at TIMESTAMPTZ NULL`, `executed_at TIMESTAMPTZ NULL`.
- **CRITICAL DB CHECK (Anti-Self-Approval):** `CONSTRAINT approval_no_self_decision CHECK (decided_by IS NULL OR decided_by <> requested_by)`.
- **Partial Unique:** `UNIQUE (target_type, target_id, request_type) WHERE status = 'pending'` *(prevents duplicate pending approval tickets for the same entity)*.
- **Indexes:** `(status, requested_at DESC)`, `(request_type, status)`, `(requested_by)`.

### 4.10 Batch Payment Import

#### `payment_import_batches` **[PROPOSED]**
- **PK:** `id UUID`
- **Columns:** `batch_number TEXT NOT NULL UNIQUE` (`IMP-YYYY-000001`), `filename TEXT NOT NULL`, `file_sha256 TEXT NOT NULL`, `financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT`, `column_mapping_json JSONB NOT NULL`, `total_rows INTEGER NOT NULL CHECK (total_rows >= 0)`, `valid_rows INTEGER NOT NULL DEFAULT 0`, `error_rows INTEGER NOT NULL DEFAULT 0`, `duplicate_rows INTEGER NOT NULL DEFAULT 0`, `committed_rows INTEGER NOT NULL DEFAULT 0`, `total_valid_amount NUMERIC(14,2) NOT NULL DEFAULT 0`, `status TEXT NOT NULL DEFAULT 'previewed'` (`'previewed' | 'pending_approval' | 'approved' | 'committed' | 'rejected' | 'failed'`), `approval_request_id UUID NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT`, `idempotency_key TEXT NOT NULL UNIQUE`, `uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL`, `approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `committed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL`, `committed_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ`.
- **Unique:** `UNIQUE (file_sha256, financial_account_id)` (wait: allow re-upload after `'rejected'`/`'failed'` via partial unique `UNIQUE (file_sha256, financial_account_id) WHERE status IN ('previewed','pending_approval','approved','committed')`!).

#### `payment_import_rows` **[PROPOSED]**
- **PK:** `id UUID`
- **Columns:** `batch_id UUID NOT NULL REFERENCES payment_import_batches(id) ON DELETE RESTRICT`, `row_number INTEGER NOT NULL`, `raw_json JSONB NOT NULL`, `normalized_student_code TEXT NULL`, `resolved_student_id UUID NULL REFERENCES students(id) ON DELETE RESTRICT`, `resolved_invoice_id UUID NULL REFERENCES student_fee_invoices(id) ON DELETE RESTRICT`, `payment_date DATE NULL`, `amount NUMERIC(12,2) NULL`, `reference_number TEXT NULL`, `validation_status TEXT NOT NULL` (`'valid' | 'duplicate' | 'error' | 'committed'`), `error_code TEXT NULL`, `error_message TEXT NULL`, `committed_payment_id UUID NULL REFERENCES fee_payments(id) ON DELETE RESTRICT`.
- **Unique:** `UNIQUE (batch_id, row_number)`.
- **Indexes:** `(batch_id, validation_status)`.

---

## 5. Ledger Design (Double-Entry Accounting)

### 5.1 Why Double-Entry Is Appropriate
A single-entry list (`finance_ledger_entries`) only tracks student debits/credits and **cannot** verify whether cash, bank, MFS, revenue, waivers, expenses, refunds, transfers, and student credit liabilities stay mathematically consistent. True double-entry (`journal_entries` + `journal_entry_lines`) guarantees `SUM(debits) = SUM(credits)` on every single financial event and produces auditable trial balances, cashbooks, income/expense statements, and receivable aging directly from PostgreSQL.

### 5.2 Debit / Credit Conventions

| Account Type | Debit Increases? | Credit Increases? | Normal Balance |
| --- | --- | --- | --- |
| Asset (`1xxx` Cash, Bank, MFS, Student AR) | YES | NO | Debit |
| Liability (`2xxx` Unallocated Clearing, Credit Wallet, Refunds Payable) | NO | YES | Credit |
| Equity (`3xxx` Opening Equity / Institutional Fund) | NO | YES | Credit |
| Revenue (`4xxx` Fee Categories Revenue) | NO | YES | Credit |
| Expense (`5xxx` Operating Expenses, Waivers, Variance) | YES | NO | Debit |

### 5.3 Posting Rules Matrix

| Event | Debit Line(s) | Credit Line(s) |
| --- | --- | --- |
| **Invoice Issued** | `1100` Student AR (`net/subtotal`, `student_id`) | `4xxx` Fee Revenue per line item (`fee_category_id`) |
| **Waiver / Scholarship Applied** | `5900` Fee Waivers & Scholarships | `1100` Student AR (`student_id`) |
| **Invoice Cancelled (unpaid)** | `4xxx` Fee Revenue per line item (or reversing entry of issue!) | `1100` Student AR (`student_id`) |
| **Payment Collected (direct to 1+ invoices)** | `1000/1010/1020` Financial Account | `1100` Student AR (`student_id`, per invoice) |
| **Payment Collected (unallocated / overpayment)** | `1000/1010/1020` Financial Account (full amount) | `1100` Student AR (allocated portion) + `2100` Unallocated Clearing or `2200` Credit Wallet (excess) |
| **Unallocated -> Invoice Allocation** | `2100` Unallocated Clearing | `1100` Student AR (`student_id`) |
| **Unallocated -> Student Credit Wallet** | `2100` Unallocated Clearing | `2200` Credit Wallet Liability (`student_id`) |
| **Credit Wallet Applied to Invoice** | `2200` Credit Wallet Liability (`student_id`) | `1100` Student AR (`student_id`) |
| **Manual Wallet Credit Adjustment** | `5900` Adjustment / `3000` Equity (per reason policy) | `2200` Credit Wallet Liability (`student_id`) |
| **Payment Reversal (non-cash error / bounced cheque)** | `1100` Student AR (and `2100`/`2200` if credited) | `1000/1010/1020` Financial Account |
| **Refund Paid Out (from payment / wallet)** | `1100` or `2200` Wallet Liability | `1000/1010/1020` Payout Financial Account |
| **Account-to-Account Transfer** | `10xx` Destination Financial Account | `10xx` Source Financial Account |
| **Expense Voucher Paid** | `5xxx` Expense Category Account | `1000/1010/1020` Source Financial Account |
| **Expense Reversal** | `1000/1010/1020` Source Financial Account | `5xxx` Expense Category Account |
| **Reconciliation Variance Approved (shortage)** | `5800` Reconciliation Variance | `10xx` Financial Account |
| **Reconciliation Variance Approved (overage)** | `10xx` Financial Account | `5800` Reconciliation Variance (or `4990` Misc Income) |

### 5.4 Balanced-Entry Enforcement & Reversal Rules
- **DB-level Constraint Trigger (`DEFERRABLE INITIALLY DEFERRED`):** Fires at `COMMIT` for every `journal_entries` insert (and any insert into `journal_entry_lines`) verifying:
  - `line_count >= 2`
  - `SUM(debit_amount) = SUM(credit_amount)`
  - `SUM(debit_amount) > 0`
- **No In-Place Edits:** Both `journal_entries` and `journal_entry_lines` raise SQLSTATE `55000` on `UPDATE` or `DELETE`. Corrections create a **new journal entry** with `reversal_of_entry_id` pointing to the original and inverted debit/credit lines.
- **Fiscal Period Lock:** Posting checks that `entry_date` falls within an `'open'` `fiscal_period` (or `'soft_closed'` only for authorized `finance.periods.override` / reconciliation adjustments). Closed periods reject all postings with `409 FISCAL_PERIOD_CLOSED`.

### 5.5 Coexistence & Transition from `finance_ledger_entries`
- **Phase 6B (Cutover):** Existing `finance_ledger_entries` rows remain untouched and readable (with Stage 5 `trg_finance_ledger_immutable` active).
- **Historical Bridge:** A one-time, idempotent SQL bridge in staging (after verifying existing data) creates `source_type = 'legacy_bridge'` journal entries mapped to an `'opening_balance'` / legacy AR/Revenue account — **never deleting or modifying** `finance_ledger_entries`.
- **New Writes:** Once Phase 6B ships, new mutations post exclusively to `journal_entries` + `journal_entry_lines` (no double-writing ambiguity), and the Finance Reports tab exposes a **General Ledger** view plus a **Legacy Sub-Ledger (Pre-Cutover)** archive view.

---

## 6. Payment Allocation Design

### 6.1 Lifecycle & Scenarios
1. **Single-invoice full/partial payment (backward compatible):** `POST /api/finance/payments` accepts existing payload (now requiring `financialAccountId` for new records) and internally creates `fee_payments` (`invoice_id` populated for compatibility) + 1 `payment_allocations` row + `payment_allocation_items` (auto-allocated proportionally or ordered by line item ID if omitted) + 2 `receipts`.
2. **Multi-invoice payment:** `fee_payments.invoice_id = NULL`, `allocations: [{ invoiceId, amount, items?: [{ invoiceItemId, amount }] }]`. Supports paying e.g. Jan Tuition + Feb Tuition + Library Fine invoice in one bank transfer/MFS receipt.
3. **Category-wise allocation:** Each allocation explicitly lists `items` mapping to `student_fee_invoice_items.id` (e.g., pay Tuition fully before Transport). When not supplied by the user, backend applies deterministic FIFO (`invoice_item.id ASC`) so `payment_allocation_items` is **always** complete and explicit.
4. **Unallocated payment & Overpayment:**
   - If `sum(allocations) < payment.amount`, the excess goes to **either** `unallocated_amount` (held in `2100` Unallocated Clearing for later allocation) **or** directly into the student's Credit Wallet (`2200`) if the cashier passes `excessAction: 'credit_wallet'`.
   - Zero silent money loss!
5. **Allocation reversal:** Reverses a single `payment_allocations` row + its `payment_allocation_items` rows, increases `invoice.balance_amount` (re-evaluating `'paid' -> 'partial' | 'unpaid' | 'overdue'`), reopens any linked `library_fines` if balance `> 0`, increases `payment.unallocated_amount` (unless part of full payment reversal), and posts a reversing journal entry (`DR 1100 AR / CR 2100 Clearing`).

### 6.2 Strict Validation Invariants
Using `server/lib/money.ts` (`BigInt` minor units) inside a single PostgreSQL transaction:
1. `payment.amount > 0`
2. `SUM(active allocations for payment) + payment.credited_to_wallet_amount + payment.refunded_amount_unallocated + payment.unallocated_amount == payment.amount`
3. **Per allocation:** `SUM(payment_allocation_items.amount) == payment_allocations.allocated_amount`
4. **Per invoice:** `SUM(active payment_allocations.allocated_amount) + SUM(active wallet applications) == invoice.paid_amount`
5. **Per invoice:** `invoice.paid_amount <= invoice.net_amount` (`balance_amount >= 0` enforced by existing DB CHECK)
6. **Per invoice line item:** `SUM(active payment_allocation_items.amount for item) <= student_fee_invoice_items.amount` (wait: after invoice-level waivers, validate against pro-rata waived cap OR track line-level remaining balance if waivers are later made item-level — see Section 21 decision #3!).
7. **Same-student rule:** Every invoice allocated from a student payment must belong to the same `payment.student_id` (unless explicit sibling/family multi-student payment policy is approved — see Section 21 decision #4).

### 6.3 Duplicate Prevention & Concurrency Control
- **Idempotency key:** Optional client-supplied `Idempotency-Key` header / `idempotencyKey` body field stored with `UNIQUE` index; retry returns original response without double-posting.
- **Reference deduplication:** Same `(student_id, financial_account_id, amount, payment_date, LOWER(reference_number))` rejected with `409 DUPLICATE_PAYMENT_REFERENCE` when reference is provided and status is active.
- **Deterministic Lock Order (deadlock prevention):**
  1. `student_fee_invoices` rows **sorted strictly by `id ASC`** (`FOR UPDATE`)
  2. `financial_accounts` row (`FOR UPDATE`, if debiting on reversal/refund)
  3. `student_credit_wallets` row (`FOR UPDATE`, if crediting/debiting wallet)
  4. `fee_payments` row (`FOR UPDATE`, if allocating existing payment or reversing)
  5. `finance_sequences` row (atomic increment last so lock hold time is minimal!)
- **Isolation:** Default PostgreSQL `READ COMMITTED` with explicit `FOR UPDATE` row locks + `40001`/`40P01` mapped to `409 RETRYABLE_CONFLICT` (already implemented in Stage 5).

---

## 7. Credit Wallet Design

- **Transaction-Based Source of Truth:** `student_credit_wallets` has **no mutable `balance` column**. Every query computes `balance = COALESCE(SUM(signed_amount), 0)` from append-only `credit_wallet_transactions`.
- **Concurrency Safety:** Every credit-debiting operation (`applied_to_invoice`, `credit_refund`, `manual_debit_adjustment`) acquires `SELECT id FROM student_credit_wallets WHERE student_id = $1 FOR UPDATE` first, computes live balance inside the same transaction, rejects with `409 INSUFFICIENT_WALLET_CREDIT` if `amount > liveBalance`, and inserts the transaction row + balanced journal entry atomically.
- **Operations Supported:**
  - `overpayment_credit`: created automatically when `excessAction: 'credit_wallet'` or when converting `payment.unallocated_amount` to wallet credit.
  - `manual_credit_adjustment` / `manual_debit_adjustment`: **requires Maker/Checker approval** (`finance_approval_requests`), mandatory reason, and journal posting.
  - `applied_to_invoice`: full or partial application of wallet balance to one or more unpaid/partial invoices of the same student (`DR 2200 / CR 1100`), updating `invoice.paid_amount` and syncing `library_fines`.
  - `credit_refund`: cash/bank/MFS payout referencing `finance_refunds` (`DR 2200 / CR 10xx`) — requires Maker/Checker approval.
  - `reversal`: reverses a specific wallet tx referencing `reversal_of_tx_id` (unique partial index blocks double reversal).
- **Reconciliation Check:** SQL audit verifies `SUM(wallet_tx.signed_amount) == (GL 2200 net credit balance per student)` (`0.00` variance invariant).
- **Ownership:** Students and linked guardians (`student_guardians -> guardians.user_id`) may only read their own wallet balance and transaction history (`404`/`403` otherwise).

---

## 8. Receipt Architecture (Dual Distinct Records)

Two printable templates over one row are **NOT** sufficient. Every completed payment atomically generates **two distinct immutable rows** in `receipts`:

| Receipt Type | Prefix Format | Purpose & Audience | Content Snapshot (`snapshot_json`) |
| --- | --- | --- | --- |
| `student_guardian` | `RCP-STU-YYYY-000001` | Issued to student/guardian as proof of payment | School header/logo/footer, student name/code/class/section, payer name, invoice numbers & category breakdown, payment method (masked ref), amount, words, remaining balance, "Received By" & "Guardian Copy" block. |
| `institutional_office` | `RCP-OFF-YYYY-000001` | Retained by accounts office for audit & daily cash book | All above **plus** internal `financial_account` code, `journal_entry_number`, batch import ID (if any), cashier user ID/name, "Prepared By" / "Verified By" / "Authorized Signatory" blocks, "Office Copy" watermark. |

- **Sequential Numbering:** Uses existing `finance_sequences` atomic counter (`RCP-STU:YYYY` and `RCP-OFF:YYYY`) inside the commit transaction. *(Note: legacy `RCP-YYYY-XXXXXX` values on `fee_payments.receipt_number` remain preserved intact for historical payments.)*
- **Reprint History:** Every print request invokes `POST /api/finance/receipts/:id/print` inserting a row into `receipt_print_logs` incrementing `copy_number` (`1` = `ORIGINAL`, `2+` = `REPRINT #N`) with actor, IP, and timestamp.
- **Reversal / Cancellation Behavior:** Receipts are **never deleted or altered**. When a payment is reversed, both linked `receipts` transition to `status = 'reversed'` with `void_reason`, `voided_by`, `voided_at` — printable views render a prominent diagonal **`REVERSED`** watermark.

---

## 9. Financial Accounts and Transfers

- **Account Types:** `cash`, `bank`, `mfs` (Mobile Financial Service). Each `financial_account` maps 1:1 to a unique child `ledger_account` under `1000`/`1010`/`1020`.
- **Opening Balance:** Creating an account with `opening_balance > 0` atomically posts an `opening_balance` `journal_entry` (`DR 10xx Account / CR 3000 Opening Equity`) and a matching `inflow` row in `financial_account_transactions`. Zero-balance accounts post no empty journal.
- **Non-Negative Balance Guard:** Before any `outflow` (transfer out, expense payment, refund payout, payment reversal), lock `financial_accounts` row(s) `FOR UPDATE` (**sorted by `id ASC`** for transfers to guarantee zero deadlocks!), compute current live balance from `opening_balance + SUM(signed inflows/outflows)`, and reject with `409 INSUFFICIENT_ACCOUNT_BALANCE` unless `allow_negative_balance = TRUE` (configurable per bank overdraft policy).
- **Transfer Workflow:**
  1. Maker creates transfer request (`status = 'pending_approval'`, creates `finance_approval_requests`). *Optionally auto-executes if below threshold configured in `school_settings` / finance policy.*
  2. Checker (strictly `decided_by <> requested_by`) approves -> single transaction locks `from_account` & `to_account` (`ORDER BY id ASC`), checks sufficient balance, creates **1 balanced journal entry** (`DR to_ledger / CR from_ledger`), inserts **2 `financial_account_transactions`** (`transfer_out` + `transfer_in`), marks transfer `'completed'`, writes `audit_logs`.
  3. Reversal (approved via checker) creates reversing journal (`DR from_ledger / CR to_ledger`) and 2 opposite `transfer_reversal` rows — never creates or destroys money.

---

## 10. Expense Management

- **Expense Categories (`expense_categories`):** Each links to a `5xxx` Expense `ledger_account_id` and carries an optional `requires_approval_above` threshold.
- **Supporting Documents (`expense_attachments`):** Optional PDF/JPG/PNG/WebP invoices/vouchers validated by `server/lib/uploadValidation.ts` (magic bytes, extension check, SHA-256 hash, max 5 MB, `BYTEA` storage, `private, no-store` download headers).
- **Strict Separation of Creation, Approval, and Payment (3-step workflow):**
  1. **Draft (`draft`)**: Creator enters payee, category, date, amount, description, attachments. Can edit or cancel freely.
  2. **Submit -> Pending Approval (`pending_approval`)**: Locks voucher content (no silent edits) and opens a `finance_approval_requests` row.
  3. **Approve (`approved`) or Reject (`rejected`)**: Checker (`decided_by <> created_by`) decides with notes. Rejected vouchers return to `draft` with preserved audit trail for correction and resubmission. **No journal entry or account outflow occurs at approval time.**
  4. **Pay (`paid`)**: Cashier/Accountant with `finance.expenses.pay` selects `financial_account_id` and `payment_date`, locks the account, checks sufficient balance, creates `journal_entry` (`DR 5xxx Expense / CR 10xx Account`), inserts `financial_account_transactions` (`outflow`), sets `status = 'paid'`.
  5. **Reverse (`reversed`)**: Requires maker/checker approval; posts reversing journal (`DR 10xx / CR 5xxx`) and `inflow` account transaction.

---

## 11. Refunds and Reversals Matrix

Every reversal/refund preserves the original row, references it explicitly, enforces uniqueness/idempotency to prevent double processing, requires a mandatory reason (`min 3 chars`), and writes a `critical`/`warning` audit log.

| Workflow | Trigger / Entity | Original Row Update | Account Impact | Invoice / Wallet Impact | Approval Required? |
| --- | --- | --- | --- | --- | --- |
| **Full Payment Reversal** (error/bounce) | `POST /payments/:id/reverse` | `fee_payments.status='reversed'`, `receipts.status='reversed'`, active allocations `'reversed'` | `outflow` (`payment_reversal`) | Restores invoice balance (`overdue`/`unpaid`/`partial`), reopens `library_fines` | YES (Maker/Checker; configurable override for same-day draft errors if policy allows) |
| **Allocation Reversal** | `POST /allocations/:id/reverse` | `payment_allocations.status='reversed'`, items `'reversed'` | None (cash stays in school!) | Restores invoice balance, moves amount to `payment.unallocated_amount` (`2100`) | YES (`finance.allocations.reverse` + checker) |
| **Partial / Full Payment Refund** (cash back) | `finance_refunds` (`payment_refund_partial` / `_full`) | Increments `fee_payments.refunded_amount`; `'partially_reversed'` or `'reversed'` | `outflow` (`refund`) on payout account | Reverses specified allocation(s) or unallocated portion | YES (strict Maker/Checker) |
| **Credit Wallet Refund** | `finance_refunds` (`credit_wallet_refund`) | `credit_wallet_transactions` (`debit`, `credit_refund`) | `outflow` (`refund`) on payout account | Reduces computed wallet balance | YES (strict Maker/Checker) |
| **Expense Reversal** | `POST /expenses/:id/reverse` | `expense_vouchers.status='reversed'` | `inflow` (`expense_reversal`) | Reverses expense total in `5xxx` GL | YES (strict Maker/Checker) |
| **Account Transfer Reversal** | `POST /transfers/:id/reverse` | `account_transfers.status='reversed'` | Opposite `inflow`/`outflow` pair | Net zero change across total cash | YES (strict Maker/Checker) |

---

## 12. Reconciliation Architecture

Covers 7 reconciliation dimensions via SQL queries + `reconciliation_sessions`/`reconciliation_items`:

1. **Cash / Bank / MFS Account Reconciliation:** User creates a session for `financial_account_id` + `statement_date`, enters external statement/count balance. System snapshots `book_balance` from `opening_balance + SUM(signed tx <= statement_date)`.
2. **Discrepancy Recording:** Unmatched deposits, bank charges, bounced items, or cash over/short variances are recorded as `reconciliation_items` (`matched | unmatched_bank | outstanding_book | fee_or_interest | discrepancy`).
3. **Correction Without Overwriting History:** Items needing book adjustment propose an **adjusting journal entry** routed through `finance_approval_requests` (`reconciliation_adjustment`). Upon checker approval, the balanced adjusting journal (`DR/CR 5800` or fee account vs `10xx`) and `financial_account_transactions` row are posted and linked to `item.adjusting_journal_entry_id`.
4. **System-Wide Automated Integrity Reconciliation Checks (`GET /api/finance/reconciliation/integrity`):** Read-only diagnostic query comparing:
   - Total `journal_entry_lines` Debits vs Credits (must be `0.00`).
   - Each `financial_account` book balance vs its linked `ledger_account` GL balance (`0.00`).
   - `SUM(student_fee_invoices.paid_amount)` vs active `payment_allocations + wallet_applications` (`0.00`).
   - `SUM(student_fee_invoices.balance_amount)` vs `1100` AR GL balance (`0.00`, post-bridge).
   - `SUM(credit_wallet_transactions.signed_amount)` vs `2200` Credit Wallet GL balance (`0.00`).
   - `SUM(fee_payments.unallocated_amount)` vs `2100` Unallocated Clearing GL balance (`0.00`).
   - `fee_payments.amount` vs `allocated + wallet_credit + unallocated + refunded` per payment (`0.00`).

---

## 13. Batch Payment Import (Safe Spreadsheet Workflow)

- **Input Format:** **Strict RFC-4180 CSV** (UTF-8, max 2 MB, max 1,000 rows per batch, **zero new npm dependencies**). *XLSX Consideration:* Because no XLSX package is installed and legacy `xlsx` packages carry security risks, support CSV natively in Stage 6F and provide a downloadable CSV template; add `exceljs` only later if explicitly approved by stakeholders.
- **Safety Pipeline (Zero Partial Ambiguity):**
  1. **Upload & Column Mapping (`POST /api/finance/imports/preview`):** Parses CSV server-side, maps columns (`student_code`, `invoice_number?`, `amount`, `payment_date`, `reference_number?`, `notes?`), computes SHA-256 hash, creates `payment_import_batches` (`status = 'previewed'`) and `payment_import_rows`. Rejects exact duplicate file hash for same account (`409 DUPLICATE_IMPORT_FILE`).
  2. **Row-Level Validation (Dry-Run):** Checks valid student code, active invoice ownership, `amount > 0` (exact 2-decimal regex), valid ISO date inside an open fiscal period, duplicate `reference_number` inside the CSV itself AND against active DB `fee_payments`. Every row is flagged `valid`, `duplicate`, or `error` with actionable `error_code`/`error_message`. **Zero payments/journals written.**
  3. **Submit for Approval (`POST /api/finance/imports/:id/submit`):** Allowed **only** if `error_rows === 0` (all-or-nothing strict mode by default; or explicit user confirmation to exclude invalid rows — see Section 21 decision #6). Opens `finance_approval_requests` (`batch_payment_import`).
  4. **Atomic Commit (`POST /api/finance/imports/:id/commit`):** Re-validates every valid row inside a **single PostgreSQL transaction** under deterministic locks, skips rows already marked duplicate/committed (idempotent via `idempotency_key = 'imp:' || batch_id || ':' || row_number`), posts payments + allocations + dual receipts + account inflows + balanced journal entries, and marks batch `'committed'`. If any unexpected DB error occurs, the **entire batch rolls back cleanly** — zero half-committed imports!

---

## 14. RBAC & Maker/Checker Security Matrix

### 14.1 New Granular Permissions **[PROPOSED]** (Additive to `008`)

| Permission Code | Purpose | `admin` | `principal` | `accountant` | `staff` | `teacher` | `student` / `parent` |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `finance.structures.manage` **[EXISTING]** | Fee categories & structures CRUD | Y | — | Y | — | — | — |
| `finance.invoices.manage` **[EXISTING]** | Single/bulk invoicing & unpaid cancel | Y | — | Y | — | — | — |
| `finance.payments.record` **[EXISTING]** | Record manual payments & issue receipts | Y | — | Y | — | — | — |
| `finance.allocations.manage` | Allocate unallocated payments / wallet credits | Y | — | Y | — | — | — |
| `finance.allocations.reverse` | Request allocation reversal | Y | Y | Y | — | — | — |
| `finance.receipts.reprint` | Print/reprint dual receipts & view logs | Y | Y | Y | — | — | Own student receipt only |
| `finance.waivers.manage` **[EXISTING]** | Request waiver/discount | Y | Y | Y | — | — | — |
| `finance.wallets.read` | View student credit wallets | Y | Y | Y | — | — | Own wallet only |
| `finance.wallets.adjust` | Request credit/debit wallet adjustment | Y | — | Y | — | — | — |
| `finance.accounts.manage` | Create/manage cash/bank/MFS accounts | Y | — | — | — | — | — |
| `finance.accounts.read` | View account list & statements | Y | Y | Y | — | — | — |
| `finance.transfers.create` | Request account-to-account transfer | Y | — | Y | — | — | — |
| `finance.expenses.create` | Draft/submit expense vouchers | Y | — | Y | Optional* | — | — |
| `finance.expenses.pay` | Execute approved expense payouts | Y | — | Y | — | — | — |
| `finance.refunds.request` | Request payment/wallet refund | Y | — | Y | — | — | — |
| `finance.payments.refund` **[EXISTING]** | Execute/reverse payments | Y | Y | — | — | — | — |
| `finance.reconciliation.manage` | Create/match reconciliation sessions | Y | — | Y | — | — | — |
| `finance.imports.manage` | Upload/preview/commit batch CSV imports | Y | — | Y | — | — | — |
| `finance.approvals.decide` | **Checker:** Approve/reject queued requests | Y | Y | — | — | — | — |
| `finance.periods.manage` | Open/soft-close/close fiscal periods | Y | — | — | — | — | — |
| `finance.reports.read` **[EXISTING]** | View GL, trial balance, category/expense reports | Y | Y | Y | — | — | — |
| `finance.settings.manage` | Configure COA, thresholds, approval rules | Y | — | — | — | — | — |

*\*Optional grant if school wants department staff to submit expense drafts.*

### 14.2 Anti-Self-Approval & Backend Enforcement Rules
- **Hard Rule:** `approval.requested_by !== req.auth.user.id` enforced **both** in the Express service layer (`403 SELF_APPROVAL_FORBIDDEN`) **and** in PostgreSQL via `CONSTRAINT approval_no_self_decision CHECK (decided_by IS NULL OR decided_by <> requested_by)`.
- **Note on Single-Admin Bootstrap Edge Case:** Even `admin` cannot self-approve a sensitive request they created; small schools must designate a second approver (e.g., `principal` or second `admin`) OR explicitly configure `require_maker_checker_above` thresholds in `finance_settings` (see Section 21 decision #1).
- **Student/Parent Isolation:** All receipt, wallet, refund, and invoice endpoints apply `buildFinanceOwnershipClause` (`students.user_id = $u` or `guardians.user_id = $u`). Never expose internal `institutional_office` receipts, school accounts, expenses, transfers, approvals, or COA to `student`/`parent` (`403 FORBIDDEN`).

---

## 15. Proposed REST API Specification

All routes mount under `/api/finance` (`requireAuth`, CSRF header required on state changes, Zod validation, `withTransaction`, `writeAuditLog`, `server/lib/money.ts`). Error codes follow existing `{ error: { code, message, details? } }` contract.

| Method | Endpoint | Purpose | Permission | Key Req / Res & Tx Behavior | Key Errors |
| --- | --- | --- | --- | --- | --- |
| `PATCH` | `/categories/:id` | Edit/archive fee category | `finance.structures.manage` | `{ name?, frequency?, ledgerAccountId?, status? }` | `404`, `409` |
| `PATCH` | `/structures/:id` | Edit/archive fee structure | `finance.structures.manage` | `{ amount?, dueDay?, status? }` | `404`, `409` |
| `GET` | `/ledger/accounts` | List Chart of Accounts | `finance.reports.read` | `?type=&active=` -> `{ items }` | `403` |
| `POST` | `/ledger/accounts` | Create sub-account | `finance.settings.manage` | `{ code, name, accountType, parentId }` | `409` dup code |
| `GET` | `/ledger/journals` | List journal entries + lines | `finance.reports.read` | `?from=&to=&sourceType=&accountId=&page=` | `400` date |
| `GET` | `/ledger/trial-balance` | SQL trial balance as of date | `finance.reports.read` | `?asOf=&periodId=` -> `{ accounts, totalDebits, totalCredits, isBalanced }` | `400` |
| `GET/POST/PATCH` | `/periods` / `/periods/:id/status` | Manage fiscal periods | `finance.periods.manage` | `open -> soft_closed -> closed` | `409` overlap/closed |
| `GET/POST` | `/accounts` | List/create cash, bank, MFS accounts | `finance.accounts.read` / `.manage` | Create posts optional `opening_balance` JE + account tx | `409` dup code |
| `GET` | `/accounts/:id/transactions` | Account statement w/ running bal | `finance.accounts.read` | `?from=&to=&page=` | `404` |
| `GET/POST` | `/transfers` | List/request inter-account transfer | `finance.accounts.read` / `finance.transfers.create` | Creates `pending_approval` + approval ticket | `400` same acct |
| `POST` | `/transfers/:id/reverse` | Request transfer reversal | `finance.transfers.create` | `{ reason }` -> approval ticket | `409` not completed |
| `POST` | `/payments` *(extend)* | Single OR multi-invoice payment | `finance.payments.record` | `{ financialAccountId, amount, paymentMethod, paymentDate, studentId, allocations[], excessAction, idempotencyKey? }` -> locks invoices (`id ASC`), posts payment, allocations, items, 2 receipts, account inflow, balanced JE | `400`, `409` dup/cap |
| `POST` | `/payments/:id/allocate` | Allocate `unallocated_amount` | `finance.allocations.manage` | `{ allocations[] }` -> JE `DR 2100 / CR 1100` | `409` exceeds unalloc |
| `POST` | `/allocations/:id/reverse` | Reverse one allocation | `finance.allocations.reverse` | `{ reason }` -> approval ticket or atomic reversal | `409` already rev |
| `GET` | `/receipts` & `/receipts/:id` | List/view receipts | `finance.read` (scoped) | Students/parents see ONLY `student_guardian` for own students | `403`, `404` |
| `POST` | `/receipts/:id/print` | Log print/reprint copy # | `finance.receipts.reprint` (or own student) | Returns `{ copyNumber, receipt }` | `404` |
| `GET` | `/wallets/:studentId` | Student wallet balance + tx history | `finance.wallets.read` (or own) | Computed `SUM(signed_amount)` + paginated tx | `403`, `404` |
| `POST` | `/wallets/:studentId/apply` | Apply wallet credit to invoice(s) | `finance.allocations.manage` | Locks wallet + invoices (`id ASC`); JE `DR 2200 / CR 1100` | `409` low balance |
| `POST` | `/wallets/:studentId/adjust` | Request manual credit/debit adj | `finance.wallets.adjust` | `{ direction, amount, reason }` -> approval ticket | `400` |
| `GET/POST` | `/expense-categories` | Manage expense categories | `finance.reports.read` / `finance.settings.manage` | Links to `5xxx` GL account | `409` |
| `GET/POST/PATCH` | `/expenses` / `/expenses/:id` | Draft/list/edit expense vouchers | `finance.accounts.read` / `finance.expenses.create` | Draft-only edits | `409` locked |
| `POST` | `/expenses/:id/attachments` | Upload receipt PDF/image (5 MB) | `finance.expenses.create` | `largeJsonParser` + `validateUploadedFile` | `400` signature |
| `GET` | `/expenses/:id/attachments/:attId` | Download supporting doc | `finance.accounts.read` | `Cache-Control: private, no-store` | `404` |
| `POST` | `/expenses/:id/submit` | Lock draft & queue approval | `finance.expenses.create` | Opens `finance_approval_requests` | `409` |
| `POST` | `/expenses/:id/pay` | Pay approved expense voucher | `finance.expenses.pay` | Locks account, checks balance, posts JE `DR 5xxx / CR 10xx` | `409` not approved / low bal |
| `POST` | `/expenses/:id/reverse` | Request expense reversal | `finance.expenses.create` | `{ reason }` -> approval ticket | `409` |
| `GET/POST` | `/refunds` | List/request refund | `finance.read` (scoped) / `finance.refunds.request` | Validates cap <= refundable amount | `409` |
| `POST` | `/refunds/:id/pay` | Execute approved refund payout | `finance.payments.refund` | Locks account + payment/wallet; posts JE + account outflow | `409` low bal |
| `GET/POST` | `/reconciliation/sessions` | List/open account recon session | `finance.reconciliation.manage` | Snapshots `book_balance` as of `statement_date` | `409` open dup |
| `POST` | `/reconciliation/sessions/:id/items` | Add matched/discrepancy item | `finance.reconciliation.manage` | Flags variance items | `409` closed |
| `POST` | `/reconciliation/sessions/:id/submit` | Submit recon / adj for approval | `finance.reconciliation.manage` | Opens approval ticket if adjustments exist | `409` |
| `GET` | `/reconciliation/integrity` | Run read-only 7-way GL check | `finance.reports.read` | Returns pass/variance per invariant | `403` |
| `POST` | `/imports/preview` | Parse CSV & dry-run validate | `finance.imports.manage` | `{ filename, csvContent, financialAccountId, columnMapping }` (2 MB cap) | `400`, `409` dup file |
| `POST` | `/imports/:id/submit` | Submit valid batch for approval | `finance.imports.manage` | Requires `error_rows === 0` | `409` has errors |
| `POST` | `/imports/:id/commit` | Commit approved batch atomically | `finance.imports.manage` | Single tx, idempotent per row | `409` not approved |
| `GET` | `/approvals` | List maker/checker queue | `finance.approvals.decide` (or own requested) | `?status=pending&type=` | `403` |
| `POST` | `/approvals/:id/decide` | Approve or reject request | `finance.approvals.decide` | `{ decision: 'approve'\|'reject', notes }` (`decided_by <> requested_by`) | `403` self-approve |
| `GET` | `/reports/collections` | Date-range & category collections | `finance.reports.read` | `?from=&to=&classId=&categoryId=&accountId=` | `400` |
| `GET` | `/reports/aging` | Receivable aging (0-30/31-60/61-90/90+) | `finance.reports.read` | `?asOf=&classId=` | `400` |
| `GET` | `/reports/expenses` | Expense breakdown by category/acct | `finance.reports.read` | `?from=&to=&categoryId=` | `400` |

*Compatibility:* Existing endpoints (`GET/POST /categories`, `GET/POST /structures`, `GET/POST /invoices`, `POST /invoices/bulk`, `GET /invoices/:id`, `POST /invoices/:id/waivers`, `POST /invoices/:id/cancel`, `POST /payments`, `POST /payments/:id/reverse`, `GET /reports/summary`) remain mounted at their current paths. Update `GET /api/reports/export/:dataset` to add `journal-lines`, `expenses`, `refunds`, and `account-transactions` datasets and change `payments` export (`reports.routes.ts:183`) to `LEFT JOIN student_fee_invoices`.

---

## 16. Frontend View Plan

Keep the single top-level sidebar entry (`Fees & finance` in `AppShell.tsx:95-97`) to avoid sidebar sprawl, and organize `src/components/finance/` into modular sub-views rendered via grouped horizontal tabs (respecting existing Tailwind v4 + `lucide-react` + `formatCurrency` conventions):

| Tab / View | Status | Component File | Key Capabilities |
| --- | --- | --- | --- |
| **Overview / Dashboard** | `NEW` | `FinanceDashboardTab.tsx` | Live KPIs (collections today/month, AR aging, account balances, pending approvals, integrity status banner). |
| **Invoices & Billing** | `EXTEND` | `FinanceView.tsx` (`invoices` tab) | Add **Single Invoice creation form** (with async student lookup), **Invoice Cancel button** (inline confirm), overdue badge, link to allocate wallet credit. |
| **Fee Categories & Structures** | `EXTEND` | `FinanceView.tsx` (`structures` tab) | Add edit/archive actions and GL revenue account mapping dropdown. |
| **Payment Collection & Allocation** | `NEW` | `PaymentCollectionModal.tsx` | Multi-invoice selector, category-wise allocation inputs, financial account selector, overpayment -> unallocated / credit wallet choice, idempotency key. |
| **Dual Receipts (Printable)** | `NEW` | `ReceiptPrintView.tsx` | Distinct **Student/Guardian Copy** and **Institutional/Office Copy** print layouts, school logo/footer from `/api/settings`, signature blocks, `ORIGINAL` / `REPRINT #N` / `REVERSED` watermarks, print history. |
| **Credit Wallets** | `NEW` | `CreditWalletsTab.tsx` | Student wallet balance (live sum), transaction ledger, apply credit to invoice, request manual adjustment, request refund. |
| **Accounts & Transfers** | `NEW` | `AccountsTransfersTab.tsx` | Cash/Bank/MFS accounts, opening balances, account statements, inter-account transfer request + reversal. |
| **Expenses & Vouchers** | `NEW` | `ExpensesTab.tsx` | Expense categories, voucher draft/submit/attach docs/pay/reverse workflow. |
| **Refunds & Reversals** | `NEW` | `RefundsTab.tsx` | Payment reversal modal (extended) + full/partial/wallet refund request & payout execution. |
| **Reconciliation** | `NEW` | `ReconciliationTab.tsx` | Open recon session, statement balance input, variance item tagging, request adjustment, 7-way GL integrity checker. |
| **Batch CSV Import** | `NEW` | `BatchImportTab.tsx` | Download CSV template, upload, column mapper, dry-run validation table (valid/duplicate/error), submit & atomic commit. |
| **Approval Queue** | `NEW` | `ApprovalQueueTab.tsx` | Unified maker/checker inbox (shows `disabled` approve button with explanation if current user is requester; backend enforces too). |
| **Reports & General Ledger** | `EXTEND` | `FinanceReportsTab.tsx` | Date-range filters, Trial Balance, GL Journal viewer, Category/Class collections, AR aging, Expense summary, Legacy Sub-Ledger archive, CSV exports. |
| **Audit History** | `REUSE` | Link to existing `AuditLogsView` pre-filtered to `target_type LIKE 'finance_%' / 'fee_%'` (plus per-entity history drawer). | Avoids duplicating Module 1 audit UI! |

*Student / Parent View:* Continues displaying only `My fee invoices`, `My receipts` (`student_guardian` copies only), and `My credit wallet` (read-only) — zero access to institutional tabs.

---

## 17. Forward Migration Plan (Starting at `014`)

Existing migrations **`001`–`013` are NEVER modified**. Every migration runs inside `server/db/migrate.ts` under the Stage 5 session advisory lock.

| Migration | Contents | Backfill / Compatibility | Rollback Consideration |
| --- | --- | --- | --- |
| **`014_finance_accounting_foundation.sql`** | Seed new granular RBAC permissions (`finance.allocations.*`, `finance.receipts.*`, `finance.wallets.*`, `finance.accounts.*`, `finance.transfers.*`, `finance.expenses.*`, `finance.refunds.*`, `finance.reconciliation.*`, `finance.imports.*`, `finance.approvals.*`, `finance.periods.*`, `finance.settings.manage`). Create `ledger_accounts` + seed `1000`–`5900` system accounts; `fiscal_periods`; `journal_entries` + `journal_entry_lines` + immutability triggers + deferred balance constraint trigger; `financial_accounts` + `financial_account_transactions` + immutability trigger; `finance_approval_requests` (with `approval_no_self_decision` CHECK). Optional `fee_categories.ledger_account_id` nullable FK. | Backfill initial `fiscal_periods` row(s) matching existing `academic_years` date bounds (default `'open'`). Zero impact on existing `008` invoice/payment queries. | Forward-only. Before running, take `pg_dump`. New tables can remain empty/unused if app code rolls back. |
| **`015_finance_allocations_receipts_wallets.sql`** | Extend `fee_payments` (`ALTER COLUMN invoice_id DROP NOT NULL`, add `financial_account_id`, `unallocated_amount`, `credited_to_wallet_amount`, `refunded_amount`, `payment_source`, `payer_name`, `payer_relation`, `idempotency_key`, `import_batch_id`, `journal_entry_id`, expand status CHECK). Create `payment_allocations`, `payment_allocation_items`, `receipts`, `receipt_print_logs`, `student_credit_wallets`, `credit_wallet_transactions`, `finance_refunds` + immutability triggers. | Backfill 1 active `payment_allocations` row for each existing `fee_payments` row (`allocated_amount = amount`, `status = 'active'` or `'reversed'`), plus `payment_allocation_items` proportionally/FIFO from `student_fee_invoice_items`? *(Audit in staging first if any invoice items were waived or partially paid!)* Backfill legacy `receipts` only if policy requires; recommended: keep historical `fee_payments.receipt_number` intact and issue dual `receipts` strictly for new payments. | `DROP NOT NULL` is backward-compatible with existing code once `reports.routes.ts:183` uses `LEFT JOIN`. Avoid dropping columns on rollback. |
| **`016_finance_accounts_expenses_reconciliation_imports.sql`** | Create `account_transfers`, `expense_categories`, `expense_vouchers`, `expense_attachments`, `reconciliation_sessions`, `reconciliation_items`, `payment_import_batches`, `payment_import_rows`. Add `finance_sequences` compatibility keys lazily via app (`nextSequence`). | Purely additive; no backfill of historical rows. | Purely additive; safe if rolled back to prior app version. |
| **`017_finance_legacy_gl_bridge_and_validation.sql`** *(run AFTER staging audit of live rows)* | Optional one-time idempotent backfill of pre-cutover `student_fee_invoices`, `fee_waivers`, `fee_payments`, and `finance_ledger_entries` into `journal_entries` (`source_type = 'legacy_bridge'`). Validate `finance_ledger_single_sided_nonzero` (`ALTER TABLE ... VALIDATE CONSTRAINT`) **only** after verifying zero legacy `0.00` rows exist in staging. | Requires dry-run SQL audit report on real data snapshot before execution. | Do **not** run in production until staging trial balance matches legacy `SUM(net_amount)`, `SUM(paid_amount)`, and `SUM(balance_amount)` to the exact cent. |

---

## 18. Testing Strategy

All Stage 6B+ tests follow repo conventions: `node:test` (`server/lib/*.test.ts` for pure math/validation/state-machine logic), PostgreSQL-backed integration/concurrency suite (isolated test DB, `npm run db:migrate`), and Playwright (`tests/e2e/finance*.spec.ts`).

| Scenario | Test Layer | Required DB Setup | Expected Result |
| --- | --- | --- | --- |
| Duplicate payment prevention (same `idempotencyKey` or same `ref#`) | Integration + Concurrency | Active student, open invoice, active Cash account | 1st succeeds (`201`); concurrent/repeat returns original idempotency result or `409 DUPLICATE_PAYMENT_REFERENCE`. Exactly 1 JE & 1 account inflow. |
| Payment allocation integrity (sum > payment, > invoice balance, wrong student) | Unit + Integration | 2 students, 3 invoices with multiple line items | All over-allocations / cross-student attempts fail with `400`/`409`; valid multi-invoice split persists exact `payment_allocations` + `payment_allocation_items`. |
| Balanced journal entries (DB constraint trigger) | DB Integration | Migrated PG DB, open fiscal period | Direct SQL attempting unbalanced insert (`DR 100 / CR 90`) fails at `COMMIT` with constraint error. Valid posting balances exactly. |
| Credit wallet reconciliation | Integration + Concurrency | Student with overpayment credit + unpaid invoice | Live `SUM(signed_amount)` equals GL `2200` balance; concurrent double-spend fails with `409 INSUFFICIENT_WALLET_CREDIT`. |
| Concurrent invoice allocation | Concurrency (10 parallel reqs) | 1 invoice (`balance = 100.00`), 10 parallel `25.00` payments | Exactly 4 succeed (`paid`), 6 fail (`400`/`409`), final balance `0.00`, zero deadlocks or lost updates. |
| Concurrent transfers (A -> B and B -> A simultaneously) | Concurrency | Accounts A (`500`), B (`500`) | Sorted `id ASC` lock prevents deadlock (`40P01`); final `A + B == 1000.00` invariant holds. |
| Duplicate receipt prevention | DB + Integration | Completed payment | Attempting 2nd active `student_guardian` receipt fails unique partial index; `receipt_print_logs` increments `copy_number` 1 -> 2 -> 3. |
| Unauthorized refund prevention | API + RBAC | `accountant`, `teacher`, `student`, `parent` tokens | `student`/`parent`/`teacher` get `403`; `accountant` cannot execute payout without checker approval (`403`/`409`). |
| Maker/checker self-approval restriction | API + DB Constraint | User with both `create` & `approvals.decide` | Same user approving own request fails `403 SELF_APPROVAL_FORBIDDEN`; raw SQL update violates `approval_no_self_decision`. |
| Reversal integrity (payment, allocation, transfer, expense) | Integration | Posted records across all 4 types | Double reversal rejected (`409`); original rows preserved; reversing JE mirrors original exactly; `library_fines` reopens when invoice balance > 0. |
| Account reconciliation & variance adjustment | Integration | Account with book `1000` vs statement `980` | Discrepancy item flagged (`-20`), approved adjusting JE posts `DR 5800 / CR 10xx`, book == statement == `980`. |
| Batch CSV import idempotency & all-or-nothing rollback | Integration | 10-row CSV (1 bad row, then clean CSV) | Bad CSV blocks submit (`error_rows = 1`); clean CSV re-upload rejected (`409` dup SHA-256); clean commit creates 10 payments + 20 receipts + balanced JEs atomically. |
| Parent/student financial IDOR prevention | API + E2E | 2 students, 2 linked parents | Each sees only own invoices, `student_guardian` receipts, and wallet; requesting other student's ID or `institutional_office` receipt returns `403`/`404`. |
| Authenticated browser UI workflows | Playwright Chromium (rev `1260`) | Seeded staging DB | Verify currency formatting, dual receipt print DOM & watermarks, approval inbox self-approval disabled state, inline confirms. |

---

## 19. Data Migration & Compatibility Risks

1. **Legacy `reports.routes.ts:183` `INNER JOIN`:** Making `fee_payments.invoice_id` nullable without updating this query to `LEFT JOIN` will silently drop multi-invoice payments from CSV exports. **Mitigation:** Update `reports.routes.ts` in the exact same PR as migration `015`.
2. **Legacy `0.00` cancelled invoice ledger rows (`DB-18`):** `013` added `finance_ledger_single_sided_nonzero` as `NOT VALID`. `VALIDATE CONSTRAINT` in `017` will fail if any pre-Stage-5 cancelled waived invoices exist in production. **Mitigation:** Query `SELECT count(*) FROM finance_ledger_entries WHERE debit_amount = 0 AND credit_amount = 0` in staging first; handle gracefully in `017`.
3. **Legacy `fee_payments` lacking `financial_account_id`:** Historical rows from `008` only have `payment_method` text enum. **Mitigation:** Keep `financial_account_id` nullable on `fee_payments` at the DB level; require it in Zod schema for all **new** payment requests. Optionally map legacy rows during `017` backfill to default `"Legacy Cash/Bank/MFS Clearing"` accounts.
4. **Database Role Privileges (`001` `pgcrypto` / `014` `btree_gist`):** Managed PostgreSQL may restrict `CREATE EXTENSION btree_gist`. **Mitigation:** Enforce fiscal-period overlap via `pg_advisory_xact_lock` + SQL range check in service layer unless `btree_gist` is confirmed available.
5. **Dual-Source Confusion on `student_fee_invoices.paid_amount`:** Keeping cached `paid_amount` requires every allocation/wallet/refund/reversal path to run through one shared service module (`server/services/financeAccountingService.ts`) — never update `student_fee_invoices` ad hoc in routes.
6. **App DB Role Permissions:** Immutability triggers block accidental app bugs, but production hardening must also run `REVOKE UPDATE, DELETE ON journal_entries, journal_entry_lines, financial_account_transactions, credit_wallet_transactions, receipt_print_logs, finance_ledger_entries, audit_logs FROM school_app_user;` outside the migration runner role.

---

## 20. Implementation Sequence (Phased Vertical Slices)

Each phase ships end-to-end (migration + repository/service + Zod + API + UI + tests) and must pass `typecheck`, `build`, unit tests, and **live PostgreSQL staging tests** before starting the next:

- **Stage 6B — Foundation & General Ledger (`014`):** `ledger_accounts`, `fiscal_periods`, `journal_entries`, `journal_entry_lines`, `financial_accounts`, `financial_account_transactions`, `finance_approval_requests`, COA/Periods/Accounts/Approvals APIs & UI, fee category/structure edit/archive, single-invoice UI + cancel button.
- **Stage 6C — Allocations, Dual Receipts & Credit Wallet (`015`):** Extend `fee_payments` (`reports.routes.ts` LEFT JOIN fix), `payment_allocations`, `payment_allocation_items`, `receipts`, `receipt_print_logs`, `student_credit_wallets`, `credit_wallet_transactions`, `finance_refunds`. Multi-invoice payment modal, printable dual receipts, wallet tab, refund/reversal flows.
- **Stage 6D — Transfers & Expenses (`016` part 1):** `account_transfers`, `expense_categories`, `expense_vouchers`, `expense_attachments` (magic-byte validated), approval-before-payout workflows, UI tabs.
- **Stage 6E — Reconciliation & Advanced Reports (`016` part 2):** `reconciliation_sessions`, `reconciliation_items`, 7-way GL integrity diagnostic, Trial Balance, date-range/category/aging/expense reports & CSV exports.
- **Stage 6F — Batch CSV Payment Import (`016` part 3):** Strict RFC-4180 CSV parser, column mapping, dry-run validation preview, approval ticket, atomic idempotent commit.
- **Stage 6G — Legacy Backfill, Cutover & Full Live Verification (`017`):** Staging snapshot audit, `legacy_bridge` JE backfill, `VALIDATE CONSTRAINT`, full concurrency & Chromium E2E test suite, production go-live sign-off.

---

## 21. Unresolved Business Decisions (Stakeholder Sign-Off Required Before Stage 6B)

1. **Maker/Checker Thresholds & Single-Admin Schools:** Which operations always require dual approval vs auto-approve below an amount threshold (e.g., waivers `> 500`, expenses `> 1000`, transfers `> 0`, all refunds/reversals)? Should a single-admin deployment ever be allowed an audited override or must there always be 2 distinct accounts (e.g., `accountant` + `principal`)?
2. **Fiscal Year Alignment:** Do fiscal periods follow calendar months (`Jan–Dec`), July–June (common in Bangladesh alongside `BDT`/`Asia/Dhaka`), or `academic_years` boundaries?
3. **Waiver-to-Line-Item Allocation:** Currently `fee_waivers` applies at the **invoice header** level (`008:116-127`). Should waivers remain invoice-level (pro-rata cap across line items during reporting) or be tied to specific `student_fee_invoice_items` / fee categories?
4. **Cross-Sibling / Family Payments:** Should a single payment receipt ever split across multiple sibling students sharing one guardian, or stay strictly one student per payment?
5. **Library Fine & Transport Fee Accounting:** Should `library_fines` forwarded to Finance post Revenue to `4050 Library Fines`, and should future transport billing auto-generate invoice items mapped to `4040 Transport Revenue`?
6. **Batch CSV Error Handling:** Should a CSV batch containing 1 invalid row out of 200 strictly block submission (`all-or-nothing`, recommended default), or allow committing valid rows while exporting rejected rows?
7. **Legacy Pre-Cutover Data Migration:** Confirm whether existing production/staging data requires row-by-row `legacy_bridge` journal entries or a single summarized opening-balance entry at cutover date.
8. **XLSX Upload Support:** Confirm whether strict CSV template support is sufficient at launch, or approve adding `exceljs` for native `.xlsx` uploads.
9. **Master Specification Reconciliation:** Provide the original SCHOOL MONITOR Master Specification (if available externally) so final acceptance can verify exact naming/policy requirements.

---

*End of Stage 6A Architecture Blueprint. No application source files, migrations, configurations, dependencies, or database records were modified.*
