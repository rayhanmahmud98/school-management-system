# SCHOOL MONITOR — Stage 6D Part 4: Finance Frontend Integration Report

**Date:** 2026-12-29
**Scope:** Stage 6D Part 4 (Frontend Integration for Account Transfers, Expense Categories, Expense Vouchers, Attachments, and Approval Queue).
**Status:** Frontend integration implemented and verified against unit/SSR tests, TypeScript, production build, and unauthenticated/CSRF Playwright smoke checks. **Live PostgreSQL & authenticated browser workflows: `BLOCKED / NOT VERIFIED`. NOT PRODUCTION READY.**

---

## 1. Frontend Sections Implemented

1. **Finance Navigation Integration (`FinanceView.tsx`, `FinanceOverviewPanel.tsx`)**
   - Added three state-based tabs inside the existing `FinanceView` tab bar (after `Accounts`), preserving all Stage 6C sections with no duplication:
     - `Transfers` (`transfers`)
     - `Expense categories` (`expense_categories`)
     - `Expense vouchers` (`expenses`)
   - Extended `OverviewTargetTab` in `FinanceOverviewPanel.tsx` with `'transfers' | 'expense_categories' | 'expenses'`.
   - Aligned `canViewApprovals` strictly with backend `requireApprovalQueueAccess` in `server/routes/financeAccounting.routes.ts` (`admin`, `finance.reports.read`, `finance.approvals.request`, or `finance.approvals.decide`) so users holding only `finance.transfers.approve` or `finance.expenses.approve` do not see an `Approvals` tab that returns HTTP 403.

2. **Account Transfers (`AccountTransfersPanel.tsx`)**
   - Authoritative server-side status count cards loaded via lightweight `pageSize=1&status=...` queries (`total`, `pending_approval`, `executed`, `rejected`, `cancelled`, `reversed`).
   - Search, status, and date-range filters with pagination (`PAGE_SIZE = 25`).
   - Create transfer form using backend financial accounts (masked numbers and authoritative `currentBalance`), preventing same-account selection, validating decimal amounts with BigInt `parseMoneyToMinor`, and preventing duplicate submits. Never computes account sufficiency client-side.
   - Detail modal displaying metadata, ledger postings, and reversal history.
   - Maker/checker gated approve, reject, cancel, and reverse confirmation dialogs with Escape-key close.

3. **Expense Categories (`ExpenseCategoriesPanel.tsx`)**
   - Search and status filter (`active` / `inactive`).
   - Create form filtering Chart of Accounts entries strictly to active, non-control `expense` GL accounts via `filterEligibleExpenseLedgerAccounts`.
   - Edit modal with **read-only immutable `code`** (matching migration 016 trigger).
   - Activate/deactivate confirmation dialog. **No hard delete UI.** Escape-key close.

4. **Expense Vouchers (`ExpenseVouchersPanel.tsx`)**
   - Authoritative 7-status count cards via lightweight `pageSize=1&status=...` queries (`draft`, `pending_approval`, `approved`, `rejected`, `paid`, `cancelled`, `reversed`).
   - Search, status, category, and date-range filters with pagination (`PAGE_SIZE = 25`).
   - Create and edit draft form (active categories only, optional attachment selection on create/edit).
   - Detail modal with attachment management and full state/permission action matrix (`edit`, `submit`, `approve`, `reject`, `pay`, `cancel`, `reverse`), payout confirmation showing voucher/payee/category/amount/account, rejection reason dialog, reversal confirmation, and Escape-key close.

5. **Approval Queue Integration (`ApprovalsPanel.tsx`)**
   - Structured Stage 6D request summaries for `account_transfer`, `transfer_reversal`, `expense_payment`, and `expense_reversal` (plus Stage 6C fallback for `receiptNumber`, `invoiceNumber`, `refundNumber`).
   - Per-request maker/checker gating via `canDecide && canDecideApprovalUi(item, currentUser)` (no Super Admin self-approval bypass).
   - Added `submitting` lock on decide/cancel actions, Escape-key close on dialogs, and `expense_payment` post-approval guidance pointing users to the `Expense vouchers` tab for payout execution.

