# SCHOOL MONITOR — Database & Migrations Assessment

- **Audit Date:** 2027-01-02
- **Category Score:** **`70 / 100`**
- **Evidence Coverage:** **`38%`** (Full static SQL & runner review complete; **live PostgreSQL verification = `NOT TESTED`**.)
- **Driver / ORM:** Native `pg` `8.23.1` (`server/db/pool.ts`), parameterized SQL (`$1`, `$2`, ...), **no ORM**.

---

## 1. Live Database Status

- `DATABASE_URL` and `PG*` environment variables are **unset**.
- `GET /api/health/ready` returned **`HTTP 503`** (`configured: false, connected: false, schemaReady: false`).
- `npm run db:migrate`, `npm run db:status`, and `npm run db:verify` were **NOT executed** against a live database.
- **All live schema, constraint, trigger, concurrency, and restore behaviors remain `NOT TESTED`.**

---

## 2. Migration Inventory & Static Integrity (`001`–`020`)

All 20 SQL files are **LF-clean** (0 CRLF files), strictly ordered, non-destructive (0 executable `DROP TABLE`/`TRUNCATE` — hits in `016`–`018` are header comments only), and contain **zero** `FLOAT`, `DOUBLE PRECISION`, `REAL`, or `MONEY` columns.

| # | Filename | SHA-256 (first 12) | Tables | Lines |
|---|---|---|---:|---:|
| 001 | `001_initial_auth.sql` | `7d67254636d8` | 3 | 48 |
| 002 | `002_users_rbac_audit.sql` | `53959ee887e5` | 3 | 193 |
| 003 | `003_students_guardians_lifecycle.sql` | `9b78f4b8550c` | 6 | 244 |
| 004 | `004_teachers_staff.sql` | `3b94ad635869` | 4 | 194 |
| 005 | `005_academics_routines.sql` | `58335ffb2615` | 7 | 216 |
| 006 | `006_attendance.sql` | `436e9f3ac850` | 3 | 83 |
| 007 | `007_exams_grading.sql` | `a92b286be69f` | 12 | 265 |
| 008 | `008_fees_finance.sql` | `7c8d2d4f3a34` | 8 | 179 |
| 009 | `009_library.sql` | `e2ba555cc315` | 13 | 274 |
| 010 | `010_transport.sql` | `27f8de4fc1a0` | 5 | 122 |
| 011 | `011_communications_calendar.sql` | `536df5f0911e` | 6 | 162 |
| 012 | `012_reports_settings.sql` | `fcd7ca3bd34e` | 2 | 51 |
| 013 | `013_stage5_integrity_and_rbac_hardening.sql` | `2a089653bc34` | 0 | 71 |
| 014 | `014_finance_accounting_foundation.sql` | `f49be61d9cd3` | 7 | 719 |
| 015 | `015_payment_allocations_receipts_wallet_refunds.sql` | `d2caea139616` | 7 | 1016 |
| 016 | `016_account_transfers_expenses.sql` | `6f045518c38c` | 4 | 643 |
| 017 | `017_reconciliation_foundation.sql` | `9f5ffaf78e22` | 5 | 877 |
| 018 | `018_payment_import_foundation.sql` | `4b578bb6ffe4` | 2 | 286 |
| 019 | `019_legacy_cutover_foundation.sql` | `21d476389404` | 3 | 556 |
| 020 | `020_legacy_cutover_execution.sql` | `2d9f4979b3ea` | 3 | 334 |
| **Total** | | **20 files (0 CRLF)** | **103** | **6,733** |

- **Unique seeded permission codes** (`INSERT INTO permissions` across `002`–`020`): **`130`**.
- **Triggers:** **`39`** domain/immutability triggers (`013`–`020`), including `trg_finance_ledger_immutable`, `trg_audit_logs_immutable`, `trg_journal_entries_immutable`, `trg_journal_lines_immutable`, `trg_fin_acct_tx_immutable`, `trg_receipt_print_logs_immutable`, `trg_wallet_tx_immutable`, `trg_legacy_cutover_backup_attestations_immutable`, and `trg_legacy_cutover_execution_entries_immutable`.
- **Guard Functions:** **`35`** PL/pgSQL functions across `013`–`020`.
- **Rollback / Down Migrations:** **None** (forward-only architecture).

