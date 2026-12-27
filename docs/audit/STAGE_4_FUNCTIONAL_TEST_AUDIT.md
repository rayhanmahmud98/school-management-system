# SCHOOL MONITOR — MODULE 12 / STAGE 4
## Functional Workflow, Business Rule & Automated Test Audit

**Audit Date:** 2026-12-27  
**Stage:** 4 of Production Readiness Audit (Read-Only)  
**Target Codebase:** `SCHOOL MONITOR` (React 19 + TypeScript + Vite + Express 5 + PostgreSQL, 12 SQL migrations, 196 HTTP routes across 17 routers, 28 UI components, 12 Playwright specs)  
**Overall Stage 4 Result:** **FAIL — NOT FUNCTIONALLY READY FOR PRODUCTION**

---

## 1. Audit Scope & Limitations

This audit evaluates functional completeness, business-rule correctness, cross-module workflows, frontend-to-backend API parity, automated test coverage, Playwright execution, UI/UX, and accessibility across all implemented modules (Phase 0 through Module 11).

**Strict read-only constraints honored:**
- Zero modifications to application source code, SQL migrations, dependencies, configuration, database state, or existing tests.
- No browsers or npm packages installed.
- No databases created and no mock credentials invented.
- Previous Stage 2 (`DB-*`) and Stage 3 (`SEC-*`) defects are preserved unchanged and cross-referenced; none are silently marked resolved.

**Environment limitations verified during Stage 4:**
1. **PostgreSQL:** `UNAVAILABLE` (no `.env`, `DATABASE_URL`/`PG*` unset, no `psql`/`pg_isready`). **Zero real database-backed workflows were executed or verified.**
2. **Playwright Chromium browser binary:** `BLOCKED BY ENVIRONMENT`. `@playwright/test@1.66.1` requires `/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell`, which does not exist (Stage 1 observed revision `1247` cached).
3. **Dev server:** Running on `http://127.0.0.1:3000`; allowed real execution of all **37 non-DB API smoke tests**.
4. **Master specification:** Confirmed **`NOT FOUND IN PROJECT`** (see Section 16).

---

## 2. Previous Audit Findings Carried Forward

All open findings from Stages 2 and 3 remain **OPEN**:

### Stage 2 (`docs/audit/STAGE_2_DATABASE_FINANCE_AUDIT.md` — 21 findings)
- **Critical:** `DB-01` (`server/routes/reports.routes.ts:62` queries nonexistent `academic_years.is_current`), `DB-02` (`finance_ledger_entries` lacks immutability trigger/single-sided XOR check; missing accounting subsystems).
- **High:** `DB-03` (no advisory lock in `server/db/migrate.ts`), `DB-04` (shared-vehicle capacity bypass in `transport.routes.ts:210-214`), `DB-05` (unlocked bulk-invoicing duplicate pre-check), `DB-06` (`idx_academic_years_single_active` conflicts with `school_settings.allow_multiple_active_academic_years`), `DB-07` (JS floating-point money math).
- **Medium/Low (key functional impacts):** `DB-08` (`createSingleInvoice` omits `sec.academic_year_id` match check), `DB-09` (`library_fines.status` never synced to `'settled'` after invoice payment), `DB-10` (`'overdue'` status never transitioned by code), `DB-12` (dual text + nullable FK columns on `student_enrollments`), `DB-13` (external dispatch inside DB tx), `DB-15` (over-locking `school_classes`), `DB-16` (unmapped `40001`/`40P01` errors), `DB-17` (unvalidated `academicYearId` query param), `DB-18` (cancelling 100%-waived `0.00` balance invoices).
- **Finance 38-item matrix totals (Stage 2):** `PASS: 7` | `PARTIAL: 11` | `FAIL: 16` | `NOT VERIFIED: 4`.

### Stage 3 (`docs/audit/STAGE_3_SECURITY_AUDIT.md` — 22 findings)
- **Critical:** `SEC-01` (unscoped `students.read` for `parent`), `SEC-02` (`student`/`parent` raw unpublished marks leak on `GET /api/exams/marks/sheet`).
- **High:** `SEC-03` (`reports.export` lacks per-dataset module permissions), `SEC-04` (unscoped `attendance.read` + missing teacher assignment checks), `SEC-05` (unscoped section roster + student document download), `SEC-06` (`mustChangePassword` enforced only in React UI), `SEC-07` (no magic-byte validation on photo/document uploads), `SEC-08` (weak in-memory login rate limiter; none on `/change-password`).
- **Medium/Low/Info (key functional/operational impacts):** `SEC-09` (`GET /admin/users/:id/sessions` missing admin guard), `SEC-10` (no session rotation on password change), `SEC-11` (announcement duplicate/history unscoped), `SEC-12` (no CSP/HSTS/global rate limit), `SEC-13` (`PGSSLMODE` default `'disable'`), `SEC-14` (inconsistent audit logging; no 403 logs), `SEC-15` (all fee structures, book `purchase_price`, draft exam windows exposed), `SEC-16` (`POST /subjects/:id/status` unvalidated body), `SEC-17` (`/health/ready` leaks raw `error.message`), `SEC-18` (no `no-store` on doc downloads), `SEC-21` (fixed 7-role schema, no custom roles), `SEC-22` (missing multi-role security tests).

