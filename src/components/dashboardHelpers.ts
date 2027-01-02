import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';
import type {
  DashboardActivityCategory,
  DashboardNavTarget,
  DashboardNotificationItem,
  DashboardRoleView,
} from '../../shared/schemas/dashboard.ts';
import { can } from '../lib/permissions.ts';

export const DEFAULT_DASHBOARD_CURRENCY = 'BDT';
export const DEFAULT_DASHBOARD_CURRENCY_SYMBOL = '৳';
export const DEFAULT_DASHBOARD_TIMEZONE = 'Asia/Dhaka';

/**
 * Formats a decimal monetary string (e.g. "12500.50") using BigInt minor-unit arithmetic
 * to avoid IEEE-754 floating-point precision loss.
 */
export function formatDashboardMoney(
  rawAmount: string | number | null | undefined,
  currencyCode: string = DEFAULT_DASHBOARD_CURRENCY,
  currencySymbol?: string,
): string {
  const normalized = rawAmount === null || rawAmount === undefined ? '0' : String(rawAmount).trim();
  const safeCode = currencyCode.trim().toUpperCase() || DEFAULT_DASHBOARD_CURRENCY;
  const symbol = currencySymbol?.trim() || (safeCode === 'BDT' ? DEFAULT_DASHBOARD_CURRENCY_SYMBOL : '');

  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (!match) {
    return symbol ? `${symbol}0.00 ${safeCode}` : `0.00 ${safeCode}`;
  }

  const sign = match[1] === '-' ? '-' : '';
  const wholePart = BigInt(match[2] ?? '0');
  const fracRaw = match[3] ?? '';
  const paddedFrac = (fracRaw + '00').slice(0, 2);
  let minorUnits = wholePart * 100n + BigInt(paddedFrac);

  // Round half-up on the 3rd decimal digit if present.
  if (fracRaw.length > 2 && fracRaw[2]! >= '5') {
    minorUnits += 1n;
  }

  const absWhole = minorUnits / 100n;
  const absFrac = String(minorUnits % 100n).padStart(2, '0');
  const groupedWhole = absWhole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  if (symbol) {
    return `${sign}${symbol}${groupedWhole}.${absFrac}`;
  }
  return `${sign}${groupedWhole}.${absFrac} ${safeCode}`;
}

export function formatDashboardDateTime(
  iso: string | null | undefined,
  timezone: string = DEFAULT_DASHBOARD_TIMEZONE,
): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || DEFAULT_DASHBOARD_TIMEZONE,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: DEFAULT_DASHBOARD_TIMEZONE,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  }
}

export function formatDashboardDate(
  isoDate: string | null | undefined,
  timezone: string = DEFAULT_DASHBOARD_TIMEZONE,
): string {
  if (!isoDate) return '—';
  // Preserve pure YYYY-MM-DD calendar dates without timezone day-shift.
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    const [y, m, d] = isoDate.split('-').map(Number);
    const utcDate = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    }).format(utcDate);
  }
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || DEFAULT_DASHBOARD_TIMEZONE,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    }).format(date);
  } catch {
    return isoDate;
  }
}

export function computeBarWidthPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || value <= 0 || max <= 0) return 0;
  return Math.min(100, Math.round((value / max) * 1000) / 10);
}

export function formatAttendanceRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '—';
  return `${rate.toFixed(1)}%`;
}

export function getRoleDashboardSubtitle(roleView: DashboardRoleView): string {
  switch (roleView) {
    case 'executive':
      return 'Institution-wide operations, attendance, finance, and activity overview';
    case 'accountant':
      return 'Collections, receivables, accounting basis split, and pending approvals';
    case 'teacher':
      return 'Assigned classes, subjects, today’s roll call, and upcoming exams';
    case 'student':
      return 'Your attendance, published exam results, fee status, and school updates';
    case 'parent':
      return 'Linked children’s attendance, published results, fee status, and updates';
    case 'staff':
    default:
      return 'Your attendance summary, announcements, events, and authorized tools';
  }
}

export function formatActivityCategoryLabel(category: DashboardActivityCategory): string {
  switch (category) {
    case 'admission':
      return 'Admission';
    case 'payment':
      return 'Payment';
    case 'attendance':
      return 'Attendance';
    case 'exam':
      return 'Examination';
    case 'announcement':
      return 'Announcement';
    case 'audit':
      return 'Audit';
  }
}

export function formatEventCategoryLabel(category: string): string {
  return category
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatAttendanceStatusLabel(status: string | null): string {
  if (!status) return 'Not marked';
  return status.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function getAttendanceStatusBadgeClass(status: string | null): string {
  switch (status) {
    case 'present':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'late':
    case 'half_day':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'absent':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'excused':
    case 'on_leave':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    default:
      return 'bg-slate-50 text-slate-600 border-slate-200';
  }
}

/**
 * Resolves a notification click to a module route only when the current user
 * has permission to open that destination.
 */
export function resolveNotificationNavTarget(
  notification: Pick<DashboardNotificationItem, 'notification_type' | 'reference_type'>,
  user: AuthenticatedUser,
): DashboardNavTarget {
  const ref = (notification.reference_type ?? '').toLowerCase();
  const type = notification.notification_type;

  if (ref.includes('exam') || type === 'exam_notice') {
    return can(user, 'exams.read') ? 'exams' : 'communications';
  }
  if (ref.includes('attendance')) {
    return can(user, 'attendance.read') ? 'attendance' : 'overview';
  }
  if (ref.includes('finance') || ref.includes('invoice') || ref.includes('payment') || ref.includes('refund')) {
    return can(user, 'finance.read') ? 'finance' : 'overview';
  }
  if (ref.includes('student')) {
    return can(user, 'students.read') ? 'students' : 'overview';
  }
  return 'communications';
}

export function canNavigateToTarget(target: DashboardNavTarget, user: AuthenticatedUser): boolean {
  switch (target) {
    case 'overview':
    case 'sessions':
    case 'communications':
      return true;
    case 'students':
    case 'guardians':
      return can(user, 'students.read');
    case 'staff':
      return can(user, 'staff.read');
    case 'academics':
      return can(user, 'academics.read');
    case 'attendance':
      return can(user, 'attendance.read');
    case 'exams':
      return can(user, 'exams.read');
    case 'finance':
      return can(user, 'finance.read');
    case 'library':
      return can(user, 'library.read');
    case 'transport':
      return can(user, 'transport.read');
    case 'reports':
      return can(user, 'reports.read') || can(user, 'reports.export') || can(user, 'settings.manage');
    case 'users':
      return can(user, 'users.read');
    case 'roles':
      return can(user, 'roles.read');
    case 'audit':
      return can(user, 'audit.read');
    default:
      return false;
  }
}

export function formatDashboardError(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return 'Unable to load dashboard data. Please try again.';
}
