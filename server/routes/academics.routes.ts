import { Router, type Request } from 'express';
import { z } from 'zod';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  assignStudentPlacementSchema,
  copyRoutineSchema,
  createAcademicYearSchema,
  createClassSchema,
  createRoutinePeriodSchema,
  createSectionSchema,
  createSubjectSchema,
  createTeacherAssignmentSchema,
  endTeacherAssignmentSchema,
  listRoutinesQuerySchema,
  updateAcademicYearSchema,
  updateClassSchema,
  updateRoutinePeriodSchema,
  updateSectionSchema,
  updateSubjectSchema,
} from '../../shared/schemas/academics.ts';
import { withTransaction } from '../db/pool.ts';
import { canAccessSectionRoster } from '../lib/accessControl.ts';
import { AppError } from '../lib/errors.ts';
import { assertTeacherAssignedToSection } from '../lib/ownershipScope.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  listAcademicYears,
  listClasses,
  listEligibleTeachers,
  listRoutinePeriods,
  listSections,
  listSectionStudents,
  listSubjects,
  listTeacherAssignments,
} from '../repositories/academicsRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import {
  activateAcademicYear,
  archiveAcademicYear,
  assignStudentValidatedPlacement,
  copyRoutineDay,
  createAcademicYear,
  createRoutinePeriod,
  createSection,
  createTeacherAssignment,
  updateAcademicYear,
  updateRoutinePeriod,
  updateSection,
} from '../services/academicsService.ts';

export const academicsRouter = Router();

academicsRouter.use(requireAuth);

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

// ---------- Academic Years ----------
academicsRouter.get('/years', requirePermission('academics.read'), async (_req, res) => {
  const items = await listAcademicYears();
  res.status(200).json({ items });
});

academicsRouter.post(
  '/years',
  requirePermission('academics.years.manage'),
  validate({ body: createAcademicYearSchema }),
  async (req, res) => {
    const year = await createAcademicYear(req.body, getMeta(req));
    res.status(201).json({ year });
  },
);

academicsRouter.patch(
  '/years/:id',
  requirePermission('academics.years.manage'),
  validate({ body: updateAcademicYearSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const year = await updateAcademicYear(id, req.body, getMeta(req));
    res.status(200).json({ year });
  },
);

academicsRouter.post(
  '/years/:id/activate',
  requirePermission('academics.years.manage'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const year = await activateAcademicYear(id, getMeta(req));
    res.status(200).json({ year });
  },
);

academicsRouter.post(
  '/years/:id/archive',
  requirePermission('academics.years.manage'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const year = await archiveAcademicYear(id, getMeta(req));
    res.status(200).json({ year });
  },
);

// ---------- Classes ----------
academicsRouter.get('/classes', requirePermission('academics.read'), async (req, res) => {
  const includeArchived = req.query.includeArchived === 'true';
  const items = await listClasses(includeArchived);
  res.status(200).json({ items });
});

academicsRouter.post(
  '/classes',
  requirePermission('academics.classes.manage'),
  validate({ body: createClassSchema }),
  async (req, res) => {
    const meta = getMeta(req);
    const id = await withTransaction(async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO school_classes (name, code, display_order, capacity, description, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         RETURNING id`,
        [
          req.body.name,
          req.body.code,
          req.body.displayOrder,
          req.body.capacity ?? null,
          req.body.description ?? null,
          meta.actorUserId,
        ],
      );
      const createdId = ins.rows[0]!.id;
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'class_created',
        targetType: 'school_class',
        targetId: createdId,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { name: req.body.name, code: req.body.code },
      });
      return createdId;
    });
    res.status(201).json({ id });
  },
);

academicsRouter.patch(
  '/classes/:id',
  requirePermission('academics.classes.manage'),
  validate({ body: updateClassSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const cur = await client.query<{
        name: string;
        code: string;
        display_order: number;
        capacity: number | null;
        description: string | null;
        status: string;
      }>(`SELECT name, code, display_order, capacity, description, status FROM school_classes WHERE id = $1`, [
        id,
      ]);
      const existing = cur.rows[0];
      if (!existing) throw new AppError(404, 'CLASS_NOT_FOUND', 'Class not found.');
      if (existing.status === 'archived') {
        throw new AppError(409, 'HISTORICAL_RECORD_PROTECTED', 'Archived classes cannot be modified.');
      }
      await client.query(
        `UPDATE school_classes
         SET name = $2, code = $3, display_order = $4, capacity = $5, description = $6,
             updated_by = $7, updated_at = NOW()
         WHERE id = $1`,
        [
          id,
          req.body.name ?? existing.name,
          req.body.code ?? existing.code,
          req.body.displayOrder ?? existing.display_order,
          req.body.capacity !== undefined ? req.body.capacity : existing.capacity,
          req.body.description !== undefined ? req.body.description : existing.description,
          meta.actorUserId,
        ],
      );
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'class_updated',
        targetType: 'school_class',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { updatedFields: Object.keys(req.body as object) },
      });
    });
    res.status(200).json({ success: true });
  },
);

academicsRouter.post(
  '/classes/:id/archive',
  requirePermission('academics.classes.manage'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE school_classes SET status = 'archived', updated_by = $2, updated_at = NOW() WHERE id = $1`,
        [id, meta.actorUserId],
      );
      if ((upd.rowCount ?? 0) === 0) throw new AppError(404, 'CLASS_NOT_FOUND', 'Class not found.');
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'class_archived',
        targetType: 'school_class',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {},
      });
    });
    res.status(200).json({ success: true });
  },
);

