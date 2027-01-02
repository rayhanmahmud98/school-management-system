import type {
  DashboardAcademicsOverview,
  DashboardActivityItem,
  DashboardExamSummary,
  DashboardFinanceBasisSummary,
  DashboardFinanceOverview,
  DashboardOwnStaffAttendance,
  DashboardPersonalStudentSummary,
  DashboardResponse,
  DashboardRoleView,
  DashboardStaffAttendanceToday,
  DashboardStaffStats,
  DashboardStudentAttendanceToday,
  DashboardStudentStats,
  DashboardTeacherScope,
  DashboardUpcomingEvent,
} from '../../shared/schemas/dashboard.ts';
import { query } from '../db/pool.ts';
import { canAccessStaffAttendanceSheet, canAccessStudentAttendanceSheet } from '../lib/accessControl.ts';
import type { AuthActor } from '../lib/ownershipScope.ts';

export const DEFAULT_DASHBOARD_CURRENCY_CODE = 'BDT';
export const DEFAULT_DASHBOARD_CURRENCY_SYMBOL = '৳';
export const DEFAULT_DASHBOARD_TIMEZONE = 'Asia/Dhaka';

const VALID_TIMEZONE_PATTERN = /^[A-Za-z0-9_+\-/]+$/;

export interface DashboardAccessPlan {
  roleView: DashboardRoleView;
  canViewSchoolStudents: boolean;
  canViewSchoolStaff: boolean;
  canViewSchoolStudentAttendance: boolean;
  canViewSchoolStaffAttendance: boolean;
  canViewAcademics: boolean;
  canViewSchoolFinance: boolean;
  canViewTeacherScope: boolean;
  canViewPersonalStudents: boolean;
  canViewOwnStaffAttendance: boolean;
  canViewAdmissionsActivity: boolean;
  canViewPaymentsActivity: boolean;
  canViewAttendanceActivity: boolean;
  canViewExamsActivity: boolean;
  canViewAuditActivity: boolean;
}

function hasPerm(actor: AuthActor, permission: string): boolean {
  return actor.role === 'admin' || actor.permissions.includes(permission);
}

/**
 * Pure server-side access resolver enforcing RBAC and least-privilege dashboard visibility.
 * Exported for deterministic unit testing without a live database.
 */
export function resolveDashboardAccess(actor: AuthActor): DashboardAccessPlan {
  const isAdmin = actor.role === 'admin';
  const isPrincipal = actor.role === 'principal';
  const isAccountant = actor.role === 'accountant';
  const isTeacher = actor.role === 'teacher';
  const isStudent = actor.role === 'student';
  const isParent = actor.role === 'parent';
  const isExecutive = isAdmin || isPrincipal;
  const hasReportsRead = hasPerm(actor, 'reports.read');

  let roleView: DashboardRoleView = 'staff';
  if (isExecutive) roleView = 'executive';
  else if (isAccountant) roleView = 'accountant';
  else if (isTeacher) roleView = 'teacher';
  else if (isStudent) roleView = 'student';
  else if (isParent) roleView = 'parent';

  const canViewSchoolStudents = isExecutive || (!isStudent && !isParent && !isTeacher && (hasReportsRead || (actor.role === 'staff' && hasPerm(actor, 'students.read'))));
  const canViewSchoolStaff = isExecutive || (!isStudent && !isParent && !isTeacher && (hasReportsRead || (actor.role === 'staff' && hasPerm(actor, 'staff.read'))));
  const canViewSchoolStudentAttendance =
    !isStudent &&
    !isParent &&
    !isTeacher &&
    (isExecutive || hasReportsRead || (canAccessStudentAttendanceSheet(actor.role, actor.permissions) && hasPerm(actor, 'attendance.reports.read')));
  const canViewSchoolStaffAttendance =
    !isStudent &&
    !isParent &&
    !isTeacher &&
    (isExecutive || hasReportsRead || canAccessStaffAttendanceSheet(actor.role, actor.permissions));
  const canViewAcademics =
    isExecutive || (!isStudent && !isParent && !isTeacher && (hasReportsRead || hasPerm(actor, 'academics.read')));
  const canViewSchoolFinance =
    isExecutive ||
    isAccountant ||
    (!isStudent &&
      !isParent &&
      !isTeacher &&
      (hasPerm(actor, 'finance.reports.read') || hasPerm(actor, 'finance.payments.record') || hasPerm(actor, 'finance.invoices.manage')));

  return {
    roleView,
    canViewSchoolStudents,
    canViewSchoolStaff,
    canViewSchoolStudentAttendance,
    canViewSchoolStaffAttendance,
    canViewAcademics,
    canViewSchoolFinance,
    canViewTeacherScope: isTeacher,
    canViewPersonalStudents: isStudent || isParent,
    canViewOwnStaffAttendance: isTeacher || actor.role === 'staff' || isAccountant,
    canViewAdmissionsActivity: canViewSchoolStudents && hasPerm(actor, 'students.read'),
    canViewPaymentsActivity: canViewSchoolFinance && (hasPerm(actor, 'finance.read') || hasPerm(actor, 'finance.reports.read')),
    canViewAttendanceActivity: canViewSchoolStudentAttendance && hasPerm(actor, 'attendance.read'),
    canViewExamsActivity:
      !isStudent && !isParent && (isExecutive || hasPerm(actor, 'exams.read')) && (isExecutive || isTeacher || hasReportsRead),
    canViewAuditActivity: hasPerm(actor, 'audit.read'),
  };
}

export function sanitizeTimezone(raw: string | null | undefined): string {
  if (!raw) return DEFAULT_DASHBOARD_TIMEZONE;
  const trimmed = raw.trim();
  if (!trimmed || !VALID_TIMEZONE_PATTERN.test(trimmed)) return DEFAULT_DASHBOARD_TIMEZONE;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return DEFAULT_DASHBOARD_TIMEZONE;
  }
}

