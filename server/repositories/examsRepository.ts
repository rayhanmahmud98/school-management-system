import type { GradingPolicy, MarkEntryStatus } from '../../shared/schemas/exams.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { computeExamRankings, computeOverallResult, computeSubjectResult } from '../services/gradingEngine.ts';
import { writeAuditLog } from './userRepository.ts';

export interface ExamMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

function dateStr(v: Date | string | null): string {
  if (!v) return '';
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

export async function listGradingScales() {
  const scales = await query<{
    id: string;
    name: string;
    code: string;
    rounding_mode: string;
    rounding_decimals: number;
    gpa_scale: string;
    description: string | null;
    is_default: boolean;
    status: string;
  }>(
    `SELECT id, name, code, rounding_mode, rounding_decimals, gpa_scale, description, is_default, status
     FROM grading_scales ORDER BY is_default DESC, LOWER(name) ASC`,
  );
  const bands = await query<{
    id: string;
    scale_id: string;
    grade_label: string;
    min_percent: string;
    max_percent: string;
    grade_point: string;
    is_pass: boolean;
  }>(
    `SELECT id, scale_id, grade_label, min_percent, max_percent, grade_point, is_pass
     FROM grading_scale_bands ORDER BY min_percent DESC`,
  );
  const bandMap = new Map<string, Array<{ id: string; gradeLabel: string; minPercent: number; maxPercent: number; gradePoint: number; isPass: boolean }>>();
  for (const b of bands.rows) {
    const arr = bandMap.get(b.scale_id) ?? [];
    arr.push({
      id: b.id,
      gradeLabel: b.grade_label,
      minPercent: Number(b.min_percent),
      maxPercent: Number(b.max_percent),
      gradePoint: Number(b.grade_point),
      isPass: b.is_pass,
    });
    bandMap.set(b.scale_id, arr);
  }
  return scales.rows.map((s) => ({
    id: s.id,
    name: s.name,
    code: s.code,
    roundingMode: s.rounding_mode,
    roundingDecimals: s.rounding_decimals,
    gpaScale: Number(s.gpa_scale),
    description: s.description,
    isDefault: s.is_default,
    status: s.status,
    bands: bandMap.get(s.id) ?? [],
  }));
}

export async function createGradingScale(
  input: {
    name: string;
    code: string;
    roundingMode: string;
    roundingDecimals: number;
    gpaScale: number;
    description: string | null;
    isDefault: boolean;
    bands: Array<{ gradeLabel: string; minPercent: number; maxPercent: number; gradePoint: number; isPass: boolean }>;
  },
  meta: ExamMeta,
) {
  return withTransaction(async (client) => {
    if (input.isDefault) {
      await client.query(`UPDATE grading_scales SET is_default = FALSE WHERE is_default = TRUE`);
    }
    const ins = await client.query<{ id: string }>(
      `INSERT INTO grading_scales (name, code, rounding_mode, rounding_decimals, gpa_scale, description, is_default, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        input.name,
        input.code,
        input.roundingMode,
        input.roundingDecimals,
        input.gpaScale,
        input.description,
        input.isDefault,
        meta.actorUserId,
      ],
    );
    const scaleId = ins.rows[0]!.id;
    for (let i = 0; i < input.bands.length; i += 1) {
      const b = input.bands[i]!;
      await client.query(
        `INSERT INTO grading_scale_bands (scale_id, grade_label, min_percent, max_percent, grade_point, is_pass, display_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [scaleId, b.gradeLabel, b.minPercent, b.maxPercent, b.gradePoint, b.isPass, i],
      );
    }
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'grading_scale_created',
      targetType: 'grading_scale',
      targetId: scaleId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { name: input.name, code: input.code },
    });
    return scaleId;
  });
}

export async function listExamTypes() {
  const res = await query<{ id: string; name: string; code: string; description: string | null; status: string }>(
    `SELECT id, name, code, description, status FROM exam_types WHERE status = 'active' ORDER BY LOWER(name) ASC`,
  );
  return res.rows;
}

