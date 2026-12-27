import { z } from 'zod';

export const STUDENT_ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'excused'] as const;
export const STAFF_ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'half_day', 'on_leave'] as const;

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

const optionalTimeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:MM 24-hour time.')
  .transform((v) => v.slice(0, 5))
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => (v && v.length > 0 ? v : null));

export const studentSheetQuerySchema = z.object({
  sectionId: z.string().uuid('Select a valid section.'),
  date: isoDateSchema,
});

export const saveStudentSheetSchema = z.object({
  sectionId: z.string().uuid('Select a valid section.'),
  attendanceDate: isoDateSchema,
  notes: z.string().trim().max(400).optional().nullable(),
  entries: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        status: z.enum(STUDENT_ATTENDANCE_STATUSES),
        remarks: z.string().trim().max(240).optional().nullable(),
      }),
    )
    .min(1, 'Include at least one student entry.'),
});

export const studentSummaryQuerySchema = z.object({
  sectionId: z.string().uuid('Select a valid section.'),
  fromDate: isoDateSchema,
  toDate: isoDateSchema,
});

export const staffSheetQuerySchema = z.object({
  date: isoDateSchema,
});

export const saveStaffSheetSchema = z.object({
  attendanceDate: isoDateSchema,
  entries: z
    .array(
      z.object({
        staffId: z.string().uuid(),
        status: z.enum(STAFF_ATTENDANCE_STATUSES),
        checkInTime: optionalTimeSchema,
        checkOutTime: optionalTimeSchema,
        remarks: z.string().trim().max(240).optional().nullable(),
      }),
    )
    .min(1, 'Include at least one staff entry.'),
});

export const staffSummaryQuerySchema = z.object({
  fromDate: isoDateSchema,
  toDate: isoDateSchema,
});

export type StudentAttendanceStatus = (typeof STUDENT_ATTENDANCE_STATUSES)[number];
export type StaffAttendanceStatus = (typeof STAFF_ATTENDANCE_STATUSES)[number];

export interface StudentSheetRow {
  studentId: string;
  studentCode: string;
  fullName: string;
  rollNumber: string | null;
  status: StudentAttendanceStatus;
  remarks: string | null;
}

export interface StudentAttendanceSheetResponse {
  sessionId: string | null;
  sessionStatus: 'new' | 'submitted' | 'locked';
  notes: string | null;
  attendanceDate: string;
  sectionId: string;
  rows: StudentSheetRow[];
}

export interface StudentAttendanceSummaryRow {
  studentId: string;
  studentCode: string;
  fullName: string;
  presentDays: number;
  absentDays: number;
  lateDays: number;
  excusedDays: number;
  totalDays: number;
  attendanceRate: number;
}

export interface StaffSheetRow {
  staffId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  designation: string;
  status: StaffAttendanceStatus;
  checkInTime: string | null;
  checkOutTime: string | null;
  remarks: string | null;
}

export interface StaffAttendanceSummaryRow {
  staffId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  presentDays: number;
  absentDays: number;
  lateDays: number;
  halfDays: number;
  leaveDays: number;
  totalDays: number;
  attendanceRate: number;
}
