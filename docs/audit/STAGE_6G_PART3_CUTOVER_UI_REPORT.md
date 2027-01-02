# Stage 6G Part 3 — Legacy Financial Cutover UI & Operational Controls Report

No historical financial cutover was executed during Stage 6G Part 3.

## 1. Status Summary

- **UI Implementation**: Complete (wired into existing `FinanceView.tsx` state-based navigation)
- **Unit & Static Contract Tests**: `249/249` passed (`0` failed, `38` suites)
- **Typecheck & Production Build**: PASS (`compile_applet` and `lint_applet`)
- **HTTP Auth Smoke Checks**: PASS (`health/ready=503`, `cutover/execution-availability=401`, `cutover/batches=401`)
- **Unauthenticated Browser Smoke Check**: PASS (`0` console errors, `0` warnings at `1440×900`)
- **PostgreSQL Live Integration**: **NOT VERIFIED** (`DATABASE_URL`/`PGHOST` unset; `GET /api/health/ready` returns `HTTP 503`)
- **Authenticated Browser UI Flows**: **NOT VERIFIED** (blocked by unavailable PostgreSQL session storage)

## 2. Files Created & Modified

### Created
- `src/components/finance/stage6gHelpers.ts` — pure `BigInt` minor-unit currency helpers (`BDT` default), permission gate (`hasStage6gPermissionUi`), dashboard KPI aggregation, row filtering, approval eligibility checks, execution precondition evaluation, backup attestation form validation, idempotency key generation, SQL-safe API error formatting, and exact server notice/warning strings.
- `src/components/finance/LegacyCutoverPanel.tsx` — top-level cutover workspace with server execution status banner, KPI cards derived from real API batches, read-only preview batch creation form, filterable/paginated batch list, and detail navigation.
- `src/components/finance/LegacyCutoverDetailPanel.tsx` — batch header, preview refresh/cancel draft actions, 4 sub-tabs (`preview`, `reconciliation`, `approval_backup`, `execution_history`), classification KPI strip, searchable/filtered read-only preview rows, reconciliation breakdown with exact `BigInt` variance, explicit note on unextracted legacy categories, and linked opening-balance records.
- `src/components/finance/LegacyCutoverExecutionPanel.tsx` — unified approval submission/status view (linking to the existing Finance Approval Queue), immutable operator backup attestation form and history, server-driven execution availability banner, unmet preconditions list, guarded execution confirmation dialog (`EXECUTE APPROVED CUTOVER`), duplicate-submission lock (`executingRef`), execution result banner, execution history, and source-to-journal traceability table.
- `tests/unit/stage6gPart3CutoverUi.test.ts` — 12 focused unit and static UI/API contract tests covering helpers, permissions, approvals, attestations, execution controls, error sanitization, and safety contracts.
- `docs/audit/STAGE_6G_PART3_CUTOVER_UI_REPORT.md` — this report.

### Modified
- `src/components/finance/types.ts` — added Stage 6G DTO interfaces matching Part 1/Part 2 API responses.
- `src/components/finance/FinanceView.tsx` — added `'cutover'` tab, gated by `finance.cutover.read` (unconditionally denied for `student`/`parent`), mounted `LegacyCutoverPanel`, and expanded `canViewApprovals` so `finance.cutover.manage` / `finance.cutover.approve` users can also open the shared `Approvals` tab button.

### Unchanged / Preserved
- Migrations `001`–`020` untouched.
- `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` remains unset/disabled by default.
- No React Router, ORM, mock financial data, or duplicate approval/accounting engines introduced.

## 3. Defects Found & Fixed During Verification

1. **JSON body serialization (`apiRequest`)**: `LegacyCutoverPanel`, `LegacyCutoverDetailPanel`, and `LegacyCutoverExecutionPanel` initially passed plain objects to `apiRequest(..., { body })` instead of `JSON.stringify(...)`. Caught by `tsc` and fixed across all 5 mutating requests (`preview`, `cancel`, `submit-approval`, `backup-attestations`, `execute`).
2. **`currencyCode` literal inference (`stage6gHelpers.ts`)**: `DEFAULT_CUTOVER_CURRENCY = 'BDT' as const` narrowed default parameter types to `'BDT'`. Widened `currencyCode: string = DEFAULT_CUTOVER_CURRENCY` in `formatMinorUnitsExact`, `formatCutoverMoney`, and `computeCutoverDashboardStats`.
3. **Shared `Approvals` tab button visibility (`FinanceView.tsx`)**: Moved cutover permission checks above `canViewApprovals` and included `canManageCutover || canApproveCutover` so cutover-only approvers/managers see the `Approvals` tab button matching the tab panel guard.