export async function listExaminations(academicYearId?: string) {
  const params: unknown[] = [];
  const where = academicYearId
    ? ((params.push(academicYearId)), `WHERE e.academic_year_id = $1`)
    : '';
  const res = await query<{
    id: string;
    academic_year_id: string;
    academic_year_name: string;
    exam_type_id: string;
    exam_type_name: string;
    grading_scale_id: string;
    grading_scale_name: string;
    name: string;
    code: string;
    start_date: Date | string;
    end_date: Date | string;
    status: string;
    instructions: string | null;
    include_merit_rank: boolean;
    publication_count: number;
    published_at: Date | null;
    section_count: number;
    result_count: number;
  }>(
    `SELECT
       e.id, e.academic_year_id, y.name AS academic_year_name,
       e.exam_type_id, t.name AS exam_type_name,
       e.grading_scale_id, g.name AS grading_scale_name,
       e.name, e.code, e.start_date, e.end_date, e.status,
       e.instructions, e.include_merit_rank, e.publication_count, e.published_at,
       (SELECT COUNT(*)::int FROM exam_sections es WHERE es.examination_id = e.id) AS section_count,
       (SELECT COUNT(*)::int FROM exam_results er WHERE er.examination_id = e.id) AS result_count
     FROM examinations e
     INNER JOIN academic_years y ON y.id = e.academic_year_id
     INNER JOIN exam_types t ON t.id = e.exam_type_id
     INNER JOIN grading_scales g ON g.id = e.grading_scale_id
     ${where}
     ORDER BY e.start_date DESC, LOWER(e.name) ASC`,
    params,
  );
  return res.rows.map((r) => ({
    id: r.id,
    academicYearId: r.academic_year_id,
    academicYearName: r.academic_year_name,
    examTypeId: r.exam_type_id,
    examTypeName: r.exam_type_name,
    gradingScaleId: r.grading_scale_id,
    gradingScaleName: r.grading_scale_name,
    name: r.name,
    code: r.code,
    startDate: dateStr(r.start_date),
    endDate: dateStr(r.end_date),
    status: r.status,
    instructions: r.instructions,
    includeMeritRank: r.include_merit_rank,
    publicationCount: r.publication_count,
    publishedAt: r.published_at ? r.published_at.toISOString() : null,
    sectionCount: r.section_count,
    resultCount: r.result_count,
  }));
}

export async function createExamination(
  input: {
    academicYearId: string;
    examTypeId: string;
    gradingScaleId: string;
    name: string;
    code: string;
    startDate: string;
    endDate: string;
    instructions: string | null;
    includeMeritRank: boolean;
    sectionIds: string[];
  },
  meta: ExamMeta,
) {
  return withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO examinations (
         academic_year_id, exam_type_id, grading_scale_id, name, code,
         start_date, end_date, instructions, include_merit_rank, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10, $10)
       RETURNING id`,
      [
        input.academicYearId,
        input.examTypeId,
        input.gradingScaleId,
        input.name,
        input.code,
        input.startDate,
        input.endDate,
        input.instructions,
        input.includeMeritRank,
        meta.actorUserId,
      ],
    );
    const examId = ins.rows[0]!.id;
    for (const sectionId of input.sectionIds) {
      const sec = await client.query<{ class_id: string; academic_year_id: string }>(
        `SELECT class_id, academic_year_id FROM class_sections WHERE id = $1 AND status = 'active'`,
        [sectionId],
      );
      if (!sec.rows[0] || sec.rows[0].academic_year_id !== input.academicYearId) {
        throw new AppError(400, 'INVALID_SECTION', 'One or more selected sections do not belong to the academic year.');
      }
      await client.query(
        `INSERT INTO exam_sections (examination_id, class_id, section_id)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [examId, sec.rows[0].class_id, sectionId],
      );
    }
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'examination_created',
      targetType: 'examination',
      targetId: examId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { name: input.name, code: input.code },
    });
    return examId;
  });
}

