# Stage 6G Part 2 — Guarded Legacy Financial Cutover Execution Engine Report

**Date**: 2026-12-31  
**Scope**: Guarded backend execution infrastructure only (migration `020`, server-side feature flag disabled by default, backup attestation schema/API, guarded execution service, execution & traceability APIs, unit/contract tests).  
**PostgreSQL Verification Status**: **NOT VERIFIED** (`DATABASE_URL`/`PGHOST` unset; `GET /api/health/ready` returns `HTTP 503`).  
**Feature Flag Status**: `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` is **unset/disabled** everywhere (empty placeholder in `.env.example`; never enabled in this environment).  

> **"No historical financial cutover was executed during Stage 6G Part 2."**

---

## 1. Files Changed & Created

### Created
- `server/db/migrations/020_legacy_cutover_execution.sql`
- `server/services/financeLegacyCutoverExecutionService.ts`
- `tests/unit/stage6gPart2GuardedExecution.test.ts`
- `docs/audit/STAGE_6G_PART2_GUARDED_EXECUTION_ENGINE_REPORT.md`

### Modified
- `server/config/env.ts` (declared optional raw `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` string)
- `.env.example` (added uncommented empty `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED=` placeholder)
- `shared/schemas/finance.ts` (strict Zod schemas for backup attestation, guarded execution, availability, and traceability queries)
- `server/lib/legacyCutover.ts` (pure feature-flag check, deterministic batch preview fingerprint, 13-point precondition validator, availability evaluator, balanced double-entry journal builder, sanitized error mapper, and operator declaration notice)
- `server/services/financeLegacyCutoverService.ts` (extracted shared read-only `scanAndClassifyCutoverScopeTx`, persisted `previewFingerprint` in `reconciliation_summary`, blocked `dry_run_only` batches from execution approval, bound `previewFingerprint` in approval payload, and revalidated live source fingerprint during approval)
- `server/routes/financeLegacyCutover.routes.ts` (registered 6 new authenticated/CSRF-protected routes under `/api/finance/cutover/*`)
- `tests/unit/stage6gPart1LegacyCutover.test.ts` (updated the Part 1 static route assertion that previously forbade `/execute` to assert `/execute` is strictly guarded by `finance.cutover.execute` and `executeCutoverBatchSchema`)

Migrations `001`–`019` were **not modified**. Stage 6G Part 3 UI was **not started**.

---

## 2. Migration `020_legacy_cutover_execution.sql`

Forward-only migration (no outer `BEGIN`/`COMMIT`, no `DROP TABLE`/`TRUNCATE`):

- **Extended `financial_account_transactions.source_type` CHECK**: Preserves all 10 existing values from migration `014` verbatim and adds `'legacy_bridge'` for traceable physical account bridge postings.
- **`legacy_cutover_backup_attestations`**: Immutable append-only operator backup declarations (`batch_id`, `backup_reference`, `backup_verified_confirmed = TRUE`, optional `attestation_note`, `declaration_text`, session-derived `attested_by`, server-generated `attested_at`, `ip_address`, `user_agent`, `metadata`). Trigger `trg_legacy_cutover_backup_attestations_immutable` blocks all `UPDATE` and `DELETE`.
- **`legacy_cutover_executions`**: Execution lifecycle (`running`, `completed`, `failed`), binding `batch_id`, `approval_request_id`, `backup_attestation_id`, `approved_preview_fingerprint`, `execution_fingerprint`, `idempotency_key`, currency (`BDT`), counts, debit/credit totals, `requested_by`, `approved_by`, `executed_by`, timestamps, and sanitized failure metadata.
  - `CHECK` constraints enforce `approved_by <> requested_by`, `executed_by <> approved_by` (no admin bypass), and balanced completed totals matching approved fingerprint with `blocked_count = 0`.
  - Unique constraints & partial unique indexes prevent duplicate `idempotency_key`, duplicate `completed` batch execution, concurrent `running` batch execution, and reuse of a consumed `approval_request_id` (while failed executions do **not** consume approval).
  - Trigger `trg_legacy_cutover_executions_guard` blocks deletes, mutations once terminal (`completed`/`failed`), and edits to binding identity fields.
