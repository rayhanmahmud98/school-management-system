# School Monitor — Module 12 / Stage 1: Project Inventory and Audit Baseline

- **Date:** 2026-12-27
- **Scope:** Read-only project inventory and audit baseline for Modules 1–11 (plus Phase 0 foundation)
- **Source Code Modified:** No
- **Migrations Created/Executed:** No
- **Tests Executed in Stage 1:** No (per Stage 1 rules)

**MASTER SPECIFICATION: NOT FOUND IN PROJECT**

Only `README.md` (containing `# school-management-system`) exists as a Markdown file in the repository prior to this report. Requirements verification against the original external Master Specification is blocked until that document is provided inside the repository.

---

## 1. Project Architecture

- **Pattern:** Monolithic full-stack TypeScript web application (React SPA + Express 5 API served on a single port `3000`).
- **Backend Entry Point:** `server/index.ts` — creates Express app via `server/app.ts`, mounts Vite middleware in non-production mode (or static `dist/client` in production), attaches `errorHandler`, binds `0.0.0.0:3000`, and registers `SIGINT`/`SIGTERM` graceful shutdown closing the PostgreSQL pool.
- **Express App Composition (`server/app.ts`):**
  - `trust proxy` set to `1`; `x-powered-by` disabled.
  - Per-request `X-Request-Id` plus baseline headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`).
  - Optional strict-origin CORS allowlist on `/api` driven by `CORS_ALLOWED_ORIGINS`.
  - JSON body parser (`1mb` limit), bypassed for `/api/(students|staff)/:id/(photo|documents)` multipart/binary upload routes; URL-encoded parser (`1mb`); `cookie-parser`.
  - Middleware chain on `/api`: `requireCsrfProtection` -> `apiRouter` -> `notFoundHandler` -> `errorHandler`.
- **Database Access:** Native PostgreSQL driver (`pg`) via pooled client and transaction helper in `server/db/pool.ts` (`query`, `withTransaction`, `closePool`, `checkDatabaseReadiness`). No ORM is used.
- **Authentication & Authorization:**
  - `server/middleware/auth.ts`: `requireAuth` (opaque cookie token hashed via SHA-256 and looked up in PostgreSQL `sessions` table), `requireRole`, `hasPermission`, `requirePermission` (`admin` role bypasses individual permission checks).
  - `server/middleware/csrf.ts`: `requireCsrfProtection` (enforces same-host `Origin` / `CORS_ALLOWED_ORIGINS` or `X-Requested-With: XMLHttpRequest` on non-safe HTTP methods).
  - `server/middleware/validate.ts`: Zod validation helpers (`validate`, `parseWithZod`).
  - `server/middleware/errorHandler.ts`: Centralized `AppError`, `ZodError`, invalid JSON, and PostgreSQL error mapping returning structured JSON with `requestId`.
  - `server/lib/`: `errors.ts`, `logger.ts`, `password.ts`, `session.ts`.
- **Frontend Entry Point:** `src/main.tsx` -> `src/App.tsx` (wrapped in `AuthProvider` from `src/context/AuthContext.tsx`).
- **Frontend Routing:** State-driven navigation inside `src/components/AppShell.tsx` using `activeNav: NavKey` (no URL router such as `react-router`).
- **Shared Validation Contracts:** `shared/schemas/*.ts` (13 Zod schema modules shared between frontend and backend).
- **External Messaging Boundary:** `server/services/messagingProvider.ts` (email/SMS adapter disabled unless credentials exist).
- **Status:** FOUND (runtime end-to-end execution with live PostgreSQL: NOT TESTED)

---

## 2. Technology Stack

| Layer | Technology | Version (`package.json`) | Status |
| --- | --- | --- | --- |
| Frontend Framework | React / React DOM | `^19.3.1` | FOUND |
| Styling | Tailwind CSS / `@tailwindcss/vite` | `^4.3.5` | FOUND |
| Icons | `lucide-react` | `^1.96.0` | FOUND |
| Bundler / Dev Server | Vite / `@vitejs/plugin-react` | `^8.4.6` / `^6.4.0` | FOUND |
| Language | TypeScript (`tsconfig.json`, `tsconfig.server.json`) | `^7.1.2` | FOUND |
| Backend Framework | Express | `^5.3.0` | FOUND |
| Backend TS Runner | `tsx` | `^4.23.16` | FOUND |
| Database Driver | `pg` (native PostgreSQL, NO ORM) | `^8.23.1` | FOUND |
| Cookies | `cookie-parser` | `^1.4.7` | FOUND |
| Env Loading | `dotenv` | `^18.0.10` | FOUND |
| Validation | Zod | `^4.6.7` | FOUND |
| Test Framework | `@playwright/test` | `^1.66.1` | FOUND |

TypeScript strictness (`tsconfig.json` and `tsconfig.server.json`): `strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`, `noUncheckedIndexedAccess: true`, `noEmit: true`.

Forbidden technologies check: No Django, Firebase, Supabase, Cloud SQL SDK, or ORM packages are present in `package.json`.

---

## 3. Folder Structure

- Root files: `.env.example`, `README.md`, `bun.lock`, `index.html`, `metadata.json`, `package.json`, `playwright.config.ts`, `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`
- `server/`
  - `server/app.ts`, `server/index.ts`
  - `server/config/` — `env.ts`
  - `server/db/` — `migrate.ts`, `pool.ts`, `migrations/` (12 SQL files)
  - `server/lib/` — `errors.ts`, `logger.ts`, `password.ts`, `session.ts`
  - `server/middleware/` — `auth.ts`, `csrf.ts`, `errorHandler.ts`, `validate.ts`
  - `server/repositories/` — 14 repository modules
  - `server/routes/` — `index.ts` + 14 route files + `admin/` (3 route files)
  - `server/services/` — 5 service modules
  - `server/types/` — `express.d.ts`
- `shared/`
  - `shared/schemas/` — 13 Zod schema files
- `src/`
  - `src/App.tsx`, `src/main.tsx`, `src/index.css`, `src/vite-env.d.ts`
  - `src/context/` — `AuthContext.tsx`
  - `src/lib/` — `api.ts`, `permissions.ts`
  - `src/components/` — top-level views/shell + 9 domain subfolders (`academics/`, `admin/`, `attendance/`, `communications/`, `exams/`, `finance/`, `library/`, `reports/`, `staff/`, `students/`, `transport/` — 11 subfolders total)
- `tests/`
  - `tests/e2e/` — 12 Playwright spec files
- `docs/` — **NOT FOUND** prior to Stage 1 report creation.

---

## 4. Migration Inventory

- **Migration Runner:** `server/db/migrate.ts` — FOUND (supports `up` and `status` commands; tracks `schema_migrations(version, filename, checksum, applied_at)` using SHA-256 checksums inside transactions; rejects checksum drift on applied migrations).
- **Total Migration Files Found:** **12**

| # | Filename | Lines | Module / Purpose | File Status | Live DB Execution |
| --- | --- | ---: | --- | --- | --- |
| 001 | `server/db/migrations/001_initial_auth.sql` | 47 | Phase 0: initial users, sessions, audit logs | FOUND | NOT TESTED |
| 002 | `server/db/migrations/002_users_rbac_audit.sql` | 192 | Module 1: RBAC roles, permissions, role_permissions, audit extensions | FOUND | NOT TESTED |
| 003 | `server/db/migrations/003_students_guardians_lifecycle.sql` | 243 | Module 2: students, guardians, student_guardians, enrollments, documents | FOUND | NOT TESTED |
| 004 | `server/db/migrations/004_teachers_staff.sql` | 193 | Module 3: staff_members, employment history, qualifications, documents | FOUND | NOT TESTED |
| 005 | `server/db/migrations/005_academics_routines.sql` | 215 | Module 4: academic years, classes, sections, subjects, assignments, routines | FOUND | NOT TESTED |
| 006 | `server/db/migrations/006_attendance.sql` | 82 | Module 5: student attendance sessions/records, staff attendance | FOUND | NOT TESTED |
| 007 | `server/db/migrations/007_exams_grading.sql` | 264 | Module 6: grading scales, exam types, examinations, schedules, components, marks, results | FOUND | NOT TESTED |
| 008 | `server/db/migrations/008_fees_finance.sql` | 178 | Module 7: sequences, fee categories/structures, invoices, waivers, payments, ledger | FOUND | NOT TESTED |
| 009 | `server/db/migrations/009_library.sql` | 273 | Module 8: settings, metadata tables, books, copies, adjustments, loans, renewals, reservations, fines | FOUND | NOT TESTED |
| 010 | `server/db/migrations/010_transport.sql` | 121 | Module 9: vehicles, routes, stops, assignments, maintenance logs | FOUND | NOT TESTED |
| 011 | `server/db/migrations/011_communications_calendar.sql` | 161 | Module 10: announcements, audiences, history, calendar events, notifications, delivery logs | FOUND | NOT TESTED |
| 012 | `server/db/migrations/012_reports_settings.sql` | 50 | Module 11: `reports.export` permission, `school_settings`, `export_audit_logs` | FOUND | NOT TESTED |

Note: SQL syntax, constraint integrity, seed idempotency, and upgrade execution from `001` to `012` are **NOT TESTED** because PostgreSQL is unavailable in this environment.

---

## 5. Backend Router Inventory

Aggregator: `server/routes/index.ts` (mounted at `/api` in `server/app.ts`).

- **Total Backend Router Files Found (excluding `index.ts`):** **17**

| # | Mount Path | File Path | Lines | Status | Runtime DB Behavior |
| --- | --- | --- | ---: | --- | --- |
| 1 | `/api/health` | `server/routes/health.routes.ts` | 24 | FOUND | NEEDS INVESTIGATION (DB unconfigured -> ready returns 503) |
| 2 | `/api/auth` | `server/routes/auth.routes.ts` | 375 | FOUND | NOT TESTED |
| 3 | `/api/admin/users` | `server/routes/admin/users.routes.ts` | 412 | FOUND | NOT TESTED |
| 4 | `/api/admin/audit-logs` | `server/routes/admin/audit.routes.ts` | 20 | FOUND | NOT TESTED |
| 5 | `/api/admin` | `server/routes/admin/roles.routes.ts` | 116 | FOUND | NOT TESTED |
| 6 | `/api/students` | `server/routes/students.routes.ts` | 520 | FOUND | NOT TESTED |
| 7 | `/api/guardians` | `server/routes/guardians.routes.ts` | 100 | FOUND | NOT TESTED |
| 8 | `/api/staff` | `server/routes/staff.routes.ts` | 345 | FOUND | NOT TESTED |
| 9 | `/api/academics` | `server/routes/academics.routes.ts` | 606 | FOUND | NOT TESTED |
| 10 | `/api/attendance` | `server/routes/attendance.routes.ts` | 139 | FOUND | NOT TESTED |
| 11 | `/api/exams` | `server/routes/exams.routes.ts` | 507 | FOUND | NOT TESTED |
| 12 | `/api/finance` | `server/routes/finance.routes.ts` | 169 | FOUND | NOT TESTED |
| 13 | `/api/library` | `server/routes/library.routes.ts` | 390 | FOUND | NOT TESTED |
| 14 | `/api/transport` | `server/routes/transport.routes.ts` | 333 | FOUND | NOT TESTED |
| 15 | `/api/communications` | `server/routes/communications.routes.ts` | 324 | FOUND | NOT TESTED |
| 16 | `/api/reports` | `server/routes/reports.routes.ts` | 283 | FOUND | NOT TESTED |
| 17 | `/api/settings` | `server/routes/settings.routes.ts` | 149 | FOUND | NOT TESTED |

### Repositories (`server/repositories/` — 14 files)

`academicsRepository.ts`, `adminUserRepository.ts`, `attendanceRepository.ts`, `auditRepository.ts`, `communicationsRepository.ts`, `examsRepository.ts`, `financeRepository.ts`, `guardianRepository.ts`, `libraryRepository.ts`, `rbacRepository.ts`, `sessionRepository.ts`, `staffRepository.ts`, `studentRepository.ts`, `userRepository.ts`.

### Services (`server/services/` — 5 files)

`academicsService.ts`, `gradingEngine.ts`, `messagingProvider.ts`, `staffService.ts`, `studentService.ts`.

---

## 6. Frontend Page and Navigation Inventory

Navigation mechanism: State-based `activeNav: NavKey` inside `src/components/AppShell.tsx` (16 authenticated nav keys) plus unauthenticated `src/components/AuthView.tsx`.

- **Total Top-Level Frontend Pages / Views Identified:** **17** (`AuthView` + 16 authenticated `NavKey` destinations)
- **Total `src/**/*.tsx` Files:** **31** (includes shell, context, entrypoint, detail subviews, academic panels, and modals)

| # | Navigation Group | `NavKey` / Gate | Component File | Supporting Subviews / Panels / Modals | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Unauthenticated | Pre-auth gate (`App.tsx`) | `src/components/AuthView.tsx` | — | FOUND |
| 2 | General | `overview` (all authenticated) | `src/components/OverviewView.tsx` | — | FOUND |
| 3 | General | `sessions` (all authenticated) | `src/components/AccountSessionsView.tsx` | `src/components/ChangePasswordModal.tsx` (sidebar trigger) | FOUND |
| 4 | Student records | `students` (`students.read`) | `src/components/students/StudentsView.tsx` | `Student360View.tsx`, `StudentFormModal.tsx`, `StudentBulkImportModal.tsx` | FOUND |
| 5 | Student records | `guardians` (`students.read`) | `src/components/students/GuardiansDirectoryView.tsx` | — | FOUND |
| 6 | Human resources | `staff` (`staff.read`) | `src/components/staff/StaffView.tsx` | `StaffDetailView.tsx`, `StaffFormModal.tsx` | FOUND |
| 7 | Academics | `academics` (`academics.read`) | `src/components/academics/AcademicsView.tsx` | `AcademicYearsPanel.tsx`, `ClassesSectionsPanel.tsx`, `SubjectsAssignmentsPanel.tsx`, `ClassRoutinePanel.tsx` | FOUND |
| 8 | Academics | `attendance` (`attendance.read`) | `src/components/attendance/AttendanceView.tsx` | — | FOUND |
| 9 | Academics | `exams` (`exams.read`) | `src/components/exams/ExamsView.tsx` | — | FOUND |
| 10 | Finance | `finance` (`finance.read`) | `src/components/finance/FinanceView.tsx` | — | FOUND |
| 11 | Operations | `library` (`library.read`) | `src/components/library/LibraryView.tsx` | — | FOUND |
| 12 | Operations | `transport` (`transport.read`) | `src/components/transport/TransportView.tsx` | — | FOUND |
| 13 | Operations | `communications` (all authenticated; tabs permission-gated) | `src/components/communications/CommunicationsView.tsx` | — | FOUND |
| 14 | Administration | `reports` (`reports.read` \| `reports.export` \| `settings.manage`) | `src/components/reports/ReportsSettingsView.tsx` | — | FOUND |
| 15 | Administration | `users` (`users.read`) | `src/components/admin/UsersView.tsx` | — | FOUND |
| 16 | Administration | `roles` (`roles.read`) | `src/components/admin/RolesPermissionsView.tsx` | — | FOUND |
| 17 | Administration | `audit` (`audit.read`) | `src/components/admin/AuditLogsView.tsx` | — | FOUND |

**Navigation Note (NEEDS INVESTIGATION in later stage):** Because `AppShell.tsx` uses local React state (`useState<NavKey>('overview')`) rather than URL paths, deep-linking, browser back/forward history, and page refresh retention on sub-views are not implemented.

---

## 7. Module Implementation Map

> Presence of files indicates structural implementation only — functional correctness, RBAC scoping, concurrency safety, and UI workflows are **NOT TESTED** in Stage 1.

| # | Module | Frontend Pages | Backend Routers | Services / Repositories | Migration(s) | Automated Test File | File Presence Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | Foundation & Auth | `AuthView.tsx`, `OverviewView.tsx`, `AccountSessionsView.tsx`, `ChangePasswordModal.tsx` | `health.routes.ts`, `auth.routes.ts` | `sessionRepository.ts`, `userRepository.ts`, `server/lib/*` | `001_initial_auth.sql` | `tests/e2e/foundation.spec.ts` | FOUND |
| 1 | Users, RBAC & Audit Logs | `admin/UsersView.tsx`, `admin/RolesPermissionsView.tsx`, `admin/AuditLogsView.tsx` | `admin/users.routes.ts`, `admin/roles.routes.ts`, `admin/audit.routes.ts` | `adminUserRepository.ts`, `rbacRepository.ts`, `auditRepository.ts` | `002_users_rbac_audit.sql` | `tests/e2e/admin-rbac.spec.ts` | FOUND |
| 2 | Students & Guardians | `students/StudentsView.tsx`, `students/GuardiansDirectoryView.tsx`, `Student360View.tsx`, `StudentFormModal.tsx`, `StudentBulkImportModal.tsx` | `students.routes.ts`, `guardians.routes.ts` | `studentService.ts`, `studentRepository.ts`, `guardianRepository.ts` | `003_students_guardians_lifecycle.sql` | `tests/e2e/students.spec.ts` | FOUND |
| 3 | Teachers & Staff | `staff/StaffView.tsx`, `staff/StaffDetailView.tsx`, `staff/StaffFormModal.tsx` | `staff.routes.ts` | `staffService.ts`, `staffRepository.ts` | `004_teachers_staff.sql` | `tests/e2e/staff.spec.ts` | FOUND |
| 4 | Academic Structure & Routines | `academics/AcademicsView.tsx` (+ 4 panel components) | `academics.routes.ts` | `academicsService.ts`, `academicsRepository.ts` | `005_academics_routines.sql` | `tests/e2e/academics.spec.ts` | FOUND |
| 5 | Attendance | `attendance/AttendanceView.tsx` | `attendance.routes.ts` | `attendanceRepository.ts` | `006_attendance.sql` | `tests/e2e/attendance.spec.ts` | FOUND |
| 6 | Examinations & Grading | `exams/ExamsView.tsx` | `exams.routes.ts` | `gradingEngine.ts`, `examsRepository.ts` | `007_exams_grading.sql` | `tests/e2e/exams.spec.ts` | FOUND |
| 7 | Fees & Finance | `finance/FinanceView.tsx` | `finance.routes.ts` | `financeRepository.ts` | `008_fees_finance.sql` | `tests/e2e/finance.spec.ts` | FOUND |
| 8 | Library | `library/LibraryView.tsx` | `library.routes.ts` | `libraryRepository.ts` (reuses `createInvoiceTx` from `financeRepository.ts`) | `009_library.sql` | `tests/e2e/library.spec.ts` | FOUND |
| 9 | Transport | `transport/TransportView.tsx` | `transport.routes.ts` | (Inline queries in `transport.routes.ts`; no separate repository file) | `010_transport.sql` | `tests/e2e/transport.spec.ts` | FOUND |
| 10 | Communication & Calendar | `communications/CommunicationsView.tsx` | `communications.routes.ts` | `messagingProvider.ts`, `communicationsRepository.ts` | `011_communications_calendar.sql` | `tests/e2e/communications.spec.ts` | FOUND |
| 11 | Reports & Settings | `reports/ReportsSettingsView.tsx` | `reports.routes.ts`, `settings.routes.ts` | (Inline queries in routes; no separate repository file) | `012_reports_settings.sql` | `tests/e2e/reports-settings.spec.ts` | FOUND |

---

## 8. Existing Automated Test Inventory

- **Test Configuration:** `playwright.config.ts` — FOUND (`testDir: './tests/e2e'`, single `chromium` Desktop Chrome project, default `baseURL: http://127.0.0.1:3000`, `webServer` command `npm run dev` with `reuseExistingServer: true`).
- **Unit Test Framework / Files:** NOT FOUND (no Vitest/Jest/Node test runner scripts or unit test files).
- **Dedicated API Test Runner:** NOT FOUND (API auth/CSRF checks are implemented via Playwright `request` fixtures inside `tests/e2e/*.spec.ts`).
- **Total Existing Test Files Found:** **12**

| # | File Path | Lines | Scope Summary (from `test.describe` / `test` titles) | Executed in Stage 1 |
| --- | --- | ---: | --- | --- |
| 1 | `tests/e2e/foundation.spec.ts` | 47 | Liveness, readiness, JSON 404, CSRF middleware, frontend shell render | NOT TESTED |
| 2 | `tests/e2e/admin-rbac.spec.ts` | 109 | Unauth 401, CSRF 403, CSRF-without-session 401; DB-gated admin lifecycle workflow | NOT TESTED |
| 3 | `tests/e2e/students.spec.ts` | 325 | Unauth 401, CSRF 403, CSRF-without-session 401; DB-gated student/guardian lifecycle | NOT TESTED |
| 4 | `tests/e2e/staff.spec.ts` | 205 | Unauth 401, CSRF 403, CSRF-without-session 401; DB-gated staff lifecycle | NOT TESTED |
| 5 | `tests/e2e/academics.spec.ts` | 271 | Unauth 401, CSRF 403, CSRF-without-session 401; DB-gated routine conflict workflow | NOT TESTED |
| 6 | `tests/e2e/attendance.spec.ts` | 50 | Unauth 401, CSRF 403, CSRF-without-session 401 (no DB-gated workflow test) | NOT TESTED |
| 7 | `tests/e2e/exams.spec.ts` | 71 | Unauth 401, CSRF 403, CSRF-without-session 401 (no DB-gated workflow test) | NOT TESTED |
| 8 | `tests/e2e/finance.spec.ts` | 55 | Unauth 401, CSRF 403, CSRF-without-session 401 (no DB-gated workflow test) | NOT TESTED |
| 9 | `tests/e2e/library.spec.ts` | 58 | Unauth 401, CSRF 403, CSRF-without-session 401 (no DB-gated workflow test) | NOT TESTED |
| 10 | `tests/e2e/transport.spec.ts` | 47 | Unauth 401, CSRF 403, CSRF-without-session 401 (no DB-gated workflow test) | NOT TESTED |
| 11 | `tests/e2e/communications.spec.ts` | 56 | Unauth 401, CSRF 403, CSRF-without-session 401 (no DB-gated workflow test) | NOT TESTED |
| 12 | `tests/e2e/reports-settings.spec.ts` | 36 | Unauth 401, CSRF 403, CSRF-without-session 401 (no DB-gated workflow test) | NOT TESTED |

Coverage observation (**NEEDS INVESTIGATION**): Modules 5–11 currently have only unauthenticated/CSRF API smoke specs and no authenticated workflow or browser UI tests.

---

## 9. Available npm Scripts (`package.json`)

| Script | Command | Category | Status |
| --- | --- | --- | --- |
| `dev` | `tsx server/index.ts` | Development server | AVAILABLE |
| `build` | `npm run typecheck && vite build` | Typecheck + frontend build | AVAILABLE |
| `start` | `tsx server/index.ts` | Runtime start (note: uses `tsx`, not compiled JS) | AVAILABLE |
| `lint` | `npm run typecheck` | Typecheck alias (no ESLint configured) | AVAILABLE |
| `typecheck` | `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json` | Static typecheck | AVAILABLE |
| `db:migrate` | `tsx server/db/migrate.ts up` | Apply SQL migrations | AVAILABLE (DB UNAVAILABLE) |
| `db:status` | `tsx server/db/migrate.ts status` | Migration status | AVAILABLE (DB UNAVAILABLE) |
| `test:e2e` | `playwright test` | Playwright E2E/API test runner | AVAILABLE (NOT TESTED) |

Missing scripts: No unit test script (`test:unit`), no standalone API test script (`test:api`), no ESLint/formatter script, no seed/bootstrap script for creating an initial admin user.

---

## 10. Environment and Tooling Availability

No environment variable values were printed or inspected beyond set/unset presence.

### Environment Variable Names (Presence Only)

- **Present (`.env.example`):** `NODE_ENV`, `PORT`, `DATABASE_URL`, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGPOOL_MAX`, `PG_CONNECTION_TIMEOUT_MS`, `PG_IDLE_TIMEOUT_MS`, `SESSION_COOKIE_NAME`, `SESSION_TTL_HOURS`, `CORS_ALLOWED_ORIGINS`, `EMAIL_PROVIDER_URL`, `EMAIL_PROVIDER_API_KEY`, `SMS_PROVIDER_URL`, `SMS_PROVIDER_API_KEY`.
- **`.env` file on disk:** NOT FOUND (only `.env.example` exists).
- **Currently SET in shell process:** `NODE_ENV`, `PORT`.
- **Currently UNSET in shell process:** `DATABASE_URL`, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGPOOL_MAX`, `PG_CONNECTION_TIMEOUT_MS`, `PG_IDLE_TIMEOUT_MS`, `SESSION_COOKIE_NAME`, `SESSION_TTL_HOURS`, `CORS_ALLOWED_ORIGINS`, `EMAIL_PROVIDER_URL`, `EMAIL_PROVIDER_API_KEY`, `SMS_PROVIDER_URL`, `SMS_PROVIDER_API_KEY`, `PLAYWRIGHT_BASE_URL`, `PLAYWRIGHT_SKIP_WEBSERVER`, `CI`.

### Runtime & Tooling

| Tool / Resource | Status | Notes |
| --- | --- | --- |
| Node.js | AVAILABLE | `v22.24.0` (`/usr/local/bin/node`) |
| npm / npx | AVAILABLE | `/usr/local/bin/npm`, `/usr/local/bin/npx` |
| bun | AVAILABLE | `/usr/local/bin/bun` (`bun.lock` exists in root) |
| PostgreSQL connection config | NOT FOUND | Neither `DATABASE_URL` nor `PG*` env vars are set; no `.env` file |
| PostgreSQL database availability | UNAVAILABLE | Cannot connect; no DB configured |
| `psql` / `pg_isready` CLI | NOT FOUND | Not installed in container `PATH` |
| Playwright package / CLI | AVAILABLE | `Version 1.66.1` (`@playwright/test` installed) |
| System Chrome / Chromium in `PATH` | NOT FOUND | `chromium`, `chromium-browser`, `google-chrome` not in `PATH` |
| Playwright Chromium cache | NEEDS INVESTIGATION | `/ms-playwright/chromium_headless_shell-1247` and `/ms-playwright/chrome-headless-shell-linux64` are present; full `chromium-1247` binary is not present. Launch compatibility is NOT TESTED. |
| External Email/SMS providers | UNAVAILABLE | `EMAIL_PROVIDER_*` and `SMS_PROVIDER_*` are UNSET |

---

## 11. Missing or Inaccessible Project Resources

1. **Master Specification:** NOT FOUND IN PROJECT (`README.md` contains only `# school-management-system`).
2. **PostgreSQL Instance & Credentials:** UNAVAILABLE (no `.env` file, no `DATABASE_URL` or `PG*` env vars, no `psql`/`pg_isready`).
3. **Full Chromium Desktop Binary:** NOT FOUND in `PATH` or `/ms-playwright` (only `chromium_headless_shell-1247` is cached).
4. **Unit Test & Linter Tooling:** NOT FOUND (no Vitest/Jest, no ESLint config).
5. **External Messaging Credentials:** NOT FOUND (`EMAIL_PROVIDER_*`, `SMS_PROVIDER_*` unset).
6. **Initial Admin Bootstrap / Seed Script:** NOT FOUND (needs investigation in Stage 2+ for production first-run onboarding).
7. **Deployment / CI / Container Documentation:** NOT FOUND (no `Dockerfile`, `.github/workflows`, or operations docs prior to `docs/audit/`).

---

## 12. Items That Cannot Yet Be Verified

- SQL migration syntax, ordering, foreign keys, check constraints, and idempotency across `001`–`012` against a real PostgreSQL engine (**NOT TESTED** — PostgreSQL unavailable).
- Live authentication flow (`login`, `scrypt` hashing, session persistence, rotation, expiry, logout, forced password change) (**NOT TESTED**).
- Backend RBAC permission checks and student/parent row-level ownership scoping with real multi-role accounts (**NOT TESTED**).
- Concurrency controls (row-level `FOR UPDATE`, advisory locks in library circulation, vehicle capacity checks in transport, invoice sequence generation in finance, duplicate-safe attendance/marks/payments) (**NOT TESTED**).
- Real cross-module SQL reports and formula-safe CSV export downloads against populated tables (**NOT TESTED**).
- Browser rendering, form validation UX, print layouts (report cards & executive summary), responsive mobile drawer, and console error absence via Playwright Chromium (**NOT TESTED**).
- External email/SMS adapter HTTP integration (**UNAVAILABLE** — providers unconfigured).
- Production build/runtime behavior (`NODE_ENV=production` serving `dist/client`) and `server/app.ts` security headers/rate limiting audit (**NEEDS INVESTIGATION** in Stage 2+).
- Requirements traceability against the original School Monitor Master Specification (**UNAVAILABLE** — `MASTER SPECIFICATION: NOT FOUND IN PROJECT`).
