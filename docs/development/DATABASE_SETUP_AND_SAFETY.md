# Database Setup & Safety Guide

This document defines safe PostgreSQL operations for **SCHOOL MONITOR** (native `pg` driver, parameterized SQL, forward-only checksum migrations `001`–`020`).

> **Non-negotiable safety rules**
> - **Never** automatically drop, truncate, or reset an existing database.
> - **Never** modify, delete, or rewrite migrations `001`–`020`.
> - **Never** delete financial ledger, journal, payment, receipt, audit, or cutover records.
> - **Never** enable `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` unless an authorized, backed-up, reconciled cutover is explicitly approved.

---

## 1. Local Database Creation

Use a dedicated application role rather than `postgres` (superuser) for running the app:

```sql
-- Run as postgres superuser in psql
CREATE ROLE school_monitor_app WITH LOGIN PASSWORD '<STRONG_PASSWORD>';
CREATE DATABASE school_monitor OWNER school_monitor_app;
```

- Keep `PGUSER` / `PGPASSWORD` in `.env` (gitignored by `.gitignore`).
- Never hardcode credentials in source code, scripts, docs, or `VITE_*` variables.
- If using `DATABASE_URL` with special characters in the password (such as `@`, `#`, `/`, `?`, `:`), URL-encode the password or use the discrete `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` variables instead.

---

## 2. Migration Order & Guarantees (`001`–`020`)

The migration runner (`server/db/migrate.ts`) enforces:
1. **Ordered execution**: Files matching `^\d+_.+\.sql$` are sorted ascending (`001` → `020`).
2. **Duplicate prevention**: Duplicate numeric version prefixes throw before any SQL runs; `schema_migrations.version` is a `PRIMARY KEY`.
3. **Immutability checksum**: SHA-256 of each SQL file is stored in `schema_migrations.checksum`; any modification causes the runner to abort.
4. **Concurrency protection**: Acquires PostgreSQL session advisory lock `pg_advisory_lock(hashtext('school_monitor_schema_migrations'))` and releases it in `finally`.
5. **Transaction safety**: Each migration executes inside `BEGIN` / `COMMIT` with `ROLLBACK` on error, recording the row in `schema_migrations` within the same transaction.
6. **Cleanup**: Dedicated client is released and the pool is closed via `closePool()` in `finally`.

### Migration Inventory

1. `001_initial_auth.sql` — core `users`, `sessions`, `audit_logs`
2. `002_users_rbac_audit.sql` — roles, permissions, RBAC bindings, audit enhancements
3. `003_students_guardians_lifecycle.sql` — students, enrollments, guardians, documents
4. `004_teachers_staff.sql` — staff profiles, history, qualifications, documents
5. `005_academics_routines.sql` — academic years, classes, sections, subjects, routines
6. `006_attendance.sql` — student & staff attendance
7. `007_exams_grading.sql` — grading scales, exams, schedules, marks, results
8. `008_fees_finance.sql` — legacy fee categories, structures, invoices, payments, ledger
9. `009_library.sql` — books, copies, loans
10. `010_transport.sql` — vehicles, routes, assignments
11. `011_communications_calendar.sql` — announcements, calendar, notifications, delivery logs
12. `012_reports_settings.sql` — school settings, export audit logs
13. `013_stage5_integrity_and_rbac_hardening.sql` — immutability triggers & RBAC hardening
14. `014_finance_accounting_foundation.sql` — CoA, fiscal periods, journal entries, approvals
15. `015_payment_allocations_receipts_wallet_refunds.sql` — allocations, dual receipts, wallet, refunds
16. `016_account_transfers_expenses.sql` — financial account transfers, expense vouchers, attachments
17. `017_reconciliation_foundation.sql` — reconciliation sessions, statement imports, attachments, adjustments
18. `018_payment_import_foundation.sql` — CSV payment import batches and rows
19. `019_legacy_cutover_foundation.sql` — cutover preview batches, rows, opening balances
20. `020_legacy_cutover_execution.sql` — backup attestations, execution lifecycle, entry traceability

Always run `npm run db:status` before `npm run db:migrate`. New schema changes must be added as **new forward-only migrations** (`021_*.sql`, etc.).

---

## 3. Backup Requirements & Basic Backup/Restore (Windows PowerShell)

Take a verified backup **before**:
- Running new migrations against any database with real data.
- Bulk CSV payment imports.
- Any legacy cutover preview/execution workflow.
- Upgrading PostgreSQL major versions.

### Create a custom-format backup

```powershell
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
pg_dump -h 127.0.0.1 -p 5432 -U school_monitor_app -d school_monitor -F c -f "school_monitor_$timestamp.dump"
```

### Verify backup archive integrity (non-destructive)

