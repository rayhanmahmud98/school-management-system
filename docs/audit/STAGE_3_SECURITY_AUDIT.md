# School Monitor — Module 12 / Stage 3: Authentication, Authorization, RBAC & Application Security Audit

- **Date:** 2026-12-27
- **Mode:** Strictly read-only static source & SQL security analysis
- **Source Code / Migrations / Config Modified:** No
- **Live PostgreSQL Available:** No (`UNAVAILABLE` — no `.env`, `DATABASE_URL`, or `PG*` env vars set)
- **Security Tests Executed:** None (`NOT EXECUTED` — live PostgreSQL and seeded multi-role accounts unavailable)
- **Routes Inspected:** **196** route handlers across **17** backend router files (plus `server/routes/index.ts` aggregator)

**MASTER SPECIFICATION: NOT FOUND IN PROJECT**

Stage 1 (`docs/audit/STAGE_1_PROJECT_INVENTORY.md`) confirmed only `README.md` (`# school-management-system`) exists as project documentation prior to `docs/audit/`. Authorization and role expectations are evaluated against the actual code, SQL migrations `001`–`012`, and the Stage 3 security checklist.

---

## 1. Audit Scope & Limitations

- Inspected core server infrastructure: `server/app.ts`, `server/index.ts`, `server/config/env.ts`, `server/db/pool.ts`, `server/lib/*` (`errors.ts`, `logger.ts`, `password.ts`, `session.ts`), `server/middleware/*` (`auth.ts`, `csrf.ts`, `errorHandler.ts`, `validate.ts`), `server/services/messagingProvider.ts`, `src/lib/api.ts`, and `.env.example`.
- Inspected all **17** backend router files (`196` HTTP routes total) and core auth/RBAC/ownership repositories (`sessionRepository.ts`, `userRepository.ts`, `adminUserRepository.ts`, `rbacRepository.ts`, `auditRepository.ts`, `attendanceRepository.ts`, `communicationsRepository.ts`, `examsRepository.ts`, `financeRepository.ts`, `libraryRepository.ts`, `studentRepository.ts` entry points).
- Inspected shared Zod schemas (`auth.ts`, `admin.ts`, `students.ts`, `staff.ts`, `library.ts`, `settings.ts`) and RBAC SQL seeds across migrations `001`–`012`.
- Inspected test coverage across all **12** `tests/e2e/*.spec.ts` files (read-only; **NOT EXECUTED**).
- **Hard limitation:** Every control is **VERIFIED FROM SOURCE** or **NOT VERIFIED** — live PostgreSQL session enforcement, cookie transmission over HTTPS/proxies, multi-role IDOR behavior, and rate limiting under load were **not** runtime-tested.

---

## 2. Previous Audit Report References

- **Stage 1 Inventory:** `docs/audit/STAGE_1_PROJECT_INVENTORY.md`
- **Stage 2 Database & Finance Audit:** `docs/audit/STAGE_2_DATABASE_FINANCE_AUDIT.md` (status: `FAIL` — 2 CRITICAL, 5 HIGH, 6 MEDIUM, 5 LOW, 3 INFORMATIONAL; 16 provisional Finance checklist failures)
- **Open Stage 2 Defects Preserved Unchanged:** `DB-01`, `DB-02`, `DB-03`, `DB-04`, `DB-05`, `DB-06`, `DB-07`, `DB-13`, `DB-15`, `DB-16` (see Section 16 cross-check).

---

## 3. Authentication Assessment

| Control | Implementation Evidence | Static Status |
| --- | --- | --- |
| Login (`POST /api/auth/login`) | `auth.routes.ts:195-255` — Zod validates email/password, checks `user.isActive`, creates opaque DB session + audit log. | PARTIAL (`SEC-08`) |
| Logout (`POST /api/auth/logout`) | `auth.routes.ts:257-277` — Deletes session by token hash, audits `logout`, clears cookie even if DB delete fails. | PASS (from source) |
| Logout All (`POST /api/auth/logout-all`) | `auth.routes.ts:279-291` — Deletes all user sessions, audits `logout_all`, clears cookie. | PASS (from source) |
| Account Enumeration Mitigation | `auth.routes.ts:201-215` — Runs `verifyPassword(password, DUMMY_PASSWORD_HASH)` on unknown/inactive accounts; returns uniform `401 INVALID_CREDENTIALS`. | PASS (from source) |
| First-Run Admin Bootstrap (`POST /api/auth/bootstrap-admin`) | `auth.routes.ts:139-193`, `userRepository.ts:74-105` — Uses `pg_advisory_xact_lock(724910384)`, returns `409 BOOTSTRAP_ALREADY_COMPLETED` once any non-deleted user exists. | PASS (from source) |
| Password Reset (Self-Service) | Not implemented (no email token reset workflow; admin-mediated resets only). | INFORMATIONAL |
| Admin Password Reset (`POST /api/admin/users/:id/reset-password`) | `admin/users.routes.ts:268-326` — Protects `admin` accounts from non-admins, hashes password, defaults `mustChangePassword=true` and `revokeSessions=true`, audits `user_password_reset`. | PASS (from source) |
| Forced Password Change (`mustChangePassword`) | `src/components/AppShell.tsx:353` only — **no backend middleware enforces it** (`SEC-06`). | FAIL |
| Self-Service Password Change (`POST /api/auth/change-password`) | `auth.routes.ts:327-375` — Verifies current password, clears `must_change_password`, revokes **other** sessions, keeps current session token unrotated (`SEC-10`), and has **no rate limit** (`SEC-08`). | PARTIAL |
| Account Deactivation | `admin/users.routes.ts:242-244` deletes all sessions on deactivation; `sessionRepository.ts:81-82` enforces `u.is_active = TRUE AND u.deleted_at IS NULL` on every request. | PASS (from source) |
| Authentication Middleware (`requireAuth`) | `server/middleware/auth.ts:16-43` — Fails closed (`401`) if cookie missing/invalid/expired/inactive. | PASS (from source) |
| Brute-Force / Rate Limiting | `auth.routes.ts:42-70,198` — Per-process `Map`, key `login:${ip}:${email}` allows IP password spraying across accounts; no limit on `/change-password` (`SEC-08`). | FAIL |