export async function createExamSchedule(
  input: {
    examinationId: string;
    classId: string;
    sectionId: string;
    subjectId: string;
    examDate: string;
    startTime: string;
    endTime: string;
    room: string;
    invigilatorStaffId: string | null;
    notes: string | null;
  },
  meta: ExamMeta,
) {
  return withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`exam_schedule:${input.examDate}`]);

    const secOverlap = await client.query(
      `SELECT id FROM exam_schedules
       WHERE status = 'active' AND exam_date = $1::date AND section_id = $2
         AND start_time < $4::time AND end_time > $3::time LIMIT 1`,
      [input.examDate, input.sectionId, input.startTime, input.endTime],
    );
    if (secOverlap.rows[0]) {
      throw new AppError(409, 'EXAM_SECTION_CONFLICT', 'Section already has an overlapping exam scheduled at this time.');
    }

    if (input.invigilatorStaffId) {
      const invOverlap = await client.query(
        `SELECT id FROM exam_schedules
         WHERE status = 'active' AND exam_date = $1::date AND invigilator_staff_id = $2
           AND start_time < $4::time AND end_time > $3::time LIMIT 1`,
        [input.examDate, input.invigilatorStaffId, input.startTime, input.endTime],
      );
      if (invOverlap.rows[0]) {
        throw new AppError(409, 'INVIGILATOR_CONFLICT', 'Invigilator is already assigned to an overlapping exam.');
      }
    }

    const roomOverlap = await client.query(
      `SELECT id FROM exam_schedules
       WHERE status = 'active' AND exam_date = $1::date AND LOWER(room) = LOWER($2)
         AND start_time < $4::time AND end_time > $3::time LIMIT 1`,
      [input.examDate, input.room, input.startTime, input.endTime],
    );
    if (roomOverlap.rows[0]) {
      throw new AppError(409, 'EXAM_ROOM_CONFLICT', `Room "${input.room}" is already booked for an overlapping exam.`);
    }

    const ins = await client.query<{ id: string }>(
      `INSERT INTO exam_schedules (
         examination_id, class_id, section_id, subject_id, exam_date,
         start_time, end_time, room, invigilator_staff_id, notes, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5::date, $6::time, $7::time, $8, $9, $10, $11, $11)
       RETURNING id`,
      [
        input.examinationId,
        input.classId,
        input.sectionId,
        input.subjectId,
        input.examDate,
        input.startTime,
        input.endTime,
        input.room,
        input.invigilatorStaffId,
        input.notes,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'exam_schedule_created',
      targetType: 'examination',
      targetId: input.examinationId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { examDate: input.examDate, room: input.room },
    });
    return ins.rows[0]!.id;
  });
}