export function computeStudentAttendanceRate(present: number, late: number, totalMarked: number): number | null {
  if (totalMarked <= 0) return null;
  return Math.round(((present + late) / totalMarked) * 1000) / 10;
}

export function computeStaffAttendanceRate(
  present: number,
  late: number,
  halfDay: number,
  totalMarked: number,
): number | null {
  if (totalMarked <= 0) return null;
  return Math.round(((present + late + halfDay * 0.5) / totalMarked) * 1000) / 10;
}

function emptyFinanceBasis(accountingStatus: 'legacy_unposted' | 'gl_posted'): DashboardFinanceBasisSummary {
  return {
    accountingStatus,
    netBilled: '0.00',
    totalCollected: '0.00',
    totalOutstanding: '0.00',
    todayCollected: '0.00',
    invoiceCount: 0,
  };
}

function buildAnnouncementVisibilitySql(actor: AuthActor, userIdIdx: number, roleIdx: number): string {
  if (actor.role === 'admin' || actor.role === 'principal') {
    return 'TRUE';
  }
  if (actor.role === 'student') {
    return `a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at >= NOW()) AND EXISTS (
      SELECT 1 FROM announcement_audiences aud
      WHERE aud.announcement_id = a.id AND (
        aud.audience_type = 'all_school'
        OR (aud.audience_type = 'role' AND aud.role_code = $${roleIdx})
        OR EXISTS (
          SELECT 1 FROM students st
          INNER JOIN student_enrollments e ON e.student_id = st.id AND e.is_current = TRUE
          INNER JOIN class_sections sec ON sec.id = e.section_id
          WHERE st.user_id = $${userIdIdx} AND (
            (aud.audience_type = 'academic_year' AND aud.academic_year_id = sec.academic_year_id)
            OR (aud.audience_type = 'class' AND aud.class_id = sec.class_id)
            OR (aud.audience_type = 'section' AND aud.section_id = sec.id)
          )
        )
      )
    )`;
  }
  if (actor.role === 'parent') {
    return `a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at >= NOW()) AND EXISTS (
      SELECT 1 FROM announcement_audiences aud
      WHERE aud.announcement_id = a.id AND (
        aud.audience_type = 'all_school'
        OR (aud.audience_type = 'role' AND aud.role_code = $${roleIdx})
        OR EXISTS (
          SELECT 1 FROM guardians g
          INNER JOIN student_guardians sg ON sg.guardian_id = g.id
          INNER JOIN student_enrollments e ON e.student_id = sg.student_id AND e.is_current = TRUE
          INNER JOIN class_sections sec ON sec.id = e.section_id
          WHERE g.user_id = $${userIdIdx} AND (
            (aud.audience_type = 'academic_year' AND aud.academic_year_id = sec.academic_year_id)
            OR (aud.audience_type = 'class' AND aud.class_id = sec.class_id)
            OR (aud.audience_type = 'section' AND aud.section_id = sec.id)
          )
        )
      )
    )`;
  }
  return `a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at >= NOW()) AND EXISTS (
    SELECT 1 FROM announcement_audiences aud
    WHERE aud.announcement_id = a.id AND (
      aud.audience_type = 'all_school'
      OR (aud.audience_type = 'role' AND aud.role_code = $${roleIdx})
    )
  )`;
}

function buildCalendarAudienceSql(actor: AuthActor, userIdIdx: number): string {
  if (actor.role === 'admin' || actor.role === 'principal') {
    return 'TRUE';
  }
  if (actor.role === 'teacher') {
    return `ev.audience_scope IN ('all_school', 'staff_only', 'teachers_only')
      OR (ev.audience_scope = 'class_section' AND EXISTS (
        SELECT 1 FROM staff_members sf
        LEFT JOIN class_sections cs ON cs.class_teacher_staff_id = sf.id
        LEFT JOIN teacher_assignments ta ON ta.staff_id = sf.id AND ta.status = 'active'
        WHERE sf.user_id = $${userIdIdx}
          AND (
            ev.class_id IN (cs.class_id, ta.class_id)
            OR ev.section_id IN (cs.id, ta.section_id)
          )
      ))`;
  }
  if (actor.role === 'student') {
    return `ev.audience_scope IN ('all_school', 'students_parents')
      OR (ev.audience_scope = 'class_section' AND EXISTS (
        SELECT 1 FROM students st
        INNER JOIN student_enrollments e ON e.student_id = st.id AND e.is_current = TRUE
        INNER JOIN class_sections sec ON sec.id = e.section_id
        WHERE st.user_id = $${userIdIdx}
          AND (ev.section_id = sec.id OR (ev.section_id IS NULL AND ev.class_id = sec.class_id))
      ))`;
  }
  if (actor.role === 'parent') {
    return `ev.audience_scope IN ('all_school', 'students_parents')
      OR (ev.audience_scope = 'class_section' AND EXISTS (
        SELECT 1 FROM guardians g
        INNER JOIN student_guardians sg ON sg.guardian_id = g.id
        INNER JOIN student_enrollments e ON e.student_id = sg.student_id AND e.is_current = TRUE
        INNER JOIN class_sections sec ON sec.id = e.section_id
        WHERE g.user_id = $${userIdIdx}
          AND (ev.section_id = sec.id OR (ev.section_id IS NULL AND ev.class_id = sec.class_id))
      ))`;
  }
  return `ev.audience_scope IN ('all_school', 'staff_only')`;
}

