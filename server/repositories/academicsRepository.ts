import type { PoolClient } from 'pg';
import type {
  AcademicYearRecord,
  AcademicYearStatus,
  ClassRecord,
  EligibleTeacherOption,
  RoutinePeriodRecord,
  SectionRecord,
  SubjectRecord,
  SubjectType,
  TeacherAssignmentRecord,
} from '../../shared/schemas/academics.ts';
import { query } from '../db/pool.ts';

function dateStr(v: Date | string | null): string {
  if (!v) return '';
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function timeStr(v: string): string {
  return String(v).slice(0, 5);
}

// ---------- Academic Years ----------
export async function listAcademicYears(client?: PoolClient): Promise<AcademicYearRecord[]> {
  const sql = `
    SELECT
      y.id, y.name, y.code, y.start_date, y.end_date, y.status, y.is_active,
      y.allow_overlap, y.description, y.created_at, y.updated_at,
      (SELECT COUNT(*)::int FROM class_sections s WHERE s.academic_year_id = y.id AND s.status = 'active') AS section_count,
      (SELECT COUNT(*)::int FROM student_enrollments e WHERE (e.academic_year_id = y.id OR e.academic_year = y.name) AND e.is_current = TRUE) AS enrollment_count
    FROM academic_years y
    ORDER BY y.is_active DESC, y.start_date DESC, LOWER(y.name) ASC`;

  const res = client
    ? await client.query<{
        id: string;
        name: string;
        code: string;
        start_date: Date | string;
        end_date: Date | string;
        status: AcademicYearStatus;
        is_active: boolean;
        allow_overlap: boolean;
        description: string | null;
        section_count: number;
        enrollment_count: number;
        created_at: Date;
        updated_at: Date;
      }>(sql)
    : await query<{
        id: string;
        name: string;
        code: string;
        start_date: Date | string;
        end_date: Date | string;
        status: AcademicYearStatus;
        is_active: boolean;
        allow_overlap: boolean;
        description: string | null;
        section_count: number;
        enrollment_count: number;
        created_at: Date;
        updated_at: Date;
      }>(sql);

  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.code,
    startDate: dateStr(r.start_date),
    endDate: dateStr(r.end_date),
    status: r.status,
    isActive: r.is_active,
    allowOverlap: r.allow_overlap,
    description: r.description,
    sectionCount: r.section_count,
    enrollmentCount: r.enrollment_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function getAcademicYearById(
  id: string,
  client?: PoolClient,
): Promise<AcademicYearRecord | null> {
  const sql = `
    SELECT
      y.id, y.name, y.code, y.start_date, y.end_date, y.status, y.is_active,
      y.allow_overlap, y.description, y.created_at, y.updated_at,
      (SELECT COUNT(*)::int FROM class_sections s WHERE s.academic_year_id = y.id AND s.status = 'active') AS section_count,
      (SELECT COUNT(*)::int FROM student_enrollments e WHERE (e.academic_year_id = y.id OR e.academic_year = y.name) AND e.is_current = TRUE) AS enrollment_count
    FROM academic_years y
    WHERE y.id = $1`;
  const res = client
    ? await client.query(sql, [id])
    : await query(sql, [id]);
  const r = res.rows[0] as
    | {
        id: string;
        name: string;
        code: string;
        start_date: Date | string;
        end_date: Date | string;
        status: AcademicYearStatus;
        is_active: boolean;
        allow_overlap: boolean;
        description: string | null;
        section_count: number;
        enrollment_count: number;
        created_at: Date;
        updated_at: Date;
      }
    | undefined;
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    code: r.code,
    startDate: dateStr(r.start_date),
    endDate: dateStr(r.end_date),
    status: r.status,
    isActive: r.is_active,
    allowOverlap: r.allow_overlap,
    description: r.description,
    sectionCount: r.section_count,
    enrollmentCount: r.enrollment_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function findOverlappingAcademicYear(
  client: PoolClient,
  startDate: string,
  endDate: string,
  excludeId?: string,
): Promise<{ id: string; name: string } | null> {
  const params: unknown[] = [startDate, endDate];
  let excludeClause = '';
  if (excludeId) {
    params.push(excludeId);
    excludeClause = `AND id <> $3`;
  }
  const res = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM academic_years
     WHERE status <> 'archived'
       AND start_date <= $2::date
       AND end_date >= $1::date
       ${excludeClause}
     LIMIT 1`,
    params,
  );
  return res.rows[0] ?? null;
}

// ---------- Classes ----------
export async function listClasses(includeArchived = false): Promise<ClassRecord[]> {
  const where = includeArchived ? '' : `WHERE c.status = 'active'`;
  const classesRes = await query<{
    id: string;
    name: string;
    code: string;
    display_order: number;
    capacity: number | null;
    description: string | null;
    status: 'active' | 'archived';
    created_at: Date;
    section_count: number;
    student_count: number;
  }>(
    `SELECT
       c.id, c.name, c.code, c.display_order, c.capacity, c.description, c.status, c.created_at,
       (SELECT COUNT(*)::int FROM class_sections s WHERE s.class_id = c.id AND s.status = 'active') AS section_count,
       (SELECT COUNT(*)::int FROM student_enrollments e WHERE (e.class_id = c.id OR LOWER(e.class_name) = LOWER(c.name)) AND e.is_current = TRUE) AS student_count
     FROM school_classes c
     ${where}
     ORDER BY c.display_order ASC, LOWER(c.name) ASC`,
  );

  const sectionsRes = await query<{
    id: string;
    class_id: string;
    name: string;
    academic_year_name: string;
    status: 'active' | 'archived';
    capacity: number;
    student_count: number;
  }>(
    `SELECT
       s.id, s.class_id, s.name, y.name AS academic_year_name, s.status, s.capacity,
       (SELECT COUNT(*)::int FROM student_enrollments e WHERE e.section_id = s.id AND e.is_current = TRUE) AS student_count
     FROM class_sections s
     INNER JOIN academic_years y ON y.id = s.academic_year_id
     WHERE s.status = 'active'
     ORDER BY y.start_date DESC, LOWER(s.name) ASC`,
  );

  const sectionsByClass = new Map<string, ClassRecord['sections']>();
  for (const s of sectionsRes.rows) {
    const arr = sectionsByClass.get(s.class_id) ?? [];
    arr.push({
      id: s.id,
      name: s.name,
      academicYearName: s.academic_year_name,
      status: s.status,
      capacity: s.capacity,
      studentCount: s.student_count,
    });
    sectionsByClass.set(s.class_id, arr);
  }

  return classesRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.code,
    displayOrder: r.display_order,
    capacity: r.capacity,
    description: r.description,
    status: r.status,
    sectionCount: r.section_count,
    studentCount: r.student_count,
    sections: sectionsByClass.get(r.id) ?? [],
    createdAt: r.created_at.toISOString(),
  }));
}

// ---------- Sections ----------
export async function listSections(filters: {
  academicYearId?: string;
  classId?: string;
  includeArchived?: boolean;
}): Promise<SectionRecord[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (!filters.includeArchived) {
    conditions.push(`s.status = 'active'`);
  }
  if (filters.academicYearId) {
    values.push(filters.academicYearId);
    conditions.push(`s.academic_year_id = $${values.length}`);
  }
  if (filters.classId) {
    values.push(filters.classId);
    conditions.push(`s.class_id = $${values.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const res = await query<{
    id: string;
    class_id: string;
    class_name: string;
    class_code: string;
    academic_year_id: string;
    academic_year_name: string;
    name: string;
    room_label: string | null;
    capacity: number;
    class_teacher_staff_id: string | null;
    class_teacher_name: string | null;
    status: 'active' | 'archived';
    enrolled_count: number;
    created_at: Date;
  }>(
    `SELECT
       s.id, s.class_id, c.name AS class_name, c.code AS class_code,
       s.academic_year_id, y.name AS academic_year_name,
       s.name, s.room_label, s.capacity, s.class_teacher_staff_id,
       st.full_name AS class_teacher_name, s.status, s.created_at,
       (SELECT COUNT(*)::int FROM student_enrollments e WHERE e.section_id = s.id AND e.is_current = TRUE) AS enrolled_count
     FROM class_sections s
     INNER JOIN school_classes c ON c.id = s.class_id
     INNER JOIN academic_years y ON y.id = s.academic_year_id
     LEFT JOIN staff_members st ON st.id = s.class_teacher_staff_id
     ${where}
     ORDER BY y.start_date DESC, c.display_order ASC, LOWER(c.name) ASC, LOWER(s.name) ASC`,
    values,
  );

  return res.rows.map((r) => ({
    id: r.id,
    classId: r.class_id,
    className: r.class_name,
    classCode: r.class_code,
    academicYearId: r.academic_year_id,
    academicYearName: r.academic_year_name,
    name: r.name,
    roomLabel: r.room_label,
    capacity: r.capacity,
    classTeacherStaffId: r.class_teacher_staff_id,
    classTeacherName: r.class_teacher_name,
    status: r.status,
    enrolledCount: r.enrolled_count,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function listSectionStudents(sectionId: string): Promise<
  Array<{
    studentId: string;
    studentCode: string;
    admissionNumber: string;
    fullName: string;
    rollNumber: string | null;
    status: string;
    effectiveDate: string;
  }>
> {
  const res = await query<{
    student_id: string;
    student_code: string;
    admission_number: string;
    full_name: string;
    roll_number: string | null;
    status: string;
    effective_date: Date | string;
  }>(
    `SELECT st.id AS student_id, st.student_code, st.admission_number, st.full_name,
            e.roll_number, st.status, e.effective_date
     FROM student_enrollments e
     INNER JOIN students st ON st.id = e.student_id
     WHERE e.section_id = $1 AND e.is_current = TRUE
     ORDER BY COALESCE(e.roll_number, 'ZZZZ') ASC, LOWER(st.full_name) ASC`,
    [sectionId],
  );
  return res.rows.map((r) => ({
    studentId: r.student_id,
    studentCode: r.student_code,
    admissionNumber: r.admission_number,
    fullName: r.full_name,
    rollNumber: r.roll_number,
    status: r.status,
    effectiveDate: dateStr(r.effective_date),
  }));
}

// ---------- Subjects ----------
export async function listSubjects(filters: {
  search?: string;
  classId?: string;
  includeArchived?: boolean;
}): Promise<SubjectRecord[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (!filters.includeArchived) {
    conditions.push(`s.status = 'active'`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    conditions.push(`(s.name ILIKE $${values.length} OR s.code ILIKE $${values.length})`);
  }
  if (filters.classId) {
    values.push(filters.classId);
    conditions.push(
      `EXISTS (SELECT 1 FROM class_subjects cs WHERE cs.subject_id = s.id AND cs.class_id = $${values.length})`,
    );
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const subjectsRes = await query<{
    id: string;
    name: string;
    code: string;
    subject_type: SubjectType;
    description: string | null;
    full_marks: string;
    pass_marks: string;
    is_optional: boolean;
    status: 'active' | 'archived';
    created_at: Date;
  }>(
    `SELECT s.id, s.name, s.code, s.subject_type, s.description, s.full_marks, s.pass_marks,
            s.is_optional, s.status, s.created_at
     FROM subjects s
     ${where}
     ORDER BY LOWER(s.name) ASC`,
    values,
  );

  const mappingsRes = await query<{
    subject_id: string;
    class_id: string;
    class_name: string;
    class_code: string;
  }>(
    `SELECT cs.subject_id, c.id AS class_id, c.name AS class_name, c.code AS class_code
     FROM class_subjects cs
     INNER JOIN school_classes c ON c.id = cs.class_id
     ORDER BY c.display_order ASC, LOWER(c.name) ASC`,
  );

  const classesBySubject = new Map<string, SubjectRecord['applicableClasses']>();
  for (const m of mappingsRes.rows) {
    const arr = classesBySubject.get(m.subject_id) ?? [];
    arr.push({ id: m.class_id, name: m.class_name, code: m.class_code });
    classesBySubject.set(m.subject_id, arr);
  }

  return subjectsRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.code,
    subjectType: r.subject_type,
    description: r.description,
    fullMarks: Number(r.full_marks),
    passMarks: Number(r.pass_marks),
    isOptional: r.is_optional,
    status: r.status,
    applicableClasses: classesBySubject.get(r.id) ?? [],
    createdAt: r.created_at.toISOString(),
  }));
}

// ---------- Eligible Teaching Staff ----------
export async function listEligibleTeachers(): Promise<EligibleTeacherOption[]> {
  const res = await query<{
    id: string;
    employee_code: string;
    full_name: string;
    department: string;
    designation: string;
    primary_subject: string | null;
  }>(
    `SELECT id, employee_code, full_name, department, designation, primary_subject
     FROM staff_members
     WHERE staff_type = 'teacher'
       AND employment_status = 'active'
       AND is_active = TRUE
     ORDER BY LOWER(full_name) ASC`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    employeeCode: r.employee_code,
    fullName: r.full_name,
    department: r.department,
    designation: r.designation,
    primarySubject: r.primary_subject,
  }));
}

// ---------- Teacher Assignments ----------
export async function listTeacherAssignments(filters: {
  academicYearId?: string;
  sectionId?: string;
  staffId?: string;
  includeEnded?: boolean;
}): Promise<TeacherAssignmentRecord[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (!filters.includeEnded) {
    conditions.push(`ta.status = 'active'`);
  }
  if (filters.academicYearId) {
    values.push(filters.academicYearId);
    conditions.push(`ta.academic_year_id = $${values.length}`);
  }
  if (filters.sectionId) {
    values.push(filters.sectionId);
    conditions.push(`ta.section_id = $${values.length}`);
  }
  if (filters.staffId) {
    values.push(filters.staffId);
    conditions.push(`ta.staff_id = $${values.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const res = await query<{
    id: string;
    academic_year_id: string;
    academic_year_name: string;
    class_id: string;
    class_name: string;
    section_id: string;
    section_name: string;
    subject_id: string;
    subject_name: string;
    subject_code: string;
    staff_id: string;
    teacher_name: string;
    teacher_employee_code: string;
    effective_from: Date | string;
    effective_to: Date | string | null;
    status: 'active' | 'ended';
    notes: string | null;
    created_at: Date;
  }>(
    `SELECT
       ta.id, ta.academic_year_id, y.name AS academic_year_name,
       ta.class_id, c.name AS class_name,
       ta.section_id, s.name AS section_name,
       ta.subject_id, sub.name AS subject_name, sub.code AS subject_code,
       ta.staff_id, st.full_name AS teacher_name, st.employee_code AS teacher_employee_code,
       ta.effective_from, ta.effective_to, ta.status, ta.notes, ta.created_at
     FROM teacher_assignments ta
     INNER JOIN academic_years y ON y.id = ta.academic_year_id
     INNER JOIN school_classes c ON c.id = ta.class_id
     INNER JOIN class_sections s ON s.id = ta.section_id
     INNER JOIN subjects sub ON sub.id = ta.subject_id
     INNER JOIN staff_members st ON st.id = ta.staff_id
     ${where}
     ORDER BY ta.status ASC, y.start_date DESC, c.display_order ASC, LOWER(s.name) ASC, LOWER(sub.name) ASC`,
    values,
  );

  return res.rows.map((r) => ({
    id: r.id,
    academicYearId: r.academic_year_id,
    academicYearName: r.academic_year_name,
    classId: r.class_id,
    className: r.class_name,
    sectionId: r.section_id,
    sectionName: r.section_name,
    subjectId: r.subject_id,
    subjectName: r.subject_name,
    subjectCode: r.subject_code,
    staffId: r.staff_id,
    teacherName: r.teacher_name,
    teacherEmployeeCode: r.teacher_employee_code,
    effectiveFrom: dateStr(r.effective_from),
    effectiveTo: r.effective_to ? dateStr(r.effective_to) : null,
    status: r.status,
    notes: r.notes,
    createdAt: r.created_at.toISOString(),
  }));
}

// ---------- Class Routines ----------
export async function listRoutinePeriods(filters: {
  academicYearId?: string;
  classId?: string;
  sectionId?: string;
  teacherStaffId?: string;
  room?: string;
  dayOfWeek?: number;
  includeArchived?: boolean;
}): Promise<RoutinePeriodRecord[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (!filters.includeArchived) {
    conditions.push(`r.status = 'active'`);
  }
  if (filters.academicYearId) {
    values.push(filters.academicYearId);
    conditions.push(`r.academic_year_id = $${values.length}`);
  }
  if (filters.classId) {
    values.push(filters.classId);
    conditions.push(`r.class_id = $${values.length}`);
  }
  if (filters.sectionId) {
    values.push(filters.sectionId);
    conditions.push(`r.section_id = $${values.length}`);
  }
  if (filters.teacherStaffId) {
    values.push(filters.teacherStaffId);
    conditions.push(`r.teacher_staff_id = $${values.length}`);
  }
  if (filters.room) {
    values.push(filters.room);
    conditions.push(`LOWER(r.room) = LOWER($${values.length})`);
  }
  if (filters.dayOfWeek !== undefined) {
    values.push(filters.dayOfWeek);
    conditions.push(`r.day_of_week = $${values.length}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const res = await query<{
    id: string;
    academic_year_id: string;
    academic_year_name: string;
    class_id: string;
    class_name: string;
    section_id: string;
    section_name: string;
    day_of_week: number;
    period_number: number;
    start_time: string;
    end_time: string;
    subject_id: string;
    subject_name: string;
    subject_code: string;
    teacher_staff_id: string;
    teacher_name: string;
    teacher_employee_code: string;
    room: string;
    status: 'active' | 'archived';
    notes: string | null;
  }>(
    `SELECT
       r.id, r.academic_year_id, y.name AS academic_year_name,
       r.class_id, c.name AS class_name,
       r.section_id, s.name AS section_name,
       r.day_of_week, r.period_number, r.start_time, r.end_time,
       r.subject_id, sub.name AS subject_name, sub.code AS subject_code,
       r.teacher_staff_id, st.full_name AS teacher_name, st.employee_code AS teacher_employee_code,
       r.room, r.status, r.notes
     FROM class_routines r
     INNER JOIN academic_years y ON y.id = r.academic_year_id
     INNER JOIN school_classes c ON c.id = r.class_id
     INNER JOIN class_sections s ON s.id = r.section_id
     INNER JOIN subjects sub ON sub.id = r.subject_id
     INNER JOIN staff_members st ON st.id = r.teacher_staff_id
     ${where}
     ORDER BY r.day_of_week ASC, r.start_time ASC, r.period_number ASC`,
    values,
  );

  return res.rows.map((r) => ({
    id: r.id,
    academicYearId: r.academic_year_id,
    academicYearName: r.academic_year_name,
    classId: r.class_id,
    className: r.class_name,
    sectionId: r.section_id,
    sectionName: r.section_name,
    dayOfWeek: r.day_of_week,
    periodNumber: r.period_number,
    startTime: timeStr(r.start_time),
    endTime: timeStr(r.end_time),
    subjectId: r.subject_id,
    subjectName: r.subject_name,
    subjectCode: r.subject_code,
    teacherStaffId: r.teacher_staff_id,
    teacherName: r.teacher_name,
    teacherEmployeeCode: r.teacher_employee_code,
    room: r.room,
    status: r.status,
    notes: r.notes,
  }));
}