---

## 4. Password Security Assessment

- **Hashing Algorithm (`server/lib/password.ts:1-30`):** Uses Node's `crypto.scrypt` with 16-byte random salt (`crypto.randomBytes(16)`), 64-byte derived key, and `crypto.timingSafeEqual` for verification. **PASS (from source)**.
- **Cost Parameters:** Uses Node default `scrypt` parameters (`N=16384, r=8, p=1`); cost parameters are not encoded in the stored string (`scrypt$<salt>$<hex>`), which makes future cost upgrades harder without a versioned format. **INFORMATIONAL**.
- **Password Policy (`shared/schemas/auth.ts:22-25`):** Minimum 10 characters, maximum 128 characters. No breached-password blocklist or complexity rule. **LOW/INFO**.
- **Exposure Check:** `password_hash` is only selected in `findUserByEmail` (for login comparison, stripped before response in `auth.routes.ts:242-252`) and `findUserPasswordHashById` (never returned). **PASS (from source)**.
- **Logging Check:** No password values are passed to `logger.*` or `writeAuditLog`. **PASS (from source)**.

---

## 5. Session Security Assessment

| Property | Implementation Evidence | Static Status |
| --- | --- | --- |
| Token Entropy & Storage | `server/lib/session.ts:5-11` — 32 random bytes (`base64url`), only SHA-256 hash stored in PostgreSQL `sessions.token_hash`. | PASS (from source) |
| Cookie Flags | `server/lib/session.ts:17-25` — `httpOnly: true`, `secure: true`, `sameSite: 'none'`, `partitioned: true`, `path: '/'` (iframe-compatible). | PASS (from source; HTTPS required in runtime) |
| Cookie Domain | Unset (host-only cookie). | PASS (from source) |
| Expiration / Absolute Lifetime | `env.SESSION_TTL_HOURS` (default `24`, validated `1..720` in `env.ts:24`). Enforced in SQL (`s.expires_at > NOW()`). | PASS (from source) |
| Idle Timeout | Not implemented (`last_seen_at` updated in `touchSession`, never checked against an idle limit; `SEC-20`). | PARTIAL |
| Session Cleanup | No scheduled/opportunistic `DELETE FROM sessions WHERE expires_at <= NOW()` anywhere in `server/` (`SEC-20`). | LOW |
| Session Fixation / Rotation | New random token generated on login (`auth.routes.ts:217`) and bootstrap (`auth.routes.ts:152`); **not rotated** on `POST /api/auth/change-password` (`SEC-10`). | PARTIAL |
| Live Role/Permission Sync | `sessionRepository.ts:91` queries `getPermissionsForRole(row.role)` live on each request, so demotions and permission removals apply immediately. | PASS (from source) |
| Admin Inspection of Admin Sessions | `admin/users.routes.ts:328-340` (`GET /:id/sessions`) lacks `existing.role === 'admin' && req.auth!.role !== 'admin'` check (`SEC-09`). | MEDIUM |
| Session Secret Dependency | Opaque DB-backed tokens; no JWT/cookie-signing secret needed. | PASS |
| Proxy / HTTPS Configuration | `server/app.ts:12` sets `app.set('trust proxy', 1)`. Production TLS termination and HSTS depend on upstream proxy (`SEC-12`). | PARTIAL |

---

## 6. RBAC Architecture Assessment

- **Role Model (`002_users_rbac_audit.sql:39-47`, `shared/schemas/auth.ts:3-11`):** Hardcoded 7 system roles (`admin`, `principal`, `teacher`, `accountant`, `staff`, `student`, `parent`) enforced by SQL `CHECK`. **No separate `super_admin` role** and **no configurable custom role creation/deletion** (`SEC-21`).
- **Admin Bypass (`server/middleware/auth.ts:60,72`):** `role === 'admin'` bypasses all `requirePermission` checks directly.
- **Admin Account Protection (`admin/users.routes.ts`):**
  - Creating/modifying/deactivating/resetting/revoking sessions of an `admin` account or assigning `admin` role requires `req.auth!.role === 'admin'` (lines `77,135,211,285,351,385`).
  - Last active admin cannot be demoted or deactivated (`countActiveAdmins` uses `pg_advisory_xact_lock(724910385)` in `adminUserRepository.ts:145-154`).
  - Self-deactivation blocked (`admin/users.routes.ts:198`).
  - **Gap (`SEC-09`):** `GET /api/admin/users/:id/sessions` (`line 328`) omits the `admin` role protection check present on the sibling `DELETE` routes.
