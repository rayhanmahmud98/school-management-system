# SCHOOL MONITOR — PRODUCTION READINESS ASSESSMENT

**Overall Verdict: `NO-GO FOR PRODUCTION`**

All code-level critical security, authorization, transaction, concurrency, monetary-precision, and UI integration defects authorized for Stage 5 have been remediated and pass TypeScript typechecking, production Vite/server bundling, 14/14 unit/static regression tests, and 37/37 unauthenticated/CSRF Playwright API smoke tests.

However, **the application MUST NOT be deployed to production yet** because runtime database and browser verification remain blocked and key feature-level decisions remain open.

## 1. Mandatory Release Gates Before Go-Live

| Gate | Status | Action Required |
| --- | --- | --- |
| Provision PostgreSQL 15+ (staging & production) | `BLOCKED BY ENVIRONMENT` | Configure `DATABASE_URL` or `PGHOST`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`, TLS, automated backups, and point-in-time recovery. |
| Execute migrations `001`–`013` on clean & existing DB snapshots | `BLOCKED BY ENVIRONMENT` | Run `npm run db:migrate`, verify checksums, verify `013` triggers (`trg_finance_ledger_immutable`, `trg_audit_logs_immutable`) and `CHECK` constraints (`VALIDATE CONSTRAINT` after auditing existing data). |
| Run full DB-backed integration & concurrency tests | `BLOCKED BY ENVIRONMENT` | Verify student/parent IDOR denial, teacher assignment scoping, `mustChangePassword` lock, shared-vehicle capacity under parallel requests, bulk invoicing under parallel requests, payment/waiver/reversal ledger balance, and library fine settlement sync. |
| Run Playwright Chromium E2E tests | `BLOCKED BY ENVIRONMENT` | Run in CI/staging with matching Playwright Chromium revision (`1260`) to verify shell rendering, forced password change modal, Finance currency symbol formatting, and Library/Transport inline confirmation flows. |
| Multi-instance rate-limit backing store | `REQUIRES NEW FEATURE DEVELOPMENT` | Current `AuthRateLimiter` is in-memory per process; move to Redis or PostgreSQL before running multiple horizontal replicas. |
| Stakeholder sign-off on Finance 38-item matrix | `REQUIRES NEW FEATURE DEVELOPMENT` | Decide whether to ship current single-invoice/payment/waiver ledger or fund a separate phase for wallets, multi-category allocations, dual receipts, accounts/transfers, expense vouchers, reconciliation, and maker/checker approvals. |
| Async search pickers (`FUNC-02`) & Self-service portals (`FUNC-06`) | `REQUIRES NEW FEATURE DEVELOPMENT` | Plan phased rollout if school exceeds 100 active records per dropdown or requires dedicated student/parent portal screens. |
| Master specification sign-off | `NOT FOUND IN PROJECT` | Provide original master specification for final acceptance reconciliation if strict contractual sign-off is required. |

## 2. Production Security & Operational Checklist (Pre-Deploy)

- Set `NODE_ENV=production`, strong `SESSION_SECRET` / cookie `Secure` flag behind HTTPS reverse proxy, and strict `TRUST_PROXY` configuration matching the load balancer hop count.
- Confirm readiness endpoint (`/api/health/ready`) returns sanitized error messages in production (verified in code).
- Configure real external SMS/email providers and retry/dead-letter queue monitoring outside request-response DB transactions.
- Verify no seeded default admin credentials remain active; enforce first-login password rotation (now enforced server-side in `requireAuth`).
- Perform backup-restore drill and verify `audit_logs` / `finance_ledger_entries` cannot be altered or deleted by the application DB role.
