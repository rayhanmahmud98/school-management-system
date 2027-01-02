# SCHOOL MONITOR — Stage 7 Part 4A: Live Dashboard Implementation Report

**Date:** 2027-01-01  
**Status:** IMPLEMENTED & UNIT/BUILD VERIFIED (**LIVE POSTGRESQL & AUTHENTICATED BROWSER TESTING NOT VERIFIED**)  
**Database State in AI Studio:** PostgreSQL **UNAVAILABLE** (`DATABASE_URL` / `PG*` unset; `/api/health/ready` returns `503`)  
**Migrations Modified:** None (`001`–`020` untouched; no migrations executed)  
**Legacy Cutover Execution Flag:** Untouched (not enabled)

---

## 1. Files Created & Modified

| File | Action | Purpose |
|------|--------|---------|
| `shared/schemas/dashboard.ts` | Created | Shared DTO interfaces for `DashboardResponse`, role-scoped sections, separated finance basis summaries, teacher/student/parent slices, upcoming events, recent activities, and notifications payload. |
| `server/services/dashboardService.ts` | Created | Role-scoped PostgreSQL aggregation service with pure `resolveDashboardAccess()`, timezone sanitization (default `Asia/Dhaka`), currency fallback (default `BDT` / `৳`), exact attendance rate helpers matching `attendanceRepository.ts`, strict `legacy_unposted` vs `gl_posted` separation, audience-scoped announcements/calendar events, `audit.read`-gated audit log activity, and published-only exam results for students/parents. |
| `server/routes/reports.routes.ts` | Modified | Added `GET /api/reports/dashboard` under `reportsRouter.use(requireAuth)` while preserving existing `GET /api/reports/overview` (`requirePermission('reports.read')`) unchanged. |
| `src/components/dashboardHelpers.ts` | Created | Pure frontend helpers for `BigInt` minor-unit money formatting (`BDT` default), `Asia/Dhaka` date/time formatting, bar width math, role subtitles, activity/event/attendance labels, error sanitization, and permission-checked notification navigation targets. |
| `src/components/OverviewView.tsx` | Replaced | Replaced static `FOUNDATION_ITEMS` checklist with the live, responsive, role-scoped dashboard wired to `GET /api/reports/dashboard` and existing notifications endpoints (`GET /api/communications/notifications`, `POST .../read`, `POST .../read-all`). |
| `src/components/AppShell.tsx` | Modified | Passed permission-checked `onNavigate` callback to `<OverviewView />` so cards, activities, and notifications only navigate to modules present in the user's authorized navigation list. |
| `tests/unit/stage7Part4aDashboard.test.ts` | Created | 12 focused unit and contract tests covering API integration, formatting, attendance math, finance separation, role isolation, RBAC/audit restrictions, activities, notifications, loading skeleton, empty states, errors, retry/refresh, and untouched migrations. |

---

## 2. Features Implemented

- **KPI Cards (Role-Scoped):** Dynamically constructed from server-returned authorized sections (active/total/newly admitted 30d/withdrawn students, active/teacher/non-teaching staff, today's student attendance %, pending finance approvals, today's separated legacy vs GL collections, teacher assigned sections/upcoming exams, linked children, own 30d staff attendance, unread notifications).
- **Attendance Visualization:** Pure CSS horizontal stacked bars (no external chart library added) for today's student attendance (`present`, `late`, `excused`, `absent`, rate %) and today's staff attendance (`present`, `late`, `half_day`, `on_leave`, `absent`, rate %). Rate formulas match `server/repositories/attendanceRepository.ts`.
- **Student Distribution:** Pure CSS horizontal bar chart with an accessible `By class` / `By section` toggle showing active enrolled students (and section capacities in section view).
- **Financial Overview (Strict Basis Separation):** Displays **Legacy operational records (`Source: legacy_unposted`)** and **Posted general ledger records (`Source: gl_posted`)** side-by-side without ever combining them, covering total invoiced, total collected, outstanding receivables, today's collections, non-cancelled invoice count, and pending finance approval requests.
- **Academic Overview:** Current active academic year, active class/section counts, upcoming examinations, and recent examination activity.
- **Recent Activities Timeline:** Real backend records (admissions, fee payments with accounting basis label, attendance submissions/locks, published exams, audience-scoped announcements, and `audit.read`-gated audit events) sorted chronologically and bounded with `LIMIT`.
- **Upcoming Events:** Active `academic_calendar_events` filtered by end timestamp and audience scope (`all_school`, `staff_only`, `teachers_only`, `students_parents`, `class_section`).
- **Notifications Integration (Reused Existing System):** Integrates `GET /api/communications/notifications`, `POST /api/communications/notifications/:id/read`, and `POST /api/communications/notifications/read-all` with unread count badge, timestamps in school timezone (`Asia/Dhaka` default), read/unread indicator, mark-read/mark-all-read actions, and permission-checked module links.
- **Resilience & UX States:** Accessible `aria-busy` loading skeleton, independent error isolation for notifications (`Promise.allSettled`), explicit error banner with `Retry`, header `Refresh` control, and honest empty states for every panel.

---

## 3. APIs Used & Added