---

## 3. Complete Module / Feature Inventory

| # | Module | Frontend Component(s) | Backend Router(s) | Migration(s) | Functional Code Status | Live PG Verified? |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Foundation & Auth | `AuthView.tsx`, `AppShell.tsx`, `OverviewView.tsx`, `AccountSessionsView.tsx`, `ChangePasswordModal.tsx` | `health.routes.ts`, `auth.routes.ts` | `001` | Implemented (honest PG status; state-only nav) | No |
| 1 | Users, RBAC & Audit Logs | `UsersView.tsx`, `RolesPermissionsView.tsx`, `AuditLogsView.tsx` | `admin/users.routes.ts`, `admin/roles.routes.ts`, `admin/audit.routes.ts` | `002` | Implemented (fixed 7 roles; no role create/delete) | No |
| 2 | Students, Guardians & Lifecycle | `StudentsView.tsx`, `Student360View.tsx`, `StudentFormModal.tsx`, `StudentBulkImportModal.tsx`, `GuardiansDirectoryView.tsx` | `students.routes.ts`, `guardians.routes.ts` | `003` | Implemented (all 7 lifecycle modals present) | No |
| 3 | Teachers & Staff | `StaffView.tsx`, `StaffDetailView.tsx`, `StaffFormModal.tsx` | `staff.routes.ts` | `004` | Implemented | No |
| 4 | Academic Structure & Routines | `AcademicsView.tsx`, `AcademicYearsPanel.tsx`, `ClassesSectionsPanel.tsx`, `SubjectsAssignmentsPanel.tsx`, `ClassRoutinePanel.tsx` | `academics.routes.ts` | `005` | Partial UI (no class/section/subject edit UI) | No |
| 5 | Student & Staff Attendance | `AttendanceView.tsx` | `attendance.routes.ts` | `006` | Partial (no unlock/reopen, no self-service view) | No |
| 6 | Examinations, Grading & Report Cards | `ExamsView.tsx` (2,112 LOC) | `exams.routes.ts` | `007` | Partial (no edit exam UI, `pageSize=100` staff cap) | No |
| 7 | Fees & Finance | `FinanceView.tsx` (1,126 LOC) | `finance.routes.ts` | `008` | Incomplete (missing single invoice/cancel UI, accounting gaps) | No |
| 8 | Library Management | `LibraryView.tsx` (1,141 LOC) | `library.routes.ts` | `009` | Partial UI (7 backend routes have no UI; missing `.catch()`) | No |
| 9 | Transport Management | `TransportView.tsx` (597 LOC) | `transport.routes.ts` | `010` | Partial (no edit/archive routes/UI; `pageSize=100` cap) | No |
| 10 | Communication & Calendar | `CommunicationsView.tsx` (1,113 LOC) | `communications.routes.ts` | `011` | Implemented (external providers unconfigured; no pagination) | No |
| 11 | Reports, Exports & Settings | `ReportsSettingsView.tsx` (666 LOC) | `reports.routes.ts`, `settings.routes.ts` | `012` | **Broken summary query (`DB-01`)**; CSV export functional in source | No |

**Note on `OverviewView.tsx`:** Displays an honest static module summary listing implemented Phase 0–11 modules and remaining verification notes — **no fake KPIs or mock data** were found.

---

## 4. Module-by-Module Functional Assessment

### 4.1 Phase 0 Foundation & Auth
- Honest PostgreSQL readiness reporting (`/api/health/ready` returns `503` when DB is unset).
- Login, logout, logout-all, session list/revocation, password change, and bootstrap-admin flows are wired end-to-end.
- **Defects:** Forced password change (`mustChangePassword`) is enforced only in the frontend (`SEC-06`). State-only navigation (`AppShell.tsx:114`) prevents deep-linking and back/forward navigation (`FUNC-11`).

### 4.2 Module 1: Users, RBAC & Audit Logs
- `UsersView.tsx` supports paginated list (`pageSize`), search, role/status filters, create/edit user, password reset, status toggle, and session revocation.
- `AuditLogsView.tsx` supports pagination (`pageSize=25`), event type/severity/date filters, and expandable metadata.
- `RolesPermissionsView.tsx` permits updating permissions for the 7 seeded roles only (`PUT /api/admin/roles/:code/permissions`); no custom role create/delete exists (`SEC-21`).

### 4.3 Module 2: Students, Guardians & Lifecycle
- Paginated directories (`pageSize=20`) exist for Students and Guardians.
- `Student360View.tsx` includes all 7 lifecycle actions (`assign`, `promote`, `transfer`, `year-transition`, `readmit` via `PlacementModalKind`, plus `withdraw` and `graduate` via `exitModal`), photo upload, documents, guardian linking, and audit history.
- CSV bulk import modal (`StudentBulkImportModal.tsx`) targets `/api/students/import`.
- **Defects:** Dual text + nullable FK placement columns risk drift (`DB-12`). Unscoped reads/document downloads break multi-role isolation (`SEC-01`, `SEC-05`). No magic-byte check on uploaded files (`SEC-07`).

