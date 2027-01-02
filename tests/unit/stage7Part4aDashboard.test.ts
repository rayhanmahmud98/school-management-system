import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';
import {
  DEFAULT_DASHBOARD_CURRENCY_CODE,
  DEFAULT_DASHBOARD_CURRENCY_SYMBOL,
  DEFAULT_DASHBOARD_TIMEZONE,
  computeStaffAttendanceRate,
  computeStudentAttendanceRate,
  resolveDashboardAccess,
  sanitizeTimezone,
} from '../../server/services/dashboardService.ts';
import {
  DEFAULT_DASHBOARD_CURRENCY,
  DEFAULT_DASHBOARD_TIMEZONE as CLIENT_DEFAULT_TZ,
  canNavigateToTarget,
  computeBarWidthPercent,
  formatActivityCategoryLabel,
  formatAttendanceRate,
  formatAttendanceStatusLabel,
  formatDashboardDate,
  formatDashboardDateTime,
  formatDashboardError,
  formatDashboardMoney,
  getRoleDashboardSubtitle,
  resolveNotificationNavTarget,
} from '../../src/components/dashboardHelpers.ts';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makeUser(role: AuthenticatedUser['role'], permissions: string[]): AuthenticatedUser {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    email: `${role}@school.test`,
    fullName: `Test ${role}`,
    role,
    permissions,
    isActive: true,
    mustChangePassword: false,
    lastLoginAt: null,
  };
}

