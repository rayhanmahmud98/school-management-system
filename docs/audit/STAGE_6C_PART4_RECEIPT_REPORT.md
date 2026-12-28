# SCHOOL MONITOR — STAGE 6C PART 4 REPORT
## Dual Receipt Generation, Immutable Snapshots & Print Management

**Date:** 28 December 2026  
**Status:** Code Implemented & Non-DB Checks Passing — Live PostgreSQL & Authenticated Browser Checks Blocked (no PostgreSQL instance configured in this runtime)  
**Scope:** Stage 6C Part 4 of 7 only. No migrations added or altered (`001`–`015` preserved). No React Router, ORM, or PDF library introduced. Stage 6C Part 5 not started.

---

## 1. Summary of Changes

### Pure Domain Helpers
- **Added `server/lib/financeReceipts.ts`**:
  - `buildReceiptSequenceKey` / `formatReceiptNumber`: separate yearly sequence keys `RCP-SG:YYYY` (`RCP-SG-YYYY-NNNNNN`) and `RCP-IO:YYYY` (`RCP-IO-YYYY-NNNNNN`), preserving legacy `RCP:YYYY`.
  - `sanitizeMaskedAccountNumber`: guarantees only trailing 4 characters are preserved if an unmasked account number is ever passed.
  - `buildDualReceiptSnapshots`: produces distinct `student_guardian` and `institutional_office` immutable JSONB snapshots with BigInt minor-unit totals (`fromMinorUnits`/`toMinorUnits`). Strictly omits institutional/GL/collector/filing metadata from `student_guardian` snapshots.
  - `evaluateReceiptAccess`: pure RBAC and ownership evaluator enforcing family isolation, staff-only institutional copy access, staff-only reprint logging, and staff-only print history.
  - `computeNextPrintMetadata`: enforces `copyNumber = 1` as `'original'` (no watermark), rejects duplicate `'original'` prints, requires `reprint` after original with mandatory reason (`>= 3` characters), and marks reprints with `showDuplicateWatermark: true`.

### Validation Schemas
- **Updated `shared/schemas/finance.ts`**:
  - Added `RECEIPT_TYPES`, `RECEIPT_STATUSES`, `RECEIPT_PRINT_TYPES`, `listReceiptsQuerySchema`, `printReceiptSchema`, `reprintReceiptSchema`, and corresponding TypeScript types.

### Transactional Service Layer & Payment Integration
- **Added `server/services/financeReceiptService.ts`**:
  - `issueDualReceiptsForPaymentTx`: serialized per payment with `pg_advisory_xact_lock(hashtext('dual_receipts:' || paymentId))`; idempotent (returns existing 2 active receipts without duplicating; raises `409 INCOMPLETE_RECEIPT_PAIR` on corrupted single-row state). Loads `school_settings` (`WHERE id = 1`), student & current `student_enrollments`, `financial_accounts` (`account_number_masked` only), collector `users.full_name`, and active `payment_allocations`/`payment_allocation_items` grouped by invoice with remaining balance after allocation. Inserts exactly 2 rows into `receipts` and writes `dual_receipts_issued` audit log.
  - `getPaymentReceiptSummariesTx`: loads existing active receipts inside transaction for idempotency replays.
  - `listReceipts`, `listPaymentReceipts`, `listStudentReceipts`, `getReceiptDetail`, `getInstitutionalReceiptForPayment`, `getReceiptPrintHistory`: parameterized SQL with `buildFinanceOwnershipClause` scoping and strict `student_guardian` filtering for `student`/`parent`.
  - `recordReceiptPrint`: runs inside `withTransaction`, acquires row-level lock `FOR UPDATE OF r` on `receipts`, re-verifies ownership/RBAC, computes next `copy_number`, inserts immutable append-only row into `receipt_print_logs`, writes `receipt_printed` or `receipt_reprinted` audit log, and returns `showDuplicateWatermark`.
- **Updated `server/services/financePaymentService.ts`**:
  - `collectPayment()` invokes `issueDualReceiptsForPaymentTx` atomically inside the same transaction after payment confirmation GL entry (`DR Cash/Bank/MFS / CR 2100`), optional immediate allocation (`DR 2100 / CR 1100`), and optional excess wallet credit (`DR 2100 / CR 2200`). Any receipt error rolls back the entire payment transaction.
  - On `idempotencyKey` replay, returns existing `receipts` via `getPaymentReceiptSummariesTx` with zero duplicate inserts.