async function loadSchoolStudentsStats(referenceDate: string): Promise<DashboardStudentStats> {
  const [countsRes, byClassRes, bySectionRes] = await Promise.all([
    query<{ total: number; active: number; newly_admitted: number; withdrawn: number }>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'active')::int AS active,
              COUNT(*) FILTER (WHERE admission_date >= ($1::date - INTERVAL '30 days')::date AND admission_date <= $1::date)::int AS newly_admitted,
              COUNT(*) FILTER (WHERE status = 'withdrawn')::int AS withdrawn
       FROM students`,
      [referenceDate],
    ),
    query<{ class_id: string; class_name: string; student_count: number }>(
      `SELECT sc.id AS class_id,
              sc.name AS class_name,
              COUNT(DISTINCT e.student_id)::int AS student_count
       FROM school_classes sc
       LEFT JOIN student_enrollments e ON e.class_id = sc.id AND e.is_current = TRUE
       LEFT JOIN students s ON s.id = e.student_id AND s.status = 'active'
       WHERE sc.status = 'active'
       GROUP BY sc.id, sc.name, sc.display_order
       ORDER BY sc.display_order ASC, sc.name ASC
       LIMIT 30`,
    ),
    query<{ section_id: string; class_id: string; class_name: string; section_name: string; student_count: number; capacity: number }>(
      `SELECT sec.id AS section_id,
              sc.id AS class_id,
              sc.name AS class_name,
              sec.name AS section_name,
              COUNT(DISTINCT s.id)::int AS student_count,
              sec.capacity::int AS capacity
       FROM class_sections sec
       INNER JOIN school_classes sc ON sc.id = sec.class_id
       LEFT JOIN student_enrollments e ON e.section_id = sec.id AND e.is_current = TRUE
       LEFT JOIN students s ON s.id = e.student_id AND s.status = 'active'
       WHERE sec.status = 'active' AND sc.status = 'active'
       GROUP BY sec.id, sc.id, sc.name, sc.display_order, sec.name, sec.capacity
       ORDER BY sc.display_order ASC, sc.name ASC, sec.name ASC
       LIMIT 40`,
    ),
  ]);

  const c = countsRes.rows[0];
  return {
    total: c?.total ?? 0,
    active: c?.active ?? 0,
    newlyAdmitted30d: c?.newly_admitted ?? 0,
    withdrawn: c?.withdrawn ?? 0,
    byClass: byClassRes.rows.map((r) => ({
      classId: r.class_id,
      className: r.class_name,
      studentCount: r.student_count,
    })),
    bySection: bySectionRes.rows.map((r) => ({
      sectionId: r.section_id,
      classId: r.class_id,
      className: r.class_name,
      sectionName: r.section_name,
      studentCount: r.student_count,
      capacity: r.capacity,
    })),
  };
}

async function loadSchoolStaffStats(): Promise<DashboardStaffStats> {
  const res = await query<{ total: number; active: number; active_teachers: number; active_non_teaching: number }>(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE employment_status = 'active')::int AS active,
            COUNT(*) FILTER (WHERE employment_status = 'active' AND staff_type = 'teacher')::int AS active_teachers,
            COUNT(*) FILTER (WHERE employment_status = 'active' AND staff_type <> 'teacher')::int AS active_non_teaching
     FROM staff_members`,
  );
  const row = res.rows[0];
  return {
    total: row?.total ?? 0,
    active: row?.active ?? 0,
    activeTeachers: row?.active_teachers ?? 0,
    activeNonTeaching: row?.active_non_teaching ?? 0,
  };
}

async function loadSchoolStudentAttendanceToday(referenceDate: string): Promise<DashboardStudentAttendanceToday> {
  const res = await query<{
    total_marked: number;
    present_count: number;
    absent_count: number;
    late_count: number;
    excused_count: number;
  }>(
    `SELECT COUNT(r.id)::int AS total_marked,
            COUNT(r.id) FILTER (WHERE r.status = 'present')::int AS present_count,
            COUNT(r.id) FILTER (WHERE r.status = 'absent')::int AS absent_count,
            COUNT(r.id) FILTER (WHERE r.status = 'late')::int AS late_count,
            COUNT(r.id) FILTER (WHERE r.status = 'excused')::int AS excused_count
     FROM student_attendance_sessions s
     INNER JOIN student_attendance_records r ON r.session_id = s.id
     WHERE s.attendance_date = $1::date`,
    [referenceDate],
  );
  const r = res.rows[0];
  const totalMarked = r?.total_marked ?? 0;
  const present = r?.present_count ?? 0;
  const absent = r?.absent_count ?? 0;
  const late = r?.late_count ?? 0;
  const excused = r?.excused_count ?? 0;
  return {
    date: referenceDate,
    totalMarked,
    present,
    absent,
    late,
    excused,
    ratePercent: computeStudentAttendanceRate(present, late, totalMarked),
  };
}

async function loadSchoolStaffAttendanceToday(referenceDate: string): Promise<DashboardStaffAttendanceToday> {
  const res = await query<{
    total_marked: number;
    present_count: number;
    absent_count: number;
    late_count: number;
    half_day_count: number;
    on_leave_count: number;
  }>(
    `SELECT COUNT(*)::int AS total_marked,
            COUNT(*) FILTER (WHERE status = 'present')::int AS present_count,
            COUNT(*) FILTER (WHERE status = 'absent')::int AS absent_count,
            COUNT(*) FILTER (WHERE status = 'late')::int AS late_count,
            COUNT(*) FILTER (WHERE status = 'half_day')::int AS half_day_count,
            COUNT(*) FILTER (WHERE status = 'on_leave')::int AS on_leave_count
     FROM staff_attendance_records
     WHERE attendance_date = $1::date`,
    [referenceDate],
  );
  const r = res.rows[0];
  const totalMarked = r?.total_marked ?? 0;
  const present = r?.present_count ?? 0;
  const absent = r?.absent_count ?? 0;
  const late = r?.late_count ?? 0;
  const halfDay = r?.half_day_count ?? 0;
  const onLeave = r?.on_leave_count ?? 0;
  return {
    date: referenceDate,
    totalMarked,
    present,
    absent,
    late,
    halfDay,
    onLeave,
    ratePercent: computeStaffAttendanceRate(present, late, halfDay, totalMarked),
  };
}