const listSectionsQuerySchema = z.object({
  academicYearId: z.string().uuid().optional(),
  classId: z.string().uuid().optional(),
  includeArchived: z.string().optional(),
});

// ---------- Sections ----------
academicsRouter.get('/sections', requirePermission('academics.read'), async (req, res) => {
  const { academicYearId, classId, includeArchived } = parseWithZod(
    listSectionsQuerySchema,
    req.query,
  );
  const items = await listSections({
    academicYearId,
    classId,
    includeArchived: includeArchived === 'true',
  });
  res.status(200).json({ items });
});

academicsRouter.get('/sections/:id/students', requirePermission('academics.read'), async (req, res) => {
  if (!canAccessSectionRoster(req.auth!.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view section rosters.');
  }
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  await assertTeacherAssignedToSection(
    { userId: req.auth!.user.id, role: req.auth!.role, permissions: req.auth!.user.permissions },
    id,
  );
  const items = await listSectionStudents(id);
  res.status(200).json({ items });
});

academicsRouter.post(
  '/sections',
  requirePermission('academics.classes.manage'),
  validate({ body: createSectionSchema }),
  async (req, res) => {
    const id = await createSection(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

academicsRouter.patch(
  '/sections/:id',
  requirePermission('academics.classes.manage'),
  validate({ body: updateSectionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateSection(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

academicsRouter.post(
  '/sections/:id/archive',
  requirePermission('academics.classes.manage'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE class_sections SET status = 'archived', updated_by = $2, updated_at = NOW() WHERE id = $1`,
        [id, meta.actorUserId],
      );
      if ((upd.rowCount ?? 0) === 0) throw new AppError(404, 'SECTION_NOT_FOUND', 'Section not found.');
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'section_archived',
        targetType: 'section',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {},
      });
    });
    res.status(200).json({ success: true });
  },
);

// ---------- Subjects ----------
academicsRouter.get('/subjects', requirePermission('academics.read'), async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
  const classId =
    typeof req.query.classId === 'string' && req.query.classId.length > 0
      ? req.query.classId
      : undefined;
  const includeArchived = req.query.includeArchived === 'true';
  const items = await listSubjects({ search, classId, includeArchived });
  res.status(200).json({ items });
});

academicsRouter.post(
  '/subjects',
  requirePermission('academics.subjects.manage'),
  validate({ body: createSubjectSchema }),
  async (req, res) => {
    const meta = getMeta(req);
    const id = await withTransaction(async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO subjects (name, code, subject_type, description, full_marks, pass_marks, is_optional, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
         RETURNING id`,
        [
          req.body.name,
          req.body.code,
          req.body.subjectType,
          req.body.description ?? null,
          req.body.fullMarks,
          req.body.passMarks,
          req.body.isOptional ?? false,
          meta.actorUserId,
        ],
      );
      const subjectId = ins.rows[0]!.id;
      for (const classId of req.body.applicableClassIds as string[]) {
        await client.query(
          `INSERT INTO class_subjects (class_id, subject_id, is_optional, created_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (class_id, subject_id) DO NOTHING`,
          [classId, subjectId, req.body.isOptional ?? false, meta.actorUserId],
        );
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'subject_created',
        targetType: 'subject',
        targetId: subjectId,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { name: req.body.name, code: req.body.code },
      });
      return subjectId;
    });
    res.status(201).json({ id });
  },
);

academicsRouter.patch(
  '/subjects/:id',
  requirePermission('academics.subjects.manage'),
  validate({ body: updateSubjectSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const cur = await client.query<{
        name: string;
        code: string;
        subject_type: string;
        description: string | null;
        full_marks: string;
        pass_marks: string;
        is_optional: boolean;
      }>(`SELECT name, code, subject_type, description, full_marks, pass_marks, is_optional FROM subjects WHERE id = $1`, [
        id,
      ]);
      const existing = cur.rows[0];
      if (!existing) throw new AppError(404, 'SUBJECT_NOT_FOUND', 'Subject not found.');
      const nextFull = req.body.fullMarks ?? Number(existing.full_marks);
      const nextPass = req.body.passMarks ?? Number(existing.pass_marks);
      if (nextPass > nextFull) {
        throw new AppError(400, 'INVALID_MARKS', 'Pass marks cannot exceed full marks.');
      }

      await client.query(
        `UPDATE subjects
         SET name = $2, code = $3, subject_type = $4, description = $5,
             full_marks = $6, pass_marks = $7, is_optional = $8, updated_by = $9, updated_at = NOW()
         WHERE id = $1`,
        [
          id,
          req.body.name ?? existing.name,
          req.body.code ?? existing.code,
          req.body.subjectType ?? existing.subject_type,
          req.body.description !== undefined ? req.body.description : existing.description,
          nextFull,
          nextPass,
          req.body.isOptional ?? existing.is_optional,
          meta.actorUserId,
        ],
      );

      if (Array.isArray(req.body.applicableClassIds)) {
        await client.query(`DELETE FROM class_subjects WHERE subject_id = $1`, [id]);
        for (const classId of req.body.applicableClassIds as string[]) {
          await client.query(
            `INSERT INTO class_subjects (class_id, subject_id, is_optional, created_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (class_id, subject_id) DO NOTHING`,
            [classId, id, req.body.isOptional ?? existing.is_optional, meta.actorUserId],
          );
        }
      }

      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'subject_updated',
        targetType: 'subject',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { updatedFields: Object.keys(req.body as object) },
      });
    });
    res.status(200).json({ success: true });
  },
);

const subjectStatusBodySchema = z.object({
  status: z.enum(['active', 'archived']),
});

const listAssignmentsQuerySchema = z.object({
  academicYearId: z.string().uuid().optional(),
  sectionId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  includeEnded: z.string().optional(),
});

academicsRouter.post(
  '/subjects/:id/status',
  requirePermission('academics.subjects.manage'),
  validate({ body: subjectStatusBodySchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const { status: nextStatus } = req.body as { status: 'active' | 'archived' };
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE subjects SET status = $2, updated_by = $3, updated_at = NOW() WHERE id = $1`,
        [id, nextStatus, meta.actorUserId],
      );
      if ((upd.rowCount ?? 0) === 0) throw new AppError(404, 'SUBJECT_NOT_FOUND', 'Subject not found.');
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: `subject_${nextStatus}`,
        targetType: 'subject',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { status: nextStatus },
      });
    });
    res.status(200).json({ success: true });
  },
);

// ---------- Eligible Teachers & Teacher Assignments ----------
academicsRouter.get('/eligible-teachers', requirePermission('academics.read'), async (_req, res) => {
  const items = await listEligibleTeachers();
  res.status(200).json({ items });
});

academicsRouter.get('/assignments', requirePermission('academics.read'), async (req, res) => {
  const { academicYearId, sectionId, staffId, includeEnded } = parseWithZod(
    listAssignmentsQuerySchema,
    req.query,
  );
  const items = await listTeacherAssignments({
    academicYearId,
    sectionId,
    staffId,
    includeEnded: includeEnded === 'true',
  });
  res.status(200).json({ items });
});

academicsRouter.post(
  '/assignments',
  requirePermission('academics.assignments.manage'),
  validate({ body: createTeacherAssignmentSchema }),
  async (req, res) => {
    const id = await createTeacherAssignment(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

academicsRouter.post(
  '/assignments/:id/end',
  requirePermission('academics.assignments.manage'),
  validate({ body: endTeacherAssignmentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE teacher_assignments
         SET status = 'ended', effective_to = $2::date,
             notes = COALESCE($3, notes), updated_at = NOW()
         WHERE id = $1 AND status = 'active'`,
        [id, req.body.effectiveTo, req.body.notes ?? null],
      );
      if ((upd.rowCount ?? 0) === 0) {
        throw new AppError(404, 'ASSIGNMENT_NOT_FOUND', 'Active teacher assignment not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'teacher_assignment_ended',
        targetType: 'teacher_assignment',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { effectiveTo: req.body.effectiveTo },
      });
    });
    res.status(200).json({ success: true });
  },
);