---

## 2. Components and Files Changed

### Created
- `src/components/finance/stage6dHelpers.ts` — Shared UI permission mirror, status badge mapping, action visibility matrices, BigInt decimal form validators, attachment validation/encoding/blob-download helpers, approval summary formatter, and safe API error extractor.
- `src/components/finance/AccountTransfersPanel.tsx` — Account Transfers panel.
- `src/components/finance/ExpenseCategoriesPanel.tsx` — Expense Categories panel.
- `src/components/finance/ExpenseVouchersPanel.tsx` — Expense Vouchers & Attachments panel.
- `tests/unit/stage6dFrontend.test.ts` — Stage 6D Part 4 unit, security, blob-download error, and `renderToStaticMarkup` SSR render tests (placed under `tests/unit/` to keep `tsconfig.json` browser-only and `tsconfig.server.json` server-only).
- `docs/audit/STAGE_6D_PART4_FRONTEND_REPORT.md` — This report.

### Updated
- `src/components/finance/types.ts` — Added Stage 6D DTO types (`AccountTransferStatusDto`, `AccountTransferListItemDto`, `AccountTransferDetailDto`, `ExpenseCategoryStatusDto`, `ExpenseCategoryItemDto`, `ExpenseVoucherStatusDto`, `ExpenseAttachmentMetaDto`, `ExpenseVoucherListItemDto`, `ExpenseVoucherDetailDto`).
- `src/components/finance/ApprovalsPanel.tsx` — Integrated `canDecideApprovalUi`, `getStatusBadgeClass`, `summarizeApprovalRequest`, `submitting` lock, Escape-key close, and `expense_payment` post-approval guidance.
- `src/components/finance/FinanceOverviewPanel.tsx` — Extended `OverviewTargetTab` with `'transfers' | 'expense_categories' | 'expenses'`.
- `src/components/finance/FinanceView.tsx` — Added `Transfers`, `Expense categories`, and `Expense vouchers` tabs and panel rendering; aligned `canViewApprovals` with backend `requireApprovalQueueAccess`.

### Unchanged
- Migrations `001`–`016`, `server/lib/financeAccounting.ts`, `server/repositories/accountingRepository.ts`, and Stage 6D Part 3 backend routes/services were not modified.
- No new runtime or dev dependencies were installed (no React Router, no new UI framework).

---

## 3. API Endpoints Integrated

All requests use the existing `apiRequest` client (`credentials: 'include'`, `X-Requested-With: XMLHttpRequest`), except binary attachment download which uses `fetch` with identical credentials and CSRF header via `downloadAttachmentBlob`.

- **Account Transfers (`AccountTransfersPanel.tsx`):**
  - `GET /api/finance/accounts`
  - `GET /api/finance/transfers` (filters, pagination, and per-status `pageSize=1` authoritative count queries)
  - `GET /api/finance/transfers/:id`
  - `POST /api/finance/transfers`
  - `POST /api/finance/transfers/:id/approve`
  - `POST /api/finance/transfers/:id/reject`
  - `POST /api/finance/transfers/:id/cancel`
  - `POST /api/finance/transfers/:id/reverse`
- **Expense Categories (`ExpenseCategoriesPanel.tsx`):**
  - `GET /api/finance/expenses/categories`
  - `GET /api/finance/ledger/accounts?type=expense&active=true`
  - `POST /api/finance/expenses/categories`
  - `PATCH /api/finance/expenses/categories/:id` (edit and activate/deactivate)
- **Expense Vouchers & Attachments (`ExpenseVouchersPanel.tsx`):**
  - `GET /api/finance/expenses/categories`
  - `GET /api/finance/accounts`
  - `GET /api/finance/expenses` (filters, pagination, and per-status `pageSize=1` authoritative count queries)
  - `GET /api/finance/expenses/:id`
  - `POST /api/finance/expenses`
  - `PATCH /api/finance/expenses/:id`
  - `POST /api/finance/expenses/:id/submit`
  - `POST /api/finance/expenses/:id/approve`
  - `POST /api/finance/expenses/:id/reject`
  - `POST /api/finance/expenses/:id/cancel`
  - `POST /api/finance/expenses/:id/pay`
  - `POST /api/finance/expenses/:id/reverse`
  - `POST /api/finance/expenses/:id/attachments`
  - `GET /api/finance/expenses/:id/attachments/:attachmentId` (authorized blob download)
  - `DELETE /api/finance/expenses/:id/attachments/:attachmentId` (archive in draft/rejected/cancelled)
