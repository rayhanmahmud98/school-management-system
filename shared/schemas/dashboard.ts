import type { UserRole } from './auth.ts';

export type DashboardRoleView =
  | 'executive'
  | 'accountant'
  | 'teacher'
  | 'student'
  | 'parent'
  | 'staff';

export type DashboardNavTarget =
  | 'overview'
  | 'sessions'
  | 'students'
  | 'guardians'
  | 'staff'
  | 'academics'
  | 'attendance'
  | 'exams'
  | 'finance'
  | 'library'
  | 'transport'
  | 'communications'
  | 'reports'
  | 'users'
  | 'roles'
  | 'audit';

export interface DashboardClassDistribution {
  classId: string;
  className: string;
  studentCount: number;
}

export interface DashboardSectionDistribution {
  sectionId: string;
  classId: string;
  className: string;
  sectionName: string;
  studentCount: number;
  capacity: number;
}

export interface DashboardStudentStats {
  total: number;
  active: number;
  newlyAdmitted30d: number;
  withdrawn: number;
  byClass: DashboardClassDistribution[];
  bySection: DashboardSectionDistribution[];
}

export interface DashboardStaffStats {
  total: number;
  active: number;
  activeTeachers: number;
  activeNonTeaching: number;
}

export interface DashboardStudentAttendanceToday {
  date: string;
  totalMarked: number;
  present: number;
  absent: number;
  late: number;
  excused: number;
  ratePercent: number | null;
}

export interface DashboardStaffAttendanceToday {
  date: string;
  totalMarked: number;
  present: number;
  absent: number;
  late: number;
  halfDay: number;
  onLeave: number;
  ratePercent: number | null;
}

export interface DashboardExamSummary {
  id: string;
  name: string;
  code: string;
  startDate: string;
  endDate: string;
  status: string;
  publishedAt: string | null;
}

export interface DashboardAcademicsOverview {
  currentAcademicYear: string | null;
  activeClasses: number;
  activeSections: number;
  upcomingExams: DashboardExamSummary[];
  recentExamActivity: DashboardExamSummary[];
}

export interface DashboardFinanceBasisSummary {
  accountingStatus: 'legacy_unposted' | 'gl_posted';
  netBilled: string;
  totalCollected: string;
  totalOutstanding: string;
  todayCollected: string;
  invoiceCount: number;
}

export interface DashboardFinanceOverview {
  legacyUnposted: DashboardFinanceBasisSummary;
  glPosted: DashboardFinanceBasisSummary;
  pendingApprovalsCount: number;
}

export interface DashboardTeacherAssignedSection {
  sectionId: string;
  classId: string;
  className: string;
  sectionName: string;
  roomLabel: string | null;
  isClassTeacher: boolean;
  studentCount: number;
  todayTotalMarked: number;
  todayPresent: number;
  todayAbsent: number;
  todayLate: number;
  todayExcused: number;
}

export interface DashboardTeacherAssignedSubject {
  sectionId: string;
  className: string;
  sectionName: string;
  subjectId: string;
  subjectName: string;
  subjectCode: string;
}

export interface DashboardTeacherScope {
  assignedSections: DashboardTeacherAssignedSection[];
  assignedSubjects: DashboardTeacherAssignedSubject[];
  upcomingExams: DashboardExamSummary[];
}

export interface DashboardPublishedResultItem {
  examinationId: string;
  examinationName: string;
  percentage: string;
  gpa: string | null;
  overallGrade: string;
  isPassed: boolean;
  meritRank: number | null;
  sectionRank: number | null;
  publishedAt: string | null;
}

export interface DashboardPersonalStudentSummary {
  studentId: string;
  studentCode: string;
  fullName: string;
  className: string | null;
  sectionName: string | null;
  attendanceToday: {
    status: 'present' | 'absent' | 'late' | 'excused' | null;
    remarks: string | null;
  };
  attendanceLast30d: {
    totalMarked: number;
    present: number;
    absent: number;
    late: number;
    excused: number;
    ratePercent: number | null;
  };
  publishedResults: DashboardPublishedResultItem[];
  fees: {
    legacyUnposted: DashboardFinanceBasisSummary;
    glPosted: DashboardFinanceBasisSummary;
  };
}

export interface DashboardOwnStaffAttendance {
  date: string;
  todayStatus: 'present' | 'absent' | 'late' | 'half_day' | 'on_leave' | null;
  last30d: {
    totalMarked: number;
    present: number;
    absent: number;
    late: number;
    halfDay: number;
    onLeave: number;
    ratePercent: number | null;
  };
}

export interface DashboardUpcomingEvent {
  id: string;
  title: string;
  category: string;
  startAt: string;
  endAt: string;
  isAllDay: boolean;
  location: string | null;
  audienceScope: string;
}

export type DashboardActivityCategory =
  | 'admission'
  | 'payment'
  | 'attendance'
  | 'exam'
  | 'announcement'
  | 'audit';

export interface DashboardActivityItem {
  id: string;
  category: DashboardActivityCategory;
  title: string;
  subtitle: string;
  occurredAt: string;
  targetNav: DashboardNavTarget;
  severity?: 'info' | 'warning' | 'critical';
}

export interface DashboardResponse {
  generatedAt: string;
  role: UserRole;
  roleView: DashboardRoleView;
  referenceDate: string;
  currencyCode: string;
  currencySymbol: string;
  timezone: string;
  students: DashboardStudentStats | null;
  staff: DashboardStaffStats | null;
  studentAttendanceToday: DashboardStudentAttendanceToday | null;
  staffAttendanceToday: DashboardStaffAttendanceToday | null;
  academics: DashboardAcademicsOverview | null;
  finance: DashboardFinanceOverview | null;
  teacherScope: DashboardTeacherScope | null;
  personalStudents: DashboardPersonalStudentSummary[] | null;
  ownStaffAttendance: DashboardOwnStaffAttendance | null;
  upcomingEvents: DashboardUpcomingEvent[];
  recentActivities: DashboardActivityItem[];
  visibleSections: string[];
}

export interface DashboardNotificationItem {
  id: string;
  notification_type: 'announcement' | 'calendar_event' | 'exam_notice' | 'system';
  title: string;
  body: string;
  reference_type: string | null;
  reference_id: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface DashboardNotificationsResponse {
  unreadCount: number;
  items: DashboardNotificationItem[];
}
