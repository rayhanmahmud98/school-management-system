import { Router, type Request } from 'express';
import { z } from 'zod';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  correctMarkSchema,
  createComponentSchema,
  createExaminationSchema,
  createExamScheduleSchema,
  createExamTypeSchema,
  createGradingScaleSchema,
  publishActionSchema,
  saveMarksBatchSchema,
  updateExaminationSchema,
} from '../../shared/schemas/exams.ts';
import { query, withTransaction } from '../db/pool.ts';
import { canAccessRawExamData } from '../lib/accessControl.ts';
import { AppError } from '../lib/errors.ts';
import { assertTeacherAssignedToSectionSubject } from '../lib/ownershipScope.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  buildResultOwnershipClause,
  calculateExamResults,
  correctMarkEntry,
  createExamination,
  createExamSchedule,
  createGradingScale,
  getMarksSheet,
  getPublishedResultsForUser,
  listExamCorrections,
  listExaminations,
  listExamPublicationHistory,
  listExamSections,
  listExamTypes,
  listGradingScales,
  saveMarksBatch,
} from '../repositories/examsRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

export const examsRouter = Router();

examsRouter.use(requireAuth);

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

// Scoped Student/Parent published results endpoint (NEVER returns drafts)
examsRouter.get('/my-results', requirePermission('exams.read'), async (req, res) => {
  const items = await getPublishedResultsForUser(req.auth!.user.id, req.auth!.user.role);
  res.status(200).json({ items });
});

// Grading scales & exam types
examsRouter.get('/grading-scales', requirePermission('exams.read'), async (_req, res) => {
  const items = await listGradingScales();
  res.status(200).json({ items });
});

examsRouter.post(
  '/grading-scales',
  requirePermission('exams.components.manage'),
  validate({ body: createGradingScaleSchema }),
  async (req, res) => {
    const id = await createGradingScale(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

examsRouter.get('/types', requirePermission('exams.read'), async (_req, res) => {
  const items = await listExamTypes();
  res.status(200).json({ items });
});

examsRouter.post(
  '/types',
  requirePermission('exams.manage'),
  validate({ body: createExamTypeSchema }),
  async (req, res) => {
    const meta = getMeta(req);
    const id = await withTransaction(async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO exam_types (name, code, description, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
        [req.body.name, req.body.code, req.body.description ?? null, meta.actorUserId],
      );
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'exam_type_created',
        targetType: 'exam_type',
        targetId: ins.rows[0]!.id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { name: req.body.name, code: req.body.code },
      });
      return ins.rows[0]!.id;
    });
    res.status(201).json({ id });
  },
);

const listExamsQuerySchema = z.object({
  academicYearId: z.string().uuid().optional(),
});

// Examinations CRUD
examsRouter.get('/', requirePermission('exams.read'), async (req, res) => {
  const { academicYearId } = parseWithZod(listExamsQuerySchema, req.query);
  const items = await listExaminations(academicYearId);
  res.status(200).json({ items });
});