- **`legacy_cutover_execution_entries`**: Immutable source-to-journal and financial-account-transaction traceability mapping (`execution_id`, `batch_id`, `cutover_row_id`, `opening_balance_id`, `source_table`, `source_record_id`, `source_record_type`, `classification`, `source_amount`, `currency_code`, `source_fingerprint`, `source_snapshot`, `journal_entry_id`, `journal_entry_number`, `financial_account_transaction_id`, `approval_request_id`, `executed_by`, `executed_at`, `entry_status`, `status_reason`).
  - Partial unique indexes globally prevent duplicate posted `(source_table, source_record_id)`, duplicate posted `source_fingerprint`, and duplicate posted `opening_balance_id`.
  - Trigger `trg_legacy_cutover_execution_entries_immutable` blocks all `UPDATE` and `DELETE`.

---

## 3. Server-Side Feature Flag

- Variable: `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED`
- Parsing: `isLegacyCutoverExecutionEnabled(rawValue)` returns `true` **only** when `typeof rawValue === 'string' && rawValue.trim() === 'true'`. Missing, empty, `'false'`, `'0'`, `'1'`, `'yes'`, `'TRUE'`, and `'True'` all evaluate to `false`.
- Stored as raw optional string in `server/config/env.ts` (avoiding truthy coercion of `'false'`).
- Placeholder added as empty `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED=` in `.env.example`.
- Enforced server-side before database transaction entry and inside `validateGuardedCutoverExecutionPreconditions`. Never trusts client payloads (`executeCutoverBatchSchema` is `.strict()`).

---

## 4. Backup Attestation Implementation

- Endpoint: `POST /api/finance/cutover/batches/:id/backup-attestations` (`finance.cutover.manage`, authenticated, CSRF-protected) and `GET /api/finance/cutover/batches/:id/backup-attestations` (`finance.cutover.read`).
- Schema (`createCutoverBackupAttestationSchema.strict()`): accepts only `backupReference` (3–200 chars), `backupVerifiedConfirmed: true`, and optional `attestationNote` (≤500 chars). Rejects client-supplied `attestedBy` or `attestedAt`.
- `attested_by` is always taken from `req.auth.user.id`; `attested_at` is generated by PostgreSQL `NOW()`.
- Every attestation persists `BACKUP_ATTESTATION_DECLARATION`, explicitly stating that it records an **operator declaration only** and does **not** prove the backup is valid, complete, or restorable.

---

## 5. Guarded Execution Service & Accounting Logic

Implemented in `server/services/financeLegacyCutoverExecutionService.ts` using native `pg` and `withTransaction` (no ORM):

- Acquires transaction-scoped advisory lock `pg_advisory_xact_lock(hashtext('school_monitor_cutover_exec:' || batchId))` and locks `legacy_cutover_batches`, `finance_approval_requests`, and `legacy_cutover_rows` `FOR UPDATE`.
- Supports safe idempotent retries: if `idempotency_key` already matches a `completed` execution for the same batch, returns the sanitized prior summary with `alreadyExecuted: true`.
- Re-runs `scanAndClassifyCutoverScopeTx` live **inside** the transaction and validates all 13 preconditions via `validateGuardedCutoverExecutionPreconditions`:
  1. Batch exists and `target_accounting_scope !== 'dry_run_only'`
  2. Batch status is `'approved'`
  3. Reconciliation is current (`isReconciled === true`)
  4. Zero `ineligible_missing_source_data` and zero `requires_manual_review` rows remain
  5. Exact zero variance (`varianceMinor === 0n`, `proposedDebit === proposedCredit`)
  6. Valid independent `legacy_cutover` approval bound to this exact batch exists
  7. Approval is in `'approved'` status and unconsumed
  8. `approvedBy !== requestedBy` **and** `executedBy !== approvedBy` (no admin bypass)
  9. Confirmed backup attestation exists for this batch
  10. Source records remain unchanged (live fingerprint matches approved fingerprint)
  11. Stored preview fingerprint matches approved preview fingerprint
  12. No prior `completed` execution exists for this batch
  13. No concurrent `running` execution exists for this batch