### 4.4 Module 3: Teachers & Staff
- Paginated list (`pageSize=20`), form modal with linkable user lookup (`/api/staff/linkable-users`), detail view with photo, documents, qualifications, assignment/promotion history, and status transitions.
- **Defects:** No magic-byte check on uploads (`SEC-07`).

### 4.5 Module 4: Academic Structure & Class Routines
- Supports academic year create/edit/activate/archive, class/section create/archive, subject create/status toggle, teacher assignment create/end, and routine CRUD + copy.
- **Defects:** `PATCH /api/academics/classes/:id`, `PATCH /api/academics/sections/:id`, `PATCH /api/academics/subjects/:id`, and `POST /api/academics/placements` have **no frontend UI** (`FUNC-08`). `school_settings.allow_multiple_active_academic_years` conflicts with unique index `idx_academic_years_single_active` (`DB-06`). `POST /subjects/:id/status` lacks body validation (`SEC-16`).

### 4.6 Module 5: Student & Staff Attendance
- Daily roll call for students by section/date, staff check-in/out sheet, sheet locking, and date-range summaries.
- **Defects:** No unlock/reopen workflow once locked; no self-service student/parent attendance view; teacher assignment scoping is missing (`SEC-04`).

### 4.7 Module 6: Examinations, Grading & Report Cards
- Largest single component (`ExamsView.tsx`, 2,112 LOC) covering exam creation, types, grading scales, schedules, components, marks entry sheet, post-publish correction workflow, calculate/review/publish, history, results, report cards, and `my-results`.
- **Defects:** `PATCH /api/exams/:id` (edit exam metadata) has no UI (`FUNC-08`). Invigilator/staff dropdown loads `/api/staff?pageSize=100` (`ExamsView.tsx:403`), silently truncating staff beyond 100 (`FUNC-02`). Students/parents can read raw unpublished marks (`SEC-02`). Report card print calls raw `window.print()` (`ExamsView.tsx:1901`) without print CSS (`FUNC-16`).

### 4.8 Module 7: Fees & Finance
- Supports fee categories (list/create), fee structures (list/create), bulk invoice generation, invoice list/detail, partial/full payment collection, waivers, full payment reversal, and SQL-aggregated summary report.
- **Defects:** See Section 8 (`DB-02`, `DB-05`, `DB-07`, `DB-08`, `DB-10`, `DB-18`, `FUNC-03`, `FUNC-10`, `FUNC-12`).

### 4.9 Module 8: Library Management
- Supports catalog search, book creation, copy addition, categories, shelf locations, borrowing policy settings, issue/renew/return loans, reservations (cancel), fines (waive / convert to finance invoice), and summary report.
- **Defects:** 7 backend routes lack UI (`POST /authors`, `POST /publishers`, `POST /languages`, `POST /books/bulk`, `GET /books/:id`, `POST /books/:id/archive`, `POST /copies/:id/adjust`). Missing `.catch()` handlers on reservation cancel, add category, and add shelf (`LibraryView.tsx:863,1005,1024`). Borrower dropdowns cap at `pageSize=100` (`LibraryView.tsx:308,315`). Linked fine settlement status never syncs (`DB-09`). No overdue transition job (`DB-10`). No pagination controls.

### 4.10 Module 9: Transport Management
- Supports routes, stops, vehicles, passenger assignments (create/end), maintenance logs, and summary report.
- **Defects:** Shared-vehicle capacity bypass (`DB-04`). No edit/archive backend routes or UI for routes, stops, vehicles, or maintenance logs. Student/staff dropdowns cap at `pageSize=100` (`TransportView.tsx:165,172`). `End` assignment button (`TransportView.tsx:492`) lacks both `.catch()` and a confirmation dialog (`FUNC-09`, `FUNC-15`). No pagination controls.

### 4.11 Module 10: Communication, Announcements & Calendar
- Supports announcement drafts, edit, schedule/cancel-schedule, publish, archive, duplicate, history, dispatch, provider status, delivery logs, calendar events, and in-app notifications (read / read-all).
- **Defects:** External dispatch runs inside DB transaction (`DB-13`). Announcement duplicate/history are unscoped (`SEC-11`). No pagination controls on announcements/calendar/delivery logs. Calendar events have no edit/delete endpoints or UI.

### 4.12 Module 11: Reports, Exports & Institutional Settings
- Settings form covers school identity, timezone, `date_format`, `currencyCode` (default `'USD'`), `currencySymbol` (default `'$'`), and academic year policy.
- Exports cover formula-safe CSV downloads with export history table.
- **CRITICAL DEFECT:** Default `summary` tab immediately requests `GET /api/reports/overview` (`ReportsSettingsView.tsx:136`), which executes `SELECT ... WHERE is_current = TRUE` on `academic_years` (`reports.routes.ts:62`) — a nonexistent column (`DB-01`). Under live PostgreSQL, the default landing tab of Reports & Settings will fail with HTTP 500 (`FUNC-01`).
- **Additional defects:** Export route lacks per-dataset module permissions (`SEC-03`). No date-range filter controls for CSV exports (`FUNC-18`).

---

## 5. Frontend-to-Backend Integration Findings

