# Stage 6E Part 3 — Reconciliation Backend Implementation Report

**Date:** 2026-12-30  
**Scope:** Backend implementation only for financial account reconciliation built directly on migration `017_reconciliation_foundation.sql`. No frontend UI, no financial statements/reports, no modifications to migrations `001`–`017`, and no Stage 6F/6G work.

---

## 1. Summary of Changes

### Created Files
- `server/lib/financeReconciliation.ts` — Pure, unit-testable domain helpers:
  - Exact 9 granular permissions (`STAGE6E_RECON_PERMISSIONS`) and `hasStage6ePermission` (unconditionally blocks `student`/`parent`, zero fallback bypasses).
  - `REC-YYYY-000001` number formatter, SHA-256 checksum helper, statement text normalization, and duplicate fingerprinting with `occurrenceIndex`.
  - Session editability & transition guards matching migration `017`.
  - Statement attachment validation (`validateReconciliationAttachment`) supporting PDF, JPEG, PNG, WebP (reusing `uploadValidation.ts`) plus strict UTF-8 CSV checks (rejecting binary/null/ZIP/EXE/HTML/XML/SVG/script content and enforcing 8 MB max).
  - Strict zero-dependency RFC-4180 CSV parser (`parseBankStatementCsv`) supporting UTF-8 BOM, CRLF/LF, quoted fields, escaped `""`, signed amount or split debit/credit columns, strict `YYYY-MM-DD` / `DD/MM/YYYY` calendar checks, accounting parenthesis negatives, period bounds, custom column mapping, 2 MB / 5,000-row limits, and row-level error reporting.
  - Candidate match scorer (`scoreMatchCandidate` — assistance only) and strict 1-to-1 match guard (`assertCanMatchStatementToBookTx`).
  - Authoritative BigInt minor-unit calculation engine (`calculateReconciliationSummary`).
  - Adjustment accounting treatment validator (`validateAdjustmentAccountingTreatment`) and balanced journal line builder (`buildReconciliationAdjustmentJournalLines`).
- `server/services/financeReconciliationService.ts` — Parameterized PostgreSQL service layer managing sessions, attachments, manual/CSV statement items, candidate lookups, matching/unmatching, authoritative summary calculation, adjustment requests & atomic approval execution, submission, approval/rejection, completion, controlled reopening, and approval/match history.
- `server/routes/financeReconciliation.routes.ts` — Express 5 router mounted under `/api/finance/reconciliation/*` with unconditional `student`/`parent` blocking, granular `finance.reconciliation.*` RBAC, route-scoped `12mb` JSON parser ordered **after** RBAC on attachment uploads, and hardened attachment download headers.
- `server/lib/financeReconciliation.test.ts` — 26 unit, CSV, attachment, matching, calculation, accounting, maker/checker, and static security wiring tests.

### Modified Files
- `shared/schemas/finance.ts` — Added `reconciliation_completion` and `reconciliation_reopen` to `APPROVAL_REQUEST_TYPES` plus all Stage 6E reconciliation constants and Zod schemas.
- `server/lib/financeAccounting.ts` — Widened `buildSequenceKey` prefix union to include `'REC'`.
- `server/app.ts` — Added targeted `defaultJsonParser` (`1mb`) bypass solely for `/^\/api\/finance\/reconciliation\/sessions\/[^/]+\/attachments\/?$/`.
- `server/repositories/accountingRepository.ts`:
  - Widened `nextAccountingSequence` prefix type to `'JV' | 'APR' | 'TRF' | 'EXP' | 'REC'`.
  - Mapped `reconciliation_adjustment` and `reconciliation_completion` to `'finance.reconciliation.approve'`, and `reconciliation_reopen` to `'finance.reconciliation.reopen'`.
  - Blocked generic `journal_reversal` on `source_type = 'reconciliation_adj'` (`409 GENERIC_REVERSAL_FORBIDDEN`) in both `requestJournalReversal` and `decideApprovalRequest`.
  - Dispatched all three reconciliation approval types (both `approve` and `reject`) atomically inside `decideApprovalRequest` (no nested `withTransaction`).
- `server/routes/finance.routes.ts` — Imported and mounted `financeReconciliationRouter` before `financeAccountingRouter`.

---

## 2. Database & Migration Status

- **Migrations `001`–`017` were NOT modified.**
- No schema defect requiring migration changes was discovered during Part 3 implementation.
- **Note on `exception_reason`:** Migration `017` provides a nullable `exception_reason` column on `reconciliation_sessions`, but no dedicated exception-approval permission exists in `017`. Accordingly, Part 3 enforces **strict zero-unresolved-difference completion** (completion and submission are rejected if any unmatched statement item, unmatched book transaction, timing-difference item, pending adjustment, or non-zero unexplained variance remains).
- **Note on completed-session history:** Because `reconciliation_sessions` maintains one row per session (preserving `completed_by`/`completed_at` and historical figures during `completed` → `reopened`), full snapshots before and after each completion/reopen cycle are also permanently stored in `finance_approval_requests.payload_json` and `audit_logs` (`reconciliation_session_completed`, `reconciliation_session_reopened`).