### API Routes (`server/routes/finance.routes.ts`)
All routes sit behind `requireAuth`, global CSRF validation (for mutations), Zod validation, and `requirePermission('finance.read')` with granular policy checks inside `financeReceiptService.ts`:
- `GET /api/finance/receipts`
- `GET /api/finance/receipts/:id`
- `GET /api/finance/receipts/:id/print-logs` (staff-only)
- `POST /api/finance/receipts/:id/print` (original print, copy #1)
- `POST /api/finance/receipts/:id/reprint` (staff-only, mandatory reason >= 3 chars)
- `GET /api/finance/payments/:id/receipts` (family sees `student_guardian` only)
- `GET /api/finance/payments/:id/receipts/institutional` (staff-only)
- `GET /api/finance/students/:studentId/receipts` (ownership-scoped)

### Frontend UI (`src/components/finance/` & `src/index.css`)
- **Updated `src/components/finance/types.ts`**: added receipt DTO interfaces.
- **Added `src/components/finance/ReceiptsPanel.tsx`**:
  - Receipt list with search, copy-type filter (hidden for students/parents), status filter, and pagination.
  - Distinct **Student / Guardian Copy** (with payer/authorized signature block; no internal accounting refs) and **Institutional / Office Copy** (with collector name, paired student receipt number, payment/allocation/wallet journal references, payment ID, and filing note).
  - Visible **`DUPLICATE / REPRINT`** diagonal watermark and badge for reprints.
  - A4-friendly print view (`@page { size: A4 portrait; margin: 12mm; }` + `print:hidden` navigation/controls/list).
  - Reprint modal enforcing mandatory reason (`>= 3` chars).
  - Staff-only print & reprint history table.
- **Updated `src/components/finance/FinanceView.tsx`**:
  - Added `'receipts'` tab (state-driven, no React Router) and mounted `ReceiptsPanel`.
  - Surfaces issued dual receipt numbers and an **Open Dual Receipts** shortcut immediately after payment recording when dual receipts are returned.
- **Updated `src/index.css`**: added `@media print` rules for crisp A4 portrait printing without layout clutter.

---

## 2. RBAC Permission Mapping (No New Migration)

No separate `finance.receipts.*` permission rows were added because this stage intentionally preserves migrations `001`–`015`:
- **Student/Guardian Copy View & Original Print**: `finance.read` + `buildFinanceOwnershipClause` (`student` / `parent` strictly restricted to own/linked students).
- **Institutional/Office Copy View**: staff-only (`!student && !parent`) + (`admin` or `finance.payments.record` or `finance.reports.read` or `finance.payments.refund`).
- **Reprint Logging**: staff-only (`admin` or `finance.payments.record` or `finance.reports.read` or `finance.payments.refund`) + mandatory reason `>= 3` chars.
- **Print History View**: staff-only (`admin` or `finance.payments.record` or `finance.reports.read` or `finance.payments.refund`).

---

## 3. Verification Results

| Check | Command / Tool | Result |
|---|---|---|
| Unit & static wiring tests | `npx --yes tsx --test server/lib/*.test.ts` | **PASS — 49/49 tests (6 suites, 0 failed)** |
| TypeScript check (client + server) | `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | **PASS** |
| Production build | `compile_applet` | **PASS** |
| Dev server restart | `restart_dev_server` | **PASS** |
| Non-auth Playwright smoke tests | `npx playwright test tests/e2e/finance.spec.ts tests/e2e/reports-settings.spec.ts` | **PASS — 6/6 tests (1.4s)** covering 401 & CSRF 403 for all 8 new receipt routes |
| Live PostgreSQL transaction/trigger tests | Requires PostgreSQL instance | **NOT VERIFIED / BLOCKED** |
| Authenticated end-to-end browser & visual print tests | Requires PostgreSQL + seeded user sessions | **NOT VERIFIED / BLOCKED** |

---

## 4. Known Limitations & Carryover Notes

1. **No live PostgreSQL in this environment**: Trigger enforcement (`trg_receipts_guard`, `trg_receipt_print_logs_immutable`), advisory locks, `FOR UPDATE OF r` concurrency, transaction rollback on receipt failure, and sequence increment behavior must be verified against a live PostgreSQL instance after deployment.
2. **Historical payments**: Pre-existing `fee_payments` rows do **not** have fabricated dual receipts. Legacy `fee_payments.receipt_number` values remain intact.
3. **Payment collector UI**: Full multi-invoice collector UI with `financialAccountId` picker is scheduled for Stage 6C Part 6; `FinanceView.tsx`'s legacy single-invoice form still submits to `POST /api/finance/payments`.
4. **Dedicated `finance.receipts.*` DB permissions**: Not added to avoid introducing a migration in Part 4; current mapping uses existing seeded Finance permissions.
5. **Ready for Stage 6C Part 5** (stopping here as instructed).
