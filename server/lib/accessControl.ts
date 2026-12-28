import type { UserRole } from '../../shared/schemas/auth.ts';
import type { ExportDataset } from '../../shared/schemas/settings.ts';

/**
 * Per-dataset module permissions required in addition to `reports.export` (SEC-03).
 */
export const EXPORT_DATASET_PERMISSIONS: Readonly<Record<ExportDataset, string>> = {
  students: 'students.read',
  staff: 'staff.read',
  invoices: 'finance.reports.read',
  payments: 'finance.reports.read',
  'library-books': 'library.reports.read',
  attendance: 'attendance.reports.read',
  'audit-logs': 'audit.read',
};

/**
 * Paths accessible while `user.mustChangePassword === true` (SEC-06).
 * Matched against `req.originalUrl` (query string stripped).
 */
const PASSWORD_CHANGE_ALLOWED_ROUTES: ReadonlyArray<{ method: string; path: string }> = [
  { method: 'GET', path: '/api/auth/session' },
  { method: 'POST', path: '/api/auth/change-password' },
  { method: 'POST', path: '/api/auth/logout' },
  { method: 'POST', path: '/api/auth/logout-all' },
  { method: 'GET', path: '/api/health/live' },
  { method: 'GET', path: '/api/health/ready' },
];

export function isAllowedDuringPasswordChange(method: string, originalUrl: string): boolean {
  const pathOnly = originalUrl.split('?')[0]?.replace(/\/+$/, '') || '/';
  const upperMethod = method.toUpperCase();
  return PASSWORD_CHANGE_ALLOWED_ROUTES.some(
    (entry) => entry.method === upperMethod && entry.path === pathOnly,
  );
}

/**
 * Roles permitted school-wide read access to student & guardian records (SEC-01).
 */
export const SCHOOL_WIDE_STUDENT_ROLES: ReadonlySet<UserRole> = new Set([
  'admin',
  'principal',
  'accountant',
  'staff',
]);

export function hasSchoolWideStudentAccess(role: UserRole): boolean {
  return SCHOOL_WIDE_STUDENT_ROLES.has(role);
}

/**
 * Roles permitted to inspect unpublished exam marks sheets, schedules, components, and history (SEC-02).
 */
export const EXAM_STAFF_ROLES: ReadonlySet<UserRole> = new Set([
  'admin',
  'principal',
  'teacher',
]);

export function canAccessRawExamData(role: UserRole, permissions: ReadonlyArray<string>): boolean {
  if (role === 'student' || role === 'parent') {
    return false;
  }
  return EXAM_STAFF_ROLES.has(role) || permissions.includes('exams.manage') || permissions.includes('exams.results.calculate');
}

/**
 * Roles permitted to read school-wide student/staff attendance sheets (SEC-04).
 */
export function canAccessStudentAttendanceSheet(role: UserRole, permissions: ReadonlyArray<string>): boolean {
  if (role === 'student' || role === 'parent') {
    return false;
  }
  if (role === 'admin' || role === 'principal') {
    return true;
  }
  return (
    role === 'teacher' ||
    permissions.includes('attendance.students.manage') ||
    permissions.includes('attendance.reports.read')
  );
}

export function canAccessStaffAttendanceSheet(role: UserRole, permissions: ReadonlyArray<string>): boolean {
  if (role === 'student' || role === 'parent') {
    return false;
  }
  if (role === 'admin' || role === 'principal') {
    return true;
  }
  return (
    permissions.includes('attendance.staff.manage') ||
    permissions.includes('attendance.reports.read')
  );
}

/**
 * Roles permitted to read section student rosters (SEC-05).
 */
export function canAccessSectionRoster(role: UserRole, permissions: ReadonlyArray<string>): boolean {
  if (role === 'student' || role === 'parent') {
    return false;
  }
  if (role === 'admin' || role === 'principal' || role === 'teacher') {
    return true;
  }
  return permissions.includes('academics.classes.manage') || permissions.includes('academics.placements.manage');
}

/**
 * Roles permitted to inspect library procurement cost (`purchase_price`) or all-class fee structures (SEC-15).
 */
export function canViewLibraryPurchasePrice(role: UserRole, permissions: ReadonlyArray<string>): boolean {
  if (role === 'student' || role === 'parent') return false;
  return role === 'admin' || role === 'principal' || permissions.includes('library.inventory.manage');
}

export function canViewAllFeeStructures(role: UserRole, permissions: ReadonlyArray<string>): boolean {
  if (role === 'student' || role === 'parent') return false;
  return (
    role === 'admin' ||
    role === 'principal' ||
    role === 'accountant' ||
    permissions.includes('finance.structures.manage') ||
    permissions.includes('finance.invoices.manage') ||
    permissions.includes('finance.reports.read')
  );
}