- **Approval Queue (`ApprovalsPanel.tsx`):**
  - `GET /api/finance/approvals`
  - `POST /api/finance/approvals/:id/decide`
  - `POST /api/finance/approvals/:id/cancel`

---

## 4. Permission and State-Based Action Behavior

- **RBAC Parity:** `hasStage6dPermissionUi` mirrors backend `hasStage6dPermission` (`server/lib/financeTransfersExpenses.ts`) exactly — verified by unit test across all 14 Stage 6D permissions and 8 role/permission combinations. `student` and `parent` are unconditionally denied in both UI and backend.
- **Account Transfer Statuses:** Per migration `016` and Stage 6D Part 3 backend, `account_transfers` statuses are `pending_approval | executed | rejected | cancelled | reversed`. There is **no persistent `'approved'` status** because approval atomically executes the transfer into `'executed'`.
- **Transfer Action Matrix (`getTransferAvailableActions`):**
  - `pending_approval`: Approve/Reject require `finance.transfers.approve` **and** `requestedBy !== currentUser.id` (even for `admin`). Cancel requires `finance.transfers.create` and requester ownership (or `admin`).
  - `executed`: Reverse requires `finance.transfers.reverse`.
  - `rejected`, `cancelled`, `reversed`: No mutating actions.
- **Voucher Action Matrix (`getVoucherAvailableActions`):**
  - `draft`: Edit/Submit (`finance.expenses.create`), Cancel (owner or `admin`), Upload/Archive attachment (`finance.expenses.attachments.manage`).
  - `pending_approval`: Approve/Reject require `finance.expenses.approve` **and** `requestedBy !== currentUser.id` (even for `admin`). Upload attachment allowed with manage permission; edit and archive blocked.
  - `approved`: Pay (`finance.expenses.pay`), Upload attachment (with manage permission), Cancel (owner or `admin`). Edit and archive blocked.
  - `paid`: Reverse (`finance.expenses.reverse`). Edit, cancel, upload, and archive blocked.
  - `rejected` / `cancelled`: Archive attachment allowed with manage permission; upload, edit, pay, and cancel blocked.
  - Download attachment always requires `finance.expenses.attachments.read`.
- **Approval Queue (`ApprovalsPanel.tsx`):**
  - `canDecideApprovalUi` enforces `status === 'pending'`, `requestedBy !== user.id` (blocking self-approval even for `admin`), non-family role, and matching `requiredPermission` (with Stage 6D fallback only when `requiredPermission` is a Stage 6D permission).
  - `FinanceView` `canViewApprovals` matches backend `requireApprovalQueueAccess` strictly.

---

## 5. Attachment UI Behavior

- Enforces the 8 MB maximum (`MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024`) and allows only `application/pdf`, `image/jpeg`, `image/png`, and `image/webp` with matching file extensions (`.pdf`, `.jpg`/`.jpeg`, `.png`, `.webp`).
- Rejects empty files, oversized files, disallowed MIME types (e.g., `text/html`, `application/octet-stream`), and MIME/extension mismatches before upload.
- Sanitizes displayed and downloaded filenames via `sanitizeDisplayFilename` (strips directory traversal segments and unsafe characters).
- Downloads via `downloadAttachmentBlob` using authenticated `fetch` (`credentials: 'include'`, `X-Requested-With: XMLHttpRequest`) and triggers a safe blob object-URL download without ever rendering HTML or opening popups. Non-OK responses throw `ApiClientError` with clear 403/404 messages.
- Raw `content_bytes` is never referenced or loaded in list/detail UI views (enforced by static assertion in `tests/unit/stage6dFrontend.test.ts`).
- **Note:** File encoding uses `FileReader.readAsDataURL` and upload uses `fetch`-based `apiRequest`, so there is no XHR byte-level upload progress bar.