```powershell
pg_restore --list "school_monitor_$timestamp.dump" | Select-Object -First 30
```

### Restore into a **separate** test database (recommended — never overwrite production blindly)

```powershell
psql -U postgres -h 127.0.0.1 -p 5432 -c "CREATE DATABASE school_monitor_restore_test OWNER school_monitor_app;"
pg_restore -h 127.0.0.1 -p 5432 -U school_monitor_app -d school_monitor_restore_test --no-owner --no-privileges "school_monitor_$timestamp.dump"
```

Keep backup files outside the repository (`.gitignore` excludes `*.dump`, `*.backup`, `*.sql.gz`, and `*.bak`). Remember: the app's backup attestation screen records operator declarations only; it does not verify backup restorability for you.

---

## 4. Connection Security & Pooling

- Pooling is centralized in `server/db/pool.ts` (`pg.Pool`, default max `10`, connect timeout `10s`, idle timeout `30s`).
- All SQL queries use parameterized placeholders (`$1`, `$2`, ...).
- `PGSSLMODE`:
  - `disable`: local loopback (`127.0.0.1` / `localhost`) development only.
  - `require`: encrypted transport without CA verification (staging/managed quickstart only — prefer `verify-full`).
  - `verify-full`: encrypted transport with certificate validation (recommended for production).
- Store production credentials in your host's secret manager rather than plain files.

---

## 5. Development vs. Production Configuration

| Setting | Local Development | Production |
|---|---|---|
| `NODE_ENV` | `development` | `production` |
| `PGSSLMODE` | `disable` (loopback only) | `verify-full` (TLS required) |
| Database role | Dedicated local non-superuser | Dedicated least-privilege role |
| Error messages in `/api/health/ready` | Includes connection error detail for debugging | Generic `'Unable to connect to PostgreSQL database.'` |
| `CORS_ALLOWED_ORIGINS` | Empty (same-origin default) | Explicit HTTPS origins only (never wildcard) |
| `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` | Empty / disabled | Empty / disabled except controlled window |

---

## 6. Database Verification, Readiness & Schema Drift Handling

### Project database commands

| Command | Mode | Purpose |
|---|---|---|
| `npm run db:status` | Read-only | Tests connectivity, verifies file discovery (`001`–`020`), and reports applied, pending, checksum mismatches, missing files, and unexpected history entries. Does not create or alter `schema_migrations`. |
| `npm run db:verify` | Read-only | Verifies DB identity/version, migration checksums/completeness (`001`–`020`), and catalog integrity across 103 tables, key columns, primary keys, foreign keys, CHECK constraints, unique indexes, immutability triggers, and guard functions. Exits `1` on any mismatch. |
| `npm run db:migrate` | Write (forward-only) | Acquires session advisory lock, applies pending migrations in order inside per-migration transactions, and records SHA-256 checksums. |

### Health endpoints

- `GET /api/health/live`: process liveness check (`200` when Express is running).
- `GET /api/health/ready`: runs `checkDatabaseReadiness()` which checks:
  1. `configured` — `DATABASE_URL` or (`PGHOST` + `PGDATABASE` + `PGUSER`) is set.
  2. `connected` — executes `SELECT 1`.
  3. `schemaReady` — checks `to_regclass(...)` for the 46 core tables from migrations `001`–`012`.
  - Returns HTTP `200` only when all three are `true`; otherwise HTTP `503`.
  - **Coverage limitation**: `/api/health/ready` checks core tables (`001`–`012`) only and does **not** prove all 20 migrations are healthy. Always run `npm run db:verify` after migrating.

### Schema drift & recovery procedures

- **Checksum mismatch**: Never edit applied migration files or rows in `schema_migrations`. Restore original LF line endings (`git checkout -- server/db/migrations/`).
- **Missing schema object / drift**: Stop application traffic, capture a fresh `pg_dump` backup, compare `npm run db:status` and `npm run db:verify` output, and resolve via a new forward-only migration (`021_*.sql`, etc.) — never drop or reset an existing database.
- **Failed migration**: Because each migration runs inside `BEGIN` / `COMMIT` with `ROLLBACK` on error, diagnose the root cause from the reported error, fix the issue safely before re-running, and never manually mark a failed migration as applied.

---

## 7. Data Integrity & File Storage

- Uploaded student/staff documents, expense attachments, reconciliation statement evidence, and payment CSV imports are stored directly in PostgreSQL tables rather than on the local filesystem.
- Database backups therefore include both relational data and uploaded binary/document records; plan disk space and retention accordingly.
- Immutability triggers (migrations `013`–`020`) protect audit logs, ledger entries, posted journals, receipts, attachments, and cutover execution entries from destructive edits or deletion.