## 4. APIs Integrated

All calls use existing `apiRequest` (`credentials: 'include'`, `X-Requested-With: XMLHttpRequest`) against real Part 1 & Part 2 routes:
- `GET /api/finance/cutover/execution-availability` (workspace & `?batchId=...`)
- `GET /api/finance/cutover/batches`
- `POST /api/finance/cutover/preview`
- `GET /api/finance/cutover/batches/:id`
- `GET /api/finance/cutover/batches/:id/rows`
- `POST /api/finance/cutover/batches/:id/cancel`
- `POST /api/finance/cutover/batches/:id/submit-approval`
- `GET /api/finance/cutover/batches/:id/backup-attestations`
- `POST /api/finance/cutover/batches/:id/backup-attestations`
- `POST /api/finance/cutover/batches/:id/execute`
- `GET /api/finance/cutover/batches/:id/executions`
- `GET /api/finance/cutover/executions/:executionId/entries`
- Shared `Approvals` tab (`GET /api/finance/approvals`) via `onOpenSharedApprovals`

## 5. Security, Permissions & Operational Controls

- **Permission gating**: `hasStage6gPermissionUi` mirrors backend checks for `finance.cutover.read`, `finance.cutover.manage`, `finance.cutover.approve`, and `finance.cutover.execute`, unconditionally denying `student` and `parent` roles even if permission strings are present.
- **Backup attestation workflow**: Operator-entered `backupReference`, explicit verification checkbox, and optional `attestationNote`. Displays verbatim declaration-only notice: *"The application records the operator declaration only. It does not independently verify backup integrity or restorability."* Never sends client-supplied `attestedBy` or `attestedAt`; history is read-only.
- **Execution control behavior**: Driven strictly by server-returned `executionEnabled` (no client-side flag override). When disabled, renders verbatim *"Legacy financial cutover execution is currently disabled."* Lists every unmet precondition (flag, DB availability, execute permission, non-dry-run scope, approved status, maker/checker `executor !== approver` with no admin bypass, zero variance, zero missing/manual-review rows, confirmed backup attestation, valid SHA-256 fingerprint). Requires the warning banner and exact confirmation phrase `EXECUTE APPROVED CUTOVER`, plus an in-flight `executingRef` lock and unique idempotency key.
- **Error sanitization & XSS safety**: `formatCutoverApiError` maps `401`/`403`/`503` cleanly and suppresses raw SQL/constraint error text. No `dangerouslySetInnerHTML` usage.

## 6. Verification Results

- **Command**: `npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`
  - Result: **249 pass / 0 fail / 38 suites** (includes `tests/unit/stage6gPart3CutoverUi.test.ts` — 12 tests).
  - Scope note: Unit and static contract tests only; do **not** test live PostgreSQL transactions or authenticated React rendering.
- **Command**: `compile_applet` & `lint_applet`
  - Result: **PASS** (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json` + Vite production build).
- **HTTP checks** (`http://127.0.0.1:3000`):
  - `GET /api/health/ready` → `503` (PostgreSQL unconfigured)
  - `GET /api/finance/cutover/execution-availability` → `401`
  - `GET /api/finance/cutover/batches` → `401`
- **Browser smoke check** (`playwright-cli`, headless Chromium `1440×900`):
  - Landing screen renders *"PostgreSQL configuration required"* cleanly with `0` console errors and `0` warnings.
  - Screenshot captured at `.playwright-cli/stage6g-part3-smoke.png`.

## 7. Known Limitations

- PostgreSQL is not provisioned in this environment, so live cutover preview generation, approval workflow persistence, backup attestation insertion, guarded execution, execution history loading, and authenticated browser inspection inside `FinanceView` are all **NOT VERIFIED**.
- The backend scanner currently covers `student_fee_invoices`, `student_fee_invoice_items`, `fee_payments`, and `fee_waivers`; unallocated receipts, student credit wallet liabilities, and refund liabilities are not fabricated in the UI and display an explicit scope notice instead.
- All monetary formatting defaults to `BDT` when batch currency is omitted.