export async function saveMarksBatch(
  input: {
    examinationId: string;
    sectionId: string;
    subjectId: string;
    submit: boolean;
    entries: Array<{
      studentId: string;
      componentId: string;
      entryStatus: MarkEntryStatus;
      marksObtained: number | null;
      remarks: string | null;
    }>;
  },
  meta: ExamMeta,
) {
  return withTransaction(async (client) => {
    const examRes = await client.query<{ status: string }>(
      `SELECT status FROM examinations WHERE id = $1 FOR UPDATE`,
      [input.examinationId],
    );
    const exam = examRes.rows[0];
    if (!exam) throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found.');
    if (exam.status === 'published' || exam.status === 'archived') {
      throw new AppError(
        409,
        'EXAM_LOCKED',
        'Published or archived examinations require authorized mark corrections rather than bulk entry.',
      );
    }

    const compsRes = await client.query<{ id: string; full_marks: string; component_name: string }>(
      `SELECT id, full_marks, component_name FROM exam_assessment_components
       WHERE examination_id = $1 AND subject_id = $2`,
      [input.examinationId, input.subjectId],
    );
    const compMap = new Map(compsRes.rows.map((c) => [c.id, { full: Number(c.full_marks), name: c.component_name }]));

    const enrolledRes = await client.query<{ student_id: string }>(
      `SELECT student_id FROM student_enrollments WHERE section_id = $1 AND is_current = TRUE`,
      [input.sectionId],
    );
    const enrolledSet = new Set(enrolledRes.rows.map((r) => r.student_id));

    const workflowStatus = input.submit ? 'submitted' : 'draft';

    for (const entry of input.entries) {
      if (!enrolledSet.has(entry.studentId)) {
        throw new AppError(400, 'STUDENT_NOT_IN_SECTION', 'Cannot enter marks for a student not enrolled in this section.');
      }
      const comp = compMap.get(entry.componentId);
      if (!comp) {
        throw new AppError(400, 'INVALID_COMPONENT', 'Assessment component does not belong to this exam and subject.');
      }
      if (entry.entryStatus === 'present') {
        if (entry.marksObtained === null || entry.marksObtained === undefined) {
          throw new AppError(400, 'MARKS_REQUIRED', `Marks are required for present student (${comp.name}).`);
        }
        if (entry.marksObtained < 0 || entry.marksObtained > comp.full) {
          throw new AppError(
            400,
            'MARKS_OUT_OF_RANGE',
            `Marks for ${comp.name} must be between 0 and ${comp.full}.`,
          );
        }
      }

      const normalizedMarks = entry.entryStatus === 'present' ? entry.marksObtained : null;
      await client.query(
        `INSERT INTO exam_marks_entries (
           examination_id, section_id, subject_id, student_id, component_id,
           marks_obtained, entry_status, workflow_status, remarks, entered_by, updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
         ON CONFLICT (examination_id, section_id, subject_id, student_id, component_id)
         DO UPDATE SET
           marks_obtained = EXCLUDED.marks_obtained,
           entry_status = EXCLUDED.entry_status,
           workflow_status = EXCLUDED.workflow_status,
           remarks = EXCLUDED.remarks,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
         WHERE exam_marks_entries.workflow_status <> 'locked'`,
        [
          input.examinationId,
          input.sectionId,
          input.subjectId,
          entry.studentId,
          entry.componentId,
          normalizedMarks,
          entry.entryStatus,
          workflowStatus,
          entry.remarks,
          meta.actorUserId,
        ],
      );
    }

    if (input.submit && exam.status === 'draft') {
      await client.query(
        `UPDATE examinations SET status = 'marks_submitted', submitted_at = NOW(), submitted_by = $2, updated_at = NOW() WHERE id = $1`,
        [input.examinationId, meta.actorUserId],
      );
      await client.query(
        `INSERT INTO exam_publication_history (examination_id, version_number, action, notes, acted_by)
         VALUES ($1, 1, 'marks_submitted', 'Marks submitted for review', $2)`,
        [input.examinationId, meta.actorUserId],
      );
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: input.submit ? 'exam_marks_submitted' : 'exam_marks_saved_draft',
      targetType: 'examination',
      targetId: input.examinationId,
      severity: input.submit ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { sectionId: input.sectionId, subjectId: input.subjectId, count: input.entries.length },
    });

    return { savedCount: input.entries.length, workflowStatus };
  });
}