An automated static parity diff compared all **196 backend HTTP routes** (across 17 Express routers mounted in `server/routes/index.ts`) against every `/api/...` call in `src/**/*.ts*`.

- **Frontend calls to nonexistent backend routes:** **0** (clean; dynamic paths `/api/students/:id/${kind}` and `/api/exams/:id/${action}` match valid routes).
- **Non-health backend routes with NO frontend UI control (14):**

| Method & Backend Route | Router File | Impact |
| --- | --- | --- |
| `PATCH /api/academics/classes/:id` | `academics.routes.ts` | Cannot edit existing class name/order in UI |
| `PATCH /api/academics/sections/:id` | `academics.routes.ts` | Cannot edit existing section capacity/name in UI |
| `PATCH /api/academics/subjects/:id` | `academics.routes.ts` | Cannot edit existing subject marks/type in UI |
| `POST /api/academics/placements` | `academics.routes.ts` | Unused placement endpoint in UI |
| `PATCH /api/exams/:id` | `exams.routes.ts` | Cannot edit exam metadata/dates after creation |
| `POST /api/finance/invoices` | `finance.routes.ts` | No single-student invoice creation form (bulk only) |
| `POST /api/finance/invoices/:id/cancel` | `finance.routes.ts` | No invoice cancellation button in UI |
| `POST /api/library/authors` | `library.routes.ts` | Cannot create authors in UI |
| `POST /api/library/publishers` | `library.routes.ts` | Cannot create publishers in UI |
| `POST /api/library/languages` | `library.routes.ts` | Cannot create languages in UI |
| `POST /api/library/books/bulk` | `library.routes.ts` | No bulk book import UI |
| `GET /api/library/books/:id` | `library.routes.ts` | No dedicated book detail modal/page |
| `POST /api/library/books/:id/archive` | `library.routes.ts` | Cannot archive books in UI |
| `POST /api/library/copies/:id/adjust` | `library.routes.ts` | Cannot adjust damaged/lost copy status in UI |

*(Infrastructure health routes `GET /api/health/live` and `GET /api/health/ready` are intentionally excluded from UI controls.)*

- **Silent UI error swallowing (unhandled promise rejections):**
  - `src/components/library/LibraryView.tsx:863` (cancel reservation), `1005` (add category), `1024` (add location)
  - `src/components/transport/TransportView.tsx:492` (end transport assignment)
- **Settings-to-UI disconnect:** `school_settings.currencySymbol`, `currencyCode`, `timezone`, and `date_format` are persisted in Module 11 settings, but `FinanceView.tsx:113` formats amounts without currency symbol, and views across the app call browser `.toLocaleString()` / `.toLocaleDateString()` ignoring configured timezone/date format (`FUNC-10`).

---

## 6. Business-Rule Verification Findings

| Area | Business Rule | Source Status | Defect / Note |
| --- | --- | --- | --- |
| Academic years | Single vs. multiple active years policy | **CONFLICT** | `school_settings.allow_multiple_active_academic_years` contradicts DB index `idx_academic_years_single_active` (`DB-06`). |
| Student lifecycle | Preserve full enrollment history across transitions | Implemented (unverified live) | All 7 actions wired in `Student360View.tsx`; dual text+FK drift risk (`DB-12`). |
| Routine scheduling | Prevent section/teacher/room time overlaps | Implemented (unverified live) | Tested in DB-gated `academics.spec.ts` only; not executed. |
| Transport capacity | Prevent overbooking vehicles across shared routes | **DEFECT** | Only checks single-route count (`DB-04`). |
| Bulk invoicing | Prevent duplicate invoices for same period under concurrency | **RACE RISK** | Unlocked pre-check (`DB-05`). |
| Single invoicing | Enrollment academic year must match invoice academic year | **DEFECT** | Missing `sec.academic_year_id` validation (`DB-08`). |
| Invoice/loan overdue | Automatically transition past-due records to `'overdue'` | **MISSING** | No scheduled job or query transition (`DB-10`). |
| Library fine → Finance | Paid finance invoice marks library fine `'settled'` | **MISSING** | Never synced (`DB-09`). |
| Invoice cancellation | Block cancellation of 100%-waived invoices with `0.00` balance | **DEFECT** | Allowed (`DB-18`). |
| Financial math | Exact decimal arithmetic without float drift | **DEFECT** | Uses JS floating-point arithmetic (`DB-07`). |
| Role-based marks privacy | Unpublished marks hidden from students/parents | **CRITICAL DEFECT** | `/api/exams/marks/sheet` exposes raw unpublished marks (`SEC-02`). |
| Export permissions | Require dataset-specific read permission | **DEFECT** | Only checks `reports.export` (`SEC-03`). |

---

## 7. Nine End-to-End Workflow Assessments (Workflows A–I)

*(All workflows are **code-traced only** — ZERO executed end-to-end against live PostgreSQL or Chromium.)*