- Reuses existing `postJournalEntryTx` with `allowControlAccounts: true`, `allowSoftClosedOverride: false` (strict fiscal-period validation), deterministic journal `idempotencyKey`, and integer `BigInt` minor-unit balancing (`buildBalancedCutoverJournalLines`).
- **Classification execution rules**:
  - `eligible_row_level_bridge`: Posts `sourceType: 'legacy_bridge'` journal entry preserving original source ID and date (if in an open period). Inserts signed inflow `financial_account_transactions` (`source_type = 'legacy_bridge'`) **only** for payments with a verified physical `financial_account_id`.
  - `opening_balance_required`: Posts `sourceType: 'opening_balance'` journal entry using `cutover_date` without fabricating historical `financial_account_transactions`.
  - `already_gl_posted`: Never reposted; records `skipped_already_posted` traceability entry preserving any existing journal reference.
  - `duplicate_source_record`: Never reposted; records `skipped_duplicate` traceability entry.
  - `ineligible_missing_source_data` / `requires_manual_review`: Blocks execution completely.
- **Liability protection**: `buildBalancedCutoverJournalLines` explicitly rejects any entry posting `2100` (unallocated receipts), `2200` (student wallet liability), or `2300` (refund liability) against revenue (`4xxx`), or debiting cash/bank/MFS (`1000`/`1010`/`1020`) for a row-level bridge payment without `financial_account_id`.
- **Zero historical mutations**: Never executes `INSERT`/`UPDATE`/`DELETE` against `student_fee_invoices`, `fee_payments`, `fee_waivers`, `payment_allocations`, `credit_wallet_transactions`, or existing `journal_entries` / `journal_entry_lines`.
- **Rollback & failure audit**: Any error inside `withTransaction` rolls back all financial writes, batch completion, and approval consumption. A separate best-effort outer transaction writes a sanitized `audit_logs` (`severity: 'critical'`) entry and (when FK references exist) an immutable `status = 'failed'` row in `legacy_cutover_executions` without consuming approval.
- **Error sanitization**: `sanitizeCutoverExecutionError` prevents leaking SQL text, constraint names, stack traces, or student PII.

---

## 6. Approval Integration

Reuses the unified `finance_approval_requests` engine:
- `submitCutoverForApproval` blocks `dry_run_only` batches and `ineligible_rows > 0`, and embeds `previewFingerprint` inside immutable `payload_json` (hashed by `trg_finance_approvals_guard`).
- `approveLegacyCutoverApprovalTx` recomputes live source fingerprints via `scanAndClassifyCutoverScopeTx` and rejects approval with `SOURCE_RECORDS_CHANGED` if records drifted since preview. It keeps `finance_approval_requests.status = 'approved'` until guarded execution succeeds.
- `executeCutoverBatch` transitions `finance_approval_requests.status` to `'executed'` **only** at the end of a fully succeeded execution transaction, consuming approval exactly once.

---

## 7. API Endpoints Added (Mounted Under `/api/finance`)

| Method & Path | Permission | CSRF | Purpose |
|---|---|---|---|
| `GET /api/finance/cutover/execution-availability` | `finance.cutover.read` | N/A | Returns server flag state, caller execute permission, DB availability, and non-sensitive blockers |
| `GET /api/finance/cutover/batches/:id/backup-attestations` | `finance.cutover.read` | N/A | Lists immutable backup attestation history |
| `POST /api/finance/cutover/batches/:id/backup-attestations` | `finance.cutover.manage` | Required | Records operator backup declaration with server-assigned user/timestamp |
| `GET /api/finance/cutover/batches/:id/executions` | `finance.cutover.read` | N/A | Paginated immutable execution attempt history |
| `GET /api/finance/cutover/executions/:executionId/entries` | `finance.cutover.read` | N/A | Paginated source-to-journal & financial-account-tx traceability entries |
| `POST /api/finance/cutover/batches/:id/execute` | `finance.cutover.execute` | Required | Guarded execution endpoint (strict Zod, server feature flag, 13-point guard) |