export async function correctMarkEntry(
  markEntryId: string,
  input: { entryStatus: MarkEntryStatus; marksObtained: number | null; reason: string },
  meta: ExamMeta,
) {
  return withTransaction(async (client) => {
    const curRes = await client.query<{
      id: string;
      examination_id: string;
      component_id: string;
      marks_obtained: string | null;
      entry_status: string;
      full_marks: string;
    }>(
      `SELECT m.id, m.examination_id, m.component_id, m.marks_obtained, m.entry_status, c.full_marks
       FROM exam_marks_entries m
       INNER JOIN exam_assessment_components c ON c.id = m.component_id
       WHERE m.id = $1 FOR UPDATE`,
      [markEntryId],
    );
    const cur = curRes.rows[0];
    if (!cur) throw new AppError(404, 'MARK_ENTRY_NOT_FOUND', 'Mark entry not found.');
    const full = Number(cur.full_marks);
    if (input.entryStatus === 'present') {
      if (input.marksObtained === null || input.marksObtained < 0 || input.marksObtained > full) {
        throw new AppError(400, 'MARKS_OUT_OF_RANGE', `Marks must be between 0 and ${full}.`);
      }
    }
    const nextMarks = input.entryStatus === 'present' ? input.marksObtained : null;

    await client.query(
      `INSERT INTO exam_mark_corrections (mark_entry_id, previous_marks, new_marks, previous_status, new_status, reason, corrected_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        cur.id,
        cur.marks_obtained !== null ? Number(cur.marks_obtained) : null,
        nextMarks,
        cur.entry_status,
        input.entryStatus,
        input.reason,
        meta.actorUserId,
      ],
    );

    await client.query(
      `UPDATE exam_marks_entries
       SET marks_obtained = $2, entry_status = $3, updated_by = $4, updated_at = NOW()
       WHERE id = $1`,
      [cur.id, nextMarks, input.entryStatus, meta.actorUserId],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'exam_mark_corrected',
      targetType: 'exam_mark_entry',
      targetId: cur.id,
      severity: 'critical',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        examinationId: cur.examination_id,
        previousMarks: cur.marks_obtained,
        newMarks: nextMarks,
        reason: input.reason,
      },
    });
  });
}

export async function calculateExamResults(examinationId: string, meta: ExamMeta) {
  return withTransaction(async (client) => {
    const examRes = await client.query<{
      id: string;
      grading_scale_id: string;
      include_merit_rank: boolean;
      start_date: Date | string;
      end_date: Date | string;
      publication_count: number;
    }>(
      `SELECT id, grading_scale_id, include_merit_rank, start_date, end_date, publication_count
       FROM examinations WHERE id = $1 FOR UPDATE`,
      [examinationId],
    );
    const exam = examRes.rows[0];
    if (!exam) throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found.');

    const scaleRes = await client.query<{
      rounding_mode: string;
      rounding_decimals: number;
      gpa_scale: string;
    }>(`SELECT rounding_mode, rounding_decimals, gpa_scale FROM grading_scales WHERE id = $1`, [
      exam.grading_scale_id,
    ]);
    const scale = scaleRes.rows[0]!;
    const bandsRes = await client.query<{
      grade_label: string;
      min_percent: string;
      max_percent: string;
      grade_point: string;
      is_pass: boolean;
    }>(`SELECT grade_label, min_percent, max_percent, grade_point, is_pass FROM grading_scale_bands WHERE scale_id = $1`, [
      exam.grading_scale_id,
    ]);

    const policy: GradingPolicy = {
      roundingMode: scale.rounding_mode as GradingPolicy['roundingMode'],
      roundingDecimals: scale.rounding_decimals,
      gpaScale: Number(scale.gpa_scale),
      bands: bandsRes.rows.map((b) => ({
        gradeLabel: b.grade_label,
        minPercent: Number(b.min_percent),
        maxPercent: Number(b.max_percent),
        gradePoint: Number(b.grade_point),
        isPass: b.is_pass,
      })),
    };

    const studentsRes = await client.query<{
      student_id: string;
      class_id: string;
      section_id: string;
      roll_number: string | null;
      full_name: string;
    }>(
      `SELECT DISTINCT e.student_id, es.class_id, e.section_id, e.roll_number, st.full_name
       FROM exam_sections es
       INNER JOIN student_enrollments e ON e.section_id = es.section_id AND e.is_current = TRUE
       INNER JOIN students st ON st.id = e.student_id AND st.status = 'active'
       WHERE es.examination_id = $1`,
      [examinationId],
    );

    const marksRes = await client.query<{
      student_id: string;
      subject_id: string;
      is_optional: boolean;
      component_name: string;
      full_marks: string;
      pass_marks: string;
      weight_percent: string;
      entry_status: MarkEntryStatus;
      marks_obtained: string | null;
    }>(
      `SELECT
         m.student_id, m.subject_id, sub.is_optional,
         c.component_name, c.full_marks, c.pass_marks, c.weight_percent,
         m.entry_status, m.marks_obtained
       FROM exam_marks_entries m
       INNER JOIN exam_assessment_components c ON c.id = m.component_id
       INNER JOIN subjects sub ON sub.id = m.subject_id
       WHERE m.examination_id = $1
       ORDER BY c.display_order ASC`,
      [examinationId],
    );

    const byStudent = new Map<string, Map<string, { isOptional: boolean; comps: typeof marksRes.rows }>>();
    for (const row of marksRes.rows) {
      const subMap = byStudent.get(row.student_id) ?? new Map();
      const entry = subMap.get(row.subject_id) ?? { isOptional: row.is_optional, comps: [] };
      entry.comps.push(row);
      subMap.set(row.subject_id, entry);
      byStudent.set(row.student_id, subMap);
    }

    const computed: Array<{
      studentId: string;
      classId: string;
      sectionId: string;
      rollNumber: string | null;
      fullName: string;
      overall: ReturnType<typeof computeOverallResult>;
      subjects: Array<{ subjectId: string; isOptional: boolean; res: ReturnType<typeof computeSubjectResult> }>;
    }> = [];

    for (const s of studentsRes.rows) {
      const subMap = byStudent.get(s.student_id);
      if (!subMap || subMap.size === 0) continue;

      const subjects: Array<{ subjectId: string; isOptional: boolean; res: ReturnType<typeof computeSubjectResult> }> = [];
      for (const [subjectId, data] of subMap.entries()) {
        const res = computeSubjectResult(
          data.comps.map((c) => ({
            componentName: c.component_name,
            fullMarks: Number(c.full_marks),
            passMarks: Number(c.pass_marks),
            weightPercent: Number(c.weight_percent),
            entryStatus: c.entry_status,
            marksObtained: c.marks_obtained !== null ? Number(c.marks_obtained) : null,
          })),
          policy,
        );
        subjects.push({ subjectId, isOptional: data.isOptional, res });
      }
      const overall = computeOverallResult(
        subjects.map((x) => ({ ...x.res, isOptional: x.isOptional })),
        policy,
      );
      computed.push({
        studentId: s.student_id,
        classId: s.class_id,
        sectionId: s.section_id,
        rollNumber: s.roll_number,
        fullName: s.full_name,
        overall,
        subjects,
      });
    }

    // Standard competition ranking (1, 1, 3, 4, 4, 6) partitioned by class (merit) and class+section (section rank).
    const { meritRanks: meritMap, sectionRanks: sectionRankMap } = computeExamRankings(
      computed.map((c) => ({
        studentId: c.studentId,
        classId: c.classId,
        sectionId: c.sectionId,
        isPassed: c.overall.isPassed,
        gpa: c.overall.gpa,
        totalObtainedMarks: c.overall.totalObtainedMarks,
        totalFullMarks: c.overall.totalFullMarks,
        rollNumber: c.rollNumber,
        fullName: c.fullName,
      })),
      exam.include_merit_rank,
    );

    for (const c of computed) {
      const attRes = await client.query<{ present_days: number; total_days: number }>(
        `SELECT
           COUNT(r.id) FILTER (WHERE r.status IN ('present', 'late'))::int AS present_days,
           COUNT(r.id)::int AS total_days
         FROM student_attendance_records r
         INNER JOIN student_attendance_sessions s ON s.id = r.session_id
         WHERE r.student_id = $1 AND s.attendance_date <= $2::date`,
        [c.studentId, dateStr(exam.end_date)],
      );
      const att = attRes.rows[0] ?? { present_days: 0, total_days: 0 };

      const upRes = await client.query<{ id: string }>(
        `INSERT INTO exam_results (
           examination_id, section_id, student_id, total_full_marks, total_obtained_marks,
           percentage, gpa, overall_grade, is_passed, merit_rank, section_rank,
           attendance_present_days, attendance_total_days, version_number, calculated_by, calculated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
         ON CONFLICT (examination_id, student_id)
         DO UPDATE SET
           total_full_marks = EXCLUDED.total_full_marks,
           total_obtained_marks = EXCLUDED.total_obtained_marks,
           percentage = EXCLUDED.percentage,
           gpa = EXCLUDED.gpa,
           overall_grade = EXCLUDED.overall_grade,
           is_passed = EXCLUDED.is_passed,
           merit_rank = EXCLUDED.merit_rank,
           section_rank = EXCLUDED.section_rank,
           attendance_present_days = EXCLUDED.attendance_present_days,
           attendance_total_days = EXCLUDED.attendance_total_days,
           version_number = exam_results.version_number + 1,
           calculated_by = EXCLUDED.calculated_by,
           calculated_at = NOW()
         RETURNING id`,
        [
          examinationId,
          c.sectionId,
          c.studentId,
          c.overall.totalFullMarks,
          c.overall.totalObtainedMarks,
          c.overall.percentage,
          c.overall.gpa,
          c.overall.overallGrade,
          c.overall.isPassed,
          meritMap.get(c.studentId) ?? null,
          sectionRankMap.get(c.studentId) ?? null,
          att.total_days > 0 ? att.present_days : null,
          att.total_days > 0 ? att.total_days : null,
          exam.publication_count + 1,
          meta.actorUserId,
        ],
      );
      const resultId = upRes.rows[0]!.id;

      await client.query(`DELETE FROM exam_result_subjects WHERE result_id = $1`, [resultId]);
      for (const s of c.subjects) {
        await client.query(
          `INSERT INTO exam_result_subjects (
             result_id, subject_id, full_marks, obtained_marks, percentage, grade_label,
             grade_point, is_passed, is_optional, entry_summary, component_breakdown
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
          [
            resultId,
            s.subjectId,
            s.res.fullMarks,
            s.res.obtainedMarks,
            s.res.percentage,
            s.res.gradeLabel,
            s.res.gradePoint,
            s.res.isPassed,
            s.isOptional,
            s.res.entrySummary,
            JSON.stringify(s.res.componentBreakdown),
          ],
        );
      }
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'exam_results_calculated',
      targetType: 'examination',
      targetId: examinationId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { processedCount: computed.length },
    });

    return { processedCount: computed.length };
  });
}

