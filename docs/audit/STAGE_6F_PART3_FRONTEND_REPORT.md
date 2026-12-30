# SCHOOL MONITOR — Stage 6F Part 3: Payment CSV Import Frontend Integration Report

**Date:** 2026-12-30  
**Scope:** Frontend integration for CSV payment imports inside the existing `FinanceView` workspace (no backend payment logic or migration changes; migrations `001`–`018` untouched).

---

## 1. Files Created & Modified

### Created
- `src/components/finance/stage6fHelpers.ts` — pure, unit-testable helper module for `finance.imports.*` permission checks, CSV file validation, browser base64 reading with progress reporting, status/validation/processing label and badge mapping, action gating, API-backed dashboard counting, client-side loaded-page search, HTTP error sanitization/formatting, and idempotency key generation.
- `src/components/finance/PaymentImportsPanel.tsx` — main **Payment imports (CSV)** workspace with API-backed dashboard metrics strip, collapsible CSV upload & dry-run preview form, and searchable/filterable batch history table with pagination.
- `src/components/finance/PaymentImportDetailPanel.tsx` — batch detail & dry-run preview view with metadata card, strict row/payment count cards, grouped error summaries, executed payment references linked to `ReceiptsPanel`, paginated/filterable row table, single-row inspection modal, all-or-nothing execution confirmation modal, and cancel batch modal.
- `tests/unit/stage6fPart3Frontend.test.ts` — 10 automated unit and contract tests covering helpers, permissions, CSV validation, status rendering, action gating, error handling, and component wiring.

### Modified
- `src/components/finance/types.ts` — appended Stage 6F DTO interfaces mirroring exact backend response schemas.
- `src/components/finance/FinanceView.tsx` — added `'imports'` to `FinanceTab`, computed `canReadImports` via `hasStage6fPermissionUi(currentUser, 'finance.imports.read')`, added the **Payment imports** tab button (Indigo active border), and mounted `<PaymentImportsPanel onOpenReceipts={handleOpenReceipts} />`.

### Unchanged / Preserved
- No migrations `001`–`018` modified.
- No backend payment logic, `collectPaymentTx`, CSV parser, or API routes modified.
- No React Router, XLSX, or ExcelJS packages installed.
- No mock financial records or synthetic dashboard data introduced.

---

## 2. Finance Navigation & RBAC Integration

- Tab added to existing state-based navigation in `FinanceView.tsx`: **Payment imports** (`tab === 'imports'`).
- Permission enforcement mirrors backend `hasStage6fImportPermission` with zero fallback permissions:
  - `finance.imports.read` — required to view the tab, dashboard metrics, batch history, batch details, rows, and results.
  - `finance.imports.create` — required to upload CSV previews and cancel `previewed` or `blocked` batches.
  - `finance.imports.execute` — required to open the execution confirmation modal and submit `POST /batches/:id/execute`.
- `student` and `parent` roles are unconditionally denied in both `FinanceView.tsx` and `PaymentImportsPanel.tsx` (zero API calls fired when unauthorized).
- Active financial account selection for CSV uploads reuses `GET /api/finance/accounts` (requires `finance.accounts.read`, displays `code`, `name`, and `accountType` only — never `accountNumberMasked`). If a user has `finance.imports.create` without `finance.accounts.read`, the UI renders an explicit explanatory banner instead of failing silently.

---

## 3. Exact Backend API Routes Wired

All requests use the existing authenticated `apiRequest` client (`src/lib/api.ts`), which includes session cookies and CSRF header (`X-Requested-With: XMLHttpRequest`):

| Operation | Method & Path | Permission |
|---|---|---|
| List batch history | `GET /api/finance/imports/payments/batches?status=&from=&to=&page=&pageSize=` | `finance.imports.read` |
| Active financial accounts picker | `GET /api/finance/accounts` | `finance.accounts.read` |
| Batch detail & summary | `GET /api/finance/imports/payments/batches/:id` | `finance.imports.read` |
| Paginated / filtered batch rows | `GET /api/finance/imports/payments/batches/:id/rows?validationStatus=&processingStatus=&page=&pageSize=` | `finance.imports.read` |
| Single row detail | `GET /api/finance/imports/payments/batches/:id/rows/:rowNumber` | `finance.imports.read` |
| Refresh processing results | `GET /api/finance/imports/payments/batches/:id/results` | `finance.imports.read` |
| Upload CSV & dry-run preview | `POST /api/finance/imports/payments/preview` | `finance.imports.create` |
| Execute all-or-nothing batch | `POST /api/finance/imports/payments/batches/:id/execute` | `finance.imports.execute` |
| Cancel unprocessed batch | `POST /api/finance/imports/payments/batches/:id/cancel` | `finance.imports.create` |

