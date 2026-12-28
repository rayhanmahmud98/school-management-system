import type { PoolClient } from 'pg';
import type { AuditLogRecord, AuditSeverity, PaginatedResponse } from '../../shared/schemas/admin.ts';
import type {
  BloodGroup,
  EnrollmentEventType,
  LifecycleEventType,
  ListStudentsQuery,
  StudentDetailRecord,
  StudentDocumentRecord,
  StudentDocumentType,
  StudentEnrollmentRecord,
  StudentFilterOptions,
  StudentGender,
  StudentLifecycleEventRecord,
  StudentListRecord,
  StudentRegistrationInput,
  StudentStatus,
  UpdateStudentInput,
} from '../../shared/schemas/students.ts';
import { query } from '../db/pool.ts';

interface StudentListRow {
  id: string;
  student_code: string;
  admission_number: string;
  full_name: string;
  photo_url: string | null;
  has_uploaded_photo: boolean;
  date_of_birth: string;
  gender: StudentGender;
  blood_group: BloodGroup | null;
  nationality: string;
  admission_date: string;
  status: StudentStatus;
  is_active: boolean;
  academic_year: string | null;
  class_name: string | null;
  section_name: string | null;
  roll_number: string | null;
  primary_guardian_name: string | null;
  primary_guardian_phone: string | null;
  created_at: Date;
}

interface StudentDetailRow {
  id: string;
  student_code: string;
  admission_number: string;
  full_name: string;
  photo_url: string | null;
  has_uploaded_photo: boolean;
  date_of_birth: string;
  gender: StudentGender;
  blood_group: BloodGroup | null;
  nationality: string;
  present_address: string;
  permanent_address: string;
  admission_date: string;
  previous_school: string | null;
  status: StudentStatus;
  status_reason: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface EnrollmentRow {
  id: string;
  student_id: string;
  academic_year: string;
  class_name: string;
  section_name: string;
  roll_number: string | null;
  event_type: EnrollmentEventType;
  is_current: boolean;
  effective_date: string;
  ended_date: string | null;
  notes: string | null;
  recorded_by_name: string | null;
  created_at: Date;
}

interface LifecycleRow {
  id: string;
  student_id: string;
  event_type: LifecycleEventType;
  effective_date: string;
  from_academic_year: string | null;
  from_class: string | null;
  from_section: string | null;
  from_roll: string | null;
  to_academic_year: string | null;
  to_class: string | null;
  to_section: string | null;
  to_roll: string | null;
  reason: string | null;
  notes: string | null;
  recorded_by_name: string | null;
  created_at: Date;
}

interface DocumentRow {
  id: string;
  student_id: string;
  document_type: StudentDocumentType;
  title: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  notes: string | null;
  uploaded_by_name: string | null;
  created_at: Date;
}

interface AuditRow {
  id: string;
  event_type: string;
  severity: AuditSeverity;
  target_type: string | null;
  target_id: string | null;
  actor_user_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  ip_address: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

const SORT_COLUMNS: Record<ListStudentsQuery['sortBy'], string> = {
  createdAt: 's.created_at',
  fullName: 's.full_name',
  admissionNumber: 's.admission_number',
  studentCode: 's.student_code',
  admissionDate: 's.admission_date',
  className: 'e.class_name',
};

function mapEnrollment(row: EnrollmentRow): StudentEnrollmentRecord {
  return {
    id: row.id,
    studentId: row.student_id,
    academicYear: row.academic_year,
    className: row.class_name,
    sectionName: row.section_name,
    rollNumber: row.roll_number,
    eventType: row.event_type,
    isCurrent: row.is_current,
    effectiveDate: row.effective_date,
    endedDate: row.ended_date,
    notes: row.notes,
    recordedByName: row.recorded_by_name,
    createdAt: row.created_at.toISOString(),
  };
}

function mapLifecycle(row: LifecycleRow): StudentLifecycleEventRecord {
  return {
    id: row.id,
    studentId: row.student_id,
    eventType: row.event_type,
    effectiveDate: row.effective_date,
    fromAcademicYear: row.from_academic_year,
    fromClass: row.from_class,
    fromSection: row.from_section,
    fromRoll: row.from_roll,
    toAcademicYear: row.to_academic_year,
    toClass: row.to_class,
    toSection: row.to_section,
    toRoll: row.to_roll,
    reason: row.reason,
    notes: row.notes,
    recordedByName: row.recorded_by_name,
    createdAt: row.created_at.toISOString(),
  };
}

function mapDocument(row: DocumentRow): StudentDocumentRecord {
  return {
    id: row.id,
    studentId: row.student_id,
    documentType: row.document_type,
    title: row.title,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    fileSizeBytes: row.file_size_bytes,
    notes: row.notes,
    uploadedByName: row.uploaded_by_name,
    createdAt: row.created_at.toISOString(),
  };
}

export async function generateNextStudentCode(client: PoolClient, admissionDate: string): Promise<string> {
  const year = admissionDate.slice(0, 4);
  const seqResult = await client.query<{ val: string }>(`SELECT nextval('student_code_seq')::text AS val`);
  const seq = (seqResult.rows[0]?.val ?? '1').padStart(4, '0');
  return `STU-${year}-${seq}`;
}

export async function listStudents(
  filters: ListStudentsQuery,
  scopePredicate?: { sql: string; params: unknown[] } | null,
): Promise<PaginatedResponse<StudentListRecord>> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (scopePredicate) {
    values.push(...scopePredicate.params);
    conditions.push(`(${scopePredicate.sql})`);
  }