examsRouter.post(
  '/',
  requirePermission('exams.manage'),
  validate({ body: createExaminationSchema }),
  async (req, res) => {
    const id = await createExamination(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

examsRouter.patch(
  '/:id',
  requirePermission('exams.manage'),
  validate({ body: updateExaminationSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const cur = await client.query<{ name: string; start_date: string; end_date: string; instructions: string | null; include_merit_rank: boolean; status: string }>(
        `SELECT name, start_date::text, end_date::text, instructions, include_merit_rank, status FROM examinations WHERE id = $1`,
        [id],
      );
      const ex = cur.rows[0];
      if (!ex) throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found.');
      if (ex.status === 'archived') {
        throw new AppError(409, 'HISTORICAL_RECORD_PROTECTED', 'Archived examinations cannot be edited.');
      }
      const nextStart = req.body.startDate ?? ex.start_date;
      const nextEnd = req.body.endDate ?? ex.end_date;
      if (nextEnd < nextStart) {
        throw new AppError(400, 'INVALID_DATE_RANGE', 'End date must be on or after start date.');
      }
      await client.query(
        `UPDATE examinations SET name = $2, start_date = $3::date, end_date = $4::date, instructions = $5,
                include_merit_rank = $6, updated_by = $7, updated_at = NOW() WHERE id = $1`,
        [
          id,
          req.body.name ?? ex.name,
          nextStart,
          nextEnd,
          req.body.instructions !== undefined ? req.body.instructions : ex.instructions,
          req.body.includeMeritRank ?? ex.include_merit_rank,
          meta.actorUserId,
        ],
      );
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'examination_updated',
        targetType: 'examination',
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

// Marks sheet loader (placed before /:id parameterized routes)
const marksSheetQuerySchema = z.object({
  examinationId: z.string().uuid(),
  sectionId: z.string().uuid(),
  subjectId: z.string().uuid(),
});

examsRouter.get('/marks/sheet', requirePermission('exams.read'), async (req, res) => {
  if (!canAccessRawExamData(req.auth!.role, req.auth!.user.permissions)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Raw marks sheets are restricted to authorized teaching and administrative staff.',
    );
  }
  const { examinationId, sectionId, subjectId } = parseWithZod(marksSheetQuerySchema, req.query);
  await assertTeacherAssignedToSectionSubject(
    { userId: req.auth!.user.id, role: req.auth!.role, permissions: req.auth!.user.permissions },
    sectionId,
    subjectId,
  );
  const sheet = await getMarksSheet(examinationId, sectionId, subjectId);
  res.status(200).json(sheet);
});

examsRouter.get('/:id/sections', requirePermission('exams.read'), async (req, res) => {
  if (!canAccessRawExamData(req.auth!.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'Exam section configuration is restricted to authorized staff.');
  }
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const items = await listExamSections(id);
  res.status(200).json({ items });
});

examsRouter.get('/:id/corrections', requirePermission('exams.marks.correct'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const items = await listExamCorrections(id);
  res.status(200).json({ items });
});

examsRouter.get('/:id/history', requirePermission('exams.read'), async (req, res) => {
  if (!canAccessRawExamData(req.auth!.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'Examination publication history is restricted to authorized staff.');
  }
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const items = await listExamPublicationHistory(id);
  res.status(200).json({ items });
});

// Schedules
examsRouter.get('/:id/schedules', requirePermission('exams.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const isStaff = canAccessRawExamData(req.auth!.role, req.auth!.user.permissions);
  const resRows = await query(
    `SELECT sc.id, sc.exam_date::text, sc.start_time::text, sc.end_time::text, sc.room,
            c.name AS class_name, sec.name AS section_name, sub.name AS subject_name,
            st.full_name AS invigilator_name, sc.status
     FROM exam_schedules sc
     INNER JOIN examinations ex ON ex.id = sc.examination_id
     INNER JOIN school_classes c ON c.id = sc.class_id
     INNER JOIN class_sections sec ON sec.id = sc.section_id
     INNER JOIN subjects sub ON sub.id = sc.subject_id
     LEFT JOIN staff_members st ON st.id = sc.invigilator_staff_id
     WHERE sc.examination_id = $1 AND sc.status = 'active'
       ${isStaff ? '' : `AND ex.status = 'published'`}
     ORDER BY sc.exam_date ASC, sc.start_time ASC`,
    [id],
  );
  res.status(200).json({ items: resRows.rows });
});

examsRouter.post(
  '/schedules',
  requirePermission('exams.schedules.manage'),
  validate({ body: createExamScheduleSchema }),
  async (req, res) => {
    const id = await createExamSchedule(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

// Assessment components
examsRouter.get('/:id/components', requirePermission('exams.read'), async (req, res) => {
  if (!canAccessRawExamData(req.auth!.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'Assessment component details are restricted to authorized staff.');
  }
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const resRows = await query(
    `SELECT c.id, c.subject_id, sub.name AS subject_name, c.component_name, c.component_type,
            c.full_marks, c.pass_marks, c.weight_percent, c.display_order
     FROM exam_assessment_components c
     INNER JOIN subjects sub ON sub.id = c.subject_id
     WHERE c.examination_id = $1
     ORDER BY LOWER(sub.name) ASC, c.display_order ASC`,
    [id],
  );
  res.status(200).json({ items: resRows.rows });
});

examsRouter.post(
  '/components',
  requirePermission('exams.components.manage'),
  validate({ body: createComponentSchema }),
  async (req, res) => {
    const meta = getMeta(req);
    const id = await withTransaction(async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO exam_assessment_components (
           examination_id, subject_id, component_name, component_type,
           full_marks, pass_marks, weight_percent, display_order
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          req.body.examinationId,
          req.body.subjectId,
          req.body.componentName,
          req.body.componentType,
          req.body.fullMarks,
          req.body.passMarks,
          req.body.weightPercent,
          req.body.displayOrder,
        ],
      );
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'exam_component_created',
        targetType: 'examination',
        targetId: req.body.examinationId,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { componentName: req.body.componentName, fullMarks: req.body.fullMarks },
      });
      return ins.rows[0]!.id;
    });
    res.status(201).json({ id });
  },
);

// Marks entry & corrections
examsRouter.post(
  '/marks/batch',
  requirePermission('exams.marks.enter'),
  validate({ body: saveMarksBatchSchema }),
  async (req, res) => {
    await assertTeacherAssignedToSectionSubject(
      { userId: req.auth!.user.id, role: req.auth!.role, permissions: req.auth!.user.permissions },
      req.body.sectionId,
      req.body.subjectId,
    );
    const result = await saveMarksBatch(req.body, getMeta(req));
    res.status(200).json(result);
  },
);

examsRouter.patch(
  '/marks/:id/correct',
  requirePermission('exams.marks.correct'),
  validate({ body: correctMarkSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await correctMarkEntry(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

// Result calculation, review, publication
examsRouter.post(
  '/:id/calculate',
  requirePermission('exams.results.calculate'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await calculateExamResults(id, getMeta(req));
    res.status(200).json(result);
  },
);

examsRouter.post(
  '/:id/review',
  requirePermission('exams.results.review'),
  validate({ body: publishActionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE examinations SET status = 'reviewed', reviewed_at = NOW(), reviewed_by = $2, updated_at = NOW()
         WHERE id = $1 AND status IN ('marks_submitted', 'reviewed')`,
        [id, meta.actorUserId],
      );
      if ((upd.rowCount ?? 0) === 0) {
        throw new AppError(409, 'INVALID_EXAM_WORKFLOW', 'Marks must be submitted before review.');
      }
      await client.query(
        `INSERT INTO exam_publication_history (examination_id, version_number, action, notes, acted_by)
         VALUES ($1, 1, 'reviewed', $2, $3)`,
        [id, req.body.notes ?? null, meta.actorUserId],
      );
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'exam_results_reviewed',
        targetType: 'examination',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { notes: req.body.notes ?? null },
      });
    });
    res.status(200).json({ success: true });
  },
);

examsRouter.post(
  '/:id/publish',
  requirePermission('exams.results.publish'),
  validate({ body: publishActionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const cur = await client.query<{ status: string; publication_count: number }>(
        `SELECT status, publication_count FROM examinations WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const ex = cur.rows[0];
      if (!ex) throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found.');
      if (!['reviewed', 'published'].includes(ex.status)) {
        throw new AppError(409, 'INVALID_EXAM_WORKFLOW', 'Examination must be reviewed before publishing.');
      }
      const nextCount = ex.publication_count + 1;
      const action = ex.status === 'published' ? 'republished' : 'published';

      await client.query(
        `UPDATE examinations
         SET status = 'published', published_at = NOW(), published_by = $2,
             publication_count = $3, updated_at = NOW()
         WHERE id = $1`,
        [id, meta.actorUserId, nextCount],
      );
      await client.query(
        `UPDATE exam_results SET published_at = NOW() WHERE examination_id = $1`,
        [id],
      );
      await client.query(
        `INSERT INTO exam_publication_history (examination_id, version_number, action, notes, acted_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, nextCount, action, req.body.notes ?? null, meta.actorUserId],
      );
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: `exam_results_${action}`,
        targetType: 'examination',
        targetId: id,
        severity: 'critical',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { versionNumber: nextCount, notes: req.body.notes ?? null },
      });
    });
    res.status(200).json({ success: true });
  },
);

examsRouter.get('/:id/results', requirePermission('exams.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const role = req.auth!.user.role;
  const exRes = await query<{ status: string }>(`SELECT status FROM examinations WHERE id = $1`, [id]);
  if (!exRes.rows[0]) throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found.');
  if ((role === 'student' || role === 'parent') && exRes.rows[0].status !== 'published') {
    throw new AppError(403, 'RESULT_NOT_PUBLISHED', 'Unpublished results cannot be viewed.');
  }

  const params: unknown[] = [id];
  const ownershipClause = buildResultOwnershipClause(role, 2);
  let whereExtra = '';
  if (ownershipClause) {
    params.push(req.auth!.user.id);
    whereExtra = ` AND ${ownershipClause}`;
  }

  const results = await query(
    `SELECT r.id, r.student_id, st.full_name AS student_name, st.student_code,
            c.name AS class_name, sec.name AS section_name,
            r.total_full_marks, r.total_obtained_marks, r.percentage, r.gpa,
            r.overall_grade, r.is_passed, r.merit_rank, r.section_rank,
            r.attendance_present_days, r.attendance_total_days, r.published_at
     FROM exam_results r
     INNER JOIN students st ON st.id = r.student_id
     INNER JOIN class_sections sec ON sec.id = r.section_id
     INNER JOIN school_classes c ON c.id = sec.class_id
     WHERE r.examination_id = $1${whereExtra}
     ORDER BY r.merit_rank ASC NULLS LAST, r.percentage DESC, LOWER(st.full_name) ASC, st.student_code ASC`,
    params,
  );
  res.status(200).json({ status: exRes.rows[0].status, items: results.rows });
});

examsRouter.get('/:id/report-cards', requirePermission('exams.report_cards.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const role = req.auth!.user.role;
  const examRes = await query(
    `SELECT e.id, e.name, e.code, e.status, e.start_date::text, e.end_date::text, e.published_at,
            y.name AS academic_year_name, t.name AS exam_type_name
     FROM examinations e
     INNER JOIN academic_years y ON y.id = e.academic_year_id
     INNER JOIN exam_types t ON t.id = e.exam_type_id
     WHERE e.id = $1`,
    [id],
  );
  const exam = examRes.rows[0];
  if (!exam) throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found.');
  if ((role === 'student' || role === 'parent') && exam.status !== 'published') {
    throw new AppError(403, 'RESULT_NOT_PUBLISHED', 'Report cards are only available after publication.');
  }

  const params: unknown[] = [id];
  const ownershipClause = buildResultOwnershipClause(role, 2);
  let whereExtra = '';
  if (ownershipClause) {
    params.push(req.auth!.user.id);
    whereExtra = ` AND ${ownershipClause}`;
  }

  const results = await query(
    `SELECT r.*, st.full_name AS student_name, st.student_code, st.admission_number,
            c.name AS class_name, sec.name AS section_name
     FROM exam_results r
     INNER JOIN students st ON st.id = r.student_id
     INNER JOIN class_sections sec ON sec.id = r.section_id
     INNER JOIN school_classes c ON c.id = sec.class_id
     WHERE r.examination_id = $1${whereExtra}
     ORDER BY c.display_order ASC, LOWER(sec.name) ASC, r.merit_rank ASC NULLS LAST, r.percentage DESC, LOWER(st.full_name) ASC, st.student_code ASC`,
    params,
  );
  const subjectsRes = await query(
    `SELECT rs.*, sub.name AS subject_name, sub.code AS subject_code
     FROM exam_result_subjects rs
     INNER JOIN exam_results r ON r.id = rs.result_id
     INNER JOIN students st ON st.id = r.student_id
     INNER JOIN subjects sub ON sub.id = rs.subject_id
     WHERE r.examination_id = $1${whereExtra}
     ORDER BY LOWER(sub.name) ASC`,
    params,
  );

  const subByResult = new Map<string, typeof subjectsRes.rows>();
  for (const s of subjectsRes.rows) {
    const arr = subByResult.get(s.result_id as string) ?? [];
    arr.push(s);
    subByResult.set(s.result_id as string, arr);
  }

  res.status(200).json({
    examination: exam,
    reportCards: results.rows.map((r) => ({
      ...r,
      subjects: subByResult.get(r.id as string) ?? [],
    })),
  });
});