---

## 3. API Endpoints Implemented (Under `/api/finance`)

| Method | Path | Permission | Purpose |
|---|---|---|---|
| `GET` | `/reconciliation/sessions` | `finance.reconciliation.read` | Paginated session list |
| `POST` | `/reconciliation/sessions` | `finance.reconciliation.create` | Create draft session with per-account overlap lock & book balance snapshot |
| `GET` | `/reconciliation/sessions/:id` | `finance.reconciliation.read` | Detail + summary + metadata (omits `content_bytes`) |
| `PATCH` | `/reconciliation/sessions/:id` | `finance.reconciliation.create` | Update draft/reopened statement balances/reference/notes |
| `POST` | `/reconciliation/sessions/:id/cancel` | `finance.reconciliation.create` | Cancel session without posted adjustments |
| `GET` | `/reconciliation/sessions/:id/summary` | `finance.reconciliation.read` | Authoritative recalculated summary |
| `GET` | `/reconciliation/sessions/:id/approvals` | `finance.reconciliation.read` | Session approval request history |
| `POST` | `/reconciliation/sessions/:id/attachments` | `finance.reconciliation.import` | Upload evidence (RBAC → `12mb` parser → 8 MB strict check) |
| `GET` | `/reconciliation/sessions/:id/attachments/:attachmentId` | `finance.reconciliation.read` | Download evidence (`attachment`, `nosniff`, audited) |
| `DELETE` | `/reconciliation/sessions/:id/attachments/:attachmentId` | `finance.reconciliation.import` | Soft-archive attachment (draft/reopened only) |
| `POST` | `/reconciliation/sessions/:id/items` | `finance.reconciliation.import` | Add manual statement line with occurrence fingerprint |
| `POST` | `/reconciliation/sessions/:id/items/csv-preview` | `finance.reconciliation.import` | Dry-run CSV validation & duplicate report (read-only) |
| `POST` | `/reconciliation/sessions/:id/items/csv-import` | `finance.reconciliation.import` | All-or-nothing transactional CSV import |
| `GET` | `/reconciliation/sessions/:id/candidates` | `finance.reconciliation.read` | Unmatched book tx candidates on same account (optional scoring) |
| `GET` | `/reconciliation/sessions/:id/matches` | `finance.reconciliation.read` | Full match & unmatch lineage |
| `POST` | `/reconciliation/sessions/:id/matches` | `finance.reconciliation.match` | Strict 1-to-1 exact-amount match |
| `POST` | `/reconciliation/sessions/:id/matches/:matchId/unmatch` | `finance.reconciliation.match` | One-way unmatch with mandatory reason (`>= 3` chars) |
| `POST` | `/reconciliation/sessions/:id/adjustments` | `finance.reconciliation.adjust` | Create maker adjustment request + approval ticket |
| `POST` | `/reconciliation/sessions/:id/adjustments/:adjustmentId/approve` | `finance.reconciliation.approve` | Checker approval & atomic GL/account posting |
| `POST` | `/reconciliation/sessions/:id/adjustments/:adjustmentId/reject` | `finance.reconciliation.approve` | Checker rejection with mandatory reason |
| `POST` | `/reconciliation/sessions/:id/submit` | `finance.reconciliation.submit` | Submit balanced session for review |
| `POST` | `/reconciliation/sessions/:id/approve` | `finance.reconciliation.approve` | Checker approval (re-verifies live balances under lock) |
| `POST` | `/reconciliation/sessions/:id/reject` | `finance.reconciliation.approve` | Checker rejection back to draft |
| `POST` | `/reconciliation/sessions/:id/complete` | `finance.reconciliation.complete` | Lock approved session after live balance re-check |
| `POST` | `/reconciliation/sessions/:id/reopen-request` | `finance.reconciliation.submit` OR `finance.reconciliation.reopen` | Request controlled reopening (approval strictly requires `finance.reconciliation.reopen` by a distinct user) |

---

## 4. Core Accounting & Transaction Safeguards

- **Authoritative Book Balances:** Always computed strictly via `SUM(financial_account_transactions.amount)` (`< period_start_date` for opening, `<= period_end_date` for closing). Never double-counts `financial_accounts.opening_balance`.
- **No Uniqueness Collisions Across Adjustments:** Posted reconciliation adjustments write `source_type = 'reconciliation_adj'` and **`source_id = adjustment.id`** (never `session.id`) with `idempotencyKey = 'reconciliation_adj:' + adjustment.id`, allowing multiple adjustments inside the same session without violating `UNIQUE (financial_account_id, source_type, source_id)`.
- **Explicit Accounting Treatment:** `bank_charge` requires outflow + active non-control `expense` account (blocks `5800`); `interest_income` requires inflow + active non-control `revenue` account (blocks `5800`); `cash_shortage` requires outflow (`expense`/`asset`); `cash_overage` requires inflow (`revenue`/`liability`). Control accounts, inactive accounts, and same-account counterparts are rejected.
- **Overdraft Protection:** Outflow adjustments lock the `financial_accounts` row and enforce `allow_negative_balance` against `SUM(financial_account_transactions.amount)`.
- **Matching Never Alters Ledger:** Matching/unmatching only updates `reconciliation_matches` and `reconciliation_statement_items.match_status`, preserving `financial_account_transactions` untouched.
- **Generic Reversal Blocked:** `journal_entries` with `source_type = 'reconciliation_adj'` cannot be reversed via generic `journal_reversal` (`409 GENERIC_REVERSAL_FORBIDDEN`).

