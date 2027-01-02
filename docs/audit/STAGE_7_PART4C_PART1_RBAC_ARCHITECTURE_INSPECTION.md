# SCHOOL MONITOR — Stage 7 Part 4C (Part 1): User Management & RBAC Architecture Inspection

**Date:** 2027-01-01  
**Mode:** Read-only focused inspection (no application code or migrations modified)  
**Scope:** User administration, Role & Permission management, auth/session evaluation, RBAC middleware, audit logging, and frontend admin views  
**Migrations Status:** `001`–`020` untouched; no migrations executed

---

## 1. Existing Backend Capabilities

| Area | File | Verified Current Behavior |
|------|------|---------------------------|
| **Router mounting** | `server/routes/index.ts:24-26` | Mounts `/api/admin/users` (`adminUsersRouter`), `/api/admin/audit-logs` (`adminAuditRouter`), and `/api/admin` (`adminRolesRouter`). |
| **Auth & session lookup** | `server/middleware/auth.ts:17-58`, `server/repositories/sessionRepository.ts:60-108` | Every protected route calls `requireAuth`, which validates the hashed session cookie against `sessions JOIN users` (`expires_at > NOW()`, `is_active = TRUE`, `deleted_at IS NULL`) and **fetches live permissions from `role_permissions` on every request** via `getPermissionsForRole(row.role)` (`sessionRepository.ts:91`). |
| **RBAC middleware** | `server/middleware/auth.ts:60-100` | Provides `requireRole(...)`, `hasPermission(perms, role, required)`, and `requirePermission(...)`. Both `hasPermission` and `requirePermission` **unconditionally grant `true`/allow when `role === 'admin'`**. |
| **Password-change gate** | `server/middleware/auth.ts:39-51` | Enforces `403 PASSWORD_CHANGE_REQUIRED` for all routes outside `isAllowedDuringPasswordChange` while `mustChangePassword === true`. |
| **User admin routes** | `server/routes/admin/users.routes.ts` | `GET /` (`users.read`), `GET /:id` (`users.read`), `POST /` (`users.create`), `PATCH /:id` (`users.update`), `PATCH /:id/status` (`users.deactivate`), `POST /:id/reset-password` (`users.reset_password`), `GET /:id/sessions` (`sessions.revoke_any`), `DELETE /:id/sessions` (`sessions.revoke_any`), `DELETE /:id/sessions/:sessionId` (`sessions.revoke_any`). |
| **User safety guards** | `server/routes/admin/users.routes.ts`, `server/repositories/adminUserRepository.ts:145-154` | Blocks self-deactivation (`CANNOT_DEACTIVATE_SELF`), protects the last active `admin` from demotion or deactivation using a transaction-scoped advisory lock (`pg_advisory_xact_lock(724910385)`), and blocks non-`admin` actors from modifying/creating/resetting/viewing sessions of `admin` accounts (`ADMIN_PRIVILEGE_REQUIRED`). |
| **Role & permission routes** | `server/routes/admin/roles.routes.ts` | `GET /api/admin/roles` (`roles.read`), `GET /api/admin/permissions` (`roles.read`), `PUT /api/admin/roles/:code/permissions` (`roles.manage` **plus** `req.auth!.role === 'admin'`). **No** create, edit-metadata, activate/deactivate, or delete role routes exist. |
| **Role repository** | `server/repositories/rbacRepository.ts` | `getPermissionsForRole()`, `listPermissions()`, `listRolesWithPermissions()` (counts active/non-deleted users via `LEFT JOIN users`), and `replaceRolePermissions()` (validates every submitted permission code against `permissions` table, replaces full set inside caller's transaction). |
| **Audit log routes & repo** | `server/routes/admin/audit.routes.ts`, `server/repositories/auditRepository.ts`, `server/repositories/userRepository.ts:118-150` | Read-only `GET /api/admin/audit-logs` and `GET /api/admin/audit-logs/event-types` gated by `audit.read`. Writes go through `writeAuditLog()` (parameterized `INSERT`). |
| **Self-service auth routes** | `server/routes/auth.routes.ts` | `GET /api/auth/session`, `POST /bootstrap-admin` (advisory-locked first-run only), `POST /login`, `POST /logout`, `POST /logout-all`, `GET /sessions`, `DELETE /sessions/:id`, `POST /change-password` (rotates current token and revokes other sessions). |

---

## 2. Existing Frontend Capabilities

| Area | File | Verified Current Behavior |
|------|------|---------------------------|
| **Users view** | `src/components/admin/UsersView.tsx` | Paginated directory with search, role filter (hardcoded `USER_ROLES`), status filter (`all` / `active` / `inactive`), Create User modal, Edit User modal (name/email/phone/single role), Reset Password modal, Activate/Deactivate modal, and Active Sessions modal. Permission-gated UI controls match backend permissions (`users.create`, `users.update`, `users.deactivate`, `users.reset_password`, `sessions.revoke_any`). Hides edit/reset/session/deactivate buttons for `admin` targets when viewer is not `admin`. **Missing:** effective permissions viewer for a selected user. |
| **Roles & permissions view** | `src/components/admin/RolesPermissionsView.tsx` | Two-column view listing the 7 roles with user counts and a module-grouped permission matrix (`130` seeded permissions across migrations `002`–`019`). Allows `admin` with `roles.manage` to toggle checkboxes, Reset draft, and Save via `PUT /api/admin/roles/:code/permissions`. Locks 9 `LOCKED_ADMIN_PERMISSIONS` checkboxes for `admin`. **Missing:** Create custom role, edit role name/description, activate/deactivate role, delete unused custom role, role metadata badges (system vs custom / active vs inactive), and permission-diff confirmation. |
| **Permission helper** | `src/lib/permissions.ts` | `can(user, permission)` and `canAny(user, permissions)` return `true` when `user.role === 'admin'`; otherwise check `user.permissions.includes(...)`. `formatRoleLabel(role)` formats `parent` → `Parent / Guardian`, `admin` → `Administrator`, else title-cases first letter (handles custom role display fallbacks partially, though DB `display_name` should be preferred). |
| **Navigation gating** | `src/components/AppShell.tsx` | Hides `Users` (`users.read`), `Roles & permissions` (`roles.read`), `Audit logs` (`audit.read`), and module links based on `can(...)`. Purely UX convenience; backend enforces independently. |
| **Shared types & schemas** | `shared/schemas/auth.ts`, `shared/schemas/admin.ts` | Hardcodes `USER_ROLES = ['admin', 'principal', 'teacher', 'accountant', 'staff', 'student', 'parent'] as const`. `roleCodeParamsSchema`, `listUsersQuerySchema`, `createUserSchema`, and `updateUserSchema` all validate against `z.enum(USER_ROLES)` — **blocking any custom role code**. |
| **API client** | `src/lib/api.ts` | Generic `apiRequest<T>()` wrapper with `credentials: 'include'`, `X-Requested-With: XMLHttpRequest`, and structured `ApiClientError` parsing. No RBAC-specific typed client module exists (calls live inline in views). |

---

## 3. Existing Database Structures & Relevant Constraints

| Table / Trigger | Migration | Key Columns & Constraints | Impact on Custom Roles |
|-----------------|-----------|---------------------------|------------------------|
| **`users`** | `001_initial_auth.sql:6-18`, `002_users_rbac_audit.sql:5-15` | `id`, `email`, `full_name`, `password_hash`, **`role TEXT NOT NULL CHECK (role IN ('admin','principal','teacher','accountant','staff','student','parent'))`**, `is_active`, `must_change_password`, `deactivated_at`, `deactivated_by`, `created_by`, `deleted_at`. **No FK constraint referencing `roles(code)`.** | **Blocks custom roles.** Needs forward-only migration replacing 7-value `CHECK` with FK `REFERENCES roles(code) ON DELETE RESTRICT`. |
| **`sessions`** | `001_initial_auth.sql:22-34` | `id`, `user_id` FK `users(id) ON DELETE CASCADE`, `token_hash UNIQUE`, `user_agent`, `ip_address`, `created_at`, `last_seen_at`, `expires_at`. | Good structure; supports immediate revocation per user/session. |
| **`roles`** | `002_users_rbac_audit.sql:39-47` | **`code TEXT PRIMARY KEY CHECK (code IN ('admin','principal','teacher','accountant','staff','student','parent'))`**, `display_name`, `description`, `is_system` (default `TRUE`), `created_at`. **Missing `is_active`, `updated_at`, `updated_by`, `created_by`.** | **Blocks custom roles and role lifecycle (activate/deactivate).** Needs forward-only migration replacing `CHECK` with safe code pattern (`^[a-z][a-z0-9_]{1,49}$`), setting `is_system` default to `FALSE` for new rows, and adding `is_active`, `updated_at`, `created_by`, `updated_by`. |
| **`permissions`** | `002_users_rbac_audit.sql:49-55` (+ inserts in `003`–`019`) | `code PRIMARY KEY`, `module`, `display_name`, `description`, `created_at`. **`130` unique permission codes** seeded across migrations `002`–`019`. | Ready for reuse with custom roles. |
| **`role_permissions`** | `002_users_rbac_audit.sql:57-65` | `role_code` FK `roles(code) ON DELETE CASCADE`, `permission_code` FK `permissions(code) ON DELETE CASCADE`, `granted_at`, `granted_by`, `PRIMARY KEY (role_code, permission_code)`. | Works directly for custom roles once `roles` constraint is relaxed. (`ON DELETE CASCADE` on `role_code` is safe only if role deletion is strictly blocked when users or other records reference the role.) |
| **`announcement_audiences`** | `011_communications_calendar.sql:77` | `role_code TEXT REFERENCES roles(code) ON DELETE CASCADE`. | Must be accounted for if custom role deletion is supported (or warn/block when referenced). |
| **`audit_logs` + trigger** | `001_initial_auth.sql:36-47`, `002_users_rbac_audit.sql:18-36`, `013_stage5_integrity_and_rbac_hardening.sql:58-70` | `id`, `actor_user_id`, `event_type`, `target_type`, `target_id`, `severity`, `ip_address`, `user_agent`, `metadata JSONB`, `created_at`. **`trg_audit_logs_immutable`** blocks all `UPDATE` and `DELETE` operations (`ERRCODE '55000'`). | Append-only immutability already enforced at the database level. |

No `user_roles` junction table exists — the system is currently a **single-role-per-user** model (`users.role`).

---

## 4. Missing Functionality (Gap Analysis A–L)

| # | Requirement | Status | Evidence |
|---|-------------|--------|----------|
| **A** | Create custom roles | **MISSING** | Blocked by DB `CHECK` constraints (`001`, `002`), `USER_ROLES` Zod enums (`shared/schemas/admin.ts`), missing `POST /api/admin/roles`, and missing UI modal. |
| **B** | Edit custom role names and descriptions | **MISSING** | No `PATCH /api/admin/roles/:code`, no repository update method, no edit UI in `RolesPermissionsView.tsx`. |
| **C** | Assign permissions to custom roles | **PARTIAL** | `PUT /api/admin/roles/:code/permissions` works for the 7 system roles only; rejects custom codes via `roleCodeParamsSchema`. |
| **D** | Remove permissions from custom roles | **PARTIAL** | Same as **C** (atomic full-set replace; locks 9 admin permissions on `admin`). |
| **E** | Activate / deactivate custom roles safely | **MISSING** | `roles` lacks `is_active` column; no API/UI; `findActiveSessionByTokenHash()` / login do not check role active status. |
| **F** | Assign roles to users | **PARTIAL** | Single `users.role` field restricted to the 7 hardcoded `USER_ROLES`. No custom role selection, no multi-role support. |
| **G** | Remove or change user roles | **PARTIAL** | `PATCH /api/admin/users/:id` replaces `users.role` with another system role; cannot clear/unassign or manage multiple roles. |
| **H** | Prevent deletion of roles still assigned to users | **MISSING** | No delete endpoint exists; `users.role` lacks an FK to `roles(code)`. |
| **I** | Protect system roles and critical permissions | **PARTIAL** | `admin` role's 9 core permissions are locked (`roles.routes.ts:21-31`); non-`admin` cannot touch `admin` accounts. However, `roles.is_system` is never checked server-side for future edit/deactivate/delete operations, and an `admin` can demote themselves if another active admin exists. |
| **J** | Record role and permission changes in immutable audit logs | **PARTIAL (Implemented w/ detail gap)** | `trg_audit_logs_immutable` enforces append-only `audit_logs`, and admin routes write audit entries transactionally. **Gap:** `role_permissions_updated` only records `{ roleCode, permissionCount }` — **not** the exact `addedPermissions` / `removedPermissions` diff or previous/new counts. |
| **K** | Display effective permissions for a user | **MISSING** | `GET /api/admin/users/:id` omits effective permissions; `UsersView.tsx` has no effective-permissions panel/modal. |
| **L** | Prevent unauthorized admins from granting permissions they cannot delegate | **PARTIAL** | Currently mitigated by restricting `PUT /api/admin/roles/:code/permissions` strictly to `req.auth!.role === 'admin'`. There is **no** general delegation-subset check (`requestedPermissions ⊆ actor.permissions`) or policy flag restricting delegation of critical permissions if delegated role management is later opened. |

---

## 5. Security Weaknesses Specifically Related to Role Management

1. **Missing permission diff in audit logs (`server/routes/admin/roles.routes.ts:90-99`):** `role_permissions_updated` logs only `permissionCount`, making forensic review of who granted/revoked a specific sensitive permission impossible from `audit_logs` alone.
2. **TOCTOU window in user modification endpoints (`server/routes/admin/users.routes.ts:130-159, 206-237, 280-305`):** `existing = await getAdminUserById(id)` runs **outside** `withTransaction(...)` without `FOR UPDATE` locking. Under concurrent requests, a user's role could change to `admin` between the pre-check and the `UPDATE`.
3. **No session revocation / re-auth on role change (`server/routes/admin/users.routes.ts:145-180`):** Unlike deactivation and password reset, changing `users.role` does not revoke existing sessions. Backend enforcement stays accurate immediately (permissions are loaded live from `role_permissions` on every request), but open browser tabs retain stale `user.permissions` / sidebar navigation until refresh or re-login.
4. **No explicit self-demotion guard on `PATCH /api/admin/users/:id`:** While `CANNOT_DEACTIVATE_SELF` blocks self-deactivation and `LAST_ADMIN_PROTECTED` prevents removing the last active admin, an `admin` can demote their own account when another active admin exists (potentially causing accidental loss of access).
5. **No `users.role` foreign key constraint (`server/db/migrations/001_initial_auth.sql:11-13`):** Relies solely on the hardcoded 7-value `CHECK` constraint rather than referential integrity against `roles(code)`.
6. **Silent audit write failures on admin session revocation (`server/routes/admin/users.routes.ts:368-377, 406-415`):** `admin_revoked_all_user_sessions` and `admin_revoked_user_session` execute outside transactions and swallow errors with `.catch(() => {})`, allowing a session revocation to succeed without an audit trail.
7. **Frontend-only hardcoded `USER_ROLES` dropdowns (`src/components/admin/UsersView.tsx:110,198`):** User role filter, create modal, and edit modal do not load dynamic roles from `GET /api/admin/roles`, so custom roles will not appear even after backend support is added.
8. **Cross-module literal role checks for custom roles:** Hardcoded checks such as `actor.role === 'admin' || actor.role === 'principal'` (`dashboardService.ts`, `communications.routes.ts`), `SCHOOL_WIDE_STUDENT_ROLES`, and `EXAM_STAFF_ROLES` (`server/lib/accessControl.ts`) mean custom roles will inherit default-deny ownership behavior unless each module's access helper consistently honors permissions while still blocking student/parent escalation.

---

## 6. Exact Files & Functions Needing Modification (For Implementation Phase)

### Database (New Forward-Only Migration)
- **New:** `server/db/migrations/021_custom_roles_rbac.sql`
  - Drop 7-value `CHECK` constraints on `roles.code` and `users.role`.
  - Add safe slug `CHECK` on `roles.code` (`^[a-z][a-z0-9_]{1,49}$`).
  - Add `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `created_by UUID REFERENCES users(id) ON DELETE SET NULL`, `updated_by UUID REFERENCES users(id) ON DELETE SET NULL`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` to `roles`, and change `is_system` default to `FALSE`.
  - Add FK `users.role REFERENCES roles(code) ON DELETE RESTRICT` (after confirming all existing values exist in `roles`).
  - Optionally add `roles` verification entries to `server/db/verification.ts` (keep `001`–`020` manifest intact).

### Shared Schemas
- `shared/schemas/auth.ts`: keep `SYSTEM_USER_ROLES` / `USER_ROLES` for literal checks, widen `AuthenticatedUser.role` (or introduce `RoleCode = string` alongside `SystemUserRole`) safely so custom roles type-check without breaking existing code.
- `shared/schemas/admin.ts`: add `roleCodeSlugSchema`, `createRoleSchema`, `updateRoleSchema`, `updateRoleStatusSchema`; widen `roleCodeParamsSchema`, `listUsersQuerySchema.role`, `createUserSchema.role`, `updateUserSchema.role`; extend `RoleWithPermissions` (`isActive`, `updatedAt`, `createdBy`, `updatedBy`) and add `effectivePermissions` DTO for `GET /api/admin/users/:id/permissions` (or optional field on `AdminUserDetail`).

### Backend
- `server/repositories/rbacRepository.ts`: add `getRoleByCode()`, `createCustomRole()`, `updateCustomRole()`, `setRoleActiveStatus()`, `deleteUnusedCustomRole()` (checking `users` count including soft-deleted historical rows & `announcement_audiences` references), update `listRolesWithPermissions()` to return `isActive`/`updatedAt` and order system roles first then custom roles alphabetically, and return previous + next permission sets from `replaceRolePermissions()` for diff auditing.
- `server/routes/admin/roles.routes.ts`: add `POST /roles`, `PATCH /roles/:code`, `PATCH /roles/:code/status`, `DELETE /roles/:code`; enforce `is_system` protection (prevent renaming code, deactivating, or deleting system roles); enforce permission-diff audit logging (`addedPermissions`, `removedPermissions`, `previousCount`, `nextCount`); enforce delegation-subset guard (`missingDelegation`); validate `role` existence on `PUT /roles/:code/permissions`.
- `server/routes/admin/users.routes.ts`: lock target user row `FOR UPDATE` inside `withTransaction` (fixes TOCTOU); verify target role exists and `is_active = TRUE` on create/role-change; add self-demotion guard; revoke target user's sessions when `role` changes (with audit log noting `sessionsRevoked`); add `GET /:id/permissions` returning effective permissions (and `isAdminWildcard: true` note for `admin`); move session-revocation audit logs into transactions or propagate failures.
- `server/repositories/adminUserRepository.ts`: add `getAdminUserByIdForUpdate(client, userId)` and keep parameterized SQL queries.
- `server/repositories/sessionRepository.ts`: check `r.is_active = TRUE` (or `LEFT JOIN roles r ON r.code = u.role`) on login/session validation so deactivated roles cannot continue accessing APIs (while keeping `admin` protected from deactivation).
- `server/lib/accessControl.ts`: confirm custom roles resolve predictably with default-deny ownership checks (never widening student/parent access).

### Frontend
- `src/components/admin/RolesPermissionsView.tsx`: add Create Role modal, Edit Role modal (name & description for custom roles), Activate/Deactivate toggle (blocked for system roles and when active users are assigned unless reassigned), Delete button (only for unused custom roles), System/Custom & Active/Inactive labels, and show exact added/removed count confirmation before saving permission changes.
- `src/components/admin/UsersView.tsx`: load assignable roles dynamically from `GET /api/admin/roles` (showing active roles, marking inactive/system roles clearly); add **Effective Permissions** modal calling `GET /api/admin/users/:id/permissions`; warn before changing a user's role that their active sessions will be revoked.
- `src/lib/permissions.ts`: allow `formatRoleLabel(role, displayName?)` to prefer the role's DB `displayName` when available.

---

## 7. Recommended Implementation Sequence

1. **Part 2 — Database & Shared Schemas:** Add forward-only migration `021_custom_roles_rbac.sql` (relax `CHECK` constraints, add `roles` lifecycle columns, add `users.role` FK `ON DELETE RESTRICT`), update `shared/schemas/auth.ts` & `shared/schemas/admin.ts`, and update `server/db/verification.ts` expectations cleanly.
2. **Part 3 — Backend RBAC Service & Route Hardening:** Extend `rbacRepository.ts`, `adminUserRepository.ts`, `sessionRepository.ts`, `roles.routes.ts`, and `users.routes.ts` (custom role CRUD, `is_system` guards, delegation check, permission-diff audit logs, `FOR UPDATE` TOCTOU fix, self-demotion guard, session revocation on role change, `GET /users/:id/permissions`).
3. **Part 4 — Frontend Admin UI:** Update `RolesPermissionsView.tsx` and `UsersView.tsx` to load dynamic roles, support full custom role lifecycle, and display per-user effective permissions.
4. **Part 5 — Verification & Security Tests:** Write unit/contract tests covering custom role lifecycle, system-role protection, deletion block when assigned, delegation restrictions, self-demotion/last-admin guards, permission-diff audit payloads, session revocation on role change, and live `tsc`/`vite build`.

---

## 8. Dependencies & Limitations

- **Single-role model:** Existing schema stores a single `users.role` column rather than a `user_roles` junction table. Unless multi-role assignment per user is explicitly requested, extending the single-role model avoids destabilizing `ownershipScope.ts`, `accessControl.ts`, `dashboardService.ts`, and `finance*` services.
- **No PostgreSQL available in AI Studio:** Migration `021` creation, schema verification manifest updates, unit/contract tests, TypeScript checks, and production build can be verified here, while live execution of migration `021` and end-to-end DB tests must run against local PostgreSQL.
- **Historical `users.role` compatibility:** Before applying `021` on an existing database, confirm all existing `users.role` values are present in `roles(code)` (guaranteed by the existing 7-value `CHECK` constraints) and take a verified backup.
- **No React Router / no ORM:** All UI navigation stays inside `AppShell.tsx` state and all database access stays native `pg` parameterized SQL.
