import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  saveStaffSheetSchema,
  saveStudentSheetSchema,
  staffSheetQuerySchema,
  staffSummaryQuerySchema,
  studentSheetQuerySchema,
  studentSummaryQuerySchema,
} from '../../shared/schemas/attendance.ts';
import {
  canAccessStaffAttendanceSheet,
  canAccessStudentAttendanceSheet,
} from '../lib/accessControl.ts';
import { AppError } from '../lib/errors.ts';
import { assertTeacherAssignedToSection } from '../lib/ownershipScope.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  getStaffAttendanceSheet,
  getStaffAttendanceSummary,
  getStudentAttendanceSheet,
  getStudentAttendanceSummary,
  lockStudentAttendanceSheet,
  saveStaffAttendanceSheet,
  saveStudentAttendanceSheet,
} from '../repositories/attendanceRepository.ts';

export const attendanceRouter = Router();

attendanceRouter.use(requireAuth);

function getMeta(req: Request) {
  return {
    actorUserId: req.auth!.user.id,
    ipAddress: typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null,
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].trim().slice(0, 512)
        : null,
  };
}

// Student attendance
attendanceRouter.get('/students/sheet', requirePermission('attendance.read'), async (req, res) => {
  if (!canAccessStudentAttendanceSheet(req.auth!.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view section attendance sheets.');
  }
  const { sectionId, date } = parseWithZod(studentSheetQuerySchema, req.query);
  await assertTeacherAssignedToSection(
    { userId: req.auth!.user.id, role: req.auth!.role, permissions: req.auth!.user.permissions },
    sectionId,
  );
  const sheet = await getStudentAttendanceSheet(sectionId, date);
  res.status(200).json(sheet);
});

attendanceRouter.post(
  '/students/sheet',
  requirePermission('attendance.students.manage'),
  validate({ body: saveStudentSheetSchema }),
  async (req, res) => {
    await assertTeacherAssignedToSection(
      { userId: req.auth!.user.id, role: req.auth!.role, permissions: req.auth!.user.permissions },
      req.body.sectionId,
    );
    const result = await saveStudentAttendanceSheet(
      {
        sectionId: req.body.sectionId,
        attendanceDate: req.body.attendanceDate,
        notes: req.body.notes ?? null,
        entries: req.body.entries.map((e: { studentId: string; status: string; remarks?: string | null }) => ({
          studentId: e.studentId,
          status: e.status as 'present' | 'absent' | 'late' | 'excused',
          remarks: e.remarks ?? null,
        })),
      },
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

attendanceRouter.post(
  '/students/sheet/:id/lock',
  requirePermission('attendance.lock'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await lockStudentAttendanceSheet(id, getMeta(req));
    res.status(200).json({ success: true });
  },
);

attendanceRouter.get(
  '/students/summary',
  requirePermission('attendance.reports.read'),
  async (req, res) => {
    const { sectionId, fromDate, toDate } = parseWithZod(studentSummaryQuerySchema, req.query);
    if (toDate < fromDate) {
      throw new AppError(400, 'INVALID_DATE_RANGE', 'End date must be on or after start date.');
    }
    const items = await getStudentAttendanceSummary(sectionId, fromDate, toDate);
    res.status(200).json({ items });
  },
);

// Staff attendance
attendanceRouter.get('/staff/sheet', requirePermission('attendance.read'), async (req, res) => {
  if (!canAccessStaffAttendanceSheet(req.auth!.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view staff attendance sheets.');
  }
  const { date } = parseWithZod(staffSheetQuerySchema, req.query);
  const items = await getStaffAttendanceSheet(date);
  res.status(200).json({ attendanceDate: date, items });
});

attendanceRouter.post(
  '/staff/sheet',
  requirePermission('attendance.staff.manage'),
  validate({ body: saveStaffSheetSchema }),
  async (req, res) => {
    const result = await saveStaffAttendanceSheet(
      {
        attendanceDate: req.body.attendanceDate,
        entries: req.body.entries.map(
          (e: {
            staffId: string;
            status: string;
            checkInTime?: string | null;
            checkOutTime?: string | null;
            remarks?: string | null;
          }) => ({
            staffId: e.staffId,
            status: e.status as 'present' | 'absent' | 'late' | 'half_day' | 'on_leave',
            checkInTime: e.checkInTime ?? null,
            checkOutTime: e.checkOutTime ?? null,
            remarks: e.remarks ?? null,
          }),
        ),
      },
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

attendanceRouter.get(
  '/staff/summary',
  requirePermission('attendance.reports.read'),
  async (req, res) => {
    const { fromDate, toDate } = parseWithZod(staffSummaryQuerySchema, req.query);
    if (toDate < fromDate) {
      throw new AppError(400, 'INVALID_DATE_RANGE', 'End date must be on or after start date.');
    }
    const items = await getStaffAttendanceSummary(fromDate, toDate);
    res.status(200).json({ items });
  },
);