async function loadAcademicsOverview(referenceDate: string): Promise<DashboardAcademicsOverview> {
  const [metaRes, upcomingRes, recentRes] = await Promise.all([
    query<{ current_year: string | null; active_classes: number; active_sections: number }>(
      `SELECT
         (SELECT name FROM academic_years WHERE is_active = TRUE ORDER BY start_date DESC LIMIT 1) AS current_year,
         (SELECT COUNT(*)::int FROM school_classes WHERE status = 'active') AS active_classes,
         (SELECT COUNT(*)::int FROM class_sections WHERE status = 'active') AS active_sections`,
    ),
    query<{
      id: string;
      name: string;
      code: string;
      start_date: string;
      end_date: string;
      status: string;
      published_at: string | null;
    }>(
      `SELECT id, name, code, start_date::text AS start_date, end_date::text AS end_date,
              status, published_at::text AS published_at
       FROM examinations
       WHERE status <> 'archived' AND end_date >= $1::date
       ORDER BY start_date ASC
       LIMIT 6`,
      [referenceDate],
    ),
    query<{
      id: string;
      name: string;
      code: string;
      start_date: string;
      end_date: string;
      status: string;
      published_at: string | null;
    }>(
      `SELECT id, name, code, start_date::text AS start_date, end_date::text AS end_date,
              status, published_at::text AS published_at
       FROM examinations
       WHERE status <> 'archived'
       ORDER BY COALESCE(published_at, updated_at, created_at) DESC
       LIMIT 5`,
    ),
  ]);

  const m = metaRes.rows[0];
  const mapExam = (r: {
    id: string;
    name: string;
    code: string;
    start_date: string;
    end_date: string;
    status: string;
    published_at: string | null;
  }): DashboardExamSummary => ({
    id: r.id,
    name: r.name,
    code: r.code,
    startDate: r.start_date,
    endDate: r.end_date,
    status: r.status,
    publishedAt: r.published_at,
  });

  return {
    currentAcademicYear: m?.current_year ?? null,
    activeClasses: m?.active_classes ?? 0,
    activeSections: m?.active_sections ?? 0,
    upcomingExams: upcomingRes.rows.map(mapExam),
    recentExamActivity: recentRes.rows.map(mapExam),
  };
}