| ID | Workflow | Path Traced | Readiness | Key Blockers / Gaps |
| --- | --- | --- | --- | --- |
| **A** | Bootstrap Admin → Login → User Creation → Forced Password Change → RBAC Audit | `AuthView` → `UsersView` → `ChangePasswordModal` → `RolesPermissionsView` → `AuditLogsView` | **PARTIAL / FAIL** | `SEC-06` (API bypass of forced password change), `SEC-08`, `SEC-09`, `SEC-10`, no custom roles (`SEC-21`). |
| **B** | Academic Year → Class/Section → Subject → Staff → Teacher Assignment → Routine Conflict | `AcademicsView` → `StaffView` → `ClassRoutinePanel` | **PARTIAL** | `DB-06` active-year policy conflict, no class/section/subject edit UI (`FUNC-08`), `SEC-16`. |
| **C** | Student Admission → Guardian Link → Photo/Doc Upload → Promote/Transfer/Withdraw/Readmit | `StudentsView` → `Student360View` → `GuardiansDirectoryView` | **PARTIAL / FAIL** | `SEC-01` (parent PII leak), `SEC-05` (doc/roster leak), `SEC-07` (no magic-byte upload check), `DB-12`. |
| **D** | Daily Student Attendance → Save → Lock → Staff Attendance → Summary Report | `AttendanceView` | **PARTIAL / FAIL** | `SEC-04` (unscoped student/parent reads & teacher writes), no unlock/reopen UI, no self-service view, zero E2E workflow tests. |
| **E** | Exam Create → Schedule → Marks Batch → Calculate → Review → Publish → Report Card Print | `ExamsView` | **PARTIAL / FAIL** | `SEC-02` (unpublished marks leak), no edit exam UI, `pageSize=100` staff dropdown (`FUNC-02`), raw `window.print()` (`FUNC-16`), zero workflow tests. |
| **F** | Fee Category → Structure → Bulk Invoice → Partial Payment → Waiver → Reversal → Summary | `FinanceView` | **FAIL** | `DB-02`, `DB-05`, `DB-07`, `DB-08`, `DB-10`, `DB-18`, no single invoice or cancel UI (`FUNC-03`), no `currencySymbol` (`FUNC-10`), zero workflow tests. |
| **G** | Library Config → Book/Copy → Issue → Renew → Return → Fine → Convert to Finance Invoice | `LibraryView` → `FinanceView` | **PARTIAL / FAIL** | `DB-09` (fine never settled), `DB-10`, 7 backend routes with no UI, missing `.catch()`, `pageSize=100` dropdowns (`FUNC-02`), zero workflow tests. |
| **H** | Transport Route/Stop/Vehicle → Assign Student/Staff → Overbooking Guard → End → Maintenance | `TransportView` | **PARTIAL / FAIL** | `DB-04` (shared-vehicle capacity bypass), no edit/archive routes/UI, `pageSize=100` dropdowns, unhandled `.catch()` & no confirm on End (`FUNC-09`, `FUNC-15`). |
| **I** | Announcement Draft → Schedule → Publish → Dispatch → Calendar → Reports Overview & CSV Export | `CommunicationsView` → `ReportsSettingsView` | **FAIL** | `FUNC-01` / `DB-01` (Reports Overview HTTP 500 crash), `DB-13` (external HTTP inside tx), `SEC-03` (export perms), `SEC-11`, zero workflow tests. |

---

## 8. Finance Functional Completeness Assessment

Cross-referencing the **Stage 2 38-item provisional checklist** (`docs/audit/STAGE_2_DATABASE_FINANCE_AUDIT.md`, Section 9):
- **Totals:** `PASS: 7` | `PARTIAL: 11` | `FAIL: 16` | `NOT VERIFIED: 4`

**Primary functional gaps confirmed in `FinanceView.tsx` & `finance.routes.ts`:**
- No UI form for single-student invoicing (`POST /api/finance/invoices`) or invoice cancellation (`POST /api/finance/invoices/:id/cancel`).
- No edit or archive capabilities for fee categories or fee structures.
- No multi-invoice payment allocation or category-wise payment allocation.
- No student credit wallet, overpayment handling, or refund workflow.
- No Cash/Bank/MFS accounts, inter-account transfers, expense vouchers, or reconciliation.
- No maker/checker or dual-approval workflow for waivers/reversals/refunds.
- No batch payment import / dry-run.
- No date-range, category, account, expense, or refund reports; no pagination controls on invoice table.
- Currency display omits `school_settings.currencySymbol` (`FinanceView.tsx:113`).
- `window.print()` (`FinanceView.tsx:636`) prints raw view chrome instead of a dedicated receipt layout with signature blocks.

---

## 9. Automated Test Inventory (All 12 Playwright Spec Files)