- **Role Permission Management (`admin/roles.routes.ts:51-116`):** Only `admin` may update role permissions; core `LOCKED_ADMIN_PERMISSIONS` cannot be removed from `admin`; unknown permission codes rejected inside `replaceRolePermissions`.
- **Excessive Seeded Grants (Root Cause of Several IDORs):**
  - `parent` receives `students.read` (`002:186`), `attendance.read` (`002:187`), `exams.read` (`007:41`), `finance.read` (`008:30`), `transport.read` (`010:24`).
  - `student` receives `academics.read` (`002:176`), `attendance.read` (`002:177`), `exams.read` (`007:39`), `library.read` (`009:34`), `transport.read` (`010:23`).
  - `accountant` receives `reports.export` (`012:11`), `students.read` (`002:158`), `staff.read` (`004:35`), without `attendance.read`/`attendance.reports.read`/`library.read`.
  - `teacher` receives `students.read` (`002:146`), `students.documents.read` (`003:38`), `attendance.students.manage` (`006:27`), `exams.marks.enter` (`007:37`), `communications.announcements.create` (`011:35`).
  - `staff` receives `students.read` (`002:167`), `students.create`/`update`/`manage_guardians`/`documents.read` (`003:39-42`), `staff.read` (`004:36`).
- **Frontend Navigation:** `src/components/AppShell.tsx` gates navigation tabs by permission, which is UX only and does not protect backend routes.

---

## 7. Backend Authorization Assessment (Router Summary — 196 Routes)

All 16 non-health routers apply `router.use(requireAuth)` at the top level (fail-closed against unauthenticated access). Only `/api/health/live`, `/api/health/ready`, `/api/auth/session`, `/api/auth/bootstrap-admin`, `/api/auth/login`, and `/api/auth/logout` are intentionally reachable without a session.

| Router | Mount | Routes | Auth Gate | Permission Gate | Object / Scope Check | Static Status |
| --- | --- | ---: | --- | --- | --- | --- |
| `health.routes.ts` | `/api/health` | 2 | Public | None | N/A | PARTIAL (`SEC-17`) |
| `auth.routes.ts` | `/api/auth` | 8 | Mixed | Self-only | `user_id = req.auth.user.id` on sessions | PARTIAL (`SEC-06`, `SEC-08`, `SEC-10`, `SEC-20`) |
| `admin/users.routes.ts` | `/api/admin/users` | 9 | `requireAuth` | `users.*` / `sessions.revoke_any` | Admin-protection check missing on `GET /:id/sessions` | PARTIAL (`SEC-09`) |
| `admin/roles.routes.ts` | `/api/admin` | 3 | `requireAuth` | `roles.read`/`manage` | `role === 'admin'` on PUT | PASS (from source) |
| `admin/audit.routes.ts` | `/api/admin/audit-logs` | 2 | `requireAuth` | `audit.read` | Global admin/principal log | PASS (from source) |
| `students.routes.ts` | `/api/students` | 22 | `requireAuth` | `students.*` | **MISSING** on reads, photo, documents | FAIL (`SEC-01`, `SEC-05`, `SEC-07`, `SEC-18`) |
| `guardians.routes.ts` | `/api/guardians` | 4 | `requireAuth` | `students.read` / `manage_guardians` | **MISSING** on `GET /` & `GET /:id` | FAIL (`SEC-01`) |
| `staff.routes.ts` | `/api/staff` | 15 | `requireAuth` | `staff.*` | School-wide (no self-only scope) | PARTIAL (`SEC-07`, `SEC-16`, `SEC-18`) |
| `academics.routes.ts` | `/api/academics` | 28 | `requireAuth` | `academics.*` | **MISSING** on `GET /sections/:id/students` | FAIL (`SEC-05`, `SEC-16`) |
| `attendance.routes.ts` | `/api/attendance` | 7 | `requireAuth` | `attendance.*` | **MISSING** student/parent & teacher scope | FAIL (`SEC-04`) |
| `exams.routes.ts` | `/api/exams` | 23 | `requireAuth` | `exams.*` | Present on `/my-results`, `/:id/results`, `/:id/report-cards`; **MISSING** on `/marks/sheet`, `/marks/batch`, `/:id/history` | FAIL (`SEC-02`, `SEC-04`, `SEC-16`) |
| `finance.routes.ts` | `/api/finance` | 13 | `requireAuth` | `finance.*` | Present on `/invoices` & `/invoices/:id`; absent on `/categories` & `/structures` | PARTIAL (`SEC-15`, `SEC-16`) |
| `library.routes.ts` | `/api/library` | 27 | `requireAuth` | `library.*` | Present on `/loans`, `/reservations`, `/fines`; `purchase_price` exposed on `/copies` | PARTIAL (`SEC-14`, `SEC-15`) |
| `transport.routes.ts` | `/api/transport` | 11 | `requireAuth` | `transport.*` | Present on `/assignments` | PARTIAL (`SEC-14`, `DB-04`) |
| `communications.routes.ts` | `/api/communications` | 17 | `requireAuth` | `communications.*` | Present on `/announcements` list & `/notifications`; **MISSING** on `/duplicate` & `/:id/history` | FAIL (`SEC-11`, `SEC-14`, `SEC-15`) |
| `reports.routes.ts` | `/api/reports` | 3 | `requireAuth` | `reports.read` / `reports.export` | **MISSING** per-dataset module permission check | FAIL (`SEC-03`, `DB-01`) |
| `settings.routes.ts` | `/api/settings` | 2 | `requireAuth` | `GET` auth-only (redacts contact fields); `PUT` `settings.manage` | Singleton `id = 1` | PASS (from source) |

---

## 8. Object-Level Authorization & IDOR Matrix