export async function getPublishedResultsForUser(userId: string, role: string) {
  let studentFilterSql = '';
  if (role === 'student') {
    studentFilterSql = `st.user_id = $1`;
  } else if (role === 'parent') {
    studentFilterSql = `EXISTS (
      SELECT 1 FROM student_guardians sg
      INNER JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = st.id AND g.user_id = $1
    )`;
  } else {
    throw new AppError(403, 'FORBIDDEN', 'This endpoint is scoped to linked student and parent accounts.');
  }

  const res = await query(
    `SELECT
       r.id AS result_id, e.id AS examination_id, e.name AS examination_name,
       y.name AS academic_year_name, st.id AS student_id, st.full_name AS student_name,
       st.student_code, c.name AS class_name, sec.name AS section_name,
       r.total_full_marks, r.total_obtained_marks, r.percentage, r.gpa,
       r.overall_grade, r.is_passed, r.merit_rank, r.section_rank, r.published_at
     FROM exam_results r
     INNER JOIN examinations e ON e.id = r.examination_id AND e.status = 'published'
     INNER JOIN academic_years y ON y.id = e.academic_year_id
     INNER JOIN students st ON st.id = r.student_id
     INNER JOIN class_sections sec ON sec.id = r.section_id
     INNER JOIN school_classes c ON c.id = sec.class_id
     WHERE ${studentFilterSql}
     ORDER BY r.published_at DESC`,
    [userId],
  );
  return res.rows;
}

