import type { PoolClient } from 'pg';
import { withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  findOverlappingAcademicYear,
  getAcademicYearById,
} from '../repositories/academicsRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

export interface AcademicsRequestMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

async function assertEligibleActiveTeacher(client: PoolClient, staffId: string): Promise<void> {
  const res = await client.query<{
    id: string;
    staff_type: string;
    employment_status: string;
    is_active: boolean;
    full_name: string;
  }>(
    `SELECT id, staff_type, employment_status, is_active, full_name
     FROM staff_members WHERE id = $1`,
    [staffId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Selected teacher record does not exist.');
  }
  if (row.staff_type !== 'teacher') {
    throw new AppError(
      400,
      'NOT_A_TEACHER',
      `${row.full_name} is categorized as "${row.staff_type}". Only teaching staff can receive teaching assignments.`,
    );
  }
  if (row.employment_status !== 'active' || !row.is_active) {
    throw new AppError(
      409,
      'TEACHER_NOT_ACTIVE',
      `${row.full_name} is currently "${row.employment_status}" and cannot be assigned.`,
    );
  }
}

async function assertRoutineConflicts(
  client: PoolClient,
  input: {
    academicYearId: string;
    sectionId: string;
    dayOfWeek: number;
    periodNumber: number;
    startTime: string;
    endTime: string;
    teacherStaffId: string;
    room: string;
    excludeRoutineId?: string;
  },
): Promise<void> {
  if (input.endTime <= input.startTime) {
    throw new AppError(400, 'INVALID_PERIOD_TIME', 'End time must be after start time.');
  }

  // Acquire transaction-scoped advisory lock per academic year + day of week
  // to prevent concurrent race-condition double bookings of teachers, rooms, or sections.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), $2)`, [
    `routine:${input.academicYearId}`,
    input.dayOfWeek,
  ]);

  const excludeClause = input.excludeRoutineId ? `AND r.id <> $5` : '';
  const baseParams = (extra: unknown) =>
    input.excludeRoutineId
      ? [input.academicYearId, input.dayOfWeek, input.startTime, input.endTime, input.excludeRoutineId, extra]
      : [input.academicYearId, input.dayOfWeek, input.startTime, input.endTime, extra];
  const targetParamIdx = input.excludeRoutineId ? '$6' : '$5';

  // 1. Section overlap check
  const sectionConflict = await client.query<{ period_number: number; start_time: string; end_time: string }>(
    `SELECT r.period_number, r.start_time, r.end_time
     FROM class_routines r
     WHERE r.status = 'active'
       AND r.academic_year_id = $1
       AND r.day_of_week = $2
       AND r.section_id = ${targetParamIdx}
       AND r.start_time < $4::time
       AND r.end_time > $3::time
       ${excludeClause}
     LIMIT 1`,
    baseParams(input.sectionId),
  );
  if (sectionConflict.rows[0]) {
    throw new AppError(
      409,
      'SECTION_SCHEDULE_CONFLICT',
      `Section already has Period ${sectionConflict.rows[0].period_number} (${String(sectionConflict.rows[0].start_time).slice(0, 5)}–${String(sectionConflict.rows[0].end_time).slice(0, 5)}) overlapping this slot.`,
    );
  }

  // 2. Teacher overlap check
  const teacherConflict = await client.query<{
    class_name: string;
    section_name: string;
    start_time: string;
    end_time: string;
  }>(
    `SELECT c.name AS class_name, s.name AS section_name, r.start_time, r.end_time
     FROM class_routines r
     INNER JOIN school_classes c ON c.id = r.class_id
     INNER JOIN class_sections s ON s.id = r.section_id
     WHERE r.status = 'active'
       AND r.academic_year_id = $1
       AND r.day_of_week = $2
       AND r.teacher_staff_id = ${targetParamIdx}
       AND r.start_time < $4::time
       AND r.end_time > $3::time
       ${excludeClause}
     LIMIT 1`,
    baseParams(input.teacherStaffId),
  );
  if (teacherConflict.rows[0]) {
    const t = teacherConflict.rows[0];
    throw new AppError(
      409,
      'TEACHER_SCHEDULE_CONFLICT',
      `Teacher is already scheduled for ${t.class_name} - ${t.section_name} (${String(t.start_time).slice(0, 5)}–${String(t.end_time).slice(0, 5)}).`,
    );
  }

  // 3. Room overlap check
  const roomConflict = await client.query<{
    class_name: string;
    section_name: string;
    start_time: string;
    end_time: string;
  }>(
    `SELECT c.name AS class_name, s.name AS section_name, r.start_time, r.end_time
     FROM class_routines r
     INNER JOIN school_classes c ON c.id = r.class_id
     INNER JOIN class_sections s ON s.id = r.section_id
     WHERE r.status = 'active'
       AND r.academic_year_id = $1
       AND r.day_of_week = $2
       AND LOWER(r.room) = LOWER(${targetParamIdx})
       AND r.start_time < $4::time
       AND r.end_time > $3::time
       ${excludeClause}
     LIMIT 1`,
    baseParams(input.room),
  );
  if (roomConflict.rows[0]) {
    const rm = roomConflict.rows[0];
    throw new AppError(
      409,
      'ROOM_SCHEDULE_CONFLICT',
      `Room "${input.room}" is already occupied by ${rm.class_name} - ${rm.section_name} (${String(rm.start_time).slice(0, 5)}–${String(rm.end_time).slice(0, 5)}).`,
    );
  }
}

