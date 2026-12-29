# SCHOOL MONITOR — Stage 6D Part 3: Backend Services, Account Transfers & Expense Management Report

## 1. Executive Summary

Stage 6D Part 3 implements the backend business logic, double-entry accounting integration, maker/checker approval dispatch, attachment upload/download/archive pipeline, API routes, and automated unit/static verification for **Account Transfers**, **Expense Categories**, **Expense Vouchers**, and **Expense Attachments**.

- **Schema Status**: Zero changes were made to migrations `001`–`016`. Migration `016_account_transfers_expenses.sql` satisfied all backend requirements without modification.
- **Scope Preserved**: Backend only — no Stage 6D frontend, no Stage 6E code, no ORM, no React Router, no third-party dependencies added.
- **Critical Defect Found & Fixed During Testing**: Replaced a grouped regex quantifier in `server/lib/uploadValidation.ts` (`STRICT_BASE64_RE`) with a linear-time flat check (`STRICT_BASE64_CHARS_RE`) after our 8 MB+ attachment test triggered `RangeError: Maximum call stack size exceeded` in V8.
- **Live PostgreSQL Status**: `BLOCKED / NOT VERIFIED` in this runtime (no live PostgreSQL database is configured). Live SQL execution, trigger behavior, locking under concurrency, and authenticated end-to-end financial workflows require execution against a live PostgreSQL instance before production use.

---

## 2. Files Created and Modified

### Created
- `server/lib/financeTransfersExpenses.ts` — Pure Stage 6D domain helpers: `MAX_EXPENSE_ATTACHMENT_BYTES` (`8388608`), `Stage6dPermission`, `hasStage6dPermission`, `buildStage6dSequenceKey`, `formatStage6dNumber`, `sortAccountIdsForLocking`, `computeSha256Hex`, `validateTransferInput`, `assertAccountCanOutflow`, `assertExpenseCategoryLedgerEligible`, `assertTransferStatusTransition`, `assertVoucherStatusTransition`, `buildAccountTransferJournalLines`, `buildExpensePaymentJournalLines`.
- `server/services/financeTransferService.ts` — Account transfer listing, detail, maker request creation, atomic approval execution, rejection, cancellation, reversal request, and atomic reversal execution.
- `server/services/financeExpenseService.ts` — Expense category CRUD (no hard delete), expense voucher lifecycle (`draft` → `pending_approval` → `approved` → `paid` → `reversed`, plus `rejected`/`cancelled`), reversal request/execution, and attachment upload/download/archive.
- `server/routes/financeTransferExpense.routes.ts` — Express 5 router exposing all Stage 6D endpoints with unconditional `student`/`parent` blocking, granular RBAC, Zod validation, and route-scoped `12mb` JSON parsing solely on `POST /api/finance/expenses/:id/attachments`.
- `server/lib/financeTransfersExpenses.test.ts` — 18 focused unit, schema, upload-validation, and static security/wiring tests.
- `docs/audit/STAGE_6D_PART3_BACKEND_REPORT.md` — This report.

### Modified
- `shared/schemas/finance.ts` — Added `'transfer_reversal'` and `'expense_reversal'` to `APPROVAL_REQUEST_TYPES`; added Stage 6D status constants, MIME constants, and Zod validation schemas (reusing existing `positiveMoneySchema` from line 365 after catching a duplicate declaration during compilation).
- `server/lib/financeAccounting.ts` — Added optional `expenseCategoryId` to `JournalLineCandidate` / `ValidatedJournalLine`, passed it through `validateJournalLines` and `buildReversalLines`, and widened `buildSequenceKey` prefix union to `'JV' | 'APR' | 'TRF' | 'EXP'`.
- `server/repositories/accountingRepository.ts`:
  - Extended `nextAccountingSequence` prefix type to `'JV' | 'APR' | 'TRF' | 'EXP'`.
  - Updated `defaultRequiredPermissionForApproval` for `account_transfer`, `transfer_reversal`, `expense_payment`, and `expense_reversal`.
  - Persisted and returned `expense_category_id` in `postJournalEntryTx`, `getJournalEntryDetail`, and generic `journal_reversal` line mapping.
  - Blocked generic `journal_reversal` on `source_type IN ('transfer', 'expense')` with `409 GENERIC_REVERSAL_FORBIDDEN` in both `requestJournalReversal` and `decideApprovalRequest`.
  - Dispatched `account_transfer`, `transfer_reversal`, `expense_payment`, and `expense_reversal` approvals (plus `account_transfer` / `expense_payment` rejections) atomically inside `decideApprovalRequest`.