async function loadSchoolFinanceOverview(referenceDate: string): Promise<DashboardFinanceOverview> {
  const [invoicesRes, todayPaymentsRes, pendingApprovalsRes] = await Promise.all([
    query<{
      accounting_status: 'legacy_unposted' | 'gl_posted';
      net_billed: string;
      total_collected: string;
      total_outstanding: string;
      invoice_count: number;
    }>(
      `SELECT accounting_status,
              COALESCE(SUM(net_amount), 0)::text AS net_billed,
              COALESCE(SUM(paid_amount), 0)::text AS total_collected,
              COALESCE(SUM(balance_amount), 0)::text AS total_outstanding,
              COUNT(*)::int AS invoice_count
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status IN ('legacy_unposted', 'gl_posted')
       GROUP BY accounting_status`,
    ),
    query<{ accounting_status: 'legacy_unposted' | 'gl_posted'; today_collected: string }>(
      `SELECT accounting_status,
              COALESCE(SUM(amount), 0)::text AS today_collected
       FROM fee_payments
       WHERE payment_date = $1::date
         AND status IN ('completed', 'partially_refunded')
         AND accounting_status IN ('legacy_unposted', 'gl_posted')
       GROUP BY accounting_status`,
      [referenceDate],
    ),
    query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM finance_approval_requests WHERE status = 'pending'`,
    ),
  ]);

  const legacyUnposted = emptyFinanceBasis('legacy_unposted');
  const glPosted = emptyFinanceBasis('gl_posted');

  for (const row of invoicesRes.rows) {
    const target = row.accounting_status === 'gl_posted' ? glPosted : legacyUnposted;
    target.netBilled = row.net_billed;
    target.totalCollected = row.total_collected;
    target.totalOutstanding = row.total_outstanding;
    target.invoiceCount = row.invoice_count;
  }

  for (const row of todayPaymentsRes.rows) {
    const target = row.accounting_status === 'gl_posted' ? glPosted : legacyUnposted;
    target.todayCollected = row.today_collected;
  }

  return {
    legacyUnposted,
    glPosted,
    pendingApprovalsCount: pendingApprovalsRes.rows[0]?.cnt ?? 0,
  };
}

async function loadTeacherScope(userId: string, referenceDate: string): Promise<DashboardTeacherScope> {
  const [sectionsRes, subjectsRes, upcomingExamsRes] = await Promise.all([
    query<{
      section_id: string;
      class_id: string;
      class_name: string;
      section_name: string;
      room_label: string | null;
      is_class_teacher: boolean;
      student_count: number;
      today_total_marked: number;
      today_present: number;
      today_absent: number;
      today_late: number;
      today_excused: number;
    }>(
      `WITH teacher_staff AS (
         SELECT id FROM staff_members WHERE user_id = $1 LIMIT 1
       ),
       scoped_sections AS (
         SELECT DISTINCT cs.id, cs.class_id, cs.name AS section_name, cs.room_label,
                (cs.class_teacher_staff_id = ts.id) AS is_class_teacher
         FROM teacher_staff ts
         INNER JOIN class_sections cs ON cs.status = 'active' AND (
           cs.class_teacher_staff_id = ts.id
           OR EXISTS (
             SELECT 1 FROM teacher_assignments ta
             WHERE ta.section_id = cs.id AND ta.staff_id = ts.id AND ta.status = 'active'
           )
         )
       )
       SELECT ss.id AS section_id,
              ss.class_id,
              sc.name AS class_name,
              ss.section_name,
              ss.room_label,
              ss.is_class_teacher,
              (SELECT COUNT(DISTINCT e.student_id)::int
               FROM student_enrollments e
               INNER JOIN students st ON st.id = e.student_id AND st.status = 'active'
               WHERE e.section_id = ss.id AND e.is_current = TRUE) AS student_count,
              COALESCE(att.total_marked, 0)::int AS today_total_marked,
              COALESCE(att.present_count, 0)::int AS today_present,
              COALESCE(att.absent_count, 0)::int AS today_absent,
              COALESCE(att.late_count, 0)::int AS today_late,
              COALESCE(att.excused_count, 0)::int AS today_excused
       FROM scoped_sections ss
       INNER JOIN school_classes sc ON sc.id = ss.class_id
       LEFT JOIN LATERAL (
         SELECT COUNT(r.id)::int AS total_marked,
                COUNT(r.id) FILTER (WHERE r.status = 'present')::int AS present_count,
                COUNT(r.id) FILTER (WHERE r.status = 'absent')::int AS absent_count,
                COUNT(r.id) FILTER (WHERE r.status = 'late')::int AS late_count,
                COUNT(r.id) FILTER (WHERE r.status = 'excused')::int AS excused_count
         FROM student_attendance_sessions ses
         INNER JOIN student_attendance_records r ON r.session_id = ses.id
         WHERE ses.section_id = ss.id AND ses.attendance_date = $2::date
       ) att ON TRUE
       ORDER BY sc.display_order ASC, sc.name ASC, ss.section_name ASC
       LIMIT 30`,
      [userId, referenceDate],
    ),
    query<{
      section_id: string;
      class_name: string;
      section_name: string;
      subject_id: string;
      subject_name: string;
      subject_code: string;
    }>(
      `SELECT ta.section_id,
              sc.name AS class_name,
              sec.name AS section_name,
              sub.id AS subject_id,
              sub.name AS subject_name,
              sub.code AS subject_code
       FROM teacher_assignments ta
       INNER JOIN staff_members sf ON sf.id = ta.staff_id
       INNER JOIN class_sections sec ON sec.id = ta.section_id
       INNER JOIN school_classes sc ON sc.id = ta.class_id
       INNER JOIN subjects sub ON sub.id = ta.subject_id
       WHERE sf.user_id = $1 AND ta.status = 'active'
       ORDER BY sc.display_order ASC, sec.name ASC, sub.name ASC
       LIMIT 40`,
      [userId],
    ),
    query<{
      id: string;
      name: string;
      code: string;
      start_date: string;
      end_date: string;
      status: string;
      published_at: string | null;
    }>(
      `SELECT id, name, code, start_date::text AS start_date, end_date::text AS end_date,
              status, published_at::text AS published_at
       FROM examinations
       WHERE status <> 'archived' AND end_date >= $1::date
       ORDER BY start_date ASC
       LIMIT 6`,
      [referenceDate],
    ),
  ]);

  return {
    assignedSections: sectionsRes.rows.map((r) => ({
      sectionId: r.section_id,
      classId: r.class_id,
      className: r.class_name,
      sectionName: r.section_name,
      roomLabel: r.room_label,
      isClassTeacher: r.is_class_teacher,
      studentCount: r.student_count,
      todayTotalMarked: r.today_total_marked,
      todayPresent: r.today_present,
      todayAbsent: r.today_absent,
      todayLate: r.today_late,
      todayExcused: r.today_excused,
    })),
    assignedSubjects: subjectsRes.rows.map((r) => ({
      sectionId: r.section_id,
      className: r.class_name,
      sectionName: r.section_name,
      subjectId: r.subject_id,
      subjectName: r.subject_name,
      subjectCode: r.subject_code,
    })),
    upcomingExams: upcomingExamsRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      code: r.code,
      startDate: r.start_date,
      endDate: r.end_date,
      status: r.status,
      publishedAt: r.published_at,
    })),
  };
}

async function loadPersonalStudents(actor: AuthActor, referenceDate: string): Promise<DashboardPersonalStudentSummary[]> {
  const ownershipSql =
    actor.role === 'student'
      ? `s.user_id = $1`
      : `EXISTS (
           SELECT 1 FROM student_guardians sg
           INNER JOIN guardians g ON g.id = sg.guardian_id
           WHERE sg.student_id = s.id AND g.user_id = $1
         )`;

  const studentsRes = await query<{
    student_id: string;
    student_code: string;
    full_name: string;
    class_name: string | null;
    section_name: string | null;
  }>(
    `SELECT s.id AS student_id,
            s.student_code,
            s.full_name,
            sc.name AS class_name,
            sec.name AS section_name
     FROM students s
     LEFT JOIN student_enrollments e ON e.student_id = s.id AND e.is_current = TRUE
     LEFT JOIN school_classes sc ON sc.id = e.class_id
     LEFT JOIN class_sections sec ON sec.id = e.section_id
     WHERE ${ownershipSql}
     ORDER BY s.full_name ASC
     LIMIT 15`,
    [actor.userId],
  );

  if (studentsRes.rows.length === 0) {
    return [];
  }

  const studentIds = studentsRes.rows.map((r) => r.student_id);

  const [todayAttRes, att30Res, resultsRes, invoicesRes, todayPaymentsRes] = await Promise.all([
    query<{ student_id: string; status: 'present' | 'absent' | 'late' | 'excused'; remarks: string | null }>(
      `SELECT r.student_id, r.status, r.remarks
       FROM student_attendance_records r
       INNER JOIN student_attendance_sessions ses ON ses.id = r.session_id
       WHERE r.student_id = ANY($1::uuid[]) AND ses.attendance_date = $2::date`,
      [studentIds, referenceDate],
    ),
    query<{
      student_id: string;
      total_marked: number;
      present_count: number;
      absent_count: number;
      late_count: number;
      excused_count: number;
    }>(
      `SELECT r.student_id,
              COUNT(r.id)::int AS total_marked,
              COUNT(r.id) FILTER (WHERE r.status = 'present')::int AS present_count,
              COUNT(r.id) FILTER (WHERE r.status = 'absent')::int AS absent_count,
              COUNT(r.id) FILTER (WHERE r.status = 'late')::int AS late_count,
              COUNT(r.id) FILTER (WHERE r.status = 'excused')::int AS excused_count
       FROM student_attendance_records r
       INNER JOIN student_attendance_sessions ses ON ses.id = r.session_id
       WHERE r.student_id = ANY($1::uuid[])
         AND ses.attendance_date >= ($2::date - INTERVAL '30 days')::date
         AND ses.attendance_date <= $2::date
       GROUP BY r.student_id`,
      [studentIds, referenceDate],
    ),
    // Strictly published examinations only — students/parents never see draft/unreviewed marks.
    query<{
      student_id: string;
      examination_id: string;
      examination_name: string;
      percentage: string;
      gpa: string | null;
      overall_grade: string;
      is_passed: boolean;
      merit_rank: number | null;
      section_rank: number | null;
      published_at: string | null;
    }>(
      `SELECT er.student_id,
              er.examination_id,
              ex.name AS examination_name,
              er.percentage::text AS percentage,
              er.gpa::text AS gpa,
              er.overall_grade,
              er.is_passed,
              er.merit_rank,
              er.section_rank,
              COALESCE(er.published_at, ex.published_at)::text AS published_at
       FROM exam_results er
       INNER JOIN examinations ex ON ex.id = er.examination_id
       WHERE er.student_id = ANY($1::uuid[])
         AND ex.status = 'published'
       ORDER BY COALESCE(er.published_at, ex.published_at) DESC
       LIMIT 30`,
      [studentIds],
    ),
    query<{
      student_id: string;
      accounting_status: 'legacy_unposted' | 'gl_posted';
      net_billed: string;
      total_collected: string;
      total_outstanding: string;
      invoice_count: number;
    }>(
      `SELECT student_id,
              accounting_status,
              COALESCE(SUM(net_amount), 0)::text AS net_billed,
              COALESCE(SUM(paid_amount), 0)::text AS total_collected,
              COALESCE(SUM(balance_amount), 0)::text AS total_outstanding,
              COUNT(*)::int AS invoice_count
       FROM student_fee_invoices
       WHERE student_id = ANY($1::uuid[])
         AND status <> 'cancelled'
         AND accounting_status IN ('legacy_unposted', 'gl_posted')
       GROUP BY student_id, accounting_status`,
      [studentIds],
    ),
    query<{
      student_id: string;
      accounting_status: 'legacy_unposted' | 'gl_posted';
      today_collected: string;
    }>(
      `SELECT student_id,
              accounting_status,
              COALESCE(SUM(amount), 0)::text AS today_collected
       FROM fee_payments
       WHERE student_id = ANY($1::uuid[])
         AND payment_date = $2::date
         AND status IN ('completed', 'partially_refunded')
         AND accounting_status IN ('legacy_unposted', 'gl_posted')
       GROUP BY student_id, accounting_status`,
      [studentIds, referenceDate],
    ),
  ]);

  const todayMap = new Map(todayAttRes.rows.map((r) => [r.student_id, r]));
  const att30Map = new Map(att30Res.rows.map((r) => [r.student_id, r]));

  return studentsRes.rows.map((student) => {
    const today = todayMap.get(student.student_id);
    const a30 = att30Map.get(student.student_id);
    const totalMarked = a30?.total_marked ?? 0;
    const present = a30?.present_count ?? 0;
    const absent = a30?.absent_count ?? 0;
    const late = a30?.late_count ?? 0;
    const excused = a30?.excused_count ?? 0;

    const legacyUnposted = emptyFinanceBasis('legacy_unposted');
    const glPosted = emptyFinanceBasis('gl_posted');

    for (const inv of invoicesRes.rows) {
      if (inv.student_id !== student.student_id) continue;
      const target = inv.accounting_status === 'gl_posted' ? glPosted : legacyUnposted;
      target.netBilled = inv.net_billed;
      target.totalCollected = inv.total_collected;
      target.totalOutstanding = inv.total_outstanding;
      target.invoiceCount = inv.invoice_count;
    }

    for (const pay of todayPaymentsRes.rows) {
      if (pay.student_id !== student.student_id) continue;
      const target = pay.accounting_status === 'gl_posted' ? glPosted : legacyUnposted;
      target.todayCollected = pay.today_collected;
    }

    const publishedResults = resultsRes.rows
      .filter((r) => r.student_id === student.student_id)
      .slice(0, 5)
      .map((r) => ({
        examinationId: r.examination_id,
        examinationName: r.examination_name,
        percentage: r.percentage,
        gpa: r.gpa,
        overallGrade: r.overall_grade,
        isPassed: r.is_passed,
        meritRank: r.merit_rank,
        sectionRank: r.section_rank,
        publishedAt: r.published_at,
      }));

    return {
      studentId: student.student_id,
      studentCode: student.student_code,
      fullName: student.full_name,
      className: student.class_name,
      sectionName: student.section_name,
      attendanceToday: {
        status: today?.status ?? null,
        remarks: today?.remarks ?? null,
      },
      attendanceLast30d: {
        totalMarked,
        present,
        absent,
        late,
        excused,
        ratePercent: computeStudentAttendanceRate(present, late, totalMarked),
      },
      publishedResults,
      fees: {
        legacyUnposted,
        glPosted,
      },
    };
  });
}

async function loadOwnStaffAttendance(
  userId: string,
  referenceDate: string,
): Promise<DashboardOwnStaffAttendance | null> {
  const staffRes = await query<{ id: string }>(
    `SELECT id FROM staff_members WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  const staffId = staffRes.rows[0]?.id;
  if (!staffId) return null;

  const [todayRes, last30Res] = await Promise.all([
    query<{ status: 'present' | 'absent' | 'late' | 'half_day' | 'on_leave' }>(
      `SELECT status FROM staff_attendance_records WHERE staff_id = $1 AND attendance_date = $2::date LIMIT 1`,
      [staffId, referenceDate],
    ),
    query<{
      total_marked: number;
      present_count: number;
      absent_count: number;
      late_count: number;
      half_day_count: number;
      on_leave_count: number;
    }>(
      `SELECT COUNT(*)::int AS total_marked,
              COUNT(*) FILTER (WHERE status = 'present')::int AS present_count,
              COUNT(*) FILTER (WHERE status = 'absent')::int AS absent_count,
              COUNT(*) FILTER (WHERE status = 'late')::int AS late_count,
              COUNT(*) FILTER (WHERE status = 'half_day')::int AS half_day_count,
              COUNT(*) FILTER (WHERE status = 'on_leave')::int AS on_leave_count
       FROM staff_attendance_records
       WHERE staff_id = $1
         AND attendance_date >= ($2::date - INTERVAL '30 days')::date
         AND attendance_date <= $2::date`,
      [staffId, referenceDate],
    ),
  ]);

  const l = last30Res.rows[0];
  const totalMarked = l?.total_marked ?? 0;
  const present = l?.present_count ?? 0;
  const absent = l?.absent_count ?? 0;
  const late = l?.late_count ?? 0;
  const halfDay = l?.half_day_count ?? 0;
  const onLeave = l?.on_leave_count ?? 0;

  return {
    date: referenceDate,
    todayStatus: todayRes.rows[0]?.status ?? null,
    last30d: {
      totalMarked,
      present,
      absent,
      late,
      halfDay,
      onLeave,
      ratePercent: computeStaffAttendanceRate(present, late, halfDay, totalMarked),
    },
  };
}

async function loadUpcomingEvents(actor: AuthActor): Promise<DashboardUpcomingEvent[]> {
  const needsUserParam = actor.role !== 'admin' && actor.role !== 'principal' && actor.role !== 'staff' && actor.role !== 'accountant';
  const audienceSql = buildCalendarAudienceSql(actor, 1);
  const res = await query<{
    id: string;
    title: string;
    category: string;
    start_at: string;
    end_at: string;
    is_all_day: boolean;
    location: string | null;
    audience_scope: string;
  }>(
    `SELECT ev.id, ev.title, ev.category, ev.start_at::text AS start_at, ev.end_at::text AS end_at,
            ev.is_all_day, ev.location, ev.audience_scope
     FROM academic_calendar_events ev
     WHERE ev.status = 'active'
       AND ev.end_at >= NOW()
       AND (${audienceSql})
     ORDER BY ev.start_at ASC
     LIMIT 6`,
    needsUserParam ? [actor.userId] : [],
  );

  return res.rows.map((r) => ({
    id: r.id,
    title: r.title,
    category: r.category,
    startAt: r.start_at,
    endAt: r.end_at,
    isAllDay: r.is_all_day,
    location: r.location,
    audienceScope: r.audience_scope,
  }));
}

async function loadRecentActivities(
  actor: AuthActor,
  access: DashboardAccessPlan,
): Promise<DashboardActivityItem[]> {
  const tasks: Array<Promise<DashboardActivityItem[]>> = [];

  if (access.canViewAdmissionsActivity) {
    tasks.push(
      query<{ id: string; full_name: string; student_code: string; admission_date: string; created_at: string }>(
        `SELECT id, full_name, student_code, admission_date::text AS admission_date, created_at::text AS created_at
         FROM students
         ORDER BY created_at DESC
         LIMIT 4`,
      ).then((res) =>
        res.rows.map((r) => ({
          id: `admission-${r.id}`,
          category: 'admission' as const,
          title: `Student admitted: ${r.full_name}`,
          subtitle: `${r.student_code} · Admission date ${r.admission_date}`,
          occurredAt: r.created_at,
          targetNav: 'students' as const,
        })),
      ),
    );
  }

  if (access.canViewPaymentsActivity) {
    tasks.push(
      query<{
        id: string;
        receipt_number: string;
        amount: string;
        accounting_status: string;
        student_name: string;
        created_at: string;
      }>(
        `SELECT p.id, p.receipt_number, p.amount::text AS amount, p.accounting_status,
                s.full_name AS student_name, p.created_at::text AS created_at
         FROM fee_payments p
         INNER JOIN students s ON s.id = p.student_id
         WHERE p.status IN ('completed', 'partially_refunded')
         ORDER BY p.created_at DESC
         LIMIT 4`,
      ).then((res) =>
        res.rows.map((r) => ({
          id: `payment-${r.id}`,
          category: 'payment' as const,
          title: `Payment received: ${r.receipt_number}`,
          subtitle: `${r.student_name} · ${r.amount} (${r.accounting_status === 'gl_posted' ? 'GL Posted' : 'Legacy Unposted'})`,
          occurredAt: r.created_at,
          targetNav: 'finance' as const,
        })),
      ),
    );
  }

  if (access.canViewAttendanceActivity) {
    tasks.push(
      query<{
        id: string;
        attendance_date: string;
        class_name: string;
        section_name: string;
        status: string;
        updated_at: string;
      }>(
        `SELECT ses.id, ses.attendance_date::text AS attendance_date,
                sc.name AS class_name, sec.name AS section_name,
                ses.status, ses.updated_at::text AS updated_at
         FROM student_attendance_sessions ses
         INNER JOIN class_sections sec ON sec.id = ses.section_id
         INNER JOIN school_classes sc ON sc.id = sec.class_id
         ORDER BY ses.updated_at DESC
         LIMIT 4`,
      ).then((res) =>
        res.rows.map((r) => ({
          id: `attendance-${r.id}`,
          category: 'attendance' as const,
          title: `Attendance ${r.status}: ${r.class_name} · ${r.section_name}`,
          subtitle: `Roll call date ${r.attendance_date}`,
          occurredAt: r.updated_at,
          targetNav: 'attendance' as const,
        })),
      ),
    );
  }

  if (access.canViewExamsActivity) {
    tasks.push(
      query<{ id: string; name: string; code: string; status: string; published_at: string | null; updated_at: string }>(
        `SELECT id, name, code, status, published_at::text AS published_at, updated_at::text AS updated_at
         FROM examinations
         WHERE status = 'published'
         ORDER BY COALESCE(published_at, updated_at) DESC
         LIMIT 3`,
      ).then((res) =>
        res.rows.map((r) => ({
          id: `exam-${r.id}`,
          category: 'exam' as const,
          title: `Exam published: ${r.name}`,
          subtitle: `Code ${r.code}`,
          occurredAt: r.published_at ?? r.updated_at,
          targetNav: 'exams' as const,
        })),
      ),
    );
  }

  // Announcements scoped to the authenticated user's exact audience.
  const annVisibilitySql = buildAnnouncementVisibilitySql(actor, 1, 2);
  tasks.push(
    query<{ id: string; title: string; category: string; priority: string; published_at: string | null; created_at: string }>(
      `SELECT a.id, a.title, a.category, a.priority, a.published_at::text AS published_at, a.created_at::text AS created_at
       FROM announcements a
       WHERE (${annVisibilitySql})
       ORDER BY COALESCE(a.published_at, a.created_at) DESC
       LIMIT 4`,
      actor.role === 'admin' || actor.role === 'principal' ? [] : [actor.userId, actor.role],
    ).then((res) =>
      res.rows.map((r) => ({
        id: `announcement-${r.id}`,
        category: 'announcement' as const,
        title: r.title,
        subtitle: `${r.category.replace(/_/g, ' ')} · ${r.priority} priority`,
        occurredAt: r.published_at ?? r.created_at,
        targetNav: 'communications' as const,
      })),
    ),
  );

  // Audit logs strictly gated by audit.read permission.
  if (access.canViewAuditActivity) {
    tasks.push(
      query<{ id: string; event_type: string; target_type: string | null; severity: 'info' | 'warning' | 'critical'; created_at: string }>(
        `SELECT id, event_type, target_type, severity, created_at::text AS created_at
         FROM audit_logs
         ORDER BY created_at DESC
         LIMIT 4`,
      ).then((res) =>
        res.rows.map((r) => ({
          id: `audit-${r.id}`,
          category: 'audit' as const,
          title: r.event_type.replace(/_/g, ' '),
          subtitle: r.target_type ? `Target: ${r.target_type}` : 'System audit event',
          occurredAt: r.created_at,
          targetNav: 'audit' as const,
          severity: r.severity,
        })),
      ),
    );
  }

  const results = await Promise.all(tasks);
  return results
    .flat()
    .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())
    .slice(0, 12);
}

export async function getDashboardData(actor: AuthActor): Promise<DashboardResponse> {
  const access = resolveDashboardAccess(actor);

  const settingsRes = await query<{ timezone: string | null; currency_code: string | null; currency_symbol: string | null }>(
    `SELECT timezone, currency_code, currency_symbol FROM school_settings WHERE id = 1 LIMIT 1`,
  );
  const settings = settingsRes.rows[0];
  const timezone = sanitizeTimezone(settings?.timezone);
  const currencyCode = settings?.currency_code?.trim() || DEFAULT_DASHBOARD_CURRENCY_CODE;
  const currencySymbol = settings?.currency_symbol?.trim() || DEFAULT_DASHBOARD_CURRENCY_SYMBOL;

  const dateRes = await query<{ ref_date: string }>(
    `SELECT (NOW() AT TIME ZONE $1)::date::text AS ref_date`,
    [timezone],
  );
  const referenceDate = dateRes.rows[0]!.ref_date;

  const [
    students,
    staff,
    studentAttendanceToday,
    staffAttendanceToday,
    academics,
    finance,
    teacherScope,
    personalStudents,
    ownStaffAttendance,
    upcomingEvents,
    recentActivities,
  ] = await Promise.all([
    access.canViewSchoolStudents ? loadSchoolStudentsStats(referenceDate) : Promise.resolve(null),
    access.canViewSchoolStaff ? loadSchoolStaffStats() : Promise.resolve(null),
    access.canViewSchoolStudentAttendance ? loadSchoolStudentAttendanceToday(referenceDate) : Promise.resolve(null),
    access.canViewSchoolStaffAttendance ? loadSchoolStaffAttendanceToday(referenceDate) : Promise.resolve(null),
    access.canViewAcademics ? loadAcademicsOverview(referenceDate) : Promise.resolve(null),
    access.canViewSchoolFinance ? loadSchoolFinanceOverview(referenceDate) : Promise.resolve(null),
    access.canViewTeacherScope ? loadTeacherScope(actor.userId, referenceDate) : Promise.resolve(null),
    access.canViewPersonalStudents ? loadPersonalStudents(actor, referenceDate) : Promise.resolve(null),
    access.canViewOwnStaffAttendance ? loadOwnStaffAttendance(actor.userId, referenceDate) : Promise.resolve(null),
    loadUpcomingEvents(actor),
    loadRecentActivities(actor, access),
  ]);

  const visibleSections: string[] = [];
  if (students) visibleSections.push('students');
  if (staff) visibleSections.push('staff');
  if (studentAttendanceToday) visibleSections.push('studentAttendanceToday');
  if (staffAttendanceToday) visibleSections.push('staffAttendanceToday');
  if (academics) visibleSections.push('academics');
  if (finance) visibleSections.push('finance');
  if (teacherScope) visibleSections.push('teacherScope');
  if (personalStudents) visibleSections.push('personalStudents');
  if (ownStaffAttendance) visibleSections.push('ownStaffAttendance');
  visibleSections.push('upcomingEvents', 'recentActivities', 'notifications');

  return {
    generatedAt: new Date().toISOString(),
    role: actor.role,
    roleView: access.roleView,
    referenceDate,
    currencyCode,
    currencySymbol,
    timezone,
    students,
    staff,
    studentAttendanceToday,
    staffAttendanceToday,
    academics,
    finance,
    teacherScope,
    personalStudents,
    ownStaffAttendance,
    upcomingEvents,
    recentActivities,
    visibleSections,
  };
}
