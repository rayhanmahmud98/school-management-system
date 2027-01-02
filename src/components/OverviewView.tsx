import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  BookOpen,
  Briefcase,
  Calendar,
  CalendarCheck2,
  CheckCheck,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  GraduationCap,
  RefreshCw,
  ShieldAlert,
  Users,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';
import type {
  DashboardFinanceBasisSummary,
  DashboardNavTarget,
  DashboardNotificationItem,
  DashboardNotificationsResponse,
  DashboardResponse,
} from '../../shared/schemas/dashboard.ts';
import { apiRequest } from '../lib/api.ts';
import { formatRoleLabel } from '../lib/permissions.ts';
import {
  canNavigateToTarget,
  computeBarWidthPercent,
  DEFAULT_DASHBOARD_CURRENCY,
  DEFAULT_DASHBOARD_CURRENCY_SYMBOL,
  DEFAULT_DASHBOARD_TIMEZONE,
  formatActivityCategoryLabel,
  formatAttendanceRate,
  formatAttendanceStatusLabel,
  formatDashboardDate,
  formatDashboardDateTime,
  formatDashboardError,
  formatDashboardMoney,
  formatEventCategoryLabel,
  getAttendanceStatusBadgeClass,
  getRoleDashboardSubtitle,
  resolveNotificationNavTarget,
} from './dashboardHelpers.ts';

interface OverviewViewProps {
  user: AuthenticatedUser;
  onNavigate?: (target: DashboardNavTarget) => void;
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading dashboard">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-2">
          <div className="h-7 w-56 rounded bg-slate-200" />
          <div className="h-4 w-80 max-w-full rounded bg-slate-200" />
        </div>
        <div className="h-9 w-28 rounded-md bg-slate-200" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="h-3.5 w-24 rounded bg-slate-200" />
            <div className="h-7 w-20 rounded bg-slate-200" />
            <div className="h-3 w-36 rounded bg-slate-100" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 h-56" />
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 h-56" />
      </div>
    </div>
  );
}

function FinanceBasisCard({
  title,
  badgeLabel,
  badgeTone,
  basis,
  currencyCode,
  currencySymbol,
}: {
  title: string;
  badgeLabel: string;
  badgeTone: 'amber' | 'emerald';
  basis: DashboardFinanceBasisSummary;
  currencyCode: string;
  currencySymbol: string;
}) {
  const badgeClasses =
    badgeTone === 'emerald'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : 'bg-amber-50 text-amber-800 border-amber-200';

  return (
    <div className="border border-slate-200 rounded-md p-4 bg-slate-50/50 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <span className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded border ${badgeClasses}`}>
          {badgeLabel}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <p className="text-xs text-slate-500">Total invoiced</p>
          <p className="font-mono font-semibold tabular-nums text-slate-900">
            {formatDashboardMoney(basis.netBilled, currencyCode, currencySymbol)}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Total collected</p>
          <p className="font-mono font-semibold tabular-nums text-emerald-700">
            {formatDashboardMoney(basis.totalCollected, currencyCode, currencySymbol)}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Outstanding receivables</p>
          <p className="font-mono font-semibold tabular-nums text-rose-700">
            {formatDashboardMoney(basis.totalOutstanding, currencyCode, currencySymbol)}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Collected today</p>
          <p className="font-mono font-semibold tabular-nums text-blue-700">
            {formatDashboardMoney(basis.todayCollected, currencyCode, currencySymbol)}
          </p>
        </div>
      </div>
      <p className="text-xs text-slate-500 tabular-nums">
        {basis.invoiceCount} non-cancelled {basis.invoiceCount === 1 ? 'invoice' : 'invoices'}
      </p>
    </div>
  );
}

function StackedAttendanceBar({
  segments,
  total,
}: {
  segments: Array<{ label: string; count: number; colorClass: string }>;
  total: number;
}) {
  if (total <= 0) {
    return (
      <div className="h-3 w-full rounded bg-slate-100 overflow-hidden" aria-label="No attendance records marked" />
    );
  }
  return (
    <div
      className="h-3 w-full rounded bg-slate-100 overflow-hidden flex"
      role="img"
      aria-label={segments.map((s) => `${s.label}: ${s.count}`).join(', ')}
    >
      {segments.map((segment) => {
        if (segment.count <= 0) return null;
        const pct = (segment.count / total) * 100;
        return (
          <div
            key={segment.label}
            className={`${segment.colorClass} h-full transition-all`}
            style={{ width: `${pct}%` }}
            title={`${segment.label}: ${segment.count}`}
          />
        );
      })}
    </div>
  );
}

