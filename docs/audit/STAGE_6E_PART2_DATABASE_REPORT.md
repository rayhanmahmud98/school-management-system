# SCHOOL MONITOR — Stage 6E Part 2: Reconciliation Database Foundation Report

- **Date:** 2026-12-29
- **Scope:** Additive database foundation only (migration `017`, static contract tests, report). No backend services, statement import logic, adjustment execution, report changes, or frontend components were added.
- **PostgreSQL Verification Status:** **`NOT VERIFIED`** (`DATABASE_URL` and `PGHOST` are not configured in this environment).

---

## 1. Migration Number and File

- **Confirmed latest prior migration:** `016_account_transfers_expenses.sql` (`16` files: `001`–`016`).
- **New migration file:** `server/db/migrations/017_reconciliation_foundation.sql` (17th migration).
- **Migrations `001`–`016`:** Completely untouched.
- **Runner compatibility (`server/db/migrate.ts`):** Matches `/^\d+_.+\.sql$/`, contains no outer `BEGIN;` / `COMMIT;`, uses idempotent DDL (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`, `DROP TRIGGER IF EXISTS`), and contains zero destructive SQL (`DROP TABLE`, `DROP COLUMN`, `DELETE FROM`, `TRUNCATE`).

---

## 2. Tables and Fields Created

All tables use `UUID` primary keys (`gen_random_uuid()`), `NUMERIC(14, 2)` for exact monetary values, and `ON DELETE RESTRICT` on all financial/user audit foreign keys.

| Table | Purpose | Key Columns |
| --- | --- | --- |
| `reconciliation_sessions` | Period-bounded reconciliation header per financial account | `id`, `session_number` (`REC-YYYY-NNNNNN` CHECK), `financial_account_id`, `period_start_date`, `period_end_date`, `currency_code` (`^[A-Z]{3}$`), `statement_opening_balance`, `statement_closing_balance`, `book_opening_balance`, `book_closing_balance`, `adjusted_statement_balance`, `adjusted_book_balance`, `variance_amount` (generated `statement_closing_balance - book_closing_balance`), `statement_source` (`manual \| csv_import \| mixed`), `statement_reference`, `statement_import_sha256`, `status` (`draft \| in_review \| approved \| completed \| reopened \| cancelled`), `version` (optimistic concurrency, default `1`), `notes`, `exception_reason`, `approval_request_id`, `reopen_approval_request_id`, `reopen_reason`, actor/timestamp columns (`created_by`, `submitted_by/at`, `approved_by/at`, `completed_by/at`, `reopened_by/at`, `created_at`, `updated_at`) |
| `reconciliation_statement_attachments` | Original bank/MFS statement evidence (`BYTEA`, max 8 MB) | `id`, `session_id`, `original_filename`, `mime_type` (`application/pdf \| text/csv \| application/csv \| image/jpeg \| image/png \| image/webp`), `file_size_bytes` (`1..8388608`), `content_bytes` (`BYTEA`), `checksum_sha256` (len 64), `description`, `uploaded_by`, `archived_at`, `created_at` |
| `reconciliation_statement_items` | Imported or manually entered bank/MFS statement lines | `id`, `session_id`, `statement_date`, `description`, `external_reference` (nullable), `signed_amount` (`<> 0`), `running_balance` (nullable), `import_row_number` (`> 0`, nullable), `entry_source` (`manual \| csv_import`), `attachment_id`, `occurrence_index` (`>= 1`), `duplicate_fingerprint` (len 64 SHA-256), `raw_source_json` (`JSONB`), `match_status` (`unmatched \| matched \| adjusted \| timing_difference \| exception_accepted`), `notes`, `created_by`, `created_at`, `updated_at` |
| `reconciliation_matches` | Auditable 1-to-1 match/unmatch history | `id`, `session_id`, `statement_item_id`, `financial_account_id`, `account_transaction_id`, `match_method` (`auto_exact \| manual`), `status` (`active \| unmatched`), `match_reason`, `matched_by/at`, `unmatched_by/at`, `unmatch_reason` |
| `reconciliation_adjustments` | Traceable reconciliation adjustment & reversal lineage (no postings in `017`) | `id`, `session_id`, `statement_item_id` (nullable), `adjustment_type` (`bank_charge \| interest_income \| cash_overage \| cash_shortage \| timing_correction \| opening_balance_correction \| other`), `direction` (`inflow \| outflow`), `amount` (`> 0`), `signed_amount` (generated), `counterpart_ledger_account_id`, `adjustment_date`, `description`, `status` (`pending_approval \| posted \| rejected \| cancelled \| reversed`), `approval_request_id` (UNIQUE), `journal_entry_id`, `account_transaction_id`, `reversal_of_adjustment_id`, `reversal_journal_entry_id`, `reversal_reason`, `idempotency_key`, `requested_by/at`, `approved_by/at`, `posted_at`, `reversed_by/at`, `created_at`, `updated_at` |

### Existing Foundations Reused (Not Duplicated)

- `ledger_accounts` code `5800` (`Reconciliation Variance`) from `014`.
- `finance_approval_requests` (extended `request_type` check only; existing `'reconciliation_adjustment'` preserved without duplication).
- `journal_entries` & `financial_account_transactions` (existing `'reconciliation_adj'` source type from `014`).
- `finance_sequences` table from `008` — seeded key `'REC:' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Dhaka', 'YYYY')` with `last_value = 0` (`ON CONFLICT DO NOTHING`); no native PostgreSQL `CREATE SEQUENCE` created.

---

## 3. Matching and History Model

- **Strict 1-to-1 active matching:** Two partial unique indexes prevent double-matching:
  - `idx_recon_matches_active_stmt` on `(statement_item_id) WHERE status = 'active'`.
  - `idx_recon_matches_active_tx` on `(account_transaction_id) WHERE status = 'active'` (prevents matching the same book transaction twice even across separate sessions).
- **History preservation:** Unmatching transitions a row one-way `active` → `unmatched` with mandatory `unmatched_by`, `unmatched_at`, and `unmatch_reason` (`>= 3` chars). Hard `DELETE` is blocked and `unmatched` rows are permanently immutable. Rematching inserts a new row preserving all prior match decisions.
- **Cross-account protection:** `trg_recon_matches_guard` verifies `session.financial_account_id = NEW.financial_account_id`, `statement_item.session_id = NEW.session_id`, and `financial_account_transactions.financial_account_id = NEW.financial_account_id`.
- **Zero mutation of book transactions:** `financial_account_transactions` remains untouched and append-only.

---

## 4. Statement Evidence Model

- Mirrors `expense_attachments` from migration `016`: PostgreSQL `BYTEA` storage (`content_bytes`), max **8 MB** (`8388608` bytes), `octet_length(NEW.content_bytes) = NEW.file_size_bytes` trigger verification, 64-character SHA-256 checksum, path-traversal filename check (`recon_attachments_filename_safe`), MIME whitelist (`application/pdf`, `text/csv`, `application/csv`, `image/jpeg`, `image/png`, `image/webp`), no hard delete, and binary/metadata immutability after insert.
- Inserts and soft-archival (`archived_at`) are allowed only while the parent session is in `'draft'` or `'reopened'`.
- Part 3 services must validate binary content/magic bytes via `server/lib/uploadValidation.ts` (never trusting client MIME types) and omit `content_bytes` from normal session responses.
- Statement items (`reconciliation_statement_items`) allow nullable `external_reference`, preserve `raw_source_json` immutably, and combine `occurrence_index` with `duplicate_fingerprint` so duplicate imports are caught by `UNIQUE (session_id, duplicate_fingerprint)` without discarding genuine repeated bank rows.

---

## 5. Adjustment References

- `reconciliation_adjustments` links every adjustment to:
  - `session_id` → `reconciliation_sessions(id)`
  - `statement_item_id` (optional) → `reconciliation_statement_items(id)` (verified same session by trigger)
  - `counterpart_ledger_account_id` → `ledger_accounts(id)`
  - `approval_request_id` (`NOT NULL UNIQUE`) → `finance_approval_requests(id)`
  - `journal_entry_id` (unique when non-null) → `journal_entries(id)`
  - `account_transaction_id` (unique when non-null) → `financial_account_transactions(id)`
  - `reversal_of_adjustment_id` (unique when non-null, self-reversal blocked) → `reconciliation_adjustments(id)`
  - `reversal_journal_entry_id` (unique when non-null) → `journal_entries(id)`
- **No adjustment execution or journal posting is performed in migration `017`** (deferred to Stage 6E Part 3).

---

## 6. RBAC Permissions Added

Reused existing **`finance.reports.read`** (migration `008`) for financial statement, general ledger, and journal viewing (matching `financeAccounting.routes.ts`). Added **9** net-new `finance.reconciliation.*` permissions (`ON CONFLICT DO NOTHING`):

| Permission | `admin` | `principal` | `accountant` | `student` / `parent` |
| --- | :---: | :---: | :---: | :---: |
| `finance.reconciliation.read` | Y | Y | Y | — |
| `finance.reconciliation.create` | Y | — | Y | — |
| `finance.reconciliation.import` | Y | — | Y | — |
| `finance.reconciliation.match` | Y | — | Y | — |
| `finance.reconciliation.submit` | Y | — | Y | — |
| `finance.reconciliation.approve` | Y | Y | — | — |
| `finance.reconciliation.adjust` | Y | — | Y | — |
| `finance.reconciliation.complete` | Y | Y | — | — |
| `finance.reconciliation.reopen` | Y | Y | — | — |

Default role grants enforce maker/checker separation (`accountant` = maker only; `principal` = checker only; `admin` remains subject to DB-level non-self-approval checks; zero grants to `student` or `parent`).

---

## 7. Constraints, Indexes, and Triggers

- **Extended check constraint:** `finance_approval_requests_request_type_check` preserves all 12 prior types (including `'reconciliation_adjustment'`) and adds `'reconciliation_completion'` and `'reconciliation_reopen'`.
- **Key CHECK constraints:** `REC-YYYY-NNNNNN` format, 3-letter uppercase `currency_code`, `period_end_date >= period_start_date`, `signed_amount <> 0`, `amount > 0`, `version >= 1`, `no_self_approval` (sessions & adjustments), `no_self_reversal` (adjustments), metadata completeness per lifecycle state (`submitted`, `approved`, `completed`, `reopened`, `posted`, `reversed`, `unmatched`), safe attachment filenames, 8 MB size limit, 64-char SHA-256 checks.
- **Key indexes:**
  - `reconciliation_sessions`: `idx_recon_sessions_active_exact` (unique partial), `idx_recon_sessions_account_period`, `idx_recon_sessions_status_date`, `idx_recon_sessions_approval`, `idx_recon_sessions_reopen_approval`.
  - `reconciliation_statement_attachments`: `idx_recon_attachments_session` (partial active), `idx_recon_attachments_checksum`.
  - `reconciliation_statement_items`: `idx_recon_stmt_items_dedup` (unique), `idx_recon_stmt_items_session_row` (unique partial), `idx_recon_stmt_items_session_date`, `idx_recon_stmt_items_status`, `idx_recon_stmt_items_ext_ref` (partial lower), `idx_recon_stmt_items_attachment`.
  - `reconciliation_matches`: `idx_recon_matches_active_stmt` (unique partial), `idx_recon_matches_active_tx` (unique partial), `idx_recon_matches_session_status`, `idx_recon_matches_account_tx`, `idx_recon_matches_stmt_item`.
  - `reconciliation_adjustments`: `idx_recon_adj_idempotency`, `idx_recon_adj_journal_unique`, `idx_recon_adj_acct_tx_unique`, `idx_recon_adj_reversal_je_unique`, `idx_recon_adj_reversal_of_unique` (all unique partial), `idx_recon_adj_session_status`, `idx_recon_adj_stmt_item`, `idx_recon_adj_counterpart_ledger`.
- **Triggers (all `BEFORE INSERT OR UPDATE OR DELETE`, no hard deletes):**
  - `trg_recon_sessions_guard`: per-account `pg_advisory_xact_lock` non-overlapping active period check (no `btree_gist` needed), immutable identity columns, monotonic `version` increment, strict lifecycle transitions, `completed` session lock allowing only approved transition to `reopened` while preserving historical balances.
  - `trg_recon_attachments_guard`: `octet_length` match, editable-session-only upload/archival, immutable binary/metadata.
  - `trg_recon_stmt_items_guard`: same-session attachment check, editable-session-only insert/status updates, immutable original statement evidence.
  - `trg_recon_matches_guard`: same-session & same-account checks (blocks cross-account matches), editable-session-only match/unmatch, one-way `active` → `unmatched` history preservation.
  - `trg_recon_adjustments_guard`: editable-session-only insert, same-session `statement_item_id` check, frozen submitted fields, distinct checker on `posted`, one-way `posted` → `reversed`.

---

## 8. Files Changed

- **Created:** `server/db/migrations/017_reconciliation_foundation.sql`
- **Created:** `server/lib/migration017.test.ts` (9 static schema contract tests)
- **Updated:** `server/lib/migration016.test.ts` (line 29 updated from `assert.equal(files.length, 16)` to `assert.ok(files.length >= 16)` to allow forward-only additive migrations while preserving exact `001`–`016` ordering checks)
- **Created:** `docs/audit/STAGE_6E_PART2_DATABASE_REPORT.md` (this report)

---

## 9. Exact Test Results

```bash
npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts
```

- **Total tests:** `135`
- **Suites:** `16`
- **Passed:** `135`
- **Failed:** `0`
- **Cancelled:** `0`
- **Skipped:** `0`
- **Todo:** `0`
- **Duration:** `5094.525699ms` (exit code `0`)

All 9 new tests in `server/lib/migration017.test.ts` passed.

---

## 10. TypeScript, Lint, and Build Results

| Check | Result |
| --- | --- |
| `lint_applet` (`bun run typecheck`: `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | **PASS** (exit code `0`) |
| `compile_applet` (`vite build` + server/client compilation) | **PASS** (`Build succeeded - the applet is compiled`) |

---

## 11. PostgreSQL Verification Status

- **Live PostgreSQL execution:** **`NOT VERIFIED`** (`DATABASE_URL` and `PGHOST` are unset in this environment).
- **Not runtime-verified:** Execution of `001`–`017` via `server/db/migrate.ts`, PL/pgSQL syntax/runtime execution of all 5 new triggers, `pg_advisory_xact_lock` overlap rejection under concurrency, partial unique index enforcement, and `octet_length` binary checks.

---

## 12. Remaining Limitations

1. **No live PostgreSQL instance** is available, so migration `017` and all constraints/triggers require execution against a clean staging PostgreSQL database before production use.
2. **Backend & frontend out of scope for Part 2:** Reconciliation services, CSV statement import parsing, `nextAccountingSequence` `'REC'` support, `decideApprovalRequest` dispatch for `reconciliation_adjustment`/`reconciliation_completion`/`reconciliation_reopen`, generic `journal_reversal` blocking for `'reconciliation_adj'`, reporting APIs, and UI panels are deferred to Stage 6E Parts 3–4.
3. **Seeded `REC:YYYY` sequence year:** Migration `017` seeds `REC:<current Dhaka year>`; future years continue using `nextAccountingSequence`'s lazy `INSERT ... ON CONFLICT DO NOTHING` pattern.
4. **System ledger accounts for bank charges / interest:** Only existing `5800` (`Reconciliation Variance`) is assumed; Part 3 adjustment creation lets users choose any eligible active non-control `expense`/`revenue` account.
5. **Reconciliation `completed` → `reopened` → `in_review` check:** `reconciliation_sessions` preserves `completed_by`/`completed_at` and `approved_by`/`approved_at` while requiring a fresh `reopen_approval_request_id` and `reopen_reason`; Part 3 must ensure resubmission updates approval references cleanly without mutating historical approval records.