| Spec File | Total | Non-DB API Smoke | DB-Gated Workflow (`test.skip`) | Browser UI Test | Execution Status |
| --- | --- | --- | --- | --- | --- |
| `tests/e2e/foundation.spec.ts` | 5 | 4 | 0 | 1 | **4 `PRESENT AND EXECUTED` (PASS)** / **1 `BLOCKED BY ENVIRONMENT` (Chromium missing)** |
| `tests/e2e/admin-rbac.spec.ts` | 4 | 3 | 1 | 0 | 3 `PRESENT AND EXECUTED` (PASS) / 1 `PRESENT BUT NOT EXECUTED` (DB-gated) |
| `tests/e2e/students.spec.ts` | 4 | 3 | 1 | 0 | 3 `PRESENT AND EXECUTED` (PASS) / 1 `PRESENT BUT NOT EXECUTED` (DB-gated) |
| `tests/e2e/staff.spec.ts` | 4 | 3 | 1 | 0 | 3 `PRESENT AND EXECUTED` (PASS) / 1 `PRESENT BUT NOT EXECUTED` (DB-gated) |
| `tests/e2e/academics.spec.ts` | 4 | 3 | 1 | 0 | 3 `PRESENT AND EXECUTED` (PASS) / 1 `PRESENT BUT NOT EXECUTED` (DB-gated) |
| `tests/e2e/attendance.spec.ts` | 3 | 3 | 0 | 0 | 3 `PRESENT AND EXECUTED` (PASS) — **Workflow test `MISSING`** |
| `tests/e2e/exams.spec.ts` | 3 | 3 | 0 | 0 | 3 `PRESENT AND EXECUTED` (PASS) — **Workflow test `MISSING`** |
| `tests/e2e/finance.spec.ts` | 3 | 3 | 0 | 0 | 3 `PRESENT AND EXECUTED` (PASS) — **Workflow test `MISSING`** |
| `tests/e2e/library.spec.ts` | 3 | 3 | 0 | 0 | 3 `PRESENT AND EXECUTED` (PASS) — **Workflow test `MISSING`** |
| `tests/e2e/transport.spec.ts` | 3 | 3 | 0 | 0 | 3 `PRESENT AND EXECUTED` (PASS) — **Workflow test `MISSING`** |
| `tests/e2e/communications.spec.ts` | 3 | 3 | 0 | 0 | 3 `PRESENT AND EXECUTED` (PASS) — **Workflow test `MISSING`** |
| `tests/e2e/reports-settings.spec.ts` | 3 | 3 | 0 | 0 | 3 `PRESENT AND EXECUTED` (PASS) — **Workflow test `MISSING`** |
| **TOTAL** | **42** | **37** | **4** | **1** | **37 Executed (PASS) · 4 Not Executed · 1 Blocked** |

**Test hygiene note:** The 4 DB-gated workflow tests (`admin-rbac`, `students`, `staff`, `academics`) create persistent synthetic rows with timestamp suffixes (`runId = Date.now().toString(36)`) but perform **no cleanup/teardown**, causing cumulative database pollution on repeated runs.

---

## 10. Missing Test Coverage

| Category | Missing Tests (`MISSING`) |
| --- | --- |
| Unit / Integration tests | No Vitest/Jest/unit test suite exists anywhere in the repository (`0` unit tests for pricing, float math, Zod schemas, RBAC helpers, or repositories). |
| Module 5–11 workflow E2E | **Zero** authenticated workflow tests for Attendance, Exams, Finance, Library, Transport, Communications, and Reports/Settings. |
| Security & IDOR E2E | **Zero** multi-role authorization tests (`parent`, `student`, `teacher`, `accountant`, `librarian`) checking `403` isolation and `SEC-01`–`SEC-05` (`SEC-22`). |
| Concurrency & Race tests | **Zero** parallel request tests for bulk invoicing (`DB-05`), receipt sequencing, payment overpayment races, or shared-vehicle capacity (`DB-04`). |
| Browser UI interaction tests | **Zero** verified browser tests covering form validation, modals, pagination, file uploads, CSV download, or print views. |
| Cleanup / isolation | No test database reset or `afterEach`/`afterAll` teardown fixtures in existing Playwright specs. |

---

## 11. Playwright Browser Availability & Execution Results

1. **Targeted Chromium check (actually executed):**
   - Command: `npx playwright test tests/e2e/foundation.spec.ts --reporter=list`
   - Result: **4 API tests PASSED** (`liveness`, `readiness 503`, `JSON 404`, `CSRF 403`). **1 browser test FAILED** (`frontend shell renders and reports auth/database state without mock bypass`):
     ```
     browserType.launch: Executable doesn't exist at
     /ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell
     ```
   - Root cause: `@playwright/test@1.66.1` expects Chromium revision `1260`; the container cache from Stage 1 contains revision `1247`.
   - Repository artifact `test-results/` was removed immediately after inspection.

2. **Full non-DB API smoke suite (actually executed):**
   - Command: `npx playwright test --grep-invert '\bauthenticated\b|frontend shell' --output=/tmp/pw-stage4 --reporter=line`
   - Result: **37 passed (2.3s)** across all 12 spec files.
   - What these 37 tests actually verify: `/health/live` `200`, `/health/ready` `503` (honest PG status), unknown `/api/*` JSON `404`, CSRF rejection (`403`) on unauthenticated mutations missing `Origin`/`X-Requested-With`, and `401` on unauthenticated reads/writes.
   - What they do **NOT** verify: Any authenticated flow, any database query, any business rule, or any rendered React UI component.

---

## 12. UI/UX & Accessibility Findings