| Method & Endpoint | Identifier | Ownership / Scope Check Found? | Affected Role(s) | Status / Finding |
| --- | --- | --- | --- | --- |
| `GET /api/students`, `/filters` | Directory query | None (`students.read` only) | `parent`, `teacher`, `accountant`, `staff` | **FAIL (`SEC-01`)** |
| `GET /api/students/:id` | Student UUID | None (`students.read` only) | `parent`, `teacher`, `accountant`, `staff` | **FAIL (`SEC-01`)** |
| `GET /api/students/:id/photo` | Student UUID | None (`students.read` only) | `parent`, `teacher`, `accountant`, `staff` | **FAIL (`SEC-01`)** |
| `GET /api/students/:id/documents/:docId/download` | Student + doc UUID | None (`students.documents.read` only) | `teacher`, `staff` | **FAIL (`SEC-05`)** |
| `GET /api/guardians`, `GET /api/guardians/:id` | Guardian UUID | None (`students.read` only) | `parent`, `teacher`, `accountant`, `staff` | **FAIL (`SEC-01`)** |
| `GET /api/academics/sections/:id/students` | Section UUID | None (`academics.read` only) | `student` | **FAIL (`SEC-05`)** |
| `GET /api/attendance/students/sheet` | `sectionId`, `date` | None (`attendance.read` only) | `student`, `parent`, `teacher` | **FAIL (`SEC-04`)** |
| `POST /api/attendance/students/sheet` | `sectionId`, `entries[].studentId` | None (no teacher assignment check) | `teacher` | **FAIL (`SEC-04`)** |
| `GET /api/attendance/staff/sheet` | `date` | None (`attendance.read` only) | `student`, `parent` | **FAIL (`SEC-04`)** |
| `GET /api/exams/marks/sheet` | `examinationId`, `sectionId`, `subjectId` | None (`exams.read` only) | `student`, `parent`, `teacher` | **FAIL (`SEC-02`)** |
| `POST /api/exams/marks/batch` | `examinationId`, `sectionId`, `subjectId` | Enrolls check only; no teacher assignment check | `teacher` | **FAIL (`SEC-04`)** |
| `GET /api/exams/:id/history` | Exam UUID | None (`exams.read` only) | `student`, `parent` | **FAIL (`SEC-02`)** |
| `GET /api/exams/:id/results`, `/:id/report-cards` | Exam UUID | `buildResultOwnershipClause` + published check for student/parent; no teacher section scope | `teacher` (minor) | PARTIAL (student/parent PASS from source) |
| `GET /api/exams/my-results` | Session user ID | Scoped to `req.auth.user.id`, published only | `student`, `parent` | PASS (from source) |
| `GET /api/finance/invoices`, `GET /api/finance/invoices/:id` | Invoice UUID | `buildFinanceOwnershipClause` (`st.user_id` / guardian link) | `student`, `parent` | PASS (from source; live PG NOT VERIFIED) |
| `GET /api/finance/structures`, `/categories` | `academicYearId` | None (`finance.read` only) | `student`, `parent` | PARTIAL (`SEC-15`) |
| `GET /api/library/loans`, `/reservations`, `/fines` | Borrower link | `buildLibraryOwnershipClause` | `student`, `parent` | PASS (from source; live PG NOT VERIFIED) |
| `GET /api/library/copies` | Copy status | None (`library.read`); returns `purchase_price` | `student`, `parent` | PARTIAL (`SEC-15`) |
| `GET /api/transport/assignments` | Passenger link | `buildOwnershipClause` | `student`, `parent` | PASS (from source; live PG NOT VERIFIED) |
| `GET /api/communications/announcements` | Audience target | `buildAnnouncementVisibilityClause` | All non-admin roles | PASS (from source; live PG NOT VERIFIED) |
| `POST /api/communications/announcements/:id/duplicate` | Announcement UUID | None (`communications.announcements.create` only) | `teacher` | **FAIL (`SEC-11`)** |
| `GET /api/communications/announcements/:id/history` | Announcement UUID | None (`communications.announcements.create` only) | `teacher` | **FAIL (`SEC-11`)** |
| `GET /api/communications/notifications`, `POST /:id/read` | Notification UUID | Strictly `WHERE user_id = req.auth.user.id` | All roles | PASS (from source) |
| `GET /api/reports/export/:dataset` | Dataset enum | Checks `audit.read` for `audit-logs` only; skips other module checks | `accountant`, future export roles | **FAIL (`SEC-03`)** |
| `GET /api/admin/users/:id/sessions` | User UUID | Missing `admin` target check | `principal` | **FAIL (`SEC-09`)** |
| `DELETE /api/auth/sessions/:id` | Session UUID | `WHERE id = $1 AND user_id = $2` | All roles | PASS (from source) |

---

## 9. CSRF Assessment (`server/middleware/csrf.ts`)

- Applied globally to all `/api` routes **before** `apiRouter` (`server/app.ts:61-62`).
- Safe methods (`GET`, `HEAD`, `OPTIONS`) pass through; all state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`) require either:
  - an `Origin` matching `X-Forwarded-Host`, `Host`, or `env.corsAllowedOrigins`, OR
  - `X-Requested-With: XMLHttpRequest` when `Origin` is absent.
- Frontend `src/lib/api.ts:19,27` sends `X-Requested-With: XMLHttpRequest` and `credentials: 'include'`.
- **Minor hardening note (`SEC-19`):** `getExpectedHosts` (`csrf.ts:9-17`) parses raw `X-Forwarded-Host`, relying on the upstream reverse proxy to strip forged values. (Browsers forbid cross-site JS from setting `X-Forwarded-Host`, so practical browser CSRF exposure is low.)
- **Status:** **PASS (from source)** with LOW hardening note (`SEC-19`).

---

## 10. Input Validation & Injection Assessment

- **SQL Injection:** All queries across inspected routes/repositories use parameterized `$1`, `$2`, ... placeholders. All 4 dynamic `ORDER BY` builders use explicit allowlists (verified in Stage 2). **PASS (from source)**.
- **XSS / DOM Sinks:** Repository-wide search found **zero** uses of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval(`, `new Function`, `window.open`, `localStorage`, or `sessionStorage`. Dynamic URLs (`students.ts:81-96`, `library.ts:39-49`, `settings.ts:26-36`) allow only `http://` and `https://`. **PASS (from source)**.
- **Command Injection / Path Traversal:** Zero uses of `child_process`, `exec`, or `spawn`; filesystem reads are limited to static `migrate.ts` migration directory and `index.ts` `index.html`. Download filenames pass through `sanitizeDownloadFilename` (`students.routes.ts:66-69`, `staff.routes.ts:57-60`). **PASS (from source)**.
- **CSV Formula Injection (CWE-1236):** `reports.routes.ts:16-27` neutralizes leading `= + - @ \t \r` characters with a leading `'`. **PASS (from source)**.
- **Validation Gaps (`SEC-16`):**
  - `POST /api/academics/subjects/:id/status` (`academics.routes.ts:435-440`) accepts unvalidated `req.body` — missing/unexpected values silently archive the subject.
  - Several query UUID parameters are passed raw without Zod UUID validation: `staff.routes.ts:84` (`currentUserId`), `academics.routes.ts:237,307,470` (`academicYearId`, `classId`, `sectionId`, `staffId`), `exams.routes.ts:109` (`academicYearId`), `finance.routes.ts:64` (`academicYearId`).

