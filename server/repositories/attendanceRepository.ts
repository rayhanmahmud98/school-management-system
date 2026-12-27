import type {
  StaffAttendanceStatus,
  StaffAttendanceSummaryRow,
  StaffSheetRow,
  StudentAttendanceSheetResponse,
  StudentAttendanceStatus,
  StudentAttendanceSummaryRow,
} from '../../shared/schemas/attendance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { writeAuditLog } from './userRepository.ts';

interface Meta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export async function getStudentAttendanceSheet(
  sectionId: string,
  date: string,
): Promise<StudentAttendanceSheetResponse> {
  const sessRes = await query<{
    id: string;
    status: 'submitted' | 'locked';
    notes: string | null;
  }>(
    `SELECT id, status, notes
     FROM student_attendance_sessions
     WHERE section_id = $1 AND attendance_date = $2::date`,
    [sectionId, date],
  );
  const session = sessRes.rows[0] ?? null;

  const rosterRes = await query<{
    student_id: string;
    student_code: string;
    full_name: string;
    roll_number: string | null;
    mark_status: StudentAttendanceStatus | null;
    remarks: string | null;
  }>(
    `SELECT
       st.id AS student_id,
       st.student_code,
       st.full_name,
       e.roll_number,
       r.status AS mark_status,
       r.remarks
     FROM student_enrollments e
     INNER JOIN students st ON st.id = e.student_id
     LEFT JOIN student_attendance_records r
       ON r.session_id = $2 AND r.student_id = st.id
     WHERE e.section_id = $1 AND e.is_current = TRUE AND st.status = 'active'
     ORDER BY COALESCE(e.roll_number, 'ZZZZ') ASC, LOWER(st.full_name) ASC`,
    [sectionId, session?.id ?? null],
  );

  return {
    sessionId: session?.id ?? null,
    sessionStatus: session ? session.status : 'new',
    notes: session?.notes ?? null,
    attendanceDate: date,
    sectionId,
    rows: rosterRes.rows.map((r) => ({
      studentId: r.student_id,
      studentCode: r.student_code,
      fullName: r.full_name,
      rollNumber: r.roll_number,
      status: r.mark_status ?? 'present',
      remarks: r.remarks,
    })),
  };
}

export async function saveStudentAttendanceSheet(
  input: {
    sectionId: string;
    attendanceDate: string;
    notes: string | null;
    entries: Array<{ studentId: string; status: StudentAttendanceStatus; remarks: string | null }>;
  },
  meta: Meta,
) {
  return withTransaction(async (client) => {
    const secRes = await client.query<{ academic_year_id: string; status: string }>(
      `SELECT academic_year_id, status FROM class_sections WHERE id = $1`,
      [input.sectionId],
    );
    const sec = secRes.rows[0];
    if (!sec || sec.status !== 'active') {
      throw new AppError(404, 'SECTION_NOT_FOUND', 'Active section not found.');
    }

    const existingRes = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM student_attendance_sessions
       WHERE section_id = $1 AND attendance_date = $2::date FOR UPDATE`,
      [input.sectionId, input.attendanceDate],
    );
    let sessionId: string;
    if (existingRes.rows[0]) {
      if (existingRes.rows[0].status === 'locked') {
        throw new AppError(
          409,
          'ATTENDANCE_SHEET_LOCKED',
          'This attendance sheet has been locked and cannot be modified.',
        );
      }
      sessionId = existingRes.rows[0].id;
      await client.query(
        `UPDATE student_attendance_sessions
         SET notes = $2, updated_by = $3, updated_at = NOW()
         WHERE id = $1`,
        [sessionId, input.notes, meta.actorUserId],
      );
    } else {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO student_attendance_sessions (
           academic_year_id, section_id, attendance_date, status, notes, recorded_by, updated_by
         ) VALUES ($1, $2, $3::date, 'submitted', $4, $5, $5)
         RETURNING id`,
        [sec.academic_year_id, input.sectionId, input.attendanceDate, input.notes, meta.actorUserId],
      );
      sessionId = ins.rows[0]!.id;
    }

    for (const entry of input.entries) {
      await client.query(
        `INSERT INTO student_attendance_records (session_id, student_id, status, remarks)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (session_id, student_id)
         DO UPDATE SET status = EXCLUDED.status, remarks = EXCLUDED.remarks`,
        [sessionId, entry.studentId, entry.status, entry.remarks],
      );
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'student_attendance_saved',
      targetType: 'student_attendance_session',
      targetId: sessionId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sectionId: input.sectionId,
        attendanceDate: input.attendanceDate,
        count: input.entries.length,
      },
    });

    return { sessionId, savedCount: input.entries.length };
  });
}