---

## 5. Security Controls Verified at Source / Unit Level

- Unconditional `403` for `student` and `parent` roles across `/api/finance/reconciliation/*`.
- Exact granular `finance.reconciliation.*` checks with zero fallback bypasses.
- Global `1mb` JSON limit preserved everywhere except `/api/finance/reconciliation/sessions/:id/attachments`.
- RBAC runs **before** the route-scoped `12mb` JSON parser.
- Binary magic-byte validation for PDF/JPEG/PNG/WebP and strict UTF-8 / no-null / no-binary / no-HTML/SVG/script checks for CSV attachments.
- Attachment downloads verify both `session_id` and `attachment_id`, set `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, and emit audit logs.
- `content_bytes` is never selected in session list or detail queries.
- All SQL uses parameterized placeholders (`$1`, `$2`, ...).
- Non-self-approval enforced in both `evaluateApprovalDecision` and service handlers (even for `admin`).

---

## 6. Verification Results

### Executed & Passed
1. **Unit & Static Security Test Suite (`npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`):**
   - **161/161 passed** (`23` suites, `0` failed, `0` skipped), including **26/26** new Stage 6E Part 3 tests in `server/lib/financeReconciliation.test.ts`.
2. **Type Check (`lint_applet` / `tsc --noEmit`):**
   - **Passed** (`tsconfig.json` and `tsconfig.server.json`, exit code `0`).
3. **Production Build (`compile_applet`):**
   - **Succeeded** (`exit code 0`).
4. **Dev Server Restart & Live HTTP Probes (`http://localhost:3000`):**
   - `GET /api/finance/reconciliation/sessions` (unauthenticated) → **`401`**
   - `POST /api/finance/reconciliation/sessions` (missing CSRF header) → **`403`**
   - `POST /api/finance/reconciliation/sessions` (`1.2 MB` JSON body + `X-Requested-With`) → **`413`**
   - `POST /api/finance/reconciliation/sessions/:id/attachments` (`1.2 MB` JSON body + `X-Requested-With`, unauthenticated) → **`401`** (proves targeted bypass + auth before `12mb` parser)
   - `GET /api/health/ready` → **`503`** (`configured: false`, `connected: false`, `schemaReady: false`)

### Fixes Made During Verification
- Renamed duplicate local variable `adjustedStmtMinor` to `adjustedStmtItemMinor` inside `calculateReconciliationSummary` (`server/lib/financeReconciliation.ts`).
- Wrapped `AppError` details payloads as `{ details: ApiErrorDetail[] }` (including required `field`) across `CSV_VALIDATION_FAILED`, `DUPLICATE_STATEMENT_ITEMS`, and `RECON_NOT_BALANCED` throws in `server/services/financeReconciliationService.ts`.
- Tightened the static `content_bytes` test regex in `server/lib/financeReconciliation.test.ts` to inspect only the SQL `SELECT ... FROM reconciliation_statement_attachments` clause instead of an adjacent comment.

---

## 7. NOT VERIFIED (Environmental Blockers)

The following **could not be executed** because `DATABASE_URL` / `PGHOST` are not configured in this environment (`/api/health/ready` returns `HTTP 503`):
- Live migration execution of `017_reconciliation_foundation.sql` against PostgreSQL.
- Runtime verification of PostgreSQL triggers (`trg_recon_sessions_guard`, `trg_recon_attachments_guard`, `trg_recon_stmt_items_guard`, `trg_recon_matches_guard`, `trg_recon_adjustments_guard`), advisory locks, unique partial indexes, and `CHECK` constraints.
- Authenticated end-to-end API testing with real user sessions (maker/checker adjustment execution, CSV import rollback on mid-file DB constraint violation, concurrent session creation overlap race, reopen/resubmit/complete cycle).
- Browser-rendered E2E tests (Chromium binary is also unavailable; Stage 6E reconciliation UI is out of scope for Part 3).

---

## 8. Readiness for Next Stage

Stage 6E Part 3 backend source implementation is complete, compiled, linted, unit-tested (`161/161`), and live-HTTP-probed for auth/CSRF/body-limit ordering. Ready to proceed to **Stage 6E Part 4** when requested, and ready for full PostgreSQL integration testing once a database environment is provisioned.