---

## 11. File Upload & Document Security

- **Routes:** `PUT/GET /api/students/:id/photo`, `POST/GET/DELETE /api/students/:id/documents`, `PUT/GET /api/staff/:id/photo`, `POST/GET/DELETE /api/staff/:id/documents`.
- **Server-side size limits:** Enforced on decoded buffers — photos `<= 2 MB`, documents `<= 5 MB`; route-level JSON body parser `8mb` (`students.routes.ts:53`, `staff.routes.ts:44`) after `requirePermission`.
- **MIME Allowlist:** Restricted strictly to `image/jpeg`, `image/png`, `image/webp` (photos) and plus `application/pdf` (documents) — no SVG, HTML, or executables.
- **Headers:** Downloads set `Content-Disposition: attachment; filename="..."` and `X-Content-Type-Options: nosniff`.
- **Defects found:**
  - **`SEC-07` (HIGH):** `decodeBase64Strict` (`students.routes.ts:71-78`, `staff.routes.ts:62-69`) performs **no magic-byte / file-signature validation** and uses permissive `Buffer.from(cleaned, 'base64')` (silently drops invalid characters). Any arbitrary binary/HTML/script payload can be stored under `application/pdf` or `image/png`.
  - **`SEC-05` (HIGH):** `GET /api/students/:id/documents/:documentId/download` has no teacher/staff assignment scoping.
  - **`SEC-18` (LOW):** Document downloads omit `Cache-Control: private, no-store` (present only as `private, max-age=300` on photos). Also `originalFilename` extension is not verified to match declared `mimeType`.
  - **Storage / DoS note:** Files stored as PostgreSQL `BYTEA` with base64 JSON transport (~33% overhead; concurrent 8 MB uploads can pressure Node heap).

---

## 12. Audit-Log Integrity Assessment

- **Strong coverage:** Authentication events (`login_succeeded`, `login_failed`, `logout`, `logout_all`, `session_revoked`, `password_changed`, `admin_bootstrapped`), user lifecycle/RBAC (`user_created`, `user_updated`, `user_activated`, `user_deactivated`, `user_password_reset`, `role_permissions_updated`), all finance mutations, student/staff records, and CSV exports write structured rows to `audit_logs` inside DB transactions.
- **Gaps (`SEC-14` + Stage 2 `DB-20`):**
  - Several state-changing routes bypass `writeAuditLog`: `library.routes.ts` (reference catalogs lines `77-115`, bulk books `161`, archive book `190`, reservations `308,317`, fine waiver `355`), `transport.routes.ts` (routes `124`, stops `147`, end assignment `271`, maintenance `295`), and `communications.routes.ts` (edit draft `66`, schedule `112`, cancel-schedule `137`, duplicate `161`, archive `217`, calendar create `255`).
  - Failed authorization checks (`403 FORBIDDEN` in `server/middleware/auth.ts:52,80` and `admin/users.routes.ts`) are **not** written to `audit_logs`.
  - Stage 2 `DB-20` remains open: `audit_logs` lacks a DB-level `BEFORE UPDATE OR DELETE` immutability trigger.

---

## 13. HTTP Security & Error Handling Assessment

- **Headers present (`server/app.ts:16-28`):** `x-powered-by` disabled, `X-Request-Id`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
- **Headers missing (`SEC-12`):** No `Content-Security-Policy` (including `frame-ancestors`), no `Strict-Transport-Security` (HSTS) in production, and no global API rate limiting.
- **CORS (`server/app.ts:31-47`):** Explicit allowlist from `CORS_ALLOWED_ORIGINS` only; never wildcard `*` with credentials. **PASS (from source)**.
- **Error Handler (`server/middleware/errorHandler.ts:11-82`):** Never exposes stack traces, SQL text, or filesystem paths in JSON responses; returns generic `INTERNAL_SERVER_ERROR` for unmapped errors. **PASS (from source)**.
- **Health Endpoint Leak (`SEC-17`):** Unauthenticated `GET /api/health/ready` (`server/routes/health.routes.ts:15-24`, `server/db/pool.ts:138-142,307`) forwards raw `error.message` (e.g., connection errors / PG diagnostics).

---

## 14. Secret & Configuration Security