export async function lockStudentAttendanceSheet(sessionId: string, meta: Meta) {
  return withTransaction(async (client) => {
    const upd = await client.query(
      `UPDATE student_attendance_sessions
       SET status = 'locked', updated_by = $2, updated_at = NOW()
       WHERE id = $1`,
      [sessionId, meta.actorUserId],
    );
    if ((upd.rowCount ?? 0) === 0) {
      throw new AppError(404, 'ATTENDANCE_SESSION_NOT_FOUND', 'Attendance sheet not found.');
    }
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'student_attendance_locked',
      targetType: 'student_attendance_session',
      targetId: sessionId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {},
    });
  });
}

export async function getStudentAttendanceSummary(
  sectionId: string,
  fromDate: string,
  toDate: string,
): Promise<StudentAttendanceSummaryRow[]> {
  const res = await query<{
    student_id: string;
    student_code: string;
    full_name: string;
    present_days: number;
    absent_days: number;
    late_days: number;
    excused_days: number;
    total_days: number;
  }>(
    `SELECT
       st.id AS student_id,
       st.student_code,
       st.full_name,
       COUNT(r.id) FILTER (WHERE r.status = 'present')::int AS present_days,
       COUNT(r.id) FILTER (WHERE r.status = 'absent')::int AS absent_days,
       COUNT(r.id) FILTER (WHERE r.status = 'late')::int AS late_days,
       COUNT(r.id) FILTER (WHERE r.status = 'excused')::int AS excused_days,
       COUNT(r.id)::int AS total_days
     FROM student_enrollments e
     INNER JOIN students st ON st.id = e.student_id
     LEFT JOIN student_attendance_sessions s
       ON s.section_id = e.section_id
       AND s.attendance_date BETWEEN $2::date AND $3::date
     LEFT JOIN student_attendance_records r
       ON r.session_id = s.id AND r.student_id = st.id
     WHERE e.section_id = $1 AND e.is_current = TRUE
     GROUP BY st.id, st.student_code, st.full_name
     ORDER BY LOWER(st.full_name) ASC`,
    [sectionId, fromDate, toDate],
  );

  return res.rows.map((r) => ({
    studentId: r.student_id,
    studentCode: r.student_code,
    fullName: r.full_name,
    presentDays: r.present_days,
    absentDays: r.absent_days,
    lateDays: r.late_days,
    excusedDays: r.excused_days,
    totalDays: r.total_days,
    attendanceRate:
      r.total_days > 0
        ? Math.round(((r.present_days + r.late_days) / r.total_days) * 1000) / 10
        : 0,
  }));
}

export async function getStaffAttendanceSheet(date: string): Promise<StaffSheetRow[]> {
  const res = await query<{
    staff_id: string;
    employee_code: string;
    full_name: string;
    department: string;
    designation: string;
    mark_status: StaffAttendanceStatus | null;
    check_in_time: string | null;
    check_out_time: string | null;
    remarks: string | null;
  }>(
    `SELECT
       sm.id AS staff_id,
       sm.employee_code,
       sm.full_name,
       sm.department,
       sm.designation,
       a.status AS mark_status,
       a.check_in_time::text AS check_in_time,
       a.check_out_time::text AS check_out_time,
       a.remarks
     FROM staff_members sm
     LEFT JOIN staff_attendance_records a
       ON a.staff_id = sm.id AND a.attendance_date = $1::date
     WHERE sm.employment_status IN ('active', 'on_leave')
     ORDER BY LOWER(sm.department) ASC, LOWER(sm.full_name) ASC`,
    [date],
  );

  return res.rows.map((r) => ({
    staffId: r.staff_id,
    employeeCode: r.employee_code,
    fullName: r.full_name,
    department: r.department,
    designation: r.designation,
    status: r.mark_status ?? 'present',
    checkInTime: r.check_in_time ? r.check_in_time.slice(0, 5) : null,
    checkOutTime: r.check_out_time ? r.check_out_time.slice(0, 5) : null,
    remarks: r.remarks,
  }));
}