---

## 4. Import Dashboard Metrics (Honest API-Backed Scoping)

- No dedicated `/imports/payments/summary` endpoint exists in Stage 6F Parts 1–2.
- Dashboard cards derive **strictly** from real API responses (`pagination.total` for Total Batches, and loaded page batch statuses/row counts for Blocked/Draft, Ready to confirm, Completed, Failed, Imported rows, Processed payments, and Invalid/Duplicate rows).
- When `pagination.total > loadedBatchCount`, a subtle note explicitly informs the user that status and row breakdowns reflect the current page.
- No fabricated metrics exist and no authoritative financial currency totals are calculated in React.
- Failed/rolled-back batches always report `0` processed payments.

---

## 5. CSV Upload & Dry-Run Preview Workflow

- File input accepts `.csv,text/csv` only; Excel files (`.xlsx`, `.xls`, `.xlsm`, `.xlsb`, `.ods`, `.numbers`) and non-`.csv` extensions are rejected immediately before reading.
- Enforces client-side limits matching the backend (`PAYMENT_IMPORT_MAX_CSV_BYTES = 2 MB`, non-empty, filename length ≤ 255, no path traversal characters). Backend validation remains authoritative.
- Displays selected filename and formatted file size (`formatFileSize`).
- Uses `FileReader.readAsDataURL` via `readFileAsBase64` with a native accessible `<progress>` indicator (no inline styles).
- Double-submission guard via `uploadingRef` + `isUploading` disabled state and client-generated `idempotencyKey`.
- Immediately opens `PaymentImportDetailPanel` on the server-returned batch and rows so users can inspect every valid, invalid, and duplicate row without silently dropping anything.

---

## 6. All-or-Nothing Execution Confirmation & Safety Guards

- Execution button (`Confirm & execute import`) is **hidden/disabled** when ANY of the following hold:
  - Missing `finance.imports.execute` permission
  - `batch.status !== 'previewed'` (`blocked`, `executed`, `failed`, `cancelled`)
  - `batch.invalidRows > 0` or `batch.duplicateRows > 0`
  - `batch.validRows <= 0`
  - `!batch.canExecute`
  - Execution is already in flight (`isExecuting`)
- Accessible confirmation dialog (`role="dialog" aria-modal="true"`) displays:
  - Financial account (`code — name`)
  - Total / Valid / Invalid / Duplicate row counts
  - Expected payment count
  - Server-validated import total (`batch.totalValidAmount` formatted via `money()`)
  - Exact required warning:
    > `"All-or-nothing import: if any row fails server-side revalidation or payment processing, the entire financial transaction will roll back."`
  - Explicit confirmation checkbox required before enabling **Execute import**.
- Sends `{ confirmExecution: true, expectedCsvSha256: batch.csvSha256, idempotencyKey }` to the backend.
- Guards against repeated clicks via `executingRef.current` + disabled button states.
- Never reports success before backend confirms `status === 'executed'`.
- On failure or HTTP `409` conflict, closes the modal, displays a sanitized user-actionable error banner, and re-fetches authoritative state from `/results` and `/rows`.

---

## 7. Batch History, Details & Actions

- **Batch History**: displays batch ref, filename, financial account, row breakdown (`Total / Valid / Invalid / Duplicate`), processed payment count, status badge, uploader & timestamp, completion timestamp, and **View** action.
  - Server-backed filters: `status`, `from`, `to`, pagination (`page`/`pageSize`).
  - Client-side search across the currently loaded page (`batchNumber`, `originalFilename`, `financialAccountCode`, `financialAccountName`, `uploadedByName`).
  - Loading, empty, and error states with Retry button.