- `server/routes/finance.routes.ts` — Mounted `financeTransferExpenseRouter` before `financeAccountingRouter`.
- `server/app.ts` — Added `/^\/api\/finance\/expenses\/[^/]+\/attachments\/?$/` to the `defaultJsonParser` bypass alongside student/staff upload paths, preserving the global `1mb` JSON limit on all other routes.
- `server/lib/uploadValidation.ts` — Replaced recursive grouped base64 regex quantifier with linear-time `STRICT_BASE64_CHARS_RE` to prevent V8 stack overflow on multi-megabyte uploads.

---

## 3. Account Transfer Backend

- **Creation (`POST /api/finance/transfers`)**: Validates distinct active accounts, positive amount, mandatory reason, and idempotency key (rejects conflicting reuse with `409 IDEMPOTENCY_CONFLICT`). Locks accounts in deterministic sorted UUID order (`sortAccountIdsForLocking`). Allocates `TRF-YYYY-NNNNNN` sequence number. Atomically creates `account_transfers` (`status = 'pending_approval'`) and linked `finance_approval_requests` (`request_type = 'account_transfer'`). Zero GL or balance impact on creation.
- **Execution (`POST /api/finance/transfers/:id/approve` or `POST /api/finance/approvals/:id/decide`)**: Runs atomically inside `decideApprovalRequest`. Enforces `requested_by !== actor.userId` (even for `admin`). Locks transfer and both accounts in sorted UUID order. Derives live source balance strictly from `SUM(financial_account_transactions.amount)` — never adds `opening_balance` metadata. Enforces `allow_negative_balance`. Posts balanced `transfer` journal (`DR destination asset / CR source asset`, never touching revenue or expense), inserts `transfer_out` (negative) and `transfer_in` (positive), transitions transfer and approval to `'executed'`.
- **Reject / Cancel**: Reject transitions `pending_approval` → `rejected` with mandatory reason (`>= 3` chars). Cancel permits requester or `admin` on `pending_approval` only, cancelling both transfer and pending approval request.
- **Reversal (`POST /api/finance/transfers/:id/reverse`)**: Creates `transfer_reversal` maker/checker request (blocks duplicate pending/approved/executed reversal requests). On distinct checker approval, checks destination account outflow policy, posts `manual_reversal` journal swapping original debit/credit lines, inserts opposing `transfer_reversal` account transactions (`inflow` to source, `outflow` to destination), marks transfer `'reversed'`, and marks approval `'executed'`.

---

## 4. Expense Category Backend

- **Endpoints**: `GET /api/finance/expenses/categories`, `POST /api/finance/expenses/categories`, `PATCH /api/finance/expenses/categories/:id`.
- **Validation**: Requires mapped `ledger_accounts` row to have `account_type = 'expense'`, `is_control_account = false`, and `is_active = true` (both on create and when changing mapping or reactivating).
- **Immutability / Audit Integrity Note**: `updateExpenseCategorySchema` intentionally omits `code` because migration `016` trigger `trg_expense_categories_guard` explicitly locks `expense_categories.code` after creation for audit stability. Hard deletion is intentionally unsupported — categories are deactivated via `PATCH { status: 'inactive' }`.
- **Protection**: Deactivated categories are rejected on new voucher creation and submission while remaining visible on historical vouchers and reports.

---

## 5. Expense Voucher Lifecycle Backend

Strict two-step approval + payout flow:
1. **Draft (`POST /api/finance/expenses`, `PATCH /api/finance/expenses/:id`)**: Allocates `EXP-YYYY-NNNNNN`, validates active expense category and optional active financial account, supports idempotency key. Only `draft` vouchers can be edited.
2. **Submit (`POST /api/finance/expenses/:id/submit`)**: Transitions `draft` → `pending_approval` and creates `finance_approval_requests` (`request_type = 'expense_payment'`).
3. **Approve / Reject (`POST /api/finance/expenses/:id/approve`, `POST /api/finance/expenses/:id/reject`, or `/approvals/:id/decide`)**: Distinct checker required. Approve transitions voucher to `'approved'` and leaves `finance_approval_requests.status = 'approved'` (zero GL or balance impact). Reject transitions voucher to `'rejected'`.
4. **Pay (`POST /api/finance/expenses/:id/pay`)**: Requires `approved` voucher and `finance.expenses.pay` permission. Locks voucher and chosen financial account `FOR UPDATE`, derives live balance from `SUM(financial_account_transactions.amount)`, enforces `allow_negative_balance`, posts balanced `expense` journal (`DR expense category ledger` with `expense_category_id` / `CR financial account ledger`), inserts negative `expense_payment` transaction, marks voucher `'paid'`, and transitions approval request `'approved'` → `'executed'`.
5. **Cancel (`POST /api/finance/expenses/:id/cancel`)**: Allowed for creator, requester, or `admin` on `draft`, `pending_approval`, or `approved` vouchers (never `paid` or `reversed`). Cancels linked pending approval if present.
6. **Reverse (`POST /api/finance/expenses/:id/reverse`)**: Creates `expense_reversal` maker/checker request on `paid` vouchers only. On distinct checker approval, posts `manual_reversal` journal preserving `expense_category_id`, inserts positive `expense_reversal` inflow transaction restoring financial account balance, marks voucher `'reversed'`, and marks approval `'executed'`.

