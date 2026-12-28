-- Module 12 / Stage 5: Additive Integrity, Ledger Immutability & RBAC Hardening.
-- Forward-only migration: does NOT rewrite any previously applied migration (001–012).
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- 1. Explicitly grant reports.export to admin role for RBAC parity (DB-14).
INSERT INTO role_permissions (role_code, permission_code)
VALUES ('admin', 'reports.export')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Revoke overly broad student/attendance read grants from parent/student roles
--    (routes also enforce strict ownership scoping regardless of grants — SEC-01, SEC-04).
DELETE FROM role_permissions
WHERE (role_code = 'parent' AND permission_code IN ('students.read', 'attendance.read'))
   OR (role_code = 'student' AND permission_code = 'attendance.read');

-- 3. Reconcile academic_years active-year index with school_settings.allow_multiple_active_academic_years (DB-06).
--    Policy enforcement (single vs. multiple active years) now runs transactionally under advisory lock
--    in server/services/academicsService.ts reading school_settings.allow_multiple_active_academic_years.
--    Note: Only the index definition changes; no table, column, or row data is removed.
DROP INDEX IF EXISTS idx_academic_years_single_active;
CREATE INDEX IF NOT EXISTS idx_academic_years_active
  ON academic_years (is_active)
  WHERE is_active = TRUE;

-- 4. Append-only immutability trigger on finance_ledger_entries (DB-02 partial protection).
CREATE OR REPLACE FUNCTION prevent_finance_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'finance_ledger_entries is append-only; % operations are forbidden.', TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_finance_ledger_immutable ON finance_ledger_entries;
CREATE TRIGGER trg_finance_ledger_immutable
  BEFORE UPDATE OR DELETE ON finance_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_finance_ledger_mutation();

-- 5. Single-sided nonzero debit/credit CHECK on finance_ledger_entries (DB-02).
--    Added as NOT VALID so pre-existing rows (e.g. legacy 0.00 cancel entries) do not break migration;
--    validate after inspecting existing ledger rows in staging/production.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'finance_ledger_single_sided_nonzero'
      AND conrelid = 'finance_ledger_entries'::regclass
  ) THEN
    ALTER TABLE finance_ledger_entries
      ADD CONSTRAINT finance_ledger_single_sided_nonzero
      CHECK (
        (debit_amount > 0 AND credit_amount = 0)
        OR (credit_amount > 0 AND debit_amount = 0)
      ) NOT VALID;
  END IF;
END $$;

-- 6. Append-only immutability trigger on audit_logs (DB-20).
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; % operations are forbidden.', TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