- **Hardcoded secret scan:** Zero hardcoded API keys, DB passwords, private keys, or default admin passwords found in `server/`, `src/`, `shared/`, or `.env.example`.
- **`.env` file:** Not present on disk (only `.env.example` with blank credential placeholders).
- **TLS Config Risk (`SEC-13`):** `server/config/env.ts:15` defaults `PGSSLMODE` to `'disable'` even when `NODE_ENV=production`, and `server/db/pool.ts:14-16` sets `rejectUnauthorized: false` for `PGSSLMODE=require` (disabling certificate verification).
- **External Messaging Boundary (`server/services/messagingProvider.ts:15-49`):** Reads `EMAIL_PROVIDER_*` and `SMS_PROVIDER_*` strictly from server `process.env`; returns `status: 'disabled'` when unset; never exposes keys to client.

---

## 15. Security Test Coverage Assessment (`tests/e2e/` — All 12 Files NOT EXECUTED)

- **Present:** Every module (`foundation`, `admin-rbac`, `students`, `staff`, `academics`, `attendance`, `exams`, `finance`, `library`, `transport`, `communications`, `reports-settings`) has unauthenticated `401` and CSRF `403` smoke tests; 4 files (`admin-rbac`, `students`, `staff`, `academics`) include DB-gated single-admin workflow tests.
- **Missing security test coverage:**
  - Multi-role RBAC matrix tests (`student`, `parent`, `teacher`, `accountant`, `staff`, `principal`).
  - Horizontal & vertical IDOR tests (students/guardians, exam marks sheets, attendance sheets, finance invoices, announcements duplicate/history, cross-module CSV exports).
  - Teacher section/subject assignment scoping tests.
  - Privilege escalation tests (non-admin modifying admin accounts/sessions/permissions, last-admin protection).
  - `mustChangePassword` backend API enforcement tests.
  - Session revocation, deactivation, and password-change rotation tests.
  - File upload magic-byte rejection & malformed payload tests.
  - Rate-limiting / password-spraying tests.
  - Audit-log immutability & missing-event checks.

---

## 16. Stage 2 Security-Impact Cross-Check

All Stage 2 defects remain **OPEN** (unchanged status):

| Stage 2 ID | Severity | Security / Integrity Impact |
| --- | --- | --- |
| `DB-01` | CRITICAL | `GET /api/reports/overview` crashes (`42703`), blocking admin visibility into system metrics (availability / DoS on reporting). |
| `DB-02` | CRITICAL | Unprotected `finance_ledger_entries` (no immutability trigger, no debit/credit XOR check) enables silent tampering if DB role is compromised; missing accounting controls (maker/checker, allocations, receipts, wallet). |
| `DB-03` | HIGH | Race condition during concurrent startup migrations can cause inconsistent schema/constraints (integrity/availability). |
| `DB-04` | HIGH | Shared-vehicle capacity bypass creates physical safety and operational integrity risk. |
| `DB-05` | HIGH | Concurrent bulk invoicing aborts batches (`409`), creating financial workflow DoS and partial confusion. |
| `DB-06` | HIGH | Setting contradicts hard DB index, breaking policy trust between UI settings and DB enforcement. |
| `DB-07` | HIGH | Floating-point penny drift compromises financial integrity. |
| `DB-13` | MEDIUM | External HTTP inside DB transaction creates connection-pool exhaustion DoS risk once providers are enabled. |
| `DB-15` | LOW | Over-locking `school_classes` increases contention/DoS risk during peak enrollments. |
| `DB-16` | LOW | Unmapped `40001`/`40P01` errors surface as `500` instead of clean `409`. |

---

## 17. Critical & High-Risk Findings