- **Accessibility strengths:** Strong baseline ARIA usage in core admin/student modals (`role="dialog"`, `aria-modal="true"`, `role="alert"`, `aria-label` on icon buttons, `aria-hidden="true"` on decorative Lucide icons, `:focus-visible` outline ring in `src/index.css:20-23`).
- **Navigation (`FUNC-11`):** `AppShell.tsx:114` uses `useState<NavKey>('overview')` with no URL router — refreshing resets users to Overview, URLs cannot be shared/bookmarked, and browser Back/Forward buttons leave the app.
- **Localization, Currency & Timezone (`FUNC-10`):** `ReportsSettingsView.tsx` defaults to `USD` / `$`; `FinanceView.tsx:113` formats numbers without reading `currencySymbol` from `school_settings`; timestamps across views call raw `.toLocaleString()` / `.toLocaleDateString()` ignoring `school_settings.timezone` and `date_format`.
- **Bengali Unicode & Typography (`FUNC-17`):** `index.html:2` hardcodes `<html lang="en">` and loads only `Plus Jakarta Sans` + `JetBrains Mono` (`index.html:19`); no Bengali script fallback font (e.g., `Noto Sans Bengali`) is loaded, so Bengali names/addresses rely on OS fallback fonts.
- **Pagination gaps (`FUNC-12`):** Students, Staff, Guardians, Users, and Audit Logs paginate cleanly (`pageSize` 20–25). Finance, Library, Transport, and Communications views have **no pagination controls**.
- **Dropdown scalability (`FUNC-02`):** Library (`308,315`), Transport (`165,172`), and Exams (`403`) load pickers with hardcoded `pageSize=100`, cutting off students/staff beyond record 100.
- **Confirmation dialogs (`FUNC-15`):** Destructive/irreversible actions like Transport `End` assignment (`TransportView.tsx:492`) and Library reservation `Cancel` (`LibraryView.tsx:863`) execute on single click with no confirmation modal.
- **Print layouts (`FUNC-16`):** No `@media print` stylesheet exists in `src/index.css`; `window.print()` in Finance, Exams, and Reports prints full navigation chrome.
- **HTML metadata (`FUNC-18`):** `index.html:6,11` still uses placeholder title `"school-management-system"`.

---

## 13. Critical & High-Risk Functional Defects

| ID | Severity | File & Line | Summary & Remediation |
| --- | --- | --- | --- |
| `FUNC-01` | **CRITICAL** | `server/routes/reports.routes.ts:62`, `src/components/reports/ReportsSettingsView.tsx:136` | Default Reports & Settings landing tab queries nonexistent `academic_years.is_current` (`DB-01`), crashing with HTTP 500 on live PostgreSQL. **Fix:** Replace `is_current` with `status = 'active'` (and handle multiple active years per policy). |
| `FUNC-02` | **HIGH** | `LibraryView.tsx:308,315`, `TransportView.tsx:165,172`, `ExamsView.tsx:403` | Hardcoded `pageSize=100` pickers hide students/staff beyond 100 records from loans, transport assignments, and exam invigilator selection. **Fix:** Replace static dropdowns with server-side searchable async pickers. |
| `FUNC-03` | **HIGH** | `FinanceView.tsx`, `finance.routes.ts`, Stage 2 §9 | Missing single-invoice UI, invoice cancel UI, category/structure edit/archive, multi-invoice/category allocation, wallets, accounts, expenses, refunds, and maker/checker approvals. **Fix:** Complete required Phase 7 UI/backend scope before production. |
| `FUNC-04` | **HIGH** | `tests/e2e/{attendance,exams,finance,library,transport,communications,reports-settings}.spec.ts` | Zero authenticated workflow tests exist for Modules 5–11, and zero unit/integration tests exist in the repo. **Fix:** Add isolated DB-backed workflow + multi-role tests for every module. |
| `FUNC-05` | **HIGH** | Stage 3 `SEC-01`–`SEC-05` | Unscoped student/guardian PII, unpublished exam marks, attendance sheets, section rosters, and cross-module CSV exports break functional role separation. **Fix:** Remediate Stage 3 authorization/scoping defects. |
| `FUNC-06` | **HIGH** | `AttendanceView.tsx`, `LibraryView.tsx`, `TransportView.tsx` | Missing scoped self-service views for `student`/`parent` (attendance, timetable, library loans/fines, transport route) force reliance on overly broad staff endpoints. **Fix:** Add dedicated ownership-scoped `/my-*` endpoints and views. |
| `FUNC-07` | **HIGH** | `005_academic_structure.sql`, `012_reports_settings.sql`, `003_students.sql` | `allow_multiple_active_academic_years` conflicts with unique DB index (`DB-06`); dual text + nullable FK columns on `student_enrollments` risk drift (`DB-12`). **Fix:** Reconcile policy with schema constraints and enforce canonical FK linkage. |

---

## 14. Medium- & Low-Risk Functional Defects