export async function createAcademicYear(
  input: {
    name: string;
    code: string;
    startDate: string;
    endDate: string;
    allowOverlap: boolean;
    description: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    if (input.endDate <= input.startDate) {
      throw new AppError(400, 'INVALID_DATE_RANGE', 'End date must be after start date.');
    }
    if (!input.allowOverlap) {
      const overlap = await findOverlappingAcademicYear(client, input.startDate, input.endDate);
      if (overlap) {
        throw new AppError(
          409,
          'ACADEMIC_YEAR_OVERLAP',
          `Date range overlaps with existing academic year "${overlap.name}".`,
        );
      }
    }

    const res = await client.query<{ id: string }>(
      `INSERT INTO academic_years (name, code, start_date, end_date, allow_overlap, description, created_by, updated_by)
       VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $7)
       RETURNING id`,
      [
        input.name,
        input.code,
        input.startDate,
        input.endDate,
        input.allowOverlap,
        input.description,
        meta.actorUserId,
      ],
    );
    const id = res.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'academic_year_created',
      targetType: 'academic_year',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { name: input.name, code: input.code, startDate: input.startDate, endDate: input.endDate },
    });
    return (await getAcademicYearById(id, client))!;
  });
}

export async function updateAcademicYear(
  id: string,
  input: {
    name?: string;
    code?: string;
    startDate?: string;
    endDate?: string;
    allowOverlap?: boolean;
    description?: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    const existing = await getAcademicYearById(id, client);
    if (!existing) {
      throw new AppError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year not found.');
    }
    if (existing.status === 'archived') {
      throw new AppError(
        409,
        'HISTORICAL_RECORD_PROTECTED',
        'Archived academic years cannot be modified.',
      );
    }

    const nextStart = input.startDate ?? existing.startDate;
    const nextEnd = input.endDate ?? existing.endDate;
    const allowOverlap = input.allowOverlap ?? existing.allowOverlap;
    if (nextEnd <= nextStart) {
      throw new AppError(400, 'INVALID_DATE_RANGE', 'End date must be after start date.');
    }
    if (!allowOverlap) {
      const overlap = await findOverlappingAcademicYear(client, nextStart, nextEnd, id);
      if (overlap) {
        throw new AppError(
          409,
          'ACADEMIC_YEAR_OVERLAP',
          `Date range overlaps with existing academic year "${overlap.name}".`,
        );
      }
    }

    await client.query(
      `UPDATE academic_years
       SET name = $2, code = $3, start_date = $4::date, end_date = $5::date,
           allow_overlap = $6, description = $7, updated_by = $8, updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        input.name ?? existing.name,
        input.code ?? existing.code,
        nextStart,
        nextEnd,
        allowOverlap,
        input.description !== undefined ? input.description : existing.description,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'academic_year_updated',
      targetType: 'academic_year',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { updatedFields: Object.keys(input) },
    });
    return (await getAcademicYearById(id, client))!;
  });
}

export async function activateAcademicYear(id: string, meta: AcademicsRequestMeta) {
  return withTransaction(async (client) => {
    const existing = await getAcademicYearById(id, client);
    if (!existing) {
      throw new AppError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year not found.');
    }
    if (existing.status === 'archived') {
      throw new AppError(
        409,
        'HISTORICAL_RECORD_PROTECTED',
        'Archived academic years cannot be reactivated.',
      );
    }

    await client.query(`SELECT pg_advisory_xact_lock(hashtext('school_monitor_active_academic_year'))`);

    const settingsRes = await client.query<{ allow_multiple_active_academic_years: boolean }>(
      `SELECT allow_multiple_active_academic_years FROM school_settings WHERE id = 1`,
    );
    const allowMultiple = settingsRes.rows[0]?.allow_multiple_active_academic_years ?? false;

    if (!allowMultiple) {
      await client.query(
        `UPDATE academic_years
         SET is_active = FALSE, status = 'planned', updated_by = $2, updated_at = NOW()
         WHERE is_active = TRUE AND id <> $1`,
        [id, meta.actorUserId],
      );
    }
    await client.query(
      `UPDATE academic_years
       SET is_active = TRUE, status = 'active', updated_by = $2, updated_at = NOW()
       WHERE id = $1`,
      [id, meta.actorUserId],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'academic_year_activated',
      targetType: 'academic_year',
      targetId: id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { name: existing.name, code: existing.code },
    });
    return (await getAcademicYearById(id, client))!;
  });
}

export async function archiveAcademicYear(id: string, meta: AcademicsRequestMeta) {
  return withTransaction(async (client) => {
    const existing = await getAcademicYearById(id, client);
    if (!existing) {
      throw new AppError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year not found.');
    }
    await client.query(
      `UPDATE academic_years
       SET is_active = FALSE, status = 'archived', updated_by = $2, updated_at = NOW()
       WHERE id = $1`,
      [id, meta.actorUserId],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'academic_year_archived',
      targetType: 'academic_year',
      targetId: id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { name: existing.name },
    });
    return (await getAcademicYearById(id, client))!;
  });
}

export async function createSection(
  input: {
    classId: string;
    academicYearId: string;
    name: string;
    roomLabel: string | null;
    capacity: number;
    classTeacherStaffId: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    const year = await getAcademicYearById(input.academicYearId, client);
    if (!year || year.status === 'archived') {
      throw new AppError(409, 'INVALID_ACADEMIC_YEAR', 'Select a non-archived academic year.');
    }
    const clsRes = await client.query<{ status: string }>(`SELECT status FROM school_classes WHERE id = $1`, [
      input.classId,
    ]);
    if (!clsRes.rows[0] || clsRes.rows[0].status !== 'active') {
      throw new AppError(409, 'INVALID_CLASS', 'Select an active class.');
    }
    if (input.classTeacherStaffId) {
      await assertEligibleActiveTeacher(client, input.classTeacherStaffId);
    }

    const res = await client.query<{ id: string }>(
      `INSERT INTO class_sections (class_id, academic_year_id, name, room_label, capacity, class_teacher_staff_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
       RETURNING id`,
      [
        input.classId,
        input.academicYearId,
        input.name,
        input.roomLabel,
        input.capacity,
        input.classTeacherStaffId,
        meta.actorUserId,
      ],
    );
    const id = res.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'section_created',
      targetType: 'section',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { classId: input.classId, name: input.name, capacity: input.capacity },
    });
    return id;
  });
}

export async function updateSection(
  id: string,
  input: {
    name?: string;
    roomLabel?: string | null;
    capacity?: number;
    classTeacherStaffId?: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      name: string;
      room_label: string | null;
      capacity: number;
      class_teacher_staff_id: string | null;
      status: string;
    }>(`SELECT id, name, room_label, capacity, class_teacher_staff_id, status FROM class_sections WHERE id = $1 FOR UPDATE`, [
      id,
    ]);
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'SECTION_NOT_FOUND', 'Section not found.');
    }
    if (existing.status === 'archived') {
      throw new AppError(409, 'HISTORICAL_RECORD_PROTECTED', 'Archived sections cannot be modified.');
    }
    if (input.capacity !== undefined) {
      const enrolledRes = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM student_enrollments WHERE section_id = $1 AND is_current = TRUE`,
        [id],
      );
      const enrolled = Number(enrolledRes.rows[0]?.count ?? '0');
      if (input.capacity < enrolled) {
        throw new AppError(
          409,
          'CAPACITY_BELOW_ENROLLED',
          `Capacity cannot be lowered below ${enrolled} currently enrolled student(s).`,
        );
      }
    }
    if (input.classTeacherStaffId) {
      await assertEligibleActiveTeacher(client, input.classTeacherStaffId);
    }

    await client.query(
      `UPDATE class_sections
       SET name = $2, room_label = $3, capacity = $4, class_teacher_staff_id = $5,
           updated_by = $6, updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        input.name ?? existing.name,
        input.roomLabel !== undefined ? input.roomLabel : existing.room_label,
        input.capacity ?? existing.capacity,
        input.classTeacherStaffId !== undefined
          ? input.classTeacherStaffId
          : existing.class_teacher_staff_id,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'section_updated',
      targetType: 'section',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { updatedFields: Object.keys(input) },
    });
  });
}

export async function createTeacherAssignment(
  input: {
    academicYearId: string;
    classId: string;
    sectionId: string;
    subjectId: string;
    staffId: string;
    effectiveFrom: string;
    notes: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    await assertEligibleActiveTeacher(client, input.staffId);

    // Validate section belongs to class & academic year
    const secRes = await client.query<{ class_id: string; academic_year_id: string; status: string }>(
      `SELECT class_id, academic_year_id, status FROM class_sections WHERE id = $1`,
      [input.sectionId],
    );
    const sec = secRes.rows[0];
    if (!sec || sec.status !== 'active') {
      throw new AppError(404, 'SECTION_NOT_FOUND', 'Active section not found.');
    }
    if (sec.class_id !== input.classId || sec.academic_year_id !== input.academicYearId) {
      throw new AppError(
        400,
        'SECTION_CLASS_MISMATCH',
        'Selected section does not belong to the chosen class and academic year.',
      );
    }

    const subRes = await client.query<{ status: string }>(`SELECT status FROM subjects WHERE id = $1`, [
      input.subjectId,
    ]);
    if (!subRes.rows[0] || subRes.rows[0].status !== 'active') {
      throw new AppError(404, 'SUBJECT_NOT_FOUND', 'Active subject not found.');
    }

    const res = await client.query<{ id: string }>(
      `INSERT INTO teacher_assignments (
         academic_year_id, class_id, section_id, subject_id, staff_id,
         effective_from, status, notes, assigned_by
       ) VALUES ($1, $2, $3, $4, $5, $6::date, 'active', $7, $8)
       RETURNING id`,
      [
        input.academicYearId,
        input.classId,
        input.sectionId,
        input.subjectId,
        input.staffId,
        input.effectiveFrom,
        input.notes,
        meta.actorUserId,
      ],
    );
    const id = res.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'teacher_assignment_created',
      targetType: 'teacher_assignment',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { sectionId: input.sectionId, subjectId: input.subjectId, staffId: input.staffId },
    });
    return id;
  });
}

export async function createRoutinePeriod(
  input: {
    academicYearId: string;
    classId: string;
    sectionId: string;
    dayOfWeek: number;
    periodNumber: number;
    startTime: string;
    endTime: string;
    subjectId: string;
    teacherStaffId: string;
    room: string;
    notes: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    await assertEligibleActiveTeacher(client, input.teacherStaffId);

    const secRes = await client.query<{ class_id: string; academic_year_id: string; status: string }>(
      `SELECT class_id, academic_year_id, status FROM class_sections WHERE id = $1`,
      [input.sectionId],
    );
    const sec = secRes.rows[0];
    if (!sec || sec.status !== 'active') {
      throw new AppError(404, 'SECTION_NOT_FOUND', 'Active section not found.');
    }
    if (sec.class_id !== input.classId || sec.academic_year_id !== input.academicYearId) {
      throw new AppError(
        400,
        'SECTION_CLASS_MISMATCH',
        'Section does not belong to the chosen class and academic year.',
      );
    }

    // Enforce authorized teaching assignment scope
    const authRes = await client.query<{ id: string }>(
      `SELECT id FROM teacher_assignments
       WHERE academic_year_id = $1 AND section_id = $2 AND subject_id = $3
         AND staff_id = $4 AND status = 'active'
       LIMIT 1`,
      [input.academicYearId, input.sectionId, input.subjectId, input.teacherStaffId],
    );
    if (!authRes.rows[0]) {
      throw new AppError(
        409,
        'UNAUTHORIZED_TEACHING_SCOPE',
        'Teacher must have an active subject assignment for this section before scheduling a period.',
      );
    }

    await assertRoutineConflicts(client, input);

    const res = await client.query<{ id: string }>(
      `INSERT INTO class_routines (
         academic_year_id, class_id, section_id, day_of_week, period_number,
         start_time, end_time, subject_id, teacher_staff_id, room, notes, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6::time, $7::time, $8, $9, $10, $11, $12, $12)
       RETURNING id`,
      [
        input.academicYearId,
        input.classId,
        input.sectionId,
        input.dayOfWeek,
        input.periodNumber,
        input.startTime,
        input.endTime,
        input.subjectId,
        input.teacherStaffId,
        input.room,
        input.notes,
        meta.actorUserId,
      ],
    );
    const id = res.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'routine_period_created',
      targetType: 'class_routine',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sectionId: input.sectionId,
        dayOfWeek: input.dayOfWeek,
        periodNumber: input.periodNumber,
        room: input.room,
      },
    });
    return id;
  });
}

export async function updateRoutinePeriod(
  id: string,
  input: {
    dayOfWeek?: number;
    periodNumber?: number;
    startTime?: string;
    endTime?: string;
    subjectId?: string;
    teacherStaffId?: string;
    room?: string;
    notes?: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<{
      academic_year_id: string;
      class_id: string;
      section_id: string;
      day_of_week: number;
      period_number: number;
      start_time: string;
      end_time: string;
      subject_id: string;
      teacher_staff_id: string;
      room: string;
      status: string;
      notes: string | null;
    }>(
      `SELECT academic_year_id, class_id, section_id, day_of_week, period_number,
              start_time, end_time, subject_id, teacher_staff_id, room, status, notes
       FROM class_routines WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'ROUTINE_NOT_FOUND', 'Routine period not found.');
    }
    if (existing.status === 'archived') {
      throw new AppError(409, 'HISTORICAL_RECORD_PROTECTED', 'Archived routine periods cannot be edited.');
    }

    const nextTeacher = input.teacherStaffId ?? existing.teacher_staff_id;
    const nextSubject = input.subjectId ?? existing.subject_id;
    await assertEligibleActiveTeacher(client, nextTeacher);

    const authRes = await client.query<{ id: string }>(
      `SELECT id FROM teacher_assignments
       WHERE academic_year_id = $1 AND section_id = $2 AND subject_id = $3
         AND staff_id = $4 AND status = 'active'
       LIMIT 1`,
      [existing.academic_year_id, existing.section_id, nextSubject, nextTeacher],
    );
    if (!authRes.rows[0]) {
      throw new AppError(
        409,
        'UNAUTHORIZED_TEACHING_SCOPE',
        'Teacher must have an active subject assignment for this section.',
      );
    }

    const merged = {
      academicYearId: existing.academic_year_id,
      sectionId: existing.section_id,
      dayOfWeek: input.dayOfWeek ?? existing.day_of_week,
      periodNumber: input.periodNumber ?? existing.period_number,
      startTime: input.startTime ?? String(existing.start_time).slice(0, 5),
      endTime: input.endTime ?? String(existing.end_time).slice(0, 5),
      teacherStaffId: nextTeacher,
      room: input.room ?? existing.room,
      excludeRoutineId: id,
    };

    await assertRoutineConflicts(client, merged);

    await client.query(
      `UPDATE class_routines
       SET day_of_week = $2, period_number = $3, start_time = $4::time, end_time = $5::time,
           subject_id = $6, teacher_staff_id = $7, room = $8, notes = $9,
           updated_by = $10, updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        merged.dayOfWeek,
        merged.periodNumber,
        merged.startTime,
        merged.endTime,
        nextSubject,
        nextTeacher,
        merged.room,
        input.notes !== undefined ? input.notes : existing.notes,
        meta.actorUserId,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'routine_period_updated',
      targetType: 'class_routine',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { updatedFields: Object.keys(input) },
    });
  });
}

export async function copyRoutineDay(
  input: {
    academicYearId: string;
    sourceSectionId: string;
    sourceDayOfWeek: number;
    targetSectionId: string;
    targetDayOfWeek: number;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    const targetSecRes = await client.query<{ class_id: string; academic_year_id: string; status: string }>(
      `SELECT class_id, academic_year_id, status FROM class_sections WHERE id = $1`,
      [input.targetSectionId],
    );
    const targetSec = targetSecRes.rows[0];
    if (!targetSec || targetSec.status !== 'active' || targetSec.academic_year_id !== input.academicYearId) {
      throw new AppError(400, 'INVALID_TARGET_SECTION', 'Target section is not active in the selected academic year.');
    }

    const srcRes = await client.query<{
      period_number: number;
      start_time: string;
      end_time: string;
      subject_id: string;
      teacher_staff_id: string;
      room: string;
      notes: string | null;
    }>(
      `SELECT period_number, start_time, end_time, subject_id, teacher_staff_id, room, notes
       FROM class_routines
       WHERE academic_year_id = $1 AND section_id = $2 AND day_of_week = $3 AND status = 'active'
       ORDER BY period_number ASC`,
      [input.academicYearId, input.sourceSectionId, input.sourceDayOfWeek],
    );
    if (srcRes.rows.length === 0) {
      throw new AppError(404, 'EMPTY_SOURCE_ROUTINE', 'No active routine periods found for the source day.');
    }

    let copiedCount = 0;
    for (const period of srcRes.rows) {
      const startTime = String(period.start_time).slice(0, 5);
      const endTime = String(period.end_time).slice(0, 5);
      const authRes = await client.query<{ id: string }>(
        `SELECT id FROM teacher_assignments
         WHERE academic_year_id = $1 AND section_id = $2 AND subject_id = $3
           AND staff_id = $4 AND status = 'active'
         LIMIT 1`,
        [input.academicYearId, input.targetSectionId, period.subject_id, period.teacher_staff_id],
      );
      if (!authRes.rows[0]) {
        throw new AppError(
          409,
          'UNAUTHORIZED_TEACHING_SCOPE',
          `Cannot copy Period ${period.period_number}: teacher is not assigned to that subject in the target section.`,
        );
      }

      await assertRoutineConflicts(client, {
        academicYearId: input.academicYearId,
        sectionId: input.targetSectionId,
        dayOfWeek: input.targetDayOfWeek,
        periodNumber: period.period_number,
        startTime,
        endTime,
        teacherStaffId: period.teacher_staff_id,
        room: period.room,
      });

      await client.query(
        `INSERT INTO class_routines (
           academic_year_id, class_id, section_id, day_of_week, period_number,
           start_time, end_time, subject_id, teacher_staff_id, room, notes, created_by, updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6::time, $7::time, $8, $9, $10, $11, $12, $12)`,
        [
          input.academicYearId,
          targetSec.class_id,
          input.targetSectionId,
          input.targetDayOfWeek,
          period.period_number,
          startTime,
          endTime,
          period.subject_id,
          period.teacher_staff_id,
          period.room,
          period.notes,
          meta.actorUserId,
        ],
      );
      copiedCount += 1;
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'routine_copied',
      targetType: 'class_routine',
      targetId: input.targetSectionId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sourceSectionId: input.sourceSectionId,
        sourceDayOfWeek: input.sourceDayOfWeek,
        targetSectionId: input.targetSectionId,
        targetDayOfWeek: input.targetDayOfWeek,
        copiedCount,
      },
    });
    return { copiedCount };
  });
}

export async function assignStudentValidatedPlacement(
  input: {
    studentId: string;
    academicYearId: string;
    classId: string;
    sectionId: string;
    rollNumber: string | null;
    effectiveDate: string;
    eventType: 'assignment' | 'promotion' | 'transfer' | 'year_transition' | 'readmission';
    notes: string | null;
  },
  meta: AcademicsRequestMeta,
) {
  return withTransaction(async (client) => {
    const year = await getAcademicYearById(input.academicYearId, client);
    if (!year || !year.isActive) {
      throw new AppError(
        409,
        'ACADEMIC_YEAR_NOT_ACTIVE',
        'Students can only be placed into the currently active academic year.',
      );
    }

    // Lock the section row to enforce capacity atomically under concurrency.
    const secRes = await client.query<{
      id: string;
      class_id: string;
      academic_year_id: string;
      name: string;
      capacity: number;
      status: string;
      class_name: string;
    }>(
      `SELECT s.id, s.class_id, s.academic_year_id, s.name, s.capacity, s.status, c.name AS class_name
       FROM class_sections s
       INNER JOIN school_classes c ON c.id = s.class_id
       WHERE s.id = $1 FOR UPDATE OF s`,
      [input.sectionId],
    );
    const sec = secRes.rows[0];
    if (!sec || sec.status !== 'active') {
      throw new AppError(404, 'SECTION_NOT_FOUND', 'Active section not found.');
    }
    if (sec.class_id !== input.classId || sec.academic_year_id !== input.academicYearId) {
      throw new AppError(
        400,
        'SECTION_CLASS_MISMATCH',
        'Section does not belong to the chosen class and academic year.',
      );
    }

    const stuRes = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM students WHERE id = $1 FOR UPDATE`,
      [input.studentId],
    );
    if (!stuRes.rows[0]) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
    }

    const countRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM student_enrollments
       WHERE section_id = $1 AND is_current = TRUE AND student_id <> $2`,
      [input.sectionId, input.studentId],
    );
    const currentCount = Number(countRes.rows[0]?.count ?? '0');
    if (currentCount >= sec.capacity) {
      throw new AppError(
        409,
        'SECTION_CAPACITY_FULL',
        `Section ${sec.class_name} - ${sec.name} is at full capacity (${sec.capacity}).`,
      );
    }

    const prevRes = await client.query<{
      academic_year: string;
      class_name: string;
      section_name: string;
      roll_number: string | null;
    }>(
      `SELECT academic_year, class_name, section_name, roll_number
       FROM student_enrollments WHERE student_id = $1 AND is_current = TRUE`,
      [input.studentId],
    );
    const prev = prevRes.rows[0];

    await client.query(
      `UPDATE student_enrollments
       SET is_current = FALSE, ended_date = GREATEST(effective_date, $2::date)
       WHERE student_id = $1 AND is_current = TRUE`,
      [input.studentId, input.effectiveDate],
    );

    const insRes = await client.query<{ id: string }>(
      `INSERT INTO student_enrollments (
         student_id, academic_year, class_name, section_name, roll_number,
         academic_year_id, class_id, section_id,
         event_type, is_current, effective_date, notes, recorded_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10::date, $11, $12)
       RETURNING id`,
      [
        input.studentId,
        year.name,
        sec.class_name,
        sec.name,
        input.rollNumber,
        year.id,
        sec.class_id,
        sec.id,
        input.eventType,
        input.effectiveDate,
        input.notes,
        meta.actorUserId,
      ],
    );

    await client.query(
      `INSERT INTO student_lifecycle_events (
         student_id, event_type, effective_date,
         from_academic_year, from_class, from_section, from_roll,
         to_academic_year, to_class, to_section, to_roll, notes, recorded_by
       ) VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        input.studentId,
        input.eventType,
        input.effectiveDate,
        prev?.academic_year ?? null,
        prev?.class_name ?? null,
        prev?.section_name ?? null,
        prev?.roll_number ?? null,
        year.name,
        sec.class_name,
        sec.name,
        input.rollNumber,
        input.notes,
        meta.actorUserId,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `student_placement_${input.eventType}`,
      targetType: 'student',
      targetId: input.studentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        academicYear: year.name,
        className: sec.class_name,
        sectionName: sec.name,
        rollNumber: input.rollNumber,
      },
    });

    return { enrollmentId: insRes.rows[0]!.id };
  });
}
