import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  canAccessRawExamData,
  canAccessSectionRoster,
  canAccessStaffAttendanceSheet,
  canAccessStudentAttendanceSheet,
  canViewAllFeeStructures,
  canViewLibraryPurchasePrice,
  EXPORT_DATASET_PERMISSIONS,
  hasSchoolWideStudentAccess,
  isAllowedDuringPasswordChange,
} from './accessControl.ts';

test('EXPORT_DATASET_PERMISSIONS maps every export dataset to a module permission (SEC-03)', () => {
  assert.equal(EXPORT_DATASET_PERMISSIONS.students, 'students.read');
  assert.equal(EXPORT_DATASET_PERMISSIONS.staff, 'staff.read');
  assert.equal(EXPORT_DATASET_PERMISSIONS.invoices, 'finance.reports.read');
  assert.equal(EXPORT_DATASET_PERMISSIONS.payments, 'finance.reports.read');
  assert.equal(EXPORT_DATASET_PERMISSIONS['library-books'], 'library.reports.read');
  assert.equal(EXPORT_DATASET_PERMISSIONS.attendance, 'attendance.reports.read');
  assert.equal(EXPORT_DATASET_PERMISSIONS['audit-logs'], 'audit.read');
});

test('isAllowedDuringPasswordChange strictly allowlists only auth/health endpoints (SEC-06)', () => {
  assert.equal(isAllowedDuringPasswordChange('GET', '/api/auth/session'), true);
  assert.equal(isAllowedDuringPasswordChange('POST', '/api/auth/change-password'), true);
  assert.equal(isAllowedDuringPasswordChange('POST', '/api/auth/logout'), true);
  assert.equal(isAllowedDuringPasswordChange('GET', '/api/health/live'), true);
  assert.equal(isAllowedDuringPasswordChange('GET', '/api/students'), false);
  assert.equal(isAllowedDuringPasswordChange('GET', '/api/finance/invoices'), false);
  assert.equal(isAllowedDuringPasswordChange('POST', '/api/auth/session'), false);
});

test('role and permission guards block student/parent from privileged data (SEC-01, SEC-02, SEC-04, SEC-05, SEC-15)', () => {
  assert.equal(hasSchoolWideStudentAccess('admin'), true);
  assert.equal(hasSchoolWideStudentAccess('teacher'), false);
  assert.equal(hasSchoolWideStudentAccess('student'), false);
  assert.equal(hasSchoolWideStudentAccess('parent'), false);

  assert.equal(canAccessRawExamData('student', ['exams.read']), false);
  assert.equal(canAccessRawExamData('parent', ['exams.read']), false);
  assert.equal(canAccessRawExamData('teacher', ['exams.read']), true);

  assert.equal(canAccessStudentAttendanceSheet('student', ['attendance.read']), false);
  assert.equal(canAccessStudentAttendanceSheet('parent', ['attendance.read']), false);
  assert.equal(canAccessStudentAttendanceSheet('teacher', ['attendance.read']), true);

  assert.equal(canAccessStaffAttendanceSheet('teacher', ['attendance.read']), false);
  assert.equal(canAccessStaffAttendanceSheet('admin', []), true);

  assert.equal(canAccessSectionRoster('student', ['academics.read']), false);
  assert.equal(canAccessSectionRoster('parent', ['academics.read']), false);
  assert.equal(canAccessSectionRoster('teacher', []), true);

  assert.equal(canViewLibraryPurchasePrice('student', ['library.read']), false);
  assert.equal(canViewLibraryPurchasePrice('parent', ['library.read']), false);
  assert.equal(canViewLibraryPurchasePrice('admin', []), true);

  assert.equal(canViewAllFeeStructures('student', ['finance.read']), false);
  assert.equal(canViewAllFeeStructures('parent', ['finance.read']), false);
  assert.equal(canViewAllFeeStructures('accountant', []), true);
});

test('static regression checks: reports is_active fix, migrate advisory lock, and forward migration 013', async () => {
  const root = process.cwd();
  const reportsSql = await fs.readFile(path.join(root, 'server/routes/reports.routes.ts'), 'utf-8');
  assert.equal(reportsSql.includes('is_current'), false, 'reports.routes.ts must not query nonexistent academic_years.is_current');
  assert.equal(reportsSql.includes('is_active'), true);

  const migrateSrc = await fs.readFile(path.join(root, 'server/db/migrate.ts'), 'utf-8');
  assert.equal(migrateSrc.includes('pg_advisory_lock'), true);
  assert.equal(migrateSrc.includes('pg_advisory_unlock'), true);
  assert.equal(migrateSrc.includes('Duplicate migration version prefix'), true);

  const m013 = await fs.readFile(
    path.join(root, 'server/db/migrations/013_stage5_integrity_and_rbac_hardening.sql'),
    'utf-8',
  );
  assert.equal(m013.includes('trg_finance_ledger_immutable'), true);
  assert.equal(m013.includes('trg_audit_logs_immutable'), true);
  assert.equal(m013.includes('reports.export'), true);
});