// 1. Dashboard API integration contract (new endpoint, existing /overview preserved)
test('Stage 7 Part 4A #1: GET /api/reports/dashboard is mounted under requireAuth without duplicating /overview', () => {
  const routes = readProjectFile('server/routes/reports.routes.ts');
  assert.match(routes, /reportsRouter\.use\(requireAuth\)/);
  assert.match(routes, /reportsRouter\.get\('\/dashboard',\s*async/);
  assert.match(routes, /getDashboardData\(/);
  assert.match(routes, /reportsRouter\.get\('\/overview',\s*requirePermission\('reports\.read'\)/);
  const overview = readProjectFile('src/components/OverviewView.tsx');
  assert.match(overview, /\/api\/reports\/dashboard/);
  assert.match(overview, /\/api\/communications\/notifications/);
  assert.match(overview, /\/api\/communications\/notifications\/\$\{notification\.id\}\/read/);
  assert.match(overview, /\/api\/communications\/notifications\/read-all/);
});

// 2. KPI rendering & BDT/Asia/Dhaka formatting defaults
test('Stage 7 Part 4A #2: Defaults to BDT and Asia/Dhaka with BigInt minor-unit money formatting', () => {
  assert.equal(DEFAULT_DASHBOARD_CURRENCY_CODE, 'BDT');
  assert.equal(DEFAULT_DASHBOARD_CURRENCY_SYMBOL, '৳');
  assert.equal(DEFAULT_DASHBOARD_TIMEZONE, 'Asia/Dhaka');
  assert.equal(DEFAULT_DASHBOARD_CURRENCY, 'BDT');
  assert.equal(CLIENT_DEFAULT_TZ, 'Asia/Dhaka');

  assert.equal(formatDashboardMoney('12500.50'), '৳12,500.50');
  assert.equal(formatDashboardMoney('999999999999.99'), '৳999,999,999,999.99');
  assert.equal(formatDashboardMoney('10.005'), '৳10.01');
  assert.equal(formatDashboardMoney('-250.5'), '-৳250.50');
  assert.equal(formatDashboardMoney('100', 'USD', '$'), '$100.00');
  assert.equal(formatDashboardMoney('invalid', 'BDT', '৳'), '৳0.00 BDT');

  assert.equal(sanitizeTimezone('Asia/Dhaka'), 'Asia/Dhaka');
  assert.equal(sanitizeTimezone('Invalid/Zone'), 'Asia/Dhaka');
  assert.equal(sanitizeTimezone('Asia/Dhaka; DROP TABLE users'), 'Asia/Dhaka');
  assert.equal(formatDashboardDate('2027-01-15', 'Asia/Dhaka'), '15 Jan 2027');
  assert.match(formatDashboardDateTime('2027-01-15T06:00:00Z', 'Asia/Dhaka'), /12:00/);
});

// 3. Attendance summary math & bar width helper
test('Stage 7 Part 4A #3: Student and staff attendance rates match repository formulas', () => {
  assert.equal(computeStudentAttendanceRate(0, 0, 0), null);
  assert.equal(computeStudentAttendanceRate(18, 2, 25), 80);
  assert.equal(computeStudentAttendanceRate(19, 1, 30), 66.7);

  assert.equal(computeStaffAttendanceRate(0, 0, 0, 0), null);
  assert.equal(computeStaffAttendanceRate(8, 1, 1, 10), 95);

  assert.equal(formatAttendanceRate(null), '—');
  assert.equal(formatAttendanceRate(92.5), '92.5%');
  assert.equal(formatAttendanceStatusLabel('half_day'), 'Half Day');
  assert.equal(formatAttendanceStatusLabel(null), 'Not marked');

  assert.equal(computeBarWidthPercent(0, 10), 0);
  assert.equal(computeBarWidthPercent(5, 0), 0);
  assert.equal(computeBarWidthPercent(15, 10), 100);
  assert.equal(computeBarWidthPercent(25, 100), 25);
});

// 4. Financial summary strict separation (legacy_unposted vs gl_posted)
test('Stage 7 Part 4A #4: Separates legacy_unposted and gl_posted financial metrics explicitly', () => {
  const service = readProjectFile('server/services/dashboardService.ts');
  assert.match(service, /accounting_status IN \('legacy_unposted', 'gl_posted'\)/);
  assert.match(service, /GROUP BY accounting_status/);
  assert.match(service, /finance_approval_requests WHERE status = 'pending'/);
  assert.match(service, /legacyUnposted,/);
  assert.match(service, /glPosted,/);

  const overview = readProjectFile('src/components/OverviewView.tsx');
  assert.match(overview, /Source: legacy_unposted/);
  assert.match(overview, /Source: gl_posted/);
  assert.match(overview, /strictly separated and never combined/);
});

// 5. Role-specific dashboard visibility (all 6 roles)
test('Stage 7 Part 4A #5: Role-specific access plans isolate executive, accountant, teacher, student, parent, and staff views', () => {
  const admin = resolveDashboardAccess({ userId: 'u1', role: 'admin', permissions: [] });
  assert.equal(admin.roleView, 'executive');
  assert.equal(admin.canViewSchoolStudents, true);
  assert.equal(admin.canViewSchoolStaff, true);
  assert.equal(admin.canViewSchoolFinance, true);
  assert.equal(admin.canViewAuditActivity, true);
  assert.equal(admin.canViewPersonalStudents, false);

  const principal = resolveDashboardAccess({ userId: 'u2', role: 'principal', permissions: ['reports.read'] });
  assert.equal(principal.roleView, 'executive');
  assert.equal(principal.canViewSchoolStudents, true);
  assert.equal(principal.canViewSchoolFinance, true);
  assert.equal(principal.canViewAuditActivity, false);

  const accountant = resolveDashboardAccess({ userId: 'u3', role: 'accountant', permissions: ['finance.read', 'finance.reports.read'] });
  assert.equal(accountant.roleView, 'accountant');
  assert.equal(accountant.canViewSchoolFinance, true);
  assert.equal(accountant.canViewPaymentsActivity, true);
  assert.equal(accountant.canViewSchoolStudents, false);
  assert.equal(accountant.canViewAuditActivity, false);

  const teacher = resolveDashboardAccess({ userId: 'u4', role: 'teacher', permissions: ['academics.read', 'attendance.read', 'exams.read'] });
  assert.equal(teacher.roleView, 'teacher');
  assert.equal(teacher.canViewTeacherScope, true);
  assert.equal(teacher.canViewOwnStaffAttendance, true);
  assert.equal(teacher.canViewSchoolFinance, false);
  assert.equal(teacher.canViewSchoolStudents, false);
  assert.equal(teacher.canViewAuditActivity, false);

  const student = resolveDashboardAccess({ userId: 'u5', role: 'student', permissions: ['finance.read', 'exams.read', 'attendance.read'] });
  assert.equal(student.roleView, 'student');
  assert.equal(student.canViewPersonalStudents, true);
  assert.equal(student.canViewSchoolFinance, false);
  assert.equal(student.canViewSchoolStudents, false);
  assert.equal(student.canViewSchoolStaff, false);
  assert.equal(student.canViewAuditActivity, false);
  assert.equal(student.canViewExamsActivity, false);

  const parent = resolveDashboardAccess({ userId: 'u6', role: 'parent', permissions: ['finance.read', 'exams.read', 'attendance.read'] });
  assert.equal(parent.roleView, 'parent');
  assert.equal(parent.canViewPersonalStudents, true);
  assert.equal(parent.canViewSchoolFinance, false);
  assert.equal(parent.canViewSchoolStudents, false);
  assert.equal(parent.canViewAuditActivity, false);

  const staff = resolveDashboardAccess({ userId: 'u7', role: 'staff', permissions: [] });
  assert.equal(staff.roleView, 'staff');
  assert.equal(staff.canViewOwnStaffAttendance, true);
  assert.equal(staff.canViewSchoolFinance, false);
  assert.equal(staff.canViewAuditActivity, false);
  assert.equal(staff.canViewSchoolStudents, false);

  assert.match(getRoleDashboardSubtitle('teacher'), /Assigned classes/);
  assert.match(getRoleDashboardSubtitle('parent'), /Linked children/);
  assert.match(getRoleDashboardSubtitle('accountant'), /accounting basis split/);
});

// 6. Permission restrictions (no privilege escalation via bare finance.read / reports)
test('Stage 7 Part 4A #6: Enforces server-side audit gating and published-only exam results for students/parents', () => {
  const service = readProjectFile('server/services/dashboardService.ts');
  assert.match(service, /canViewAuditActivity:\s*hasPerm\(actor,\s*'audit\.read'\)/);
  assert.match(service, /if \(access\.canViewAuditActivity\)/);
  assert.match(service, /AND ex\.status = 'published'/);
  assert.match(service, /s\.user_id = \$1/);
  assert.match(service, /g\.user_id = \$1/);

  const staffBareFinance = resolveDashboardAccess({ userId: 'u8', role: 'staff', permissions: ['finance.read'] });
  assert.equal(staffBareFinance.canViewSchoolFinance, false);
  assert.equal(staffBareFinance.canViewPaymentsActivity, false);

  const studentUser = makeUser('student', ['exams.read', 'attendance.read']);
  assert.equal(canNavigateToTarget('audit', studentUser), false);
  assert.equal(canNavigateToTarget('finance', studentUser), false);
  assert.equal(canNavigateToTarget('communications', studentUser), true);
});

// 7. Recent activity mapping & safe rendering (no dangerouslySetInnerHTML)
test('Stage 7 Part 4A #7: Activity categories map cleanly and UI avoids unsafe HTML injection', () => {
  assert.equal(formatActivityCategoryLabel('admission'), 'Admission');
  assert.equal(formatActivityCategoryLabel('payment'), 'Payment');
  assert.equal(formatActivityCategoryLabel('attendance'), 'Attendance');
  assert.equal(formatActivityCategoryLabel('exam'), 'Examination');
  assert.equal(formatActivityCategoryLabel('announcement'), 'Announcement');
  assert.equal(formatActivityCategoryLabel('audit'), 'Audit');

  const overview = readProjectFile('src/components/OverviewView.tsx');
  assert.doesNotMatch(overview, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(overview, /FOUNDATION_ITEMS/);
  assert.doesNotMatch(overview, /UPCOMING_PHASES/);
  assert.match(overview, /dashboard\.recentActivities\.map/);
});

// 8. Notification rendering & permission-checked target navigation
test('Stage 7 Part 4A #8: Notification navigation respects user permissions', () => {
  const financeUser = makeUser('accountant', ['finance.read']);
  assert.equal(
    resolveNotificationNavTarget({ notification_type: 'system', reference_type: 'finance_invoice' }, financeUser),
    'finance',
  );
  assert.equal(
    resolveNotificationNavTarget({ notification_type: 'exam_notice', reference_type: 'exam' }, financeUser),
    'communications',
  );

  const studentUser = makeUser('student', ['exams.read', 'attendance.read']);
  assert.equal(
    resolveNotificationNavTarget({ notification_type: 'exam_notice', reference_type: 'exam' }, studentUser),
    'exams',
  );
  assert.equal(
    resolveNotificationNavTarget({ notification_type: 'system', reference_type: 'payment' }, studentUser),
    'overview',
  );
  assert.equal(
    resolveNotificationNavTarget({ notification_type: 'announcement', reference_type: 'announcement' }, studentUser),
    'communications',
  );
});

// 9. Loading skeleton state
test('Stage 7 Part 4A #9: Renders accessible loading skeleton while fetching dashboard data', () => {
  const overview = readProjectFile('src/components/OverviewView.tsx');
  assert.match(overview, /function DashboardSkeleton/);
  assert.match(overview, /aria-busy="true"/);
  assert.match(overview, /animate-pulse/);
  assert.match(overview, /if \(loading\)/);
});

// 10. Empty states across all operational panels
test('Stage 7 Part 4A #10: Renders honest empty states when backend returns zero rows', () => {
  const overview = readProjectFile('src/components/OverviewView.tsx');
  assert.match(overview, /No student attendance has been marked for today yet\./);
  assert.match(overview, /No staff attendance has been recorded for today yet\./);
  assert.match(overview, /No active classes with enrolled students yet\./);
  assert.match(overview, /No upcoming examinations scheduled\./);
  assert.match(overview, /No recent activities found\./);
  assert.match(overview, /No notifications in your inbox\./);
  assert.match(overview, /No upcoming calendar events\./);
});

// 11. API failure & safe error formatting
test('Stage 7 Part 4A #11: Formats API errors safely and isolates notification errors from main dashboard', () => {
  assert.equal(formatDashboardError(new Error('Database unavailable')), 'Database unavailable');
  assert.equal(formatDashboardError('unknown'), 'Unable to load dashboard data. Please try again.');
  assert.equal(formatDashboardError(new Error('   ')), 'Unable to load dashboard data. Please try again.');

  const overview = readProjectFile('src/components/OverviewView.tsx');
  assert.match(overview, /Promise\.allSettled/);
  assert.match(overview, /role="alert"/);
  assert.match(overview, /Unable to load dashboard data/);
  assert.match(overview, /notificationsError/);
});

// 12. Retry control & AppShell wiring + migrations untouched
test('Stage 7 Part 4A #12: Includes Retry/Refresh controls, AppShell navigation callback, and leaves migrations untouched', () => {
  const overview = readProjectFile('src/components/OverviewView.tsx');
  assert.match(overview, />[\s\n]*Retry[\s\n]*<\/button>/);
  assert.match(overview, /Refresh/);

  const appShell = readProjectFile('src/components/AppShell.tsx');
  assert.match(appShell, /<OverviewView[\s\S]*onNavigate=/);
  assert.match(appShell, /allNavItems\.some\(\(item\) => item\.key === target\)/);

  const migrationsDir = path.resolve(process.cwd(), 'server/db/migrations');
  const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(migrationFiles.length, 20);
  assert.ok(migrationFiles[0]?.startsWith('001_'));
  assert.ok(migrationFiles[19]?.startsWith('020_'));
});