---

## 6. Approval Engine Integration & Generic Reversal Protection

- `defaultRequiredPermissionForApproval` maps:
  - `account_transfer` → `finance.transfers.approve`
  - `transfer_reversal` → `finance.transfers.reverse`
  - `expense_payment` → `finance.expenses.approve`
  - `expense_reversal` → `finance.expenses.reverse`
- `decideApprovalRequest` dispatches all 4 approval types atomically inside the same database transaction (no nested `withTransaction`).
- Rejection hooks update `account_transfers` and `expense_vouchers` to `'rejected'` cleanly.
- Generic `journal_reversal` is strictly blocked with `409 GENERIC_REVERSAL_FORBIDDEN` for `source_type = 'transfer'` and `source_type = 'expense'` in both `requestJournalReversal` and `decideApprovalRequest`, preventing GL/sub-ledger desynchronization.

---

## 7. Expense Attachment Pipeline

- **Storage & Limits**: Stored in PostgreSQL `expense_attachments.content_bytes` (`BYTEA`), capped at `8 MB` (`8,388,608` bytes) matching migration `016` `CHECK` constraint.
- **Body Parser Isolation**: `server/app.ts` retains global `express.json({ limit: '1mb' })` and bypasses only `/^\/api\/finance\/expenses\/[^/]+\/attachments\/?$/` (plus existing student/staff upload paths). `POST /expenses/:id/attachments` runs `requireStage6dPermission('finance.expenses.attachments.manage')` **before** `attachmentJsonParser = express.json({ limit: '12mb' })`, preventing unauthenticated/unauthorized oversized body parsing.
- **Security Checks**: Strict linear-time base64 decoding (`decodeBase64Strict`), magic-byte MIME verification (`application/pdf`, `image/jpeg`, `image/png`, `image/webp`), extension-to-MIME check, filename sanitization (`sanitizeDownloadFilename`), SHA-256 checksum storage, and dual-key download check (`WHERE id = $1 AND voucher_id = $2 AND archived_at IS NULL`).
- **Response Headers**: `Content-Type`, `Content-Length`, `Content-Disposition: attachment; filename="<safe>"`, `X-Content-Type-Options: nosniff`.
- **Metadata Hygiene**: `listExpenseVouchers` and `getExpenseVoucherDetail` never select `content_bytes`.
- **Archival**: `DELETE /api/finance/expenses/:id/attachments/:attachmentId` soft-archives (`archived_at = NOW()`) only on `draft`, `rejected`, or `cancelled` vouchers — zero hard `DELETE` SQL anywhere in Stage 6D services.

---

## 8. API Endpoint Inventory