| ID | Severity | Status | File & Line | Affected Route(s) & Role(s) | Evidence, Impact & Remediation | Runtime PG Needed? |
| --- | --- | --- | --- | --- | --- | --- |
| `SEC-01` | CRITICAL | FAIL | `002_users_rbac_audit.sql:186`, `students.routes.ts:81,87,118,182`, `guardians.routes.ts:35,41` | `GET /api/students*`, `GET /api/guardians*` (`parent`, `teacher`, `accountant`, `staff`) | `parent` is granted `students.read` with no ownership filter. Any parent can read every student's full 360 profile, photo, and every guardian's PII. **Fix:** Remove broad `students.read` from `parent` or enforce strict `student.user_id` / `student_guardians -> guardian.user_id` scoping on all student/guardian read endpoints; scope `teacher` to assigned sections. | Yes |
| `SEC-02` | CRITICAL | FAIL | `007_exams_grading.sql:39-42`, `exams.routes.ts:184,202,209,238`, `examsRepository.ts:829-900` | `GET /api/exams/marks/sheet`, `/:id/history`, `/:id/schedules`, `/:id/components` (`student`, `parent`, `teacher`) | `student`/`parent` hold `exams.read`, and `/marks/sheet` returns raw unpublished marks and remarks for every student in any section/subject. **Fix:** Restrict `/marks/sheet`, `/:id/history`, and unpublished exam metadata to authorized staff roles (and assigned teachers only); keep students/parents strictly on `/my-results` and published `/:id/results` / `/:id/report-cards`. | Yes |
| `SEC-03` | HIGH | FAIL | `012_reports_settings.sql:10-11`, `reports.routes.ts:244-248` | `GET /api/reports/export/:dataset` (`accountant`, any `reports.export` holder) | Export checks only `reports.export` (plus `audit.read` for `audit-logs`). `accountant` can export `attendance` and `library-books` CSVs without holding those module permissions. **Fix:** Require matching module permission per dataset (`students.read`, `staff.read`, `finance.reports.read`, `attendance.reports.read`, `library.reports.read`, `audit.read`). | Yes |
| `SEC-04` | HIGH | FAIL | `002:177,187`, `006:27`, `attendance.routes.ts:40,92`, `attendanceRepository.ts:19,76`, `examsRepository.ts:344` | `GET/POST /api/attendance/students/sheet`, `GET /api/attendance/staff/sheet`, `POST /api/exams/marks/batch` (`student`, `parent`, `teacher`) | Students/parents can read school-wide student and staff attendance sheets; any teacher can read/write attendance and marks for unassigned sections/subjects. **Fix:** Block students/parents from sheet endpoints (add scoped `/my-attendance`); enforce `teacher_assignments` check for `teacher` role on reads and writes. | Yes |
| `SEC-05` | HIGH | FAIL | `002:176`, `003:38,42`, `academics.routes.ts:250`, `students.routes.ts:477` | `GET /api/academics/sections/:id/students`, `GET /api/students/:id/documents/:documentId/download` (`student`, `teacher`, `staff`) | Students can enumerate any section's roster; teachers/staff can download any student's confidential documents without assignment scope. **Fix:** Block `student` from arbitrary section rosters; scope document access to assigned/authorized staff. | Yes |
| `SEC-06` | HIGH | FAIL | `src/components/AppShell.tsx:353`, `server/middleware/auth.ts:16-43` | All authenticated `/api/*` routes (any user with `must_change_password = TRUE`) | Forced password change is enforced only by a React modal. Direct API calls bypass it indefinitely with a temporary admin-issued password. **Fix:** Reject requests in `requireAuth` (except `/api/auth/change-password`, `/logout`, `/session`) with `403 PASSWORD_CHANGE_REQUIRED` while `mustChangePassword === true`. | Yes |
| `SEC-07` | HIGH | FAIL | `students.routes.ts:71-78,155,434`, `staff.routes.ts:62-69,218,265` | `PUT /:id/photo`, `POST /:id/documents` (`students`, `staff`) | Server trusts client-declared `mimeType`, performs no magic-byte inspection, and accepts permissive base64 decoding. **Fix:** Strictly validate base64 syntax and verify actual file signatures (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WebP `RIFF...WEBP`, PDF `%PDF-`) matching both `mimeType` and extension. | Yes |
| `SEC-08` | HIGH | FAIL | `auth.routes.ts:42-70,198,327` | `POST /api/auth/login`, `POST /api/auth/change-password` (public / authenticated) | In-memory `Map` rate limiter resets on restart/replicas; key `login:${ip}:${email}` enables password spraying across accounts from one IP and targeted lockout of known `ip:email` pairs; `/change-password` has no rate limit. **Fix:** Add separate IP-based + account-based limits backed by shared store (or PostgreSQL), and rate-limit `/change-password` and `/bootstrap-admin`. | Yes |

---

## 18. Medium-, Low-Risk & Informational Findings

| ID | Severity | Status | File & Line | Affected Route / Area | Summary & Remediation | Runtime PG Needed? |
| --- | --- | --- | --- | --- | --- | --- |
| `SEC-09` | MEDIUM | FAIL | `server/routes/admin/users.routes.ts:328-340` | `GET /api/admin/users/:id/sessions` (`principal`) | Missing `existing.role === 'admin' && req.auth!.role !== 'admin'` check allows `principal` to inspect admin IP/User-Agent session metadata. Add guard matching sibling `DELETE` routes. | Yes |
| `SEC-10` | MEDIUM | PARTIAL | `server/routes/auth.routes.ts:350-361` | `POST /api/auth/change-password` | Current session token is kept unchanged after password change. Rotate token hash + set new cookie inside the transaction. | Yes |
| `SEC-11` | MEDIUM | FAIL | `server/routes/communications.routes.ts:161-215` | `POST /announcements/:id/duplicate`, `GET /:id/history` (`teacher`) | Any `teacher` can duplicate or read history of any announcement (including admin drafts/archived notices) with no author/visibility check or audit log. Scope to admin/principal or author + visible published notices; write `audit_logs`. | Yes |
| `SEC-12` | MEDIUM | PARTIAL | `server/app.ts:16-28` | All HTTP responses | Missing `Content-Security-Policy` (incl. `frame-ancestors`), production `Strict-Transport-Security`, and global API rate limiter. Configure CSP & HSTS compatible with deployment host/iframe requirements. | No |
| `SEC-13` | MEDIUM | PARTIAL | `server/config/env.ts:15`, `server/db/pool.ts:14-16` | PostgreSQL TLS config | `PGSSLMODE` defaults to `'disable'` in production; `'require'` sets `rejectUnauthorized: false`. Default to `'verify-full'` in production or document TLS termination strictly. | Yes |
| `SEC-14` | MEDIUM | PARTIAL | `library.routes.ts:77-115,161,190,308,317,355`, `transport.routes.ts:124,147,271,295`, `communications.routes.ts:66,112,137,161,217,255`, `auth.ts:52,80` | Multiple mutating routes & `403` denials | Several mutations skip `writeAuditLog`; `403 FORBIDDEN` authorization denials are never audited. Add consistent transactional audit logging and rate-limited `access_denied` logs. | Yes |
| `SEC-15` | MEDIUM | PARTIAL | `finance.routes.ts:48,63`, `library.routes.ts:198-214`, `communicationsRepository.ts:317-323` | `GET /finance/structures`, `GET /library/copies`, `GET /communications/calendar` | Exposes all classes' fee structures, book `purchase_price`, and draft exam windows to `student`/`parent`. Scope fields/status by role. | Yes |
| `SEC-16` | LOW | PARTIAL | `academics.routes.ts:237,307,435-440,470`, `staff.routes.ts:84`, `exams.routes.ts:109`, `finance.routes.ts:64` | Query/body validation | `POST /subjects/:id/status` accepts unvalidated body (defaults unknown values to `'archived'`). Validate status enum & all UUID query params via Zod. | No |
| `SEC-17` | LOW | PARTIAL | `server/routes/health.routes.ts:15-24`, `server/db/pool.ts:138-142,307` | `GET /api/health/ready` | Public readiness endpoint returns raw `error.message`. Return sanitized status text in production while keeping full details in server logs. | No |
| `SEC-18` | LOW | PARTIAL | `students.routes.ts:487-490`, `staff.routes.ts:314-317` | Document downloads | Add `Cache-Control: private, no-store` on confidential document downloads and validate filename extension matches MIME type. | No |
| `SEC-19` | LOW | PARTIAL | `server/middleware/csrf.ts:9-17` | All state-changing `/api/*` | Relies on proxy sanitizing `X-Forwarded-Host`. Prefer canonical configured `APP_URL` origins where deployed. | No |
| `SEC-20` | LOW | PARTIAL | `server/repositories/sessionRepository.ts` | Session lifecycle | No expired-session cleanup job (`DELETE FROM sessions WHERE expires_at <= NOW()`) and no idle timeout policy. Add periodic cleanup + optional idle cutoff. | Yes |
| `SEC-21` | INFORMATIONAL | INFORMATIONAL | `002_users_rbac_audit.sql:40-42`, `auth.ts:60,72` | RBAC design | Hardcoded 7-role catalog; no distinct `super_admin` tier above `admin` and no dynamic custom role creation/deletion. | No |
| `SEC-22` | INFORMATIONAL | NOT VERIFIED | `tests/e2e/*.spec.ts` | Automated security tests | Zero executed multi-role RBAC, IDOR, teacher-scope, magic-byte upload, `mustChangePassword`, or session-revocation tests. | Yes |

