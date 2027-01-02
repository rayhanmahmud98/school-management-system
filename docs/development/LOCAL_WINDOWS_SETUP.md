# Local Windows Setup Guide (VS Code + PostgreSQL)

This guide covers running **SCHOOL MONITOR** locally on **Windows 10/11** using **Windows PowerShell**, **VS Code**, **Node.js LTS**, **PostgreSQL**, and **Chrome** or **Brave**.

> **Important architecture notes**
> - Development runs as a **single process**: `npm run dev` starts Express 5 on port `3000` with Vite middleware mounted inside Express. There is **no separate frontend dev server command**.
> - Sessions, uploaded documents/photos, evidence attachments, and CSV imports are all stored in **PostgreSQL** (`pg` driver, no ORM). There is no local `uploads/` folder and no `SESSION_SECRET` env var.
> - Keep `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` empty/disabled during normal development.

---

## 1. Prerequisites

1. **Node.js LTS (22.x recommended)**
   - Download from [https://nodejs.org/](https://nodejs.org/) (this project is verified with Node `v22.24.0` and npm `10.9.9`).
   - Verify in PowerShell:
     ```powershell
     node -v
     npm -v
     ```
2. **Visual Studio Code**
   - Download from [https://code.visualstudio.com/](https://code.visualstudio.com/).
   - Recommended extensions: *ESLint*, *Tailwind CSS IntelliSense*, and *PostgreSQL* (optional).
3. **PostgreSQL (15, 16, or 17 for Windows)**
   - Download the Windows installer from [https://www.postgresql.org/download/windows/](https://www.postgresql.org/download/windows/).
   - Keep the default port `5432` and note the `postgres` superuser password you choose during setup.
   - Optionally install **pgAdmin 4** (included in the installer) and ensure `C:\Program Files\PostgreSQL\<version>\bin` is added to your Windows `PATH` so `psql`, `pg_dump`, and `pg_restore` work in PowerShell.
   - Verify the service and CLI in PowerShell:
     ```powershell
     Get-Service postgresql*
     psql --version
     ```
4. **Git line-ending protection**
   - This repository includes `.gitattributes` enforcing `LF` line endings on `*.sql` migration files so SHA-256 checksums match across operating systems. Do not disable it or re-save migration files with `CRLF`.
5. **Browser**: Latest **Chrome** or **Brave**.

---

## 2. Open the Project & Install Dependencies

In Windows PowerShell:

```powershell
Set-Location "C:\path\to\school-management-system"
code .
npm install
```

(If you use PowerShell inside VS Code's integrated terminal, run `npm install` directly from the project root.)

---

## 3. Create the Local PostgreSQL Database

Connect as the `postgres` superuser (replace `<version>` only if `psql` is not on your `PATH`, e.g., `& "C:\Program Files\PostgreSQL\16\bin\psql.exe"`):

```powershell
psql -U postgres -h 127.0.0.1 -p 5432
```

Inside `psql`, create a dedicated least-privilege application role and database (choose your own strong local password):

```sql
CREATE ROLE school_monitor_app WITH LOGIN PASSWORD '<YOUR_STRONG_LOCAL_PASSWORD>';
CREATE DATABASE school_monitor OWNER school_monitor_app;
\q
```

See `docs/development/DATABASE_SETUP_AND_SAFETY.md` for backup, restore, and safety rules.

---

## 4. Configure `.env`

Copy `.env.example` to `.env` in PowerShell:

```powershell
Copy-Item .env.example .env
```

Edit `.env` and fill in your local PostgreSQL settings (use **either** `DATABASE_URL` **or** the discrete `PG*` variables — do not commit `.env`):

```dotenv
NODE_ENV=development
PORT=3000

PGHOST=127.0.0.1
PGPORT=5432
PGDATABASE=school_monitor
PGUSER=school_monitor_app
PGPASSWORD=<YOUR_STRONG_LOCAL_PASSWORD>
PGSSLMODE=disable

SESSION_COOKIE_NAME=sms_session
SESSION_TTL_HOURS=24
CORS_ALLOWED_ORIGINS=

# Keep disabled!
LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED=
```

> **Note:** Do not place database passwords, API keys, or secrets in any `VITE_*` variable. The frontend does not read backend secrets.

---

## 5. Test Connectivity, Inspect & Apply Database Migrations

Test PostgreSQL connectivity in PowerShell before migrating:

```powershell
psql -h 127.0.0.1 -p 5432 -U school_monitor_app -d school_monitor -c "SELECT current_database(), current_user, version();"
```

Check migration status without modifying the database (read-only: reports discovered, applied, pending, checksum mismatches, missing files, and unexpected history):

```powershell
npm run db:status
```

Apply all pending migrations in numerical order (runs inside per-migration transactions with an advisory lock):

```powershell
npm run db:migrate
```

Verify migration status and run the complete read-only schema verifier (checks all 20 migrations, 103 tables, key columns, PKs, FKs, CHECK constraints, unique indexes, triggers, and functions):

```powershell
npm run db:status
npm run db:verify
```

> **Note:** `npm run db:verify` is strictly read-only and exits non-zero if any migration is pending, mismatched, missing, or if any required schema object is absent. **Never** modify migrations `001`–`020`.

---

## 6. Start the Application

### Development mode (Backend + Frontend together)

```powershell
npm run dev
```

This runs `tsx server/index.ts`, which starts Express 5 (`http://localhost:3000`) and mounts Vite SPA middleware in the same process.

### Production-mode local build & start

```powershell
npm run build
$env:NODE_ENV="production"
npm start
```

When `NODE_ENV=production`, Express serves compiled frontend assets from `dist/client`. Reset `$env:NODE_ENV` afterward if you return to development:

```powershell
Remove-Item Env:NODE_ENV
```

---

## 7. Access the Application & Verify Health

Open **Chrome** or **Brave** and navigate to:

- App UI: `http://localhost:3000`
- Liveness check: `http://localhost:3000/api/health/live` → expects HTTP `200` (`{ "status": "ok" }`)
- Readiness check: `http://localhost:3000/api/health/ready` → expects HTTP `200` (`configured: true`, `connected: true`, `schemaReady: true`)

> **Important browser cookie note for local HTTP (`server/lib/session.ts`)**:
> Session cookies currently set `HttpOnly`, `Secure`, `SameSite=None`, and `Partitioned` (configured for HTTPS iframe previews).
> - Prefer **`http://localhost:3000`** in Chrome or Brave (browsers treat `localhost` as a trustworthy origin for `Secure` cookies).
> - `http://127.0.0.1:3000` or strict Brave Shields / third-party cookie settings may block `Secure; SameSite=None; Partitioned` cookies over plain HTTP. If login immediately logs out, test `http://localhost:3000` first or configure local HTTPS (e.g., a local reverse proxy).

First-run setup will prompt you to create the initial administrator account when the `users` table is empty.

---

## 8. Running Checks & Tests

```powershell
# TypeScript typecheck (client + server)
npm run typecheck

# Lint (runs typecheck)
npm run lint

# Production build (typecheck + Vite build -> dist/client)
npm run build

# Unit & static contract tests (no database required)
npx tsx --test server/lib/*.test.ts tests/unit/*.test.ts
```

### Playwright End-to-End Tests

Install Playwright's Chromium binary once on Windows:

```powershell
npx playwright install chromium
```

Run the E2E suite (auto-starts `npm run dev` on `http://127.0.0.1:3000` unless skipped):

```powershell
npm run test:e2e
```

If you already have `npm run dev` running in another terminal:

```powershell
$env:PLAYWRIGHT_SKIP_WEBSERVER="1"
$env:PLAYWRIGHT_BASE_URL="http://localhost:3000"
npm run test:e2e
```

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `GET /api/health/ready` returns `503` with `configured: false` | `.env` missing or DB vars empty | Confirm `.env` exists at repo root with `DATABASE_URL` or `PGHOST`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`. |
| `ECONNREFUSED 127.0.0.1:5432` | PostgreSQL service stopped or wrong port | Run `Get-Service postgresql*` and `Start-Service <service-name>`. Check `PGPORT`. |
| `password authentication failed for user` | Wrong `PGPASSWORD` or role missing | Verify the role exists and password matches `.env`; escape special characters if using `DATABASE_URL`. |
| `database "school_monitor" does not exist` | Database not created yet | Run `CREATE DATABASE school_monitor ...` via `psql` (Step 3). |
| `schemaReady: false` | Migrations not applied | Run `npm run db:status` then `npm run db:migrate`. |
| `Migration checksum mismatch` | CRLF line endings or edited `.sql` file | Restore original LF file (`git checkout -- server/db/migrations/`), verify `.gitattributes` is present. |
| Port `3000` already in use | Another process bound to port `3000` | Find PID with `Get-NetTCPConnection -LocalPort 3000`, stop it, or change `PORT` in `.env`. |
| `psql` not recognized | PostgreSQL `bin` not in `PATH` | Add `C:\Program Files\PostgreSQL\<version>\bin` to your Windows User `PATH` and reopen PowerShell. |
| Session cookie not saved in Brave/Chrome | Plain HTTP with `Secure; SameSite=None; Partitioned` | Access via `http://localhost:3000` (not `127.0.0.1` or LAN IP) or terminate TLS locally. |
| PowerShell script execution error | Windows execution policy | Use `npm.cmd` / `npx.cmd` or run in VS Code terminal with a signed policy. |