export async function listExamSections(examinationId: string) {
  const res = await query<{
    class_id: string;
    class_name: string;
    section_id: string;
    section_name: string;
  }>(
    `SELECT es.class_id, c.name AS class_name, es.section_id, sec.name AS section_name
     FROM exam_sections es
     INNER JOIN school_classes c ON c.id = es.class_id
     INNER JOIN class_sections sec ON sec.id = es.section_id
     WHERE es.examination_id = $1
     ORDER BY c.display_order ASC, LOWER(sec.name) ASC`,
    [examinationId],
  );
  return res.rows.map((r) => ({
    classId: r.class_id,
    className: r.class_name,
    sectionId: r.section_id,
    sectionName: r.section_name,
  }));
}

export async function getMarksSheet(examinationId: string, sectionId: string, subjectId: string) {
  const compsRes = await query<{
    id: string;
    component_name: string;
    component_type: string;
    full_marks: string;
    pass_marks: string;
    weight_percent: string;
  }>(
    `SELECT id, component_name, component_type, full_marks, pass_marks, weight_percent
     FROM exam_assessment_components
     WHERE examination_id = $1 AND subject_id = $2
     ORDER BY display_order ASC, LOWER(component_name) ASC`,
    [examinationId, subjectId],
  );

  const studentsRes = await query<{
    student_id: string;
    full_name: string;
    student_code: string;
    roll_number: string | null;
  }>(
    `SELECT st.id AS student_id, st.full_name, st.student_code, e.roll_number
     FROM student_enrollments e
     INNER JOIN students st ON st.id = e.student_id
     WHERE e.section_id = $1 AND e.is_current = TRUE AND st.status = 'active'
     ORDER BY NULLIF(regexp_replace(COALESCE(e.roll_number, ''), '[^0-9]', '', 'g'), '')::int NULLS LAST,
              LOWER(st.full_name) ASC`,
    [sectionId],
  );

  const entriesRes = await query<{
    id: string;
    student_id: string;
    component_id: string;
    marks_obtained: string | null;
    entry_status: MarkEntryStatus;
    workflow_status: string;
    remarks: string | null;
  }>(
    `SELECT id, student_id, component_id, marks_obtained, entry_status, workflow_status, remarks
     FROM exam_marks_entries
     WHERE examination_id = $1 AND section_id = $2 AND subject_id = $3`,
    [examinationId, sectionId, subjectId],
  );

  return {
    components: compsRes.rows.map((c) => ({
      id: c.id,
      componentName: c.component_name,
      componentType: c.component_type,
      fullMarks: Number(c.full_marks),
      passMarks: Number(c.pass_marks),
      weightPercent: Number(c.weight_percent),
    })),
    students: studentsRes.rows.map((s) => ({
      studentId: s.student_id,
      fullName: s.full_name,
      studentCode: s.student_code,
      rollNumber: s.roll_number,
    })),
    entries: entriesRes.rows.map((e) => ({
      id: e.id,
      studentId: e.student_id,
      componentId: e.component_id,
      marksObtained: e.marks_obtained !== null ? Number(e.marks_obtained) : null,
      entryStatus: e.entry_status,
      workflowStatus: e.workflow_status,
      remarks: e.remarks,
    })),
  };
}

