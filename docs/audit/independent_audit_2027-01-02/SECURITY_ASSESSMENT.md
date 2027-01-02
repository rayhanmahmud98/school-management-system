# SCHOOL MONITOR — Security & RBAC Assessment

- **Audit Date:** 2027-01-02
- **Category Score:** **`64 / 100`**
- **Evidence Coverage:** **`42%`** (Strong static code/config/dependency inspection; **live auth, IDOR, session, and penetration testing = `NOT TESTED`** due to unavailable PostgreSQL.)
- **Reference Baseline:** OWASP ASVS L2 control categories (provisional; `software audit.md` v3.3 was not present in the workspace).
- **Disclosure Note:** No exploit payloads, credentials, tokens, or sensitive values are reproduced here.

---

## 1. Verified Strong Controls (Static Evidence)

| Domain | Control Verified | Location |
|---|---|---|
| Passwords | `scrypt` with random 16-byte salt, 64-byte derived key, `crypto.timingSafeEqual`, dummy-hash mitigation for unknown accounts | `server/lib/password.ts`, `server/routes/auth.routes.ts:185-186` |
| Sessions | 32-byte random `base64url` opaque token, SHA-256 hashed in DB, rotation + revocation of sibling sessions on password change | `server/lib/session.ts`, `server/routes/auth.routes.ts:346-356` |
| Auth & Mandatory Password Change | `requireAuth` validates active session, loads live `role_permissions` on every request, blocks access with `403 PASSWORD_CHANGE_REQUIRED` until temporary password changed | `server/middleware/auth.ts:17-58` |
| CSRF Protection | Enforced globally on `/api` for non-safe methods via `Origin` host match (or CORS allowlist) or `X-Requested-With: XMLHttpRequest` | `server/app.ts:66`, `server/middleware/csrf.ts` |
| CORS | Disabled by default (same-origin); strict origin allowlist when configured (never wildcard with credentials) | `server/app.ts:31-47` |
| Input Validation | Zod schemas on routes/env (`validate`, `parseWithZod`); `express.json({ limit: '1mb' })` default with explicit route-scoped limits (`4mb`/`8mb`/`12mb`) for base64/CSV routes | `server/middleware/validate.ts`, `server/app.ts:49-62`, route files |
| File Upload Validation | Strict linear-time base64 decoding, binary magic-byte sniffing, MIME-vs-magic check, extension match, filename sanitization, byte-size caps (`2 MB`/`5 MB`/`8 MB`) | `server/lib/uploadValidation.ts` |
| CSV Export Safety | Formula-injection neutralization (`^[=+\-@\t\r]` prefixed with `'`) + RFC 4180 quoting in shared `buildCsv()` | `server/lib/csvExport.ts`, `reports.routes.ts`, `financeReports.routes.ts` |
| Dangerous Sinks & Secrets | Zero `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `eval`, `new Function`, `child_process`, `exec`/`spawn`, hardcoded API keys/passwords | Static grep scan across `server/`, `src/`, `shared/` |
| Dependency Security | `bun audit v1.4.5` checked **230 packages** → **0 vulnerabilities** | Live CLI run on 2027-01-02 |
| Finance Cutover Guard | `LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED` unset; helper requires exact string `'true'` | `server/lib/legacyCutover.ts:984-987`, `server/config/env.ts:26` |
| Route Mounting Hygiene | All 7 finance sub-routers (`accounting`, `legacyCutover`, `paymentImports`, `reconciliation`, `reports`, `transferExpense`, `walletRefund`) mounted after `financeRouter.use(requireAuth)` | `server/routes/finance.routes.ts:78,480-496` |

---

## 2. Security Gaps & Confirmed Findings

| Finding | Severity | Summary |
|---|---|---|
| `F-01` | CRITICAL (Blocked) | Zero live runtime authentication, session, RBAC, or cross-role IDOR verification against PostgreSQL. |
| `F-03` | HIGH | Missing `Content-Security-Policy`, `Strict-Transport-Security` (prod), and framing policy (`X-Frame-Options` / CSP `frame-ancestors`) in `server/app.ts:16-28`. Note: preview embeds in an iframe, so production vs. preview framing policies must be carefully separated. |
| `F-04` | HIGH | `PGSSLMODE` defaults to `'disable'` with no `NODE_ENV=production` guard (`server/config/env.ts:15`); `'require'` disables cert verification (`rejectUnauthorized: false`, `server/db/pool.ts:14-15`). |
| `F-07` | HIGH | `AuthRateLimiter` (`server/lib/rateLimit.ts`) is in-memory per process; restarts reset limits and multi-instance scaling splits counters. |
| `F-08` | HIGH | RBAC & audit gaps: (a) hardcoded 7-role CHECK & no FK `users.role -> roles(code)`, (b) TOCTOU pre-tx reads in `admin/users.routes.ts:130,206,280`, (c) swallowed audit write failures on admin session revocation (`admin/users.routes.ts:377,415`), (d) `role_permissions_updated` logs only count without added/removed diff (`admin/roles.routes.ts:92`), (e) no session revocation on role change, (f) no explicit admin self-demotion guard when ≥2 active admins exist, (g) no custom role CRUD. |
| `F-12` | MEDIUM | `vite.config.ts:16` generates frontend source maps (`sourcemap: true`) in production builds. |
| `F-15` | MEDIUM | Session cookies hardcode `secure: true; sameSite: 'none'; partitioned: true` (`server/lib/session.ts:17-25`), breaking non-`localhost` plain-HTTP local environments. |
| `F-20` | LOW | `server/db/pool.ts:136,312` uses `console.error` and returns raw schema-inspection `error.message` on unexpected failures. |
| `F-21` | LOW | `server/lib/logger.ts` lacks secret/PII redaction rules. |
| `F-22` | LOW | `scrypt` parameters are not embedded in the stored hash format (`server/lib/password.ts:10-11`). |

---

## 3. OWASP ASVS L2 Reference Coverage Summary

| Area | Static Status | Runtime Status | Notes |
|---|---|---|---|
| Architecture & Threat Modeling | `PARTIAL` | `UNVERIFIED` | Clean layering; no `SECURITY.md` or formal threat model. |
| Authentication | `IMPLEMENTED` | `UNVERIFIED` | Strong `scrypt`, dummy-hash timing mitigation, rate limits (in-memory only). |
| Session Management | `IMPLEMENTED` | `UNVERIFIED` | Hashed tokens, rotation on password change, no revocation on role change. |
| Access Control / RBAC | `PARTIAL` | `UNVERIFIED` | `130` permissions seeded; `requirePermission` enforced; wildcard `role === 'admin'`; custom roles & `F-08` items open. |
| Input Validation & Output Encoding | `IMPLEMENTED` | `UNVERIFIED` | Zod validation, parameterized SQL, safe React bindings, CSV neutralization. |
| Cryptography & TLS | `PARTIAL` | `UNVERIFIED` | Good hashing/CSPRNG; DB TLS default weak (`F-04`), HSTS missing (`F-03`). |
| Error Handling & Logging | `PARTIAL` | `UNVERIFIED` | Centralized JSON error handler; `pool.ts` edge leak (`F-20`), no logger redaction (`F-21`), swallowed revocation audit errors (`F-08`). |
| Files & Uploads | `IMPLEMENTED` | `UNVERIFIED` | Magic-byte validation + extension match + explicit parser limits; DB-stored. |
| HTTP Security Headers & CORS | `PARTIAL` | `UNVERIFIED` | Strict CORS allowlist, `nosniff`, `Referrer-Policy`, `Permissions-Policy`; missing CSP, HSTS, framing policy (`F-03`). |
| Dependency Hygiene | `PASS` | `N/A` | `bun audit` 230 packages, 0 vulnerabilities. |

---

## 4. Notable Verified Design Trade-Offs

- `GET /api/settings` (`server/routes/settings.routes.ts:12`) requires authentication (`requireAuth`) but not `settings.read` — allowing authenticated students/parents/staff to fetch school branding, timezone, and currency settings for UI rendering. Confirm against stakeholder privacy policy whether address/phone/email fields belong on the authenticated shared payload.
- `server/lib/errors.ts:65-71` maps PostgreSQL `55000` (trigger state conflicts) to HTTP `409` with `error.message` verbatim — acceptable if triggers only emit user-safe messages; verify during real-DB testing.