| Method | Endpoint | Auth / Guard | Status |
|--------|----------|--------------|--------|
| `GET` | `/api/reports/dashboard` | `requireAuth` + server-side `resolveDashboardAccess` | **Added** (inherits `reportsRouter.use(requireAuth)`) |
| `GET` | `/api/reports/overview` | `requireAuth` + `requirePermission('reports.read')` | Preserved unchanged for `ReportsSettingsView.tsx` |
| `GET` | `/api/communications/notifications` | `requireAuth` (scoped to `req.auth.user.id`) | Reused |
| `POST` | `/api/communications/notifications/:id/read` | `requireAuth` (scoped to `req.auth.user.id`) | Reused |
| `POST` | `/api/communications/notifications/read-all` | `requireAuth` (scoped to `req.auth.user.id`) | Reused |

---

## 4. Role-Specific Behavior & Permission Enforcement

All scoping and gating are enforced server-side in `server/services/dashboardService.ts` (never frontend-only):

- **`admin` / `principal` (`executive`):** Institution-wide student stats & distribution, staff stats, student & staff attendance today, academic overview, finance overview (`legacy_unposted` vs `gl_posted` + pending approvals), upcoming events, authorized recent activities. `audit_logs` activity strictly requires `audit.read` (granted to `admin` automatically; withheld from `principal` unless explicitly granted).
- **`accountant` (`accountant`):** School finance overview (`legacy_unposted` vs `gl_posted`, today's collections, pending approvals), recent payments activity, own staff attendance summary, announcements, upcoming events. Does **not** receive student demographics or audit logs unless explicitly permitted.
- **`teacher` (`teacher`):** Strictly assigned class sections (class teacher or active `teacher_assignments`), today's student roll call for those sections, assigned subjects, upcoming exams, own staff attendance summary, audience-scoped announcements & calendar events. Withholds school-wide finance, school-wide student demographics, and audit logs.
- **`student` (`student`):** Strictly own student record (`students.user_id = $1`), today & 30d attendance, **published examinations only** (`ex.status = 'published'`), personal invoices split between `legacy_unposted` and `gl_posted`, targeted announcements, and student-visible calendar events.
- **`parent` (`parent`):** Strictly linked children (`guardians.user_id = $1` via `student_guardians`), per-child attendance, **published examinations only**, per-child separated fee summaries, targeted announcements, and student/parent calendar events.
- **`staff` (`staff`):** Own staff attendance summary (if linked in `staff_members`), staff-visible announcements & calendar events, plus any explicitly permitted modules (bare `finance.read` does **not** grant school-wide finance totals).

Note on defaults: `migration 012_reports_settings.sql` remains unmodified (its column defaults are `UTC`/`USD` if a row was seeded without updating Settings). When `school_settings` fields are unset/empty or invalid, `dashboardService.ts` and `dashboardHelpers.ts` default to **`Asia/Dhaka`** and **`BDT` (`৳`)**.

---

## 5. Verification Results

### Verified in This Environment (PASS)
- **Unit & Contract Tests:** `npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts` → **`270/270` passed** (`38` suites, `0` failed, `0` skipped), including all 12 new scenarios in `tests/unit/stage7Part4aDashboard.test.ts`.
- **Type Check / Lint:** `lint_applet` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) → **PASS**.
- **Production Build:** `compile_applet` (Vite build) → **PASS**.
- **Live HTTP Endpoint Smoke Check (after dev server restart):**
  - `GET /api/health/live` → `200`
  - `GET /api/health/ready` → `503` (expected: PostgreSQL unavailable)
  - `GET /api/reports/dashboard` (unauthenticated) → `401`
  - `GET /api/reports/overview` (unauthenticated) → `401`
  - `GET /api/communications/notifications` (unauthenticated) → `401`

### NOT Verified (Blocked by Missing Local PostgreSQL)
- Live SQL execution of all queries in `server/services/dashboardService.ts` against PostgreSQL migrations `001`–`020`.
- Authenticated end-to-end rendering and interactive testing across all 6 roles (`admin`, `principal`, `accountant`, `teacher`, `student`, `parent`, `staff`) in a browser.
- Real notification mark-read / mark-all-read persistence and real student/parent ownership isolation against populated database rows.
- Timezone day-boundary behavior with live `school_settings` rows and `Asia/Dhaka` dates.

---

## 6. Remaining Gaps & Recommended Next Verification

1. **Local PostgreSQL verification required:** Once migrations `001`–`020` are executed locally (Stage 7 Part 3), run authenticated smoke tests of `GET /api/reports/dashboard` across every role to confirm SQL execution, query latency, `EXPLAIN` plans if needed, and ownership isolation.
2. **Settings default alignment (optional follow-up):** If new deployments should start with `BDT`/`Asia/Dhaka` directly in `school_settings`, update the institutional Settings page after initial DB setup rather than modifying migration `012`.
3. **Notification pagination / real-time push:** Dashboard displays the latest 8 of the existing API's 50-item inbox limit; full inbox management remains inside Communications.
4. **Module-level dashboards beyond Part 4A:** Library/Transport summary widgets and historical trend charts (multi-day/monthly attendance & collection series) can be considered in a later stage if requested.