export async function saveStaffAttendanceSheet(
  input: {
    attendanceDate: string;
    entries: Array<{
      staffId: string;
      status: StaffAttendanceStatus;
      checkInTime: string | null;
      checkOutTime: string | null;
      remarks: string | null;
    }>;
  },
  meta: Meta,
) {
  return withTransaction(async (client) => {
    for (const entry of input.entries) {
      if (entry.checkInTime && entry.checkOutTime && entry.checkOutTime < entry.checkInTime) {
        throw new AppError(400, 'INVALID_TIME_RANGE', 'Check-out time cannot be before check-in time.');
      }
      await client.query(
        `INSERT INTO staff_attendance_records (
           staff_id, attendance_date, status, check_in_time, check_out_time, remarks, recorded_by, updated_by
         ) VALUES ($1, $2::date, $3, $4::time, $5::time, $6, $7, $7)
         ON CONFLICT (staff_id, attendance_date)
         DO UPDATE SET
           status = EXCLUDED.status,
           check_in_time = EXCLUDED.check_in_time,
           check_out_time = EXCLUDED.check_out_time,
           remarks = EXCLUDED.remarks,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [
          entry.staffId,
          input.attendanceDate,
          entry.status,
          entry.checkInTime,
          entry.checkOutTime,
          entry.remarks,
          meta.actorUserId,
        ],
      );
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'staff_attendance_saved',
      targetType: 'staff_attendance',
      targetId: input.attendanceDate,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { attendanceDate: input.attendanceDate, count: input.entries.length },
    });

    return { savedCount: input.entries.length };
  });
}

export async function getStaffAttendanceSummary(
  fromDate: string,
  toDate: string,
): Promise<StaffAttendanceSummaryRow[]> {
  const res = await query<{
    staff_id: string;
    employee_code: string;
    full_name: string;
    department: string;
    present_days: number;
    absent_days: number;
    late_days: number;
    half_days: number;
    leave_days: number;
    total_days: number;
  }>(
    `SELECT
       sm.id AS staff_id,
       sm.employee_code,
       sm.full_name,
       sm.department,
       COUNT(a.id) FILTER (WHERE a.status = 'present')::int AS present_days,
       COUNT(a.id) FILTER (WHERE a.status = 'absent')::int AS absent_days,
       COUNT(a.id) FILTER (WHERE a.status = 'late')::int AS late_days,
       COUNT(a.id) FILTER (WHERE a.status = 'half_day')::int AS half_days,
       COUNT(a.id) FILTER (WHERE a.status = 'on_leave')::int AS leave_days,
       COUNT(a.id)::int AS total_days
     FROM staff_members sm
     LEFT JOIN staff_attendance_records a
       ON a.staff_id = sm.id AND a.attendance_date BETWEEN $1::date AND $2::date
     WHERE sm.employment_status IN ('active', 'on_leave')
     GROUP BY sm.id, sm.employee_code, sm.full_name, sm.department
     ORDER BY LOWER(sm.full_name) ASC`,
    [fromDate, toDate],
  );

  return res.rows.map((r) => ({
    staffId: r.staff_id,
    employeeCode: r.employee_code,
    fullName: r.full_name,
    department: r.department,
    presentDays: r.present_days,
    absentDays: r.absent_days,
    lateDays: r.late_days,
    halfDays: r.half_days,
    leaveDays: r.leave_days,
    totalDays: r.total_days,
    attendanceRate:
      r.total_days > 0
        ? Math.round(((r.present_days + r.late_days + r.half_days * 0.5) / r.total_days) * 1000) / 10
        : 0,
  }));
}