// ---------- Class Routines ----------
academicsRouter.get('/routines', requirePermission('academics.read'), async (req, res) => {
  const filters = parseWithZod(listRoutinesQuerySchema, req.query);
  const items = await listRoutinePeriods(filters);
  res.status(200).json({ items });
});

academicsRouter.post(
  '/routines',
  requirePermission('academics.routines.manage'),
  validate({ body: createRoutinePeriodSchema }),
  async (req, res) => {
    const id = await createRoutinePeriod(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

academicsRouter.patch(
  '/routines/:id',
  requirePermission('academics.routines.manage'),
  validate({ body: updateRoutinePeriodSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateRoutinePeriod(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

academicsRouter.post(
  '/routines/copy',
  requirePermission('academics.routines.manage'),
  validate({ body: copyRoutineSchema }),
  async (req, res) => {
    const result = await copyRoutineDay(req.body, getMeta(req));
    res.status(201).json(result);
  },
);

academicsRouter.delete(
  '/routines/:id',
  requirePermission('academics.routines.manage'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE class_routines SET status = 'archived', updated_by = $2, updated_at = NOW() WHERE id = $1 AND status = 'active'`,
        [id, meta.actorUserId],
      );
      if ((upd.rowCount ?? 0) === 0) {
        throw new AppError(404, 'ROUTINE_NOT_FOUND', 'Active routine period not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'routine_period_archived',
        targetType: 'class_routine',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {},
      });
    });
    res.status(200).json({ success: true });
  },
);

// ---------- Student Placement Integration ----------
academicsRouter.post(
  '/placements',
  requirePermission('academics.placements.manage'),
  validate({ body: assignStudentPlacementSchema }),
  async (req, res) => {
    const result = await assignStudentValidatedPlacement(req.body, getMeta(req));
    res.status(201).json(result);
  },
);