function ActivityIcon({ category }: { category: string }) {
  switch (category) {
    case 'admission':
      return <GraduationCap className="h-4 w-4 text-blue-700" aria-hidden="true" />;
    case 'payment':
      return <CreditCard className="h-4 w-4 text-emerald-700" aria-hidden="true" />;
    case 'attendance':
      return <CalendarCheck2 className="h-4 w-4 text-sky-700" aria-hidden="true" />;
    case 'exam':
      return <BookOpen className="h-4 w-4 text-indigo-700" aria-hidden="true" />;
    case 'audit':
      return <ShieldAlert className="h-4 w-4 text-amber-700" aria-hidden="true" />;
    default:
      return <FileText className="h-4 w-4 text-slate-600" aria-hidden="true" />;
  }
}

export function OverviewView({ user, onNavigate }: OverviewViewProps) {
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [notifications, setNotifications] = useState<DashboardNotificationsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const [distributionMode, setDistributionMode] = useState<'class' | 'section'>('class');
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setDashboardError(null);
    setNotificationsError(null);

    const [dashResult, notifResult] = await Promise.allSettled([
      apiRequest<DashboardResponse>('/api/reports/dashboard'),
      apiRequest<DashboardNotificationsResponse>('/api/communications/notifications'),
    ]);

    if (dashResult.status === 'fulfilled') {
      setDashboard(dashResult.value);
    } else {
      setDashboardError(formatDashboardError(dashResult.reason));
    }

    if (notifResult.status === 'fulfilled') {
      setNotifications(notifResult.value);
    } else {
      setNotificationsError(formatDashboardError(notifResult.reason));
    }

    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  function handleNavigate(target: DashboardNavTarget) {
    if (!onNavigate) return;
    if (!canNavigateToTarget(target, user)) return;
    onNavigate(target);
  }

  async function handleMarkRead(notification: DashboardNotificationItem) {
    if (notification.is_read) return;
    setMarkingId(notification.id);
    setNotificationsError(null);
    try {
      await apiRequest(`/api/communications/notifications/${notification.id}/read`, {
        method: 'POST',
      });
      setNotifications((prev) => {
        if (!prev) return prev;
        const items = prev.items.map((item) =>
          item.id === notification.id
            ? { ...item, is_read: true, read_at: new Date().toISOString() }
            : item,
        );
        return {
          items,
          unreadCount: Math.max(0, prev.unreadCount - 1),
        };
      });
    } catch (err) {
      setNotificationsError(formatDashboardError(err));
    } finally {
      setMarkingId(null);
    }
  }

  async function handleMarkAllRead() {
    if (!notifications || notifications.unreadCount === 0) return;
    setMarkingAll(true);
    setNotificationsError(null);
    try {
      await apiRequest('/api/communications/notifications/read-all', {
        method: 'POST',
      });
      const nowIso = new Date().toISOString();
      setNotifications((prev) => {
        if (!prev) return prev;
        return {
          unreadCount: 0,
          items: prev.items.map((item) => ({
            ...item,
            is_read: true,
            read_at: item.read_at ?? nowIso,
          })),
        };
      });
    } catch (err) {
      setNotificationsError(formatDashboardError(err));
    } finally {
      setMarkingAll(false);
    }
  }

  if (loading) {
    return <DashboardSkeleton />;
  }

  if (dashboardError && !dashboard) {
    return (
      <div className="space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">School dashboard</h1>
          <p className="text-sm text-slate-600">
            Signed in as <span className="font-medium text-slate-900">{user.fullName}</span> ({formatRoleLabel(user.role)})
          </p>
        </div>
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 rounded-lg p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-rose-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-rose-900">Unable to load dashboard data</h2>
              <p className="text-sm text-rose-800">{dashboardError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadData(true)}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md shrink-0"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!dashboard) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-3">
        <p className="text-sm font-medium text-slate-900">No dashboard data available yet.</p>
        <button
          type="button"
          onClick={() => void loadData(true)}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  const timezone = dashboard.timezone || DEFAULT_DASHBOARD_TIMEZONE;
  const currencyCode = dashboard.currencyCode || DEFAULT_DASHBOARD_CURRENCY;
  const currencySymbol = dashboard.currencySymbol || DEFAULT_DASHBOARD_CURRENCY_SYMBOL;

  const kpiCards: Array<{
    key: string;
    label: string;
    value: string;
    hint: string;
    icon: typeof Users;
    target?: DashboardNavTarget;
  }> = [];

  if (dashboard.students) {
    kpiCards.push({
      key: 'students',
      label: 'Active students',
      value: dashboard.students.active.toLocaleString(),
      hint: `${dashboard.students.total.toLocaleString()} total · ${dashboard.students.newlyAdmitted30d} admitted (30d) · ${dashboard.students.withdrawn} withdrawn`,
      icon: GraduationCap,
      target: 'students',
    });
  }
  if (dashboard.staff) {
    kpiCards.push({
      key: 'staff',
      label: 'Active staff',
      value: dashboard.staff.active.toLocaleString(),
      hint: `${dashboard.staff.activeTeachers} teachers · ${dashboard.staff.activeNonTeaching} non-teaching`,
      icon: Briefcase,
      target: 'staff',
    });
  }
  if (dashboard.studentAttendanceToday) {
    kpiCards.push({
      key: 'student-att',
      label: 'Student attendance today',
      value: formatAttendanceRate(dashboard.studentAttendanceToday.ratePercent),
      hint: `${dashboard.studentAttendanceToday.totalMarked} marked · ${dashboard.studentAttendanceToday.absent} absent`,
      icon: CalendarCheck2,
      target: 'attendance',
    });
  }
  if (dashboard.finance) {
    kpiCards.push({
      key: 'pending-approvals',
      label: 'Pending finance approvals',
      value: dashboard.finance.pendingApprovalsCount.toLocaleString(),
      hint: `${formatDashboardMoney(dashboard.finance.legacyUnposted.todayCollected, currencyCode, currencySymbol)} legacy · ${formatDashboardMoney(dashboard.finance.glPosted.todayCollected, currencyCode, currencySymbol)} GL today`,
      icon: CreditCard,
      target: 'finance',
    });
  }
  if (dashboard.teacherScope) {
    kpiCards.push(
      {
        key: 'teacher-sections',
        label: 'Assigned sections',
        value: String(dashboard.teacherScope.assignedSections.length),
        hint: `${dashboard.teacherScope.assignedSubjects.length} active subject assignments`,
        icon: Users,
        target: 'academics',
      },
      {
        key: 'teacher-exams',
        label: 'Upcoming exams',
        value: String(dashboard.teacherScope.upcomingExams.length),
        hint: 'Active & scheduled examinations',
        icon: BookOpen,
        target: 'exams',
      },
    );
  }
  if (dashboard.personalStudents) {
    kpiCards.push({
      key: 'linked-students',
      label: dashboard.roleView === 'parent' ? 'Linked children' : 'Enrolled profile',
      value: String(dashboard.personalStudents.length),
      hint: 'Published results & fee overview below',
      icon: GraduationCap,
    });
  }
  if (dashboard.ownStaffAttendance) {
    kpiCards.push({
      key: 'own-staff-att',
      label: 'My attendance (30d)',
      value: formatAttendanceRate(dashboard.ownStaffAttendance.last30d.ratePercent),
      hint: `Today: ${formatAttendanceStatusLabel(dashboard.ownStaffAttendance.todayStatus)}`,
      icon: CalendarCheck2,
    });
  }

  // Always include unread notifications count when notifications are loaded.
  kpiCards.push({
    key: 'unread-notifications',
    label: 'Unread notifications',
    value: notifications ? String(notifications.unreadCount) : '—',
    hint: notifications ? `${notifications.items.length} recent inbox messages` : 'Inbox unavailable',
    icon: Bell,
    target: 'communications',
  });

  const maxClassCount = Math.max(1, ...(dashboard.students?.byClass.map((c) => c.studentCount) ?? [0]));
  const maxSectionCount = Math.max(
    1,
    ...(dashboard.students?.bySection.map((s) => Math.max(s.studentCount, s.capacity)) ?? [0]),
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">School dashboard</h1>
          <p className="text-sm text-slate-600">
            {getRoleDashboardSubtitle(dashboard.roleView)}
          </p>
          <p className="text-xs text-slate-500">
            Signed in as <span className="font-medium text-slate-700">{user.fullName}</span> ({formatRoleLabel(user.role)})
            <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
            Date <span className="font-mono tabular-nums">{formatDashboardDate(dashboard.referenceDate, timezone)}</span>
            <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
            <span className="font-mono">{timezone}</span>
            <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
            <span className="font-mono">{currencyCode}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData(true)}
          disabled={refreshing}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          {refreshing ? 'Refreshing' : 'Refresh'}
        </button>
      </section>

      {dashboardError && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 rounded-lg px-4 py-3 flex items-center justify-between gap-3 text-sm text-rose-800"
        >
          <span>{dashboardError}</span>
          <button
            type="button"
            onClick={() => void loadData(true)}
            className="font-medium underline hover:text-rose-950 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <section aria-label="Key metrics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {kpiCards.slice(0, 4).map(({ key, label, value, hint, icon: Icon, target }) => {
          const clickable = Boolean(target && onNavigate && canNavigateToTarget(target, user));
          return (
            <div
              key={key}
              className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs font-medium text-slate-500">{label}</p>
                <Icon className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900">{value}</p>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-slate-500 leading-relaxed">{hint}</p>
                {clickable && target && (
                  <button
                    type="button"
                    onClick={() => handleNavigate(target)}
                    aria-label={`Open ${target}`}
                    className="text-blue-700 hover:text-blue-900 p-1 rounded shrink-0"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </section>

      {/* Secondary KPI row when role has more than 4 KPIs */}
      {kpiCards.length > 4 && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {kpiCards.slice(4).map(({ key, label, value, hint, icon: Icon, target }) => {
            const clickable = Boolean(target && onNavigate && canNavigateToTarget(target, user));
            return (
              <div
                key={key}
                className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-slate-500">{label}</p>
                  <Icon className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
                </div>
                <p className="text-xl font-semibold font-mono tabular-nums text-slate-900">{value}</p>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-slate-500">{hint}</p>
                  {clickable && target && (
                    <button
                      type="button"
                      onClick={() => handleNavigate(target)}
                      aria-label={`Open ${target}`}
                      className="text-blue-700 hover:text-blue-900 p-1 rounded shrink-0"
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Attendance Overview (school-wide) */}
      {(dashboard.studentAttendanceToday || dashboard.staffAttendanceToday) && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {dashboard.studentAttendanceToday && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Student attendance today</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {formatDashboardDate(dashboard.studentAttendanceToday.date, timezone)}
                  </p>
                </div>
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {formatAttendanceRate(dashboard.studentAttendanceToday.ratePercent)}
                </span>
              </div>

              {dashboard.studentAttendanceToday.totalMarked === 0 ? (
                <p className="text-sm text-slate-500 py-3">No student attendance has been marked for today yet.</p>
              ) : (
                <>
                  <StackedAttendanceBar
                    total={dashboard.studentAttendanceToday.totalMarked}
                    segments={[
                      { label: 'Present', count: dashboard.studentAttendanceToday.present, colorClass: 'bg-emerald-600' },
                      { label: 'Late', count: dashboard.studentAttendanceToday.late, colorClass: 'bg-amber-500' },
                      { label: 'Excused', count: dashboard.studentAttendanceToday.excused, colorClass: 'bg-sky-500' },
                      { label: 'Absent', count: dashboard.studentAttendanceToday.absent, colorClass: 'bg-rose-600' },
                    ]}
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="rounded border border-slate-200 px-3 py-2">
                      <span className="inline-block h-2 w-2 rounded-full bg-emerald-600 mr-1.5" aria-hidden="true" />
                      <span className="text-slate-600">Present</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.studentAttendanceToday.present}
                      </p>
                    </div>
                    <div className="rounded border border-slate-200 px-3 py-2">
                      <span className="inline-block h-2 w-2 rounded-full bg-amber-500 mr-1.5" aria-hidden="true" />
                      <span className="text-slate-600">Late</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.studentAttendanceToday.late}
                      </p>
                    </div>
                    <div className="rounded border border-slate-200 px-3 py-2">
                      <span className="inline-block h-2 w-2 rounded-full bg-sky-500 mr-1.5" aria-hidden="true" />
                      <span className="text-slate-600">Excused</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.studentAttendanceToday.excused}
                      </p>
                    </div>
                    <div className="rounded border border-slate-200 px-3 py-2">
                      <span className="inline-block h-2 w-2 rounded-full bg-rose-600 mr-1.5" aria-hidden="true" />
                      <span className="text-slate-600">Absent</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.studentAttendanceToday.absent}
                      </p>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {dashboard.staffAttendanceToday && (
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Staff attendance today</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {formatDashboardDate(dashboard.staffAttendanceToday.date, timezone)}
                  </p>
                </div>
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {formatAttendanceRate(dashboard.staffAttendanceToday.ratePercent)}
                </span>
              </div>

              {dashboard.staffAttendanceToday.totalMarked === 0 ? (
                <p className="text-sm text-slate-500 py-3">No staff attendance has been recorded for today yet.</p>
              ) : (
                <>
                  <StackedAttendanceBar
                    total={dashboard.staffAttendanceToday.totalMarked}
                    segments={[
                      { label: 'Present', count: dashboard.staffAttendanceToday.present, colorClass: 'bg-emerald-600' },
                      { label: 'Late', count: dashboard.staffAttendanceToday.late, colorClass: 'bg-amber-500' },
                      { label: 'Half day', count: dashboard.staffAttendanceToday.halfDay, colorClass: 'bg-orange-500' },
                      { label: 'On leave', count: dashboard.staffAttendanceToday.onLeave, colorClass: 'bg-sky-500' },
                      { label: 'Absent', count: dashboard.staffAttendanceToday.absent, colorClass: 'bg-rose-600' },
                    ]}
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                    <div className="rounded border border-slate-200 px-2.5 py-2">
                      <span className="text-slate-600">Present</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.staffAttendanceToday.present}
                      </p>
                    </div>
                    <div className="rounded border border-slate-200 px-2.5 py-2">
                      <span className="text-slate-600">Late</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.staffAttendanceToday.late}
                      </p>
                    </div>
                    <div className="rounded border border-slate-200 px-2.5 py-2">
                      <span className="text-slate-600">Half day</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.staffAttendanceToday.halfDay}
                      </p>
                    </div>
                    <div className="rounded border border-slate-200 px-2.5 py-2">
                      <span className="text-slate-600">On leave</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.staffAttendanceToday.onLeave}
                      </p>
                    </div>
                    <div className="rounded border border-slate-200 px-2.5 py-2">
                      <span className="text-slate-600">Absent</span>
                      <p className="font-mono text-sm font-semibold tabular-nums text-slate-900 mt-0.5">
                        {dashboard.staffAttendanceToday.absent}
                      </p>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      )}

      {/* Financial Overview — strictly separated legacy_unposted vs gl_posted */}
      {dashboard.finance && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Financial overview</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Legacy unposted operational records and GL-posted accounting records are strictly separated and never combined.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded px-2.5 py-1 tabular-nums">
                Pending approvals: {dashboard.finance.pendingApprovalsCount}
              </span>
              {onNavigate && canNavigateToTarget('finance', user) && (
                <button
                  type="button"
                  onClick={() => handleNavigate('finance')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900"
                >
                  Open Finance
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <FinanceBasisCard
              title="Legacy operational records"
              badgeLabel="Source: legacy_unposted"
              badgeTone="amber"
              basis={dashboard.finance.legacyUnposted}
              currencyCode={currencyCode}
              currencySymbol={currencySymbol}
            />
            <FinanceBasisCard
              title="Posted general ledger records"
              badgeLabel="Source: gl_posted"
              badgeTone="emerald"
              basis={dashboard.finance.glPosted}
              currencyCode={currencyCode}
              currencySymbol={currencySymbol}
            />
          </div>
        </section>
      )}

      {/* Student Distribution & Academics Overview */}
      {(dashboard.students || dashboard.academics) && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {dashboard.students && (
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Student distribution</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Active enrolled students grouped by {distributionMode === 'class' ? 'class' : 'section'}
                  </p>
                </div>
                <div className="inline-flex rounded-md border border-slate-200 p-0.5 bg-slate-50" role="group" aria-label="Distribution view">
                  <button
                    type="button"
                    onClick={() => setDistributionMode('class')}
                    aria-pressed={distributionMode === 'class'}
                    className={`px-2.5 py-1 text-xs font-medium rounded ${
                      distributionMode === 'class' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    By class
                  </button>
                  <button
                    type="button"
                    onClick={() => setDistributionMode('section')}
                    aria-pressed={distributionMode === 'section'}
                    className={`px-2.5 py-1 text-xs font-medium rounded ${
                      distributionMode === 'section' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    By section
                  </button>
                </div>
              </div>

              {distributionMode === 'class' ? (
                dashboard.students.byClass.length === 0 ? (
                  <p className="text-sm text-slate-500 py-4">No active classes with enrolled students yet.</p>
                ) : (
                  <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                    {dashboard.students.byClass.map((row) => (
                      <div key={row.classId} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-800">{row.className}</span>
                          <span className="font-mono tabular-nums text-slate-600">{row.studentCount}</span>
                        </div>
                        <div className="h-2.5 w-full rounded bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-blue-700 rounded"
                            style={{ width: `${computeBarWidthPercent(row.studentCount, maxClassCount)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : dashboard.students.bySection.length === 0 ? (
                <p className="text-sm text-slate-500 py-4">No active sections with enrolled students yet.</p>
              ) : (
                <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
                  {dashboard.students.bySection.map((row) => (
                    <div key={row.sectionId} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-800">
                          {row.className} · {row.sectionName}
                        </span>
                        <span className="font-mono tabular-nums text-slate-600">
                          {row.studentCount} / {row.capacity}
                        </span>
                      </div>
                      <div className="h-2.5 w-full rounded bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-sky-600 rounded"
                          style={{ width: `${computeBarWidthPercent(row.studentCount, maxSectionCount)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {dashboard.academics && (
            <div className={`${dashboard.students ? 'lg:col-span-5' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-lg p-6 space-y-5`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Academic overview</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {dashboard.academics.currentAcademicYear ?? 'No active academic year'}
                  </p>
                </div>
                {onNavigate && canNavigateToTarget('academics', user) && (
                  <button
                    type="button"
                    onClick={() => handleNavigate('academics')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900 shrink-0"
                  >
                    Academics
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="rounded border border-slate-200 p-3 bg-slate-50/50">
                  <p className="text-xs text-slate-500">Active classes</p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                    {dashboard.academics.activeClasses}
                  </p>
                </div>
                <div className="rounded border border-slate-200 p-3 bg-slate-50/50">
                  <p className="text-xs text-slate-500">Active sections</p>
                  <p className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                    {dashboard.academics.activeSections}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-700">Upcoming examinations</h3>
                {dashboard.academics.upcomingExams.length === 0 ? (
                  <p className="text-xs text-slate-500">No upcoming examinations scheduled.</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {dashboard.academics.upcomingExams.map((exam) => (
                      <li key={exam.id} className="py-2 flex items-start justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 truncate">{exam.name}</p>
                          <p className="text-slate-500 font-mono tabular-nums">
                            {formatDashboardDate(exam.startDate, timezone)} – {formatDashboardDate(exam.endDate, timezone)}
                          </p>
                        </div>
                        <span className="capitalize px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 shrink-0">
                          {exam.status.replace(/_/g, ' ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-700">Recent examination activity</h3>
                {dashboard.academics.recentExamActivity.length === 0 ? (
                  <p className="text-xs text-slate-500">No recent examination activity.</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {dashboard.academics.recentExamActivity.slice(0, 3).map((exam) => (
                      <li key={exam.id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-800 truncate">{exam.name}</span>
                        <span className="text-slate-500 capitalize shrink-0">{exam.status.replace(/_/g, ' ')}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Teacher Role Dashboard Section */}
      {dashboard.teacherScope && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Assigned classes & today’s attendance</h2>
                <p className="text-xs text-slate-500 mt-0.5">Sections where you are class teacher or active subject teacher.</p>
              </div>
              {onNavigate && canNavigateToTarget('attendance', user) && (
                <button
                  type="button"
                  onClick={() => handleNavigate('attendance')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900"
                >
                  Mark attendance
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {dashboard.teacherScope.assignedSections.length === 0 ? (
              <p className="text-sm text-slate-500 py-3">No active class sections are assigned to your account yet.</p>
            ) : (
              <div className="divide-y divide-slate-200">
                {dashboard.teacherScope.assignedSections.map((sec) => (
                  <div key={sec.sectionId} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                    <div>
                      <p className="font-medium text-slate-900">
                        {sec.className} · {sec.sectionName}
                        {sec.isClassTeacher && (
                          <span className="ml-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">
                            Class teacher
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-500">
                        {sec.studentCount} active students{sec.roomLabel ? ` · Room ${sec.roomLabel}` : ''}
                      </p>
                    </div>
                    <div className="text-xs font-mono tabular-nums text-slate-700">
                      {sec.todayTotalMarked === 0 ? (
                        <span className="text-slate-400">Not marked today</span>
                      ) : (
                        <span>
                          P:{sec.todayPresent} · L:{sec.todayLate} · E:{sec.todayExcused} · A:{sec.todayAbsent}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 space-y-6">
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Assigned subjects</h2>
              {dashboard.teacherScope.assignedSubjects.length === 0 ? (
                <p className="text-xs text-slate-500">No active subject assignments.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {dashboard.teacherScope.assignedSubjects.map((sub) => (
                    <li key={`${sub.sectionId}-${sub.subjectId}`} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-900">
                        {sub.subjectName} <span className="text-slate-400 font-mono">({sub.subjectCode})</span>
                      </span>
                      <span className="text-slate-500 shrink-0">
                        {sub.className} · {sub.sectionName}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Upcoming examinations</h2>
              {dashboard.teacherScope.upcomingExams.length === 0 ? (
                <p className="text-xs text-slate-500">No upcoming examinations scheduled.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {dashboard.teacherScope.upcomingExams.map((exam) => (
                    <li key={exam.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-900 truncate">{exam.name}</span>
                      <span className="text-slate-500 font-mono tabular-nums shrink-0">
                        {formatDashboardDate(exam.startDate, timezone)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Student & Parent Personal Scoped Dashboard Section */}
      {dashboard.personalStudents && (
        <section className="space-y-4">
          {dashboard.personalStudents.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
              {dashboard.roleView === 'parent'
                ? 'No student records are currently linked to your guardian account.'
                : 'No student profile is currently linked to your user account.'}
            </div>
          ) : (
            dashboard.personalStudents.map((student) => (
              <div key={student.studentId} className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">{student.fullName}</h2>
                    <p className="text-xs text-slate-500">
                      <span className="font-mono">{student.studentCode}</span>
                      {student.className ? ` · ${student.className}` : ''}
                      {student.sectionName ? ` · ${student.sectionName}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <span
                      className={`inline-flex items-center px-2.5 py-1 rounded border font-medium ${getAttendanceStatusBadgeClass(
                        student.attendanceToday.status,
                      )}`}
                    >
                      Today: {formatAttendanceStatusLabel(student.attendanceToday.status)}
                    </span>
                    <span className="font-mono tabular-nums text-slate-700">
                      30d: {formatAttendanceRate(student.attendanceLast30d.ratePercent)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="space-y-3">
                    <h3 className="text-xs font-semibold text-slate-700">Published exam results</h3>
                    {student.publishedResults.length === 0 ? (
                      <p className="text-xs text-slate-500">No published examination results available yet.</p>
                    ) : (
                      <ul className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                        {student.publishedResults.map((res) => (
                          <li key={res.examinationId} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <p className="font-medium text-slate-900 truncate">{res.examinationName}</p>
                              <p className="text-slate-500 font-mono tabular-nums">
                                {res.percentage}%{res.gpa ? ` · GPA ${res.gpa}` : ''}
                                {res.sectionRank ? ` · Section rank #${res.sectionRank}` : ''}
                              </p>
                            </div>
                            <span
                              className={`font-semibold px-2 py-0.5 rounded border shrink-0 ${
                                res.isPassed
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-rose-50 text-rose-800 border-rose-200'
                              }`}
                            >
                              {res.overallGrade}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="space-y-3">
                    <h3 className="text-xs font-semibold text-slate-700">Fee summary (separated by accounting basis)</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <FinanceBasisCard
                        title="Legacy"
                        badgeLabel="legacy_unposted"
                        badgeTone="amber"
                        basis={student.fees.legacyUnposted}
                        currencyCode={currencyCode}
                        currencySymbol={currencySymbol}
                      />
                      <FinanceBasisCard
                        title="GL Posted"
                        badgeLabel="gl_posted"
                        badgeTone="emerald"
                        basis={student.fees.glPosted}
                        currencyCode={currencyCode}
                        currencySymbol={currencySymbol}
                      />
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </section>
      )}

      {/* Own Staff Attendance Summary */}
      {dashboard.ownStaffAttendance && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">My attendance summary (last 30 days)</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {formatDashboardDate(dashboard.ownStaffAttendance.date, timezone)}
              </p>
            </div>
            <span
              className={`inline-flex items-center px-2.5 py-1 text-xs font-medium rounded border ${getAttendanceStatusBadgeClass(
                dashboard.ownStaffAttendance.todayStatus,
              )}`}
            >
              Today: {formatAttendanceStatusLabel(dashboard.ownStaffAttendance.todayStatus)}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
            <div className="rounded border border-slate-200 p-2.5">
              <span className="text-slate-500">Rate</span>
              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                {formatAttendanceRate(dashboard.ownStaffAttendance.last30d.ratePercent)}
              </p>
            </div>
            <div className="rounded border border-slate-200 p-2.5">
              <span className="text-slate-500">Present</span>
              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                {dashboard.ownStaffAttendance.last30d.present}
              </p>
            </div>
            <div className="rounded border border-slate-200 p-2.5">
              <span className="text-slate-500">Late</span>
              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                {dashboard.ownStaffAttendance.last30d.late}
              </p>
            </div>
            <div className="rounded border border-slate-200 p-2.5">
              <span className="text-slate-500">Half day</span>
              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                {dashboard.ownStaffAttendance.last30d.halfDay}
              </p>
            </div>
            <div className="rounded border border-slate-200 p-2.5">
              <span className="text-slate-500">On leave</span>
              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                {dashboard.ownStaffAttendance.last30d.onLeave}
              </p>
            </div>
            <div className="rounded border border-slate-200 p-2.5">
              <span className="text-slate-500">Absent</span>
              <p className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                {dashboard.ownStaffAttendance.last30d.absent}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Lower Operational Grid: Recent Activities + Notifications + Upcoming Events */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Recent Activities Timeline */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Recent activities</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live events authorized for your role and permissions.
              </p>
            </div>
            <Clock className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
          </div>

          {dashboard.recentActivities.length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">No recent activities found.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {dashboard.recentActivities.map((item) => {
                const canJump = Boolean(onNavigate && canNavigateToTarget(item.targetNav, user));
                return (
                  <li key={item.id} className="px-6 py-3.5 flex items-start gap-3 text-sm">
                    <div className="mt-0.5 shrink-0">
                      <ActivityIcon category={item.category} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium text-slate-900 break-words">{item.title}</p>
                        <span className="text-xs text-slate-500 border border-slate-200 bg-slate-50 rounded px-1.5 py-0.5">
                          {formatActivityCategoryLabel(item.category)}
                        </span>
                        {item.severity === 'critical' && (
                          <span className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                            Critical
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600">{item.subtitle}</p>
                      <p className="text-xs font-mono tabular-nums text-slate-400">
                        {formatDashboardDateTime(item.occurredAt, timezone)}
                      </p>
                    </div>
                    {canJump && (
                      <button
                        type="button"
                        onClick={() => handleNavigate(item.targetNav)}
                        aria-label={`View ${item.category} module`}
                        className="p-1.5 text-slate-400 hover:text-blue-700 rounded shrink-0"
                      >
                        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right Column: Notifications + Upcoming Calendar Events */}
        <div className="lg:col-span-5 space-y-6">
          {/* In-app Notifications */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Bell className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-slate-900 truncate">Notifications</h2>
                {notifications && (
                  <span
                    className={`inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-full tabular-nums ${
                      notifications.unreadCount > 0
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {notifications.unreadCount}
                  </span>
                )}
              </div>
              {notifications && notifications.unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleMarkAllRead()}
                  disabled={markingAll}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900 disabled:opacity-50 shrink-0"
                >
                  <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {markingAll ? 'Marking' : 'Mark all read'}
                </button>
              )}
            </div>

            {notificationsError && (
              <div className="px-6 py-3 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
                <span>{notificationsError}</span>
                <button
                  type="button"
                  onClick={() => void loadData(true)}
                  className="font-medium underline shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {!notifications || notifications.items.length === 0 ? (
              <p className="px-6 py-6 text-sm text-slate-500 text-center">No notifications in your inbox.</p>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                {notifications.items.slice(0, 8).map((item) => {
                  const navTarget = resolveNotificationNavTarget(item, user);
                  return (
                    <li
                      key={item.id}
                      className={`px-5 py-3.5 space-y-1 ${item.is_read ? 'bg-white' : 'bg-blue-50/40'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (!item.is_read) void handleMarkRead(item);
                            handleNavigate(navTarget);
                          }}
                          className="text-left min-w-0 flex-1 group"
                        >
                          <p className="text-xs font-semibold text-slate-900 group-hover:text-blue-700 flex items-center gap-1.5">
                            {!item.is_read && (
                              <span
                                className="inline-block h-2 w-2 rounded-full bg-blue-700 shrink-0"
                                aria-label="Unread"
                              />
                            )}
                            <span className="truncate">{item.title}</span>
                          </p>
                          <p className="text-xs text-slate-600 line-clamp-2 mt-0.5">{item.body}</p>
                        </button>
                        {!item.is_read && (
                          <button
                            type="button"
                            onClick={() => void handleMarkRead(item)}
                            disabled={markingId === item.id}
                            aria-label={`Mark "${item.title}" as read`}
                            className="p-1 text-slate-400 hover:text-emerald-700 disabled:opacity-50 shrink-0"
                            title="Mark read"
                          >
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      <p className="text-xs font-mono tabular-nums text-slate-400">
                        {formatDashboardDateTime(item.created_at, timezone)}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}

            {onNavigate && (
              <div className="px-6 py-3 border-t border-slate-100 bg-slate-50/50">
                <button
                  type="button"
                  onClick={() => handleNavigate('communications')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900"
                >
                  Open Communications & inbox
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          {/* Upcoming Calendar Events */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-slate-500" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-slate-900">Upcoming events</h2>
              </div>
            </div>

            {dashboard.upcomingEvents.length === 0 ? (
              <p className="px-6 py-6 text-sm text-slate-500 text-center">No upcoming calendar events.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {dashboard.upcomingEvents.map((ev) => (
                  <li key={ev.id} className="px-6 py-3 space-y-0.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-medium text-slate-900">{ev.title}</p>
                      <span className="text-slate-500 border border-slate-200 bg-slate-50 rounded px-1.5 py-0.5 shrink-0">
                        {formatEventCategoryLabel(ev.category)}
                      </span>
                    </div>
                    <p className="font-mono tabular-nums text-slate-500">
                      {ev.isAllDay
                        ? formatDashboardDate(ev.startAt, timezone)
                        : formatDashboardDateTime(ev.startAt, timezone)}
                      {ev.location ? ` · ${ev.location}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