`student` and `parent` roles are unconditionally denied on every route and inside every service function before database access.

---

## 8. Tests Executed & Exact Results

*Important: All executed tests below are unit, schema/contract, build, typecheck, and unauthenticated HTTP smoke checks. They are **NOT** live PostgreSQL integration tests.*

- **Unit & Contract Test Suite**: `npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`
  - **Result**: `237/237` passed, `0` failed, `38` suites (`9.3s`).
  - Stage 6G Part 1 (`tests/unit/stage6gPart1LegacyCutover.test.ts`): `9/9` passed.
  - Stage 6G Part 2 (`tests/unit/stage6gPart2GuardedExecution.test.ts`): `8/8` passed (6 unit/RBAC/precondition/journal/error-sanitization suites + 2 migration `020` and architecture contract tests).
- **Production Build**: `compile_applet` → **PASS** (`Build succeeded - the applet is compiled`).
- **Typecheck / Lint**: `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) → **PASS**.
- **HTTP Auth & CSRF Smoke Check** (after `restart_dev_server`, against `http://127.0.0.1:3000`):
  - `GET /api/health/ready` → `503` (PostgreSQL unavailable)
  - `GET /api/finance/cutover/execution-availability` → `401`
  - `GET /api/finance/cutover/batches/:id/backup-attestations` → `401`
  - `POST /api/finance/cutover/batches/:id/backup-attestations` (with `X-Requested-With`) → `401`
  - `POST /api/finance/cutover/batches/:id/backup-attestations` (no `X-Requested-With`) → `403`
  - `GET /api/finance/cutover/batches/:id/executions` → `401`
  - `GET /api/finance/cutover/executions/:executionId/entries` → `401`
  - `POST /api/finance/cutover/batches/:id/execute` (with `X-Requested-With`) → `401`
  - `POST /api/finance/cutover/batches/:id/execute` (no `X-Requested-With`) → `403`

### Tests Not Executed
- Live PostgreSQL migration application (`019` and `020`).
- Real PostgreSQL concurrency / `pg_advisory_xact_lock` contention testing.
- Real PostgreSQL transaction rollback, `CHECK` constraint rejection, trigger immutability, and partial unique index duplicate rejection testing.
- Authenticated end-to-end API testing (requires active PostgreSQL sessions).

---

## 9. PostgreSQL Verification Status

**NOT VERIFIED.** PostgreSQL is unavailable in this environment (`DATABASE_URL`/`PGHOST` unset; `GET /api/health/ready` returns `HTTP 503`). Neither migration `019` nor migration `020` has been applied to a live PostgreSQL instance, and no live execution, rollback, or concurrency test was run.

---

## 10. Known Limitations

- PostgreSQL concurrency, rollback, trigger, and constraint enforcement are verified by code/SQL inspection and contract tests only — live staging PostgreSQL verification is mandatory before enabling `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED`.
- Extended source extractors for `payment_allocations`, `student_credit_wallets`, `finance_refunds`, and standalone `financial_accounts` opening balances remain unimplemented in `scanAndClassifyCutoverScopeTx` (currently scans `student_fee_invoices`, `student_fee_invoice_items`, `fee_payments`, and `fee_waivers`).
- Standalone `legacy_opening_balances` drafting/submission endpoints are not part of Part 2; `opening_balance_required` rows inside approved cutover batches are posted directly as `opening_balance` journal entries linked in `legacy_cutover_execution_entries`.
- Stage 6G Part 3 frontend UI has not been implemented yet.
- Backup attestation records an operator declaration only and cannot technically prove backup integrity or restorability.