- **Batch Details**: displays full metadata, SHA-256 checksum prefix, status/policy banners, grouped validation error summaries, paginated/filterable row table (`validationStatus` & `processingStatus` filters), and single-row inspection modal (`rawData`, resolved student name/code, amount, date, method, external ref, validation errors, processing status, receipt number).
- **Batch Actions**: View, Refresh results, Confirm & execute (gated strictly as above), Cancel batch (`previewed`/`blocked` only, requires reason ≥ 3 chars via accessible modal).
- **Status Labels**: `previewed` → `Ready for confirmation`, `blocked` → `Blocked`, `executed` → `Completed`, `failed` → `Failed`, `cancelled` → `Cancelled`, in-flight → `Processing`.

---

## 8. Receipt & Payment Integration

- For `executed` batches, `resultSummary.successfulPaymentReferences` renders a dedicated **Posted payments & receipts** table with row number, receipt number, student code, external reference, date, amount, and **Open receipt** button.
- Reuses `FinanceView`'s existing `handleOpenReceipts(paymentId)` callback to switch directly to `ReceiptsPanel` focused on that payment.
- Also exposes per-row **Receipt** quick links in the row table and inspection modal when `batch.status === 'executed' && row.paymentId`.
- Zero receipt, payment, wallet, or GL creation occurs on the frontend.

---

## 9. Security & Data-Safety Checks

- Zero `dangerouslySetInnerHTML`, `window.alert`, `window.confirm`, or `window.open`.
- Zero raw SQL or stack trace exposure (`formatPaymentImportApiError` sanitizes unexpected errors and handles HTTP `409`, `403`, `413`, `503` cleanly).
- Zero exposure of `accountNumberMasked` in upload picker, history, or detail views.
- Zero hardcoded credentials or mock accounts.
- Accessible native semantics (`role="dialog"`, `aria-modal="true"`, `<label htmlFor>`, `<progress>`, focusable buttons, keyboard-friendly controls).

---

## 10. Verification Results

| Check | Result | Notes |
|---|---|---|
| Full test suite (`npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`) | **PASS (`220/220` tests, `34` suites, `0` failed)** | Includes 10 new Stage 6F Part 3 tests |
| TypeScript (`lint_applet`: `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | **PASS** | 0 errors |
| Production build (`compile_applet`) | **PASS** | Clean Vite + server bundle |
| Dev server restart (`restart_dev_server`) | **PASS** | Serving on port 3000 |
| Playwright Chromium smoke check (`http://localhost:3000`, `1440×900`) | **PASS** | 0 console errors, 0 warnings; rendered PostgreSQL configuration gate as expected |
| Unauthenticated route checks (`curl`) | **PASS** | `GET /` → `200`, `GET /api/finance/imports/payments/batches` → `401`, `POST /preview` (no CSRF) → `403`, `GET /api/health/ready` → `503` |
| Authenticated DB-backed UI flows (upload CSV, preview, execute, cancel, receipt navigation against live PostgreSQL) | **NOT VERIFIED** | PostgreSQL is not configured in this environment (`DATABASE_URL`/`PGHOST` unset; `/api/health/ready` returns `HTTP 503`) |

---

## 11. Known Limitations & Environment Constraints

1. **PostgreSQL unavailable:** End-to-end authenticated browser testing of live CSV upload, dry-run validation against real `students`/`payments`, atomic execution, rollback on failure, and receipt navigation could not be executed in this container because PostgreSQL credentials are not configured.
2. **Client-side batch history search scope:** Because the Stage 6F Part 2 `GET /api/finance/imports/payments/batches` endpoint accepts `status`, `financialAccountId`, `from`, `to`, `page`, and `pageSize` (without a server-side `search` query parameter), the search input filters only the currently loaded page (`Search loaded page...`).
3. **Dashboard totals scope:** Because no dedicated summary aggregation endpoint exists in Parts 1–2, status and row breakdowns reflect loaded page records (honestly labeled when `pagination.total > loadedBatchCount`).

---

## 12. Ready State

Stage 6F Part 3 frontend integration is complete at source level, type-checked, built, tested (`220/220` passing), and smoke-checked with zero console errors. Configure PostgreSQL and run migrations `001`–`018` to perform live end-to-end verification before production rollout.