export async function listExamCorrections(examinationId: string) {
  const res = await query<{
    id: string;
    mark_entry_id: string;
    student_name: string;
    student_code: string;
    subject_name: string;
    component_name: string;
    previous_marks: string | null;
    new_marks: string | null;
    previous_status: string;
    new_status: string;
    reason: string;
    corrected_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT
       mc.id, mc.mark_entry_id, st.full_name AS student_name, st.student_code,
       sub.name AS subject_name, c.component_name,
       mc.previous_marks, mc.new_marks, mc.previous_status, mc.new_status,
       mc.reason, u.full_name AS corrected_by_name, mc.created_at
     FROM exam_mark_corrections mc
     INNER JOIN exam_marks_entries m ON m.id = mc.mark_entry_id
     INNER JOIN students st ON st.id = m.student_id
     INNER JOIN subjects sub ON sub.id = m.subject_id
     INNER JOIN exam_assessment_components c ON c.id = m.component_id
     LEFT JOIN users u ON u.id = mc.corrected_by
     WHERE m.examination_id = $1
     ORDER BY mc.created_at DESC
     LIMIT 200`,
    [examinationId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    markEntryId: r.mark_entry_id,
    studentName: r.student_name,
    studentCode: r.student_code,
    subjectName: r.subject_name,
    componentName: r.component_name,
    previousMarks: r.previous_marks !== null ? Number(r.previous_marks) : null,
    newMarks: r.new_marks !== null ? Number(r.new_marks) : null,
    previousStatus: r.previous_status,
    newStatus: r.new_status,
    reason: r.reason,
    correctedByName: r.corrected_by_name,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function listExamPublicationHistory(examinationId: string) {
  const res = await query<{
    id: string;
    version_number: number;
    action: string;
    notes: string | null;
    acted_by_name: string | null;
    acted_at: Date;
  }>(
    `SELECT h.id, h.version_number, h.action, h.notes, u.full_name AS acted_by_name, h.acted_at
     FROM exam_publication_history h
     LEFT JOIN users u ON u.id = h.acted_by
     WHERE h.examination_id = $1
     ORDER BY h.acted_at DESC`,
    [examinationId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    versionNumber: r.version_number,
    action: r.action,
    notes: r.notes,
    actedByName: r.acted_by_name,
    actedAt: r.acted_at.toISOString(),
  }));
}

export function buildResultOwnershipClause(role: string, userIdParamIndex: number): string | null {
  if (role === 'student') {
    return `st.user_id = $${userIdParamIndex}`;
  }
  if (role === 'parent') {
    return `EXISTS (
      SELECT 1 FROM student_guardians sg
      INNER JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = st.id AND g.user_id = $${userIdParamIndex}
    )`;
  }
  return null;
}