  if (filters.search) {
    values.push(`%${filters.search}%`);
    const idx = values.length;
    conditions.push(
      `(s.full_name ILIKE $${idx} OR s.admission_number ILIKE $${idx} OR s.student_code ILIKE $${idx})`,
    );
  }
  if (filters.status !== 'all') {
    values.push(filters.status);
    conditions.push(`s.status = $${values.length}`);
  }
  if (filters.gender !== 'all') {
    values.push(filters.gender);
    conditions.push(`s.gender = $${values.length}`);
  }
  if (filters.academicYear) {
    values.push(filters.academicYear);
    conditions.push(`e.academic_year = $${values.length}`);
  }
  if (filters.className) {
    values.push(filters.className);
    conditions.push(`e.class_name = $${values.length}`);
  }
  if (filters.sectionName) {
    values.push(filters.sectionName);
    conditions.push(`e.section_name = $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM students s
     LEFT JOIN student_enrollments e ON e.student_id = s.id AND e.is_current = TRUE
     ${whereClause}`,
    values,
  );
  const totalItems = Number(countResult.rows[0]?.count ?? '0');

  const sortColumn = SORT_COLUMNS[filters.sortBy] ?? 's.created_at';
  const sortDirection = filters.sortDir === 'asc' ? 'ASC' : 'DESC';
  const offset = (filters.page - 1) * filters.pageSize;
  const listValues = [...values, filters.pageSize, offset];

  const rowsResult = await query<StudentListRow>(
    `SELECT
       s.id,
       s.student_code,
       s.admission_number,
       s.full_name,
       s.photo_url,
       (s.photo_data IS NOT NULL) AS has_uploaded_photo,
       s.date_of_birth::text,
       s.gender,
       s.blood_group,
       s.nationality,
       s.admission_date::text,
       s.status,
       s.is_active,
       e.academic_year,
       e.class_name,
       e.section_name,
       e.roll_number,
       pg_link.full_name AS primary_guardian_name,
       pg_link.phone AS primary_guardian_phone,
       s.created_at
     FROM students s
     LEFT JOIN student_enrollments e ON e.student_id = s.id AND e.is_current = TRUE
     LEFT JOIN LATERAL (
       SELECT g.full_name, g.phone
       FROM student_guardians sg
       INNER JOIN guardians g ON g.id = sg.guardian_id
       WHERE sg.student_id = s.id
       ORDER BY sg.is_primary DESC, sg.created_at ASC
       LIMIT 1
     ) pg_link ON TRUE
     ${whereClause}
     ORDER BY ${sortColumn} ${sortDirection} NULLS LAST, s.id ASC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    listValues,
  );

  return {
    items: rowsResult.rows.map((row) => ({
      id: row.id,
      studentCode: row.student_code,
      admissionNumber: row.admission_number,
      fullName: row.full_name,
      photoUrl: row.photo_url,
      hasUploadedPhoto: row.has_uploaded_photo,
      dateOfBirth: row.date_of_birth,
      gender: row.gender,
      bloodGroup: row.blood_group,
      nationality: row.nationality,
      admissionDate: row.admission_date,
      status: row.status,
      isActive: row.is_active,
      academicYear: row.academic_year,
      className: row.class_name,
      sectionName: row.section_name,
      rollNumber: row.roll_number,
      primaryGuardianName: row.primary_guardian_name,
      primaryGuardianPhone: row.primary_guardian_phone,
      createdAt: row.created_at.toISOString(),
    })),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / filters.pageSize)),
    },
  };
}

export async function getStudentFilterOptions(): Promise<StudentFilterOptions> {
  const [years, classes, sections] = await Promise.all([
    query<{ value: string }>(
      `SELECT DISTINCT academic_year AS value FROM student_enrollments ORDER BY value DESC`,
    ),
    query<{ value: string }>(
      `SELECT DISTINCT class_name AS value FROM student_enrollments ORDER BY value ASC`,
    ),
    query<{ value: string }>(
      `SELECT DISTINCT section_name AS value FROM student_enrollments ORDER BY value ASC`,
    ),
  ]);
  return {
    academicYears: years.rows.map((r) => r.value),
    classes: classes.rows.map((r) => r.value),
    sections: sections.rows.map((r) => r.value),
  };
}

export async function findExistingAdmissionNumbers(admissionNumbers: string[]): Promise<Set<string>> {
  if (admissionNumbers.length === 0) {
    return new Set();
  }
  const lowered = admissionNumbers.map((value) => value.toLowerCase());
  const result = await query<{ adm: string }>(
    `SELECT LOWER(admission_number) AS adm FROM students WHERE LOWER(admission_number) = ANY($1::text[])`,
    [lowered],
  );
  return new Set(result.rows.map((row) => row.adm));
}

export async function getStudentDetailById(
  studentId: string,
  client?: PoolClient,
): Promise<StudentDetailRecord | null> {
  const sql = `
    SELECT
      id,
      student_code,
      admission_number,
      full_name,
      photo_url,
      (photo_data IS NOT NULL) AS has_uploaded_photo,
      date_of_birth::text,
      gender,
      blood_group,
      nationality,
      present_address,
      permanent_address,
      admission_date::text,
      previous_school,
      status,
      status_reason,
      is_active,
      created_at,
      updated_at
    FROM students
    WHERE id = $1
    LIMIT 1`;
  const result = client
    ? await client.query<StudentDetailRow>(sql, [studentId])
    : await query<StudentDetailRow>(sql, [studentId]);
  const row = result.rows[0];
  if (!row) {
    return null;
  }

  const currentEnrollment = await getCurrentEnrollment(studentId, client);

  return {
    id: row.id,
    studentCode: row.student_code,
    admissionNumber: row.admission_number,
    fullName: row.full_name,
    photoUrl: row.photo_url,
    hasUploadedPhoto: row.has_uploaded_photo,
    dateOfBirth: row.date_of_birth,
    gender: row.gender,
    bloodGroup: row.blood_group ?? null,
    nationality: row.nationality,
    presentAddress: row.present_address,
    permanentAddress: row.permanent_address,
    admissionDate: row.admission_date,
    previousSchool: row.previous_school,
    status: row.status,
    statusReason: row.status_reason,
    isActive: row.is_active,
    currentPlacement: currentEnrollment,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function getCurrentEnrollment(
  studentId: string,
  client?: PoolClient,
): Promise<StudentEnrollmentRecord | null> {
  const sql = `
    SELECT
      e.id, e.student_id, e.academic_year, e.class_name, e.section_name, e.roll_number,
      e.event_type, e.is_current, e.effective_date::text, e.ended_date::text, e.notes,
      u.full_name AS recorded_by_name, e.created_at
    FROM student_enrollments e
    LEFT JOIN users u ON u.id = e.recorded_by
    WHERE e.student_id = $1 AND e.is_current = TRUE
    LIMIT 1`;
  const result = client
    ? await client.query<EnrollmentRow>(sql, [studentId])
    : await query<EnrollmentRow>(sql, [studentId]);
  return result.rows[0] ? mapEnrollment(result.rows[0]) : null;
}

export async function listEnrollmentHistory(studentId: string): Promise<StudentEnrollmentRecord[]> {
  const result = await query<EnrollmentRow>(
    `SELECT
       e.id, e.student_id, e.academic_year, e.class_name, e.section_name, e.roll_number,
       e.event_type, e.is_current, e.effective_date::text, e.ended_date::text, e.notes,
       u.full_name AS recorded_by_name, e.created_at
     FROM student_enrollments e
     LEFT JOIN users u ON u.id = e.recorded_by
     WHERE e.student_id = $1
     ORDER BY e.is_current DESC, e.effective_date DESC, e.created_at DESC`,
    [studentId],
  );
  return result.rows.map(mapEnrollment);
}

export async function listLifecycleHistory(
  studentId: string,
): Promise<StudentLifecycleEventRecord[]> {
  const result = await query<LifecycleRow>(
    `SELECT
       l.id, l.student_id, l.event_type, l.effective_date::text,
       l.from_academic_year, l.from_class, l.from_section, l.from_roll,
       l.to_academic_year, l.to_class, l.to_section, l.to_roll,
       l.reason, l.notes, u.full_name AS recorded_by_name, l.created_at
     FROM student_lifecycle_events l
     LEFT JOIN users u ON u.id = l.recorded_by
     WHERE l.student_id = $1
     ORDER BY l.effective_date DESC, l.created_at DESC`,
    [studentId],
  );
  return result.rows.map(mapLifecycle);
}

export async function insertStudent(
  client: PoolClient,
  input: StudentRegistrationInput,
  studentCode: string,
  actorUserId: string,
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO students (
       student_code, admission_number, full_name, photo_url, date_of_birth,
       gender, blood_group, nationality, present_address, permanent_address,
       admission_date, previous_school, status, is_active, created_by, updated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',TRUE,$13,$13)
     RETURNING id`,
    [
      studentCode,
      input.admissionNumber,
      input.fullName,
      input.photoUrl ?? null,
      input.dateOfBirth,
      input.gender,
      input.bloodGroup ?? null,
      input.nationality,
      input.presentAddress,
      input.permanentAddress,
      input.admissionDate,
      input.previousSchool ?? null,
      actorUserId,
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to create student record.');
  }
  return row.id;
}

export async function updateStudentProfile(
  client: PoolClient,
  studentId: string,
  input: UpdateStudentInput,
  actorUserId: string,
): Promise<boolean> {
  const sets: string[] = ['updated_at = NOW()', `updated_by = $1`];
  const values: unknown[] = [actorUserId];

  const mapping: Array<[keyof UpdateStudentInput, string]> = [
    ['admissionNumber', 'admission_number'],
    ['fullName', 'full_name'],
    ['photoUrl', 'photo_url'],
    ['dateOfBirth', 'date_of_birth'],
    ['gender', 'gender'],
    ['bloodGroup', 'blood_group'],
    ['nationality', 'nationality'],
    ['presentAddress', 'present_address'],
    ['permanentAddress', 'permanent_address'],
    ['admissionDate', 'admission_date'],
    ['previousSchool', 'previous_school'],
  ];

  for (const [key, column] of mapping) {
    if (input[key] !== undefined) {
      values.push(input[key]);
      sets.push(`${column} = $${values.length}`);
    }
  }

  values.push(studentId);
  const result = await client.query(
    `UPDATE students SET ${sets.join(', ')} WHERE id = $${values.length}`,
    values,
  );
  return (result.rowCount ?? 0) > 0;
}

export async function updateStudentPhotoBytes(
  client: PoolClient,
  studentId: string,
  mimeType: string,
  bytes: Buffer,
  actorUserId: string,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE students
     SET photo_data = $1, photo_mime = $2, photo_url = NULL, updated_by = $3, updated_at = NOW()
     WHERE id = $4`,
    [bytes, mimeType, actorUserId, studentId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function getStudentPhotoBytes(
  studentId: string,
): Promise<{ bytes: Buffer; mimeType: string } | null> {
  const result = await query<{ photo_data: Buffer | null; photo_mime: string | null }>(
    `SELECT photo_data, photo_mime FROM students WHERE id = $1 LIMIT 1`,
    [studentId],
  );
  const row = result.rows[0];
  if (!row?.photo_data || !row.photo_mime) {
    return null;
  }
  return { bytes: row.photo_data, mimeType: row.photo_mime };
}

export async function setStudentStatus(
  client: PoolClient,
  params: {
    studentId: string;
    status: StudentStatus;
    isActive: boolean;
    reason: string | null;
    actorUserId: string;
  },
): Promise<boolean> {
  const result = await client.query(
    `UPDATE students
     SET status = $1, is_active = $2, status_reason = $3, updated_by = $4, updated_at = NOW()
     WHERE id = $5`,
    [params.status, params.isActive, params.reason, params.actorUserId, params.studentId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function closeCurrentEnrollment(
  client: PoolClient,
  studentId: string,
  endedDate: string,
): Promise<void> {
  await client.query(
    `UPDATE student_enrollments
     SET is_current = FALSE, ended_date = GREATEST(effective_date, $2::date)
     WHERE student_id = $1 AND is_current = TRUE`,
    [studentId, endedDate],
  );
}

export async function insertEnrollment(
  client: PoolClient,
  params: {
    studentId: string;
    academicYear: string;
    className: string;
    sectionName: string;
    rollNumber: string | null;
    eventType: EnrollmentEventType;
    effectiveDate: string;
    notes: string | null;
    recordedBy: string;
  },
): Promise<StudentEnrollmentRecord> {
  const result = await client.query<EnrollmentRow>(
    `INSERT INTO student_enrollments (
       student_id, academic_year, class_name, section_name, roll_number,
       event_type, is_current, effective_date, notes, recorded_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7, $8, $9)
     RETURNING
       id, student_id, academic_year, class_name, section_name, roll_number,
       event_type, is_current, effective_date::text, ended_date::text, notes,
       NULL::text AS recorded_by_name, created_at`,
    [
      params.studentId,
      params.academicYear,
      params.className,
      params.sectionName,
      params.rollNumber,
      params.eventType,
      params.effectiveDate,
      params.notes,
      params.recordedBy,
    ],
  );
  return mapEnrollment(result.rows[0]!);
}

export async function insertLifecycleEvent(
  client: PoolClient,
  params: {
    studentId: string;
    eventType: LifecycleEventType;
    effectiveDate: string;
    from?: { academicYear: string; className: string; sectionName: string; rollNumber: string | null } | null;
    to?: { academicYear: string; className: string; sectionName: string; rollNumber: string | null } | null;
    reason?: string | null;
    notes?: string | null;
    recordedBy: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO student_lifecycle_events (
       student_id, event_type, effective_date,
       from_academic_year, from_class, from_section, from_roll,
       to_academic_year, to_class, to_section, to_roll,
       reason, notes, recorded_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      params.studentId,
      params.eventType,
      params.effectiveDate,
      params.from?.academicYear ?? null,
      params.from?.className ?? null,
      params.from?.sectionName ?? null,
      params.from?.rollNumber ?? null,
      params.to?.academicYear ?? null,
      params.to?.className ?? null,
      params.to?.sectionName ?? null,
      params.to?.rollNumber ?? null,
      params.reason ?? null,
      params.notes ?? null,
      params.recordedBy,
    ],
  );
}

export async function listStudentDocuments(studentId: string): Promise<StudentDocumentRecord[]> {
  const result = await query<DocumentRow>(
    `SELECT
       d.id, d.student_id, d.document_type, d.title, d.original_filename,
       d.mime_type, d.file_size_bytes, d.notes, u.full_name AS uploaded_by_name, d.created_at
     FROM student_documents d
     LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE d.student_id = $1 AND d.archived_at IS NULL
     ORDER BY d.created_at DESC`,
    [studentId],
  );
  return result.rows.map(mapDocument);
}

export async function insertStudentDocument(
  client: PoolClient,
  params: {
    studentId: string;
    documentType: StudentDocumentType;
    title: string;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    contentBytes: Buffer;
    notes: string | null;
    uploadedBy: string;
  },
): Promise<StudentDocumentRecord> {
  const result = await client.query<DocumentRow>(
    `INSERT INTO student_documents (
       student_id, document_type, title, original_filename, mime_type,
       file_size_bytes, content_bytes, notes, uploaded_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING
       id, student_id, document_type, title, original_filename, mime_type,
       file_size_bytes, notes, NULL::text AS uploaded_by_name, created_at`,
    [
      params.studentId,
      params.documentType,
      params.title,
      params.originalFilename,
      params.mimeType,
      params.fileSizeBytes,
      params.contentBytes,
      params.notes,
      params.uploadedBy,
    ],
  );
  return mapDocument(result.rows[0]!);
}

export async function getStudentDocumentFile(
  studentId: string,
  documentId: string,
): Promise<{ filename: string; mimeType: string; bytes: Buffer } | null> {
  const result = await query<{
    original_filename: string;
    mime_type: string;
    content_bytes: Buffer;
  }>(
    `SELECT original_filename, mime_type, content_bytes
     FROM student_documents
     WHERE id = $1 AND student_id = $2 AND archived_at IS NULL
     LIMIT 1`,
    [documentId, studentId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    filename: row.original_filename,
    mimeType: row.mime_type,
    bytes: row.content_bytes,
  };
}

export async function archiveStudentDocument(
  client: PoolClient,
  studentId: string,
  documentId: string,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE student_documents
     SET archived_at = NOW()
     WHERE id = $1 AND student_id = $2 AND archived_at IS NULL`,
    [documentId, studentId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function listStudentAuditLogs(studentId: string): Promise<AuditLogRecord[]> {
  const result = await query<AuditRow>(
    `SELECT
       a.id, a.event_type, a.severity, a.target_type, a.target_id,
       a.actor_user_id, u.full_name AS actor_name, u.email AS actor_email,
       a.ip_address, a.user_agent, a.metadata, a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.target_type = 'student' AND a.target_id = $1
     ORDER BY a.created_at DESC
     LIMIT 50`,
    [studentId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    eventType: row.event_type,
    severity: row.severity,
    targetType: row.target_type,
    targetId: row.target_id,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name,
    actorEmail: row.actor_email,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    metadata: row.metadata ?? {},
    createdAt: row.created_at.toISOString(),
  }));
}