---

## 3. Migration Runner & Verifier Assessment

- `server/db/migrate.ts`:
  - Strong concurrency protection via `pg_advisory_lock(hashtext('school_monitor_schema_migrations'))`.
  - Duplicate version prefix detection, path-traversal guard, SHA-256 checksum enforcement against drift, and per-migration `BEGIN`/`COMMIT`/`ROLLBACK` transactions including `schema_migrations` insert.
  - Safe read-only `status` command does not initialize `schema_migrations`.
- `server/db/verify.ts`:
  - Strictly read-only catalog inspection covering tables, columns, PKs, FKs, CHECK constraints, unique indexes, triggers, and functions. Exits non-zero on mismatch. **Not yet executed live.**

---

## 4. Confirmed Database Defects & Risks

1. **Incomplete readiness probe (`F-05`, HIGH):** `server/db/pool.ts:150-295` checks only **`46`** core tables (`001`–`012`). Migrations `013`–`020` (**`57`** tables covering accounting, payments, receipts, wallets, refunds, transfers, expenses, reconciliation, CSV imports, and legacy cutover) are invisible to `/api/health/ready`.
2. **Unsafe TLS default & `rejectUnauthorized: false` (`F-04`, HIGH):** `PGSSLMODE` defaults to `'disable'` with no production guard (`server/config/env.ts:15`); `'require'` disables certificate validation (`server/db/pool.ts:14-15`).
3. **Hardcoded 7-role CHECK & missing FK (`F-08`, HIGH):** `users.role` (`001_initial_auth.sql:11-13`) and `roles.code` (`002_users_rbac_audit.sql:40-42`) restrict values via hardcoded CHECK constraints; `users.role` has no FK to `roles(code)`.
4. **`NOT VALID` CHECK constraint (`F-09`, MEDIUM):** `finance_ledger_single_sided_nonzero` in `013_stage5_integrity_and_rbac_hardening.sql:49-53` was added `NOT VALID` with no subsequent `VALIDATE CONSTRAINT` migration.
5. **No versioned `GRANT`/`REVOKE` least-privilege hardening (`F-09`, MEDIUM):** Zero SQL `GRANT`/`REVOKE` statements in migrations `001`–`020`.
6. **Defaults mismatch (`F-16`, MEDIUM):** `012_reports_settings.sql:25-27` defaults `timezone`/`currency_code`/`currency_symbol` to `'UTC'`/`'USD'`/`'$'`, diverging from Stage 7 Part 4A dashboard fallbacks (`'Asia/Dhaka'`/`'BDT'`/`'৳'`).
7. **N+1 query inside transaction (`F-14`, MEDIUM):** `server/repositories/examsRepository.ts:692-702` queries `student_attendance_records` inside a per-student loop during result computation.
8. **`ON DELETE CASCADE` on invoice line items (`F-23`, LOW):** `008_fees_finance.sql:109` cascades deletes from `student_fee_invoices`. (App cancels rather than deletes; consider `RESTRICT`.)
9. **Dynamic `UPDATE ... SET ${sets.join(', ')}` review:** Verified all 7 occurrences (`financeReconciliationService.ts:697`, `financeExpenseService.ts:244,796`, `accountingRepository.ts:237,1338`, `financeRepository.ts:193,333`) build `sets` from hardcoded column names with parameterized `$n` values — no SQL injection found in static scan.

---

## 5. Binary / Upload Storage & Backup Implications

- All uploaded photos, documents, expense attachments, reconciliation evidence, and payment CSV imports are stored **in PostgreSQL**, not on disk (`.env.example`, `DATABASE_SETUP_AND_SAFETY.md`).
- **Implication:** Backups grow with binary uploads; retention, storage sizing, and `pg_dump` / `pg_restore` drill timing must be validated on real data volume. **No backup or restore drill has been executed.**