**Finding Totals (22 Findings):** **CRITICAL: 2** | **HIGH: 6** | **MEDIUM: 7** | **LOW: 5** | **INFORMATIONAL: 2**

---

## 19. Required Remediation Recommendations (Priority Order)

1. **Immediate (Privilege / Data Exposure Blockers):**
   - Fix `SEC-01` (scope `students`/`guardians` reads and photos; remove broad `students.read` from `parent`).
   - Fix `SEC-02` (block `student`/`parent` from `/api/exams/marks/sheet`, `/:id/history`, and unpublished exam metadata).
   - Fix `SEC-03` (enforce per-dataset module permissions on `GET /api/reports/export/:dataset`).
   - Fix `SEC-04` & `SEC-05` (scope attendance sheets, student documents, section rosters, and teacher marks/attendance writes via `teacher_assignments`).
   - Fix `SEC-06` (enforce `mustChangePassword` inside `requireAuth`).
2. **Pre-Production Security Hardening:**
   - Fix `SEC-07` (strict base64 + magic-byte validation matching MIME/extension) & `SEC-18` (`no-store` cache headers).
   - Fix `SEC-08` (IP + account rate limits in shared store + limit `/change-password`).
   - Fix `SEC-09` (`admin` guard on `GET /api/admin/users/:id/sessions`), `SEC-10` (rotate session token on password change), `SEC-11` (scope announcement duplicate/history + audit log).
   - Fix `SEC-12` (CSP + HSTS + global rate limit), `SEC-13` (production TLS verification), `SEC-14` (complete audit logging + `403` events), `SEC-15` (role-appropriate field filtering).
3. **Hygiene & Maintainability:** Fix `SEC-16`, `SEC-17`, `SEC-19`, `SEC-20`, and address `SEC-21` if custom roles / Super Admin separation are required by the actual Master Specification.

---

## 20. Runtime Tests Requiring PostgreSQL & Authenticated Browser Access

- Multi-role IDOR suite using seeded accounts for `admin`, `principal`, `teacher` (assigned & unassigned), `accountant`, `staff`, `student` (A & B), and `parent` (linked to A only).
- Confirm `parent` cannot access Student B's profile, photo, guardians, invoices, results, loans, or attendance.
- Confirm `student` cannot access `/api/exams/marks/sheet`, `/api/attendance/staff/sheet`, `/api/academics/sections/:id/students`, or unpublished results.
- Confirm `accountant` cannot export `attendance` or `library-books` CSVs without module permissions.
- Confirm `mustChangePassword` blocks API calls server-side until password is changed, and that changing password rotates the session token and revokes other sessions.
- Confirm `principal` cannot inspect or mutate `admin` accounts/sessions, and last active `admin` cannot be demoted/deactivated under concurrent requests.
- Confirm forged-MIME uploads (e.g., HTML bytes labeled `image/png`) are rejected server-side.
- Confirm HTTPS cookie transmission (`HttpOnly; Secure; SameSite=None; Partitioned`), CSP compatibility with iframe preview, rate limiting, and `audit_logs` immutability triggers.

---

## 21. Overall Stage 3 Result

**Result: FAIL (Not Secure / Not Production-Ready)**

Static source inspection of all **196** routes identified **2 CRITICAL** (`SEC-01`, `SEC-02`) and **6 HIGH** (`SEC-03`–`SEC-08`) security defects, including direct horizontal/vertical IDOR paths exposing student/guardian PII, unpublished exam marks, attendance sheets, confidential documents, and cross-module CSV exports; frontend-only `mustChangePassword` enforcement; missing file magic-byte validation; and weak auth rate limiting. Core foundations (`scrypt` hashing, SHA-256 opaque DB sessions, parameterized SQL, CSRF middleware, safe React rendering, CSV formula neutralization, no hardcoded secrets) are well-structured, **but** live PostgreSQL verification and remediation of all CRITICAL/HIGH findings are required before production deployment.