---

## 6. Tests Executed and Exact Results

Command:
```bash
npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts
```
Result: **`126` tests, `16` suites, `126` pass, `0` fail, `0` skipped** (exit code `0`).

New Stage 6D Part 4 coverage (`tests/unit/stage6dFrontend.test.ts`, 13 tests):
1. `hasStage6dPermissionUi` exact parity with backend `hasStage6dPermission`.
2. `getTransferAvailableActions` maker/checker self-approval blocking and terminal-state matrix.
3. `getVoucherAvailableActions` full 7-status and attachment action matrix.
4. `canDecideApprovalUi` blocking self-approval, decided requests, and family roles.
5. `validateTransferFormInput` BigInt decimal precision and same-account rejection.
6. `filterEligibleExpenseLedgerAccounts` and `validateExpenseCategoryFormInput` (active non-control expense accounts, code format on create, immutable code on edit).
7. `validateExpenseVoucherDraftInput` and `validateExpensePayInput`.
8. Attachment validation (`8 MB` boundary, empty, MIME, extension mismatch), `sanitizeDisplayFilename`, and `formatFileSize`.
9. `summarizeApprovalRequest` for `account_transfer`, `transfer_reversal`, `expense_payment`, `expense_reversal`, and Stage 6C `refund` fallback.
10. `extractSafeErrorMessage` (`ApiClientError` field details + safe non-API fallback) and `getStatusBadgeClass`.
11. `downloadAttachmentBlob` error handling on mocked `403` JSON and `404` responses.
12. Real `renderToStaticMarkup` SSR render checks on `FinanceView` (admin, student, parent, transfer-approver-only), `AccountTransfersPanel`, `ExpenseCategoriesPanel`, `ExpenseVouchersPanel`, and `ApprovalsPanel`.
13. Static safety check confirming zero usage of `dangerouslySetInnerHTML`, `content_bytes`, `window.alert`, or `window.open` across Stage 6D frontend modules.

---

## 7. TypeScript, Lint, and Build Results

- `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`): **PASS** (exit code `0`).
- `compile_applet` (`typecheck && vite build`): **PASS** — `Build succeeded - the applet is compiled`.
- `restart_dev_server`: **PASS** — `Dev server restarted successfully`.

---

## 8. Browser Verification Status

Command:
```bash
npx playwright test tests/e2e/finance.spec.ts tests/e2e/reports-settings.spec.ts --output=/tmp/pw-6d4 --reporter=line && rm -rf /tmp/pw-6d4
```
Result: **`6 passed (1.4s)`** (unauthenticated 401 and CSRF enforcement smoke checks only).

Live HTTP checks:
- `GET http://localhost:3000/` → `HTTP 200` (SPA shell served cleanly).
- `GET http://localhost:3000/api/health/ready` → `status: "not_ready"`, `database.configured: false`.

---

## 9. PostgreSQL Verification Limitations

- **`BLOCKED / NOT VERIFIED`:** No PostgreSQL database is configured in this environment (`DATABASE_URL` / `PG*` unset).
- Live authenticated browser workflows (creating/approving/reversing transfers, managing expense categories/vouchers, uploading/downloading real binary attachments to PostgreSQL BYTEA, verifying live GL postings and account balances) could **not** be executed.

---

## 10. Remaining Defects or Incomplete Functionality

1. **Pre-existing backend error mapping (Part 3):** Oversized payloads hitting the global `1mb` JSON parser still return `500` instead of `413` from `errorHandler`. Attachment uploads use a dedicated route-scoped `12mb` parser and are unaffected.
2. **Upload progress bar:** `FileReader` base64 + `fetch` `apiRequest` provides submitting/disabled state rather than a byte-level XHR progress bar.
3. **Database & end-to-end verification gap:** Full authenticated UI + PostgreSQL + migration `016` verification remains blocked until a PostgreSQL instance is provisioned.
4. **Stage 6E not started:** Stopped cleanly at the end of Stage 6D Part 4 as requested.