| ID | Severity | File & Line | Summary & Remediation |
| --- | --- | --- | --- |
| `FUNC-08` | **MEDIUM** | See Section 5 table (14 routes) | 14 non-health backend endpoints (academics edit, exam edit, finance single invoice/cancel, library authors/publishers/languages/bulk/detail/archive/adjust) lack any frontend UI; Roles cannot be created/deleted; Transport has no edit/archive. |
| `FUNC-09` | **MEDIUM** | `LibraryView.tsx:863,1005,1024`, `TransportView.tsx:492` | Missing `.catch()` handlers on mutating `apiRequest()` calls swallow errors as unhandled promise rejections with zero UI feedback. |
| `FUNC-10` | **MEDIUM** | `FinanceView.tsx:113`, `ReportsSettingsView.tsx:116-117` | Currency symbol (`USD`/`$` default), timezone, and `date_format` settings are ignored by UI formatting helpers. |
| `FUNC-11` | **MEDIUM** | `src/components/AppShell.tsx:114` | State-only `activeNav` navigation lacks URL routing, deep-linking, bookmarking, and refresh retention. |
| `FUNC-12` | **MEDIUM** | `FinanceView.tsx`, `LibraryView.tsx`, `TransportView.tsx`, `CommunicationsView.tsx` | Missing pagination controls on primary list tables (unlike Students, Staff, Guardians, Users, Audit Logs). |
| `FUNC-13` | **MEDIUM** | `financeRepository.ts`, `libraryRepository.ts` (`DB-09`, `DB-10`) | Library fines never transition to `'settled'` after linked invoice payment; neither invoices nor loans automatically transition to `'overdue'`. |
| `FUNC-14` | **MEDIUM** | `package.json`, `tests/e2e/*.spec.ts` | Playwright Chromium mismatch (`1260` required vs `1247` cached) blocks browser tests; 4 DB-gated specs leave synthetic rows with no teardown. |
| `FUNC-15` | **LOW** | `TransportView.tsx:492`, `LibraryView.tsx:863` | Missing confirmation dialogs before destructive actions (end transport assignment, cancel reservation). |
| `FUNC-16` | **LOW** | `src/index.css`, `FinanceView.tsx:636`, `ExamsView.tsx:1901`, `ReportsSettingsView.tsx:269` | Missing `@media print` CSS and dedicated printable receipt/report-card layouts. |
| `FUNC-17` | **LOW** | `index.html:2,19`, `src/index.css:4` | Hardcoded `lang="en"` and no Bengali Unicode webfont (`Noto Sans Bengali`) for bilingual names/content. |
| `FUNC-18` | **LOW** | `index.html:6,11`, `ReportsSettingsView.tsx:452` | Placeholder HTML title/OG title `"school-management-system"`; CSV exports lack date-range filter controls. |

**Stage 4 Functional Finding Totals (18 new findings):** `CRITICAL: 1` | `HIGH: 6` | `MEDIUM: 7` | `LOW: 4`

---

## 15. Runtime Verification Requirements

Before functional readiness can be re-evaluated in a staging environment:
1. Provision a PostgreSQL instance, apply migrations `001`–`012`, seed a test school with multiple roles (`admin`, `principal`, `accountant`, `librarian`, `teacher`, `staff`, `student`, `parent`), and verify `/api/health/ready` returns `200`.
2. Align Playwright's Chromium binary revision (`1260`) or `@playwright/test` version so browser shell and UI interaction tests can launch.
3. Execute all 4 existing DB-gated specs (`admin-rbac`, `students`, `staff`, `academics`) plus newly written workflow specs for Modules 5–11 and multi-role IDOR tests (`SEC-22`).
4. Run concurrency tests against bulk invoicing (`DB-05`), payment overpayment/receipt sequencing, and shared-vehicle transport capacity (`DB-04`).
5. Verify Reports Overview (`DB-01`/`FUNC-01`) after fixing `is_current` and verify Finance workflows against updated decimal math (`DB-07`) and ledger triggers (`DB-02`).

---

## 16. Master Specification Availability Limitation

A recursive search for Markdown specifications across the repository found only `README.md` and the Stage 1–3 audit reports. The original master specification remains **`NOT FOUND IN PROJECT`**. Compliance assessments for Stages 2, 3, and 4 are therefore grounded in the actual codebase, SQL migrations, and the prompt's audit checklists rather than an original master specification document.

---

## 17. Overall Stage 4 Result

**Result: `FAIL` — NOT FUNCTIONALLY READY FOR PRODUCTION**

While the application compiles cleanly as an honest, mock-free full-stack foundation with strong baseline ARIA attributes and **37/37 passing unauthenticated/CSRF API smoke tests**, it cannot pass functional readiness due to:
1. A runtime-breaking SQL defect in the default Reports & Settings summary tab (`FUNC-01` / `DB-01`).
2. Major Finance functional gaps (Stage 2 matrix: 16 `FAIL`, 11 `PARTIAL`, 4 `NOT VERIFIED`) and missing Finance UI controls (`FUNC-03`).
3. Cross-module authorization/privacy defects (`SEC-01`–`SEC-05` / `FUNC-05`) and missing self-service role views (`FUNC-06`).
4. Scalability/UX defects (`pageSize=100` pickers, 14 unexposed backend routes, silent `.catch()` failures, unpaginated tables, state-only nav, decoupled currency/date/timezone formatting).
5. Zero verified database-backed or Chromium-rendered workflows, zero workflow tests for Modules 5–11, and blocked Playwright Chromium launch.

*(Audit halted cleanly after Stage 4 as requested. Stage 5 has NOT been started.)*