All endpoints are mounted under `/api/finance` behind `requireAuth` and CSRF middleware, and unconditionally return `403` for `student` and `parent` roles:

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/transfers` | `finance.transfers.read` | List/filter transfers |
| `GET` | `/transfers/:id` | `finance.transfers.read` | Transfer detail + account transactions |
| `POST` | `/transfers` | `finance.transfers.create` | Create pending transfer + approval request |
| `POST` | `/transfers/:id/approve` | `finance.transfers.approve` | Approve & execute transfer (maker/checker) |
| `POST` | `/transfers/:id/reject` | `finance.transfers.approve` | Reject pending transfer |
| `POST` | `/transfers/:id/cancel` | `finance.transfers.create` | Cancel pending transfer (requester/admin) |
| `POST` | `/transfers/:id/reverse` | `finance.transfers.reverse` | Request transfer reversal approval |
| `GET` | `/expenses/categories` | `finance.expenses.read` | List/filter categories (registered before `/expenses/:id`) |
| `POST` | `/expenses/categories` | `finance.expenses.categories.manage` | Create category |
| `PATCH` | `/expenses/categories/:id` | `finance.expenses.categories.manage` | Update/activate/deactivate category |
| `GET` | `/expenses` | `finance.expenses.read` | List/filter vouchers |
| `POST` | `/expenses` | `finance.expenses.create` | Create draft voucher |
| `GET` | `/expenses/:id` | `finance.expenses.read` | Voucher detail + attachment metadata |
| `PATCH` | `/expenses/:id` | `finance.expenses.create` | Edit draft voucher |
| `POST` | `/expenses/:id/submit` | `finance.expenses.create` | Submit draft for approval |
| `POST` | `/expenses/:id/approve` | `finance.expenses.approve` | Approve pending voucher (maker/checker) |
| `POST` | `/expenses/:id/reject` | `finance.expenses.approve` | Reject pending voucher |
| `POST` | `/expenses/:id/pay` | `finance.expenses.pay` | Execute payout & post GL journal |
| `POST` | `/expenses/:id/cancel` | `finance.expenses.create` | Cancel draft/pending/approved voucher |
| `POST` | `/expenses/:id/reverse` | `finance.expenses.reverse` | Request expense reversal approval |
| `POST` | `/expenses/:id/attachments` | `finance.expenses.attachments.manage` | Upload attachment (12 MB route-scoped JSON parser) |
| `GET` | `/expenses/:id/attachments/:attachmentId` | `finance.expenses.attachments.read` | Download attachment bytes |
| `DELETE` | `/expenses/:id/attachments/:attachmentId` | `finance.expenses.attachments.manage` | Soft-archive attachment |

---

## 9. Verification Results

| Check | Result | Notes |
| --- | --- | --- |
| `npx --yes tsx --test server/lib/*.test.ts` | **PASS — 113/113 tests, 0 failures** | Includes 18 new Stage 6D Part 3 tests and all prior Stage 6B/6C/migration/security tests |
| `compile_applet` (`tsc` + `vite build`) | **PASS** | Clean frontend and server build |
| `lint_applet` (`bun run typecheck`) | **PASS** | Zero TypeScript errors |
| `restart_dev_server` | **PASS** | Dev server restarted cleanly |
| Playwright smoke (`finance.spec.ts`, `reports-settings.spec.ts`) | **PASS — 6/6 passed (1.4s)** | Unauthenticated 401 + CSRF 403 enforcement verified |
| Direct HTTP checks on Stage 6D routes | **PASS** | `GET /transfers`, `/expenses`, `/expenses/categories` → `401`; `POST /transfers` & `/expenses/:id/attachments` without CSRF → `403`; `1.2 MB` POST to `/expenses/:id/attachments` with `X-Requested-With` bypassed global `1mb` parser → `401` |
| Oversized `1.2 MB` POST to `/transfers` (observed side note) | **500 (pre-existing)** | Blocked by global `1mb` JSON parser as expected; `errorHandler` maps `entity.too.large` to `500` rather than `413` (pre-existing shared middleware outside Part 3 scope) |

---

## 10. Risks, Gaps & Unverified Items

- **Live PostgreSQL Verification (`BLOCKED / NOT VERIFIED`)**: No live PostgreSQL database is provisioned in this environment. The following remain unverified at runtime:
  - Migration `016` execution and trigger enforcement (`trg_expense_categories_guard`, `trg_journal_lines_immutable`, append-only transaction triggers).
  - Row-level locking order (`FOR UPDATE`) and concurrent balance-race prevention under parallel transfer/expense execution.
  - Idempotency key conflict handling and sequence rollover (`TRF-YYYY-NNNNNN`, `EXP-YYYY-NNNNNN`).
  - Authenticated end-to-end flows (maker create → checker approve → payout → reversal → trial balance reconciliation → attachment binary round-trip in PostgreSQL `BYTEA`).
- **Pre-existing `errorHandler` status mapping**: Oversized JSON bodies rejected by the global `1mb` parser currently return `500` instead of `413`. Consider mapping `err.type === 'entity.too.large'` to `413 PAYLOAD_TOO_LARGE` in a dedicated middleware cleanup task.
- **No `expense_categories.code` edits**: Enforced intentionally by migration `016` trigger `trg_expense_categories_guard`; documented so the Stage 6D frontend renders `code` as read-only when editing existing categories.

---

## 11. Stage 6C Regression Check

All existing Stage 6C Part 1–7 unit, integration, migration `015`, and Playwright smoke tests pass without modification (`113/113` total unit tests, `6/6` Playwright checks). No legacy payment, receipt, wallet, refund, or waiver routes were altered.

---

## 12. Production Readiness Statement

**NOT PRODUCTION READY — Live PostgreSQL execution and authenticated end-to-end staging tests are required before deployment.**

Stage 6D Part 3 backend code is implemented, type-checked, built, linted, unit-tested, and smoke-verified for unauthenticated security boundaries. Do **not** begin Stage 6D frontend integration or Stage 6E until ready to proceed.
