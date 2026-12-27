import type { PoolClient } from 'pg';
import type { AuditLogRecord, AuditSeverity, PaginatedResponse } from '../../shared/schemas/admin.ts';
import {
  employmentStatuses,
  employmentTypes,
  staffTypes,
  type EmploymentStatus,
  type EmploymentType,
  type QualificationType,
  type StaffBloodGroup,
  type StaffDetail,
  type StaffDocumentItem,
  type StaffDocumentType,
  type StaffEmploymentHistoryItem,
  type StaffFilterOptions,
  type StaffGender,
  type StaffLinkableUser,
  type StaffListItem,
  type StaffQualificationItem,
  type StaffType,
} from '../../shared/schemas/staff.ts';
import { query } from '../db/pool.ts';

interface StaffListRow {
  id: string;
  employee_code: string;
  user_id: string | null;
  linked_user_email: string | null;
  staff_type: StaffType;
  full_name: string;
  email: string | null;
  phone: string;
  department: string;
  designation: string;
  employment_type: EmploymentType;
  primary_subject: string | null;
  joining_date: Date | string;
  employment_status: EmploymentStatus;
  is_active: boolean;
  has_photo: boolean;
  created_at: Date;
}

interface StaffDetailRow extends StaffListRow {
  linked_user_name: string | null;
  date_of_birth: Date | string | null;
  gender: StaffGender;
  blood_group: StaffBloodGroup | null;
  nationality: string | null;
  present_address: string;
  permanent_address: string;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  emergency_contact_relation: string | null;
  salary_grade: string | null;
  status_reason: string | null;
  updated_at: Date;
}

function formatDateOnly(val: Date | string | null): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

function mapListRow(row: StaffListRow): StaffListItem {
  return {
    id: row.id,
    employeeCode: row.employee_code,
    userId: row.user_id,
    linkedUserEmail: row.linked_user_email,
    staffType: row.staff_type,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    department: row.department,
    designation: row.designation,
    employmentType: row.employment_type,
    primarySubject: row.primary_subject,
    joiningDate: formatDateOnly(row.joining_date) ?? '',
    employmentStatus: row.employment_status,
    isActive: row.is_active,
    hasPhoto: row.has_photo,
    createdAt: row.created_at.toISOString(),
  };
}

function mapDetailRow(row: StaffDetailRow): StaffDetail {
  return {
    ...mapListRow(row),
    linkedUserName: row.linked_user_name,
    dateOfBirth: formatDateOnly(row.date_of_birth),
    gender: row.gender,
    bloodGroup: row.blood_group,
    nationality: row.nationality,
    presentAddress: row.present_address,
    permanentAddress: row.permanent_address,
    emergencyContactName: row.emergency_contact_name,
    emergencyContactPhone: row.emergency_contact_phone,
    emergencyContactRelation: row.emergency_contact_relation,
    salaryGrade: row.salary_grade,
    statusReason: row.status_reason,
    updatedAt: row.updated_at.toISOString(),
  };
}

const SORT_COLUMN_MAP: Record<string, string> = {
  fullName: 'LOWER(s.full_name)',
  employeeCode: 's.employee_code',
  joiningDate: 's.joining_date',
  department: 'LOWER(s.department)',
  createdAt: 's.created_at',
};

export async function generateNextEmployeeCode(
  client: PoolClient,
  joiningDate: string,
): Promise<string> {
  const year = /^\d{4}/.test(joiningDate) ? joiningDate.slice(0, 4) : String(new Date().getFullYear());
  const seqResult = await client.query<{ next_val: string }>(
    `SELECT nextval('staff_code_seq')::text AS next_val`,
  );
  const seqNum = String(seqResult.rows[0]?.next_val ?? '1').padStart(4, '0');
  return `EMP-${year}-${seqNum}`;
}

export async function listStaff(filters: {
  search?: string;
  staffType?: StaffType;
  department?: string;
  employmentType?: EmploymentType;
  status?: EmploymentStatus;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}): Promise<PaginatedResponse<StaffListItem>> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (filters.search) {
    values.push(`%${filters.search}%`);
    const idx = values.length;
    conditions.push(
      `(s.full_name ILIKE $${idx} OR s.employee_code ILIKE $${idx} OR COALESCE(s.email, '') ILIKE $${idx} OR s.phone ILIKE $${idx} OR s.designation ILIKE $${idx} OR COALESCE(s.primary_subject, '') ILIKE $${idx})`,
    );
  }
  if (filters.staffType) {
    values.push(filters.staffType);
    conditions.push(`s.staff_type = $${values.length}`);
  }
  if (filters.department) {
    values.push(filters.department);
    conditions.push(`LOWER(s.department) = LOWER($${values.length})`);
  }
  if (filters.employmentType) {
    values.push(filters.employmentType);
    conditions.push(`s.employment_type = $${values.length}`);
  }
  if (filters.status) {
    values.push(filters.status);
    conditions.push(`s.employment_status = $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM staff_members s ${whereClause}`,
    values,
  );
  const totalItems = Number(countRes.rows[0]?.count ?? '0');

  const sortCol = SORT_COLUMN_MAP[filters.sortBy] ?? 'LOWER(s.full_name)';
  const sortDir = filters.sortDir === 'desc' ? 'DESC' : 'ASC';
  const offset = (filters.page - 1) * filters.pageSize;
  const listValues = [...values, filters.pageSize, offset];

  const rowsRes = await query<StaffListRow>(
    `SELECT
       s.id,
       s.employee_code,
       s.user_id,
       u.email AS linked_user_email,
       s.staff_type,
       s.full_name,
       s.email,
       s.phone,
       s.department,
       s.designation,
       s.employment_type,
       s.primary_subject,
       s.joining_date,
       s.employment_status,
       s.is_active,
       (s.photo_data IS NOT NULL) AS has_photo,
       s.created_at
     FROM staff_members s
     LEFT JOIN users u ON u.id = s.user_id
     ${whereClause}
     ORDER BY ${sortCol} ${sortDir}, s.id ASC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    listValues,
  );

  return {
    items: rowsRes.rows.map(mapListRow),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / filters.pageSize)),
    },
  };
}

export async function getStaffFilterOptions(): Promise<StaffFilterOptions> {
  const deptRes = await query<{ department: string }>(
    `SELECT DISTINCT department FROM staff_members WHERE department IS NOT NULL AND department <> '' ORDER BY department ASC`,
  );
  return {
    departments: deptRes.rows.map((r) => r.department),
    staffTypes: [...staffTypes],
    employmentTypes: [...employmentTypes],
    statuses: [...employmentStatuses],
  };
}

export async function listLinkableUsers(currentStaffUserId?: string | null): Promise<StaffLinkableUser[]> {
  const values: unknown[] = [];
  let extra = '';
  if (currentStaffUserId) {
    values.push(currentStaffUserId);
    extra = `OR u.id = $1`;
  }

  const res = await query<{ id: string; full_name: string; email: string; role: string }>(
    `SELECT u.id, u.full_name, u.email, u.role
     FROM users u
     LEFT JOIN staff_members s ON s.user_id = u.id
     WHERE u.deleted_at IS NULL
       AND (s.id IS NULL ${extra})
       AND u.role IN ('admin', 'principal', 'teacher', 'accountant', 'staff')
     ORDER BY LOWER(u.full_name) ASC
     LIMIT 250`,
    values,
  );

  return res.rows.map((r) => ({
    id: r.id,
    fullName: r.full_name,
    email: r.email,
    role: r.role,
  }));
}

export async function getStaffDetailById(
  id: string,
  client?: PoolClient,
): Promise<StaffDetail | null> {
  const sql = `SELECT
       s.id,
       s.employee_code,
       s.user_id,
       u.email AS linked_user_email,
       u.full_name AS linked_user_name,
       s.staff_type,
       s.full_name,
       s.email,
       s.phone,
       s.date_of_birth,
       s.gender,
       s.blood_group,
       s.nationality,
       s.present_address,
       s.permanent_address,
       s.emergency_contact_name,
       s.emergency_contact_phone,
       s.emergency_contact_relation,
       s.joining_date,
       s.employment_type,
       s.department,
       s.designation,
       s.primary_subject,
       s.salary_grade,
       s.employment_status,
       s.status_reason,
       s.is_active,
       (s.photo_data IS NOT NULL) AS has_photo,
       s.created_at,
       s.updated_at
     FROM staff_members s
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.id = $1`;

  const res = client ? await client.query<StaffDetailRow>(sql, [id]) : await query<StaffDetailRow>(sql, [id]);
  return res.rows[0] ? mapDetailRow(res.rows[0]) : null;
}

export async function insertStaffMember(
  client: PoolClient,
  input: {
    employeeCode: string;
    userId: string | null;
    staffType: StaffType;
    fullName: string;
    email: string | null;
    phone: string;
    dateOfBirth: string | null;
    gender: StaffGender;
    bloodGroup: StaffBloodGroup | null;
    nationality: string | null;
    presentAddress: string;
    permanentAddress: string;
    emergencyContactName: string | null;
    emergencyContactPhone: string | null;
    emergencyContactRelation: string | null;
    joiningDate: string;
    employmentType: EmploymentType;
    department: string;
    designation: string;
    primarySubject: string | null;
    salaryGrade: string | null;
    actorUserId: string;
  },
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO staff_members (
       employee_code, user_id, staff_type, full_name, email, phone, date_of_birth,
       gender, blood_group, nationality, present_address, permanent_address,
       emergency_contact_name, emergency_contact_phone, emergency_contact_relation,
       joining_date, employment_type, department, designation, primary_subject,
       salary_grade, employment_status, is_active, created_by, updated_by
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7::date,
       $8, $9, $10, $11, $12,
       $13, $14, $15,
       $16::date, $17, $18, $19, $20,
       $21, 'active', TRUE, $22, $22
     )
     RETURNING id`,
    [
      input.employeeCode,
      input.userId,
      input.staffType,
      input.fullName,
      input.email,
      input.phone,
      input.dateOfBirth,
      input.gender,
      input.bloodGroup,
      input.nationality,
      input.presentAddress,
      input.permanentAddress,
      input.emergencyContactName,
      input.emergencyContactPhone,
      input.emergencyContactRelation,
      input.joiningDate,
      input.employmentType,
      input.department,
      input.designation,
      input.primarySubject,
      input.salaryGrade,
      input.actorUserId,
    ],
  );
  return res.rows[0]!.id;
}

export async function updateStaffProfileFields(
  client: PoolClient,
  staffId: string,
  fields: Record<string, unknown>,
  actorUserId: string,
): Promise<boolean> {
  const columnMap: Record<string, string> = {
    userId: 'user_id',
    staffType: 'staff_type',
    fullName: 'full_name',
    email: 'email',
    phone: 'phone',
    dateOfBirth: 'date_of_birth',
    gender: 'gender',
    bloodGroup: 'blood_group',
    nationality: 'nationality',
    presentAddress: 'present_address',
    permanentAddress: 'permanent_address',
    emergencyContactName: 'emergency_contact_name',
    emergencyContactPhone: 'emergency_contact_phone',
    emergencyContactRelation: 'emergency_contact_relation',
    primarySubject: 'primary_subject',
    salaryGrade: 'salary_grade',
  };

  const setClauses: string[] = [];
  const values: unknown[] = [];

  for (const [key, column] of Object.entries(columnMap)) {
    if (fields[key] !== undefined) {
      values.push(fields[key]);
      setClauses.push(
        column === 'date_of_birth'
          ? `${column} = $${values.length}::date`
          : `${column} = $${values.length}`,
      );
    }
  }

  if (setClauses.length === 0) return true;

  values.push(actorUserId);
  setClauses.push(`updated_by = $${values.length}`);
  setClauses.push('updated_at = NOW()');

  values.push(staffId);
  const res = await client.query(
    `UPDATE staff_members SET ${setClauses.join(', ')} WHERE id = $${values.length}`,
    values,
  );
  return (res.rowCount ?? 0) > 0;
}

export async function closeCurrentEmploymentHistory(
  client: PoolClient,
  staffId: string,
  endedDate: string,
): Promise<void> {
  await client.query(
    `UPDATE staff_employment_history
     SET is_current = FALSE,
         ended_date = GREATEST(effective_date, $2::date)
     WHERE staff_id = $1 AND is_current = TRUE`,
    [staffId, endedDate],
  );
}

export async function insertEmploymentHistory(
  client: PoolClient,
  input: {
    staffId: string;
    eventType: string;
    department: string;
    designation: string;
    employmentType: EmploymentType;
    effectiveDate: string;
    isCurrent: boolean;
    reason: string | null;
    notes: string | null;
    recordedBy: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO staff_employment_history (
       staff_id, event_type, department, designation, employment_type,
       effective_date, is_current, reason, notes, recorded_by
     ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10)`,
    [
      input.staffId,
      input.eventType,
      input.department,
      input.designation,
      input.employmentType,
      input.effectiveDate,
      input.isCurrent,
      input.reason,
      input.notes,
      input.recordedBy,
    ],
  );
}

export async function updateStaffAssignmentColumns(
  client: PoolClient,
  staffId: string,
  input: {
    department: string;
    designation: string;
    employmentType: EmploymentType;
    actorUserId: string;
  },
): Promise<void> {
  await client.query(
    `UPDATE staff_members
     SET department = $2,
         designation = $3,
         employment_type = $4,
         updated_by = $5,
         updated_at = NOW()
     WHERE id = $1`,
    [staffId, input.department, input.designation, input.employmentType, input.actorUserId],
  );
}

export async function updateStaffStatusColumns(
  client: PoolClient,
  staffId: string,
  input: {
    status: EmploymentStatus;
    isActive: boolean;
    reason: string | null;
    actorUserId: string;
  },
): Promise<void> {
  await client.query(
    `UPDATE staff_members
     SET employment_status = $2,
         is_active = $3,
         status_reason = $4,
         updated_by = $5,
         updated_at = NOW()
     WHERE id = $1`,
    [staffId, input.status, input.isActive, input.reason, input.actorUserId],
  );
}

export async function listEmploymentHistory(staffId: string): Promise<StaffEmploymentHistoryItem[]> {
  const res = await query<{
    id: string;
    event_type: string;
    department: string;
    designation: string;
    employment_type: EmploymentType;
    effective_date: Date | string;
    ended_date: Date | string | null;
    is_current: boolean;
    reason: string | null;
    notes: string | null;
    recorded_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT
       h.id, h.event_type, h.department, h.designation, h.employment_type,
       h.effective_date, h.ended_date, h.is_current, h.reason, h.notes,
       u.full_name AS recorded_by_name, h.created_at
     FROM staff_employment_history h
     LEFT JOIN users u ON u.id = h.recorded_by
     WHERE h.staff_id = $1
     ORDER BY h.is_current DESC, h.effective_date DESC, h.created_at DESC`,
    [staffId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    eventType: r.event_type,
    department: r.department,
    designation: r.designation,
    employmentType: r.employment_type,
    effectiveDate: formatDateOnly(r.effective_date) ?? '',
    endedDate: formatDateOnly(r.ended_date),
    isCurrent: r.is_current,
    reason: r.reason,
    notes: r.notes,
    recordedByName: r.recorded_by_name,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function listStaffQualifications(staffId: string): Promise<StaffQualificationItem[]> {
  const res = await query<{
    id: string;
    qualification_type: QualificationType;
    title: string;
    institution: string;
    field_of_study: string | null;
    year_completed: number | null;
    grade_or_score: string | null;
    notes: string | null;
    created_at: Date;
  }>(
    `SELECT id, qualification_type, title, institution, field_of_study, year_completed, grade_or_score, notes, created_at
     FROM staff_qualifications
     WHERE staff_id = $1 AND archived_at IS NULL
     ORDER BY year_completed DESC NULLS LAST, created_at DESC`,
    [staffId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    qualificationType: r.qualification_type,
    title: r.title,
    institution: r.institution,
    fieldOfStudy: r.field_of_study,
    yearCompleted: r.year_completed,
    gradeOrScore: r.grade_or_score,
    notes: r.notes,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function insertStaffQualification(
  client: PoolClient,
  input: {
    staffId: string;
    qualificationType: QualificationType;
    title: string;
    institution: string;
    fieldOfStudy: string | null;
    yearCompleted: number | null;
    gradeOrScore: string | null;
    notes: string | null;
    actorUserId: string;
  },
): Promise<StaffQualificationItem> {
  const res = await client.query<{
    id: string;
    qualification_type: QualificationType;
    title: string;
    institution: string;
    field_of_study: string | null;
    year_completed: number | null;
    grade_or_score: string | null;
    notes: string | null;
    created_at: Date;
  }>(
    `INSERT INTO staff_qualifications (
       staff_id, qualification_type, title, institution, field_of_study,
       year_completed, grade_or_score, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, qualification_type, title, institution, field_of_study, year_completed, grade_or_score, notes, created_at`,
    [
      input.staffId,
      input.qualificationType,
      input.title,
      input.institution,
      input.fieldOfStudy,
      input.yearCompleted,
      input.gradeOrScore,
      input.notes,
      input.actorUserId,
    ],
  );
  const r = res.rows[0]!;
  return {
    id: r.id,
    qualificationType: r.qualification_type,
    title: r.title,
    institution: r.institution,
    fieldOfStudy: r.field_of_study,
    yearCompleted: r.year_completed,
    gradeOrScore: r.grade_or_score,
    notes: r.notes,
    createdAt: r.created_at.toISOString(),
  };
}

export async function archiveStaffQualification(
  client: PoolClient,
  staffId: string,
  qualificationId: string,
): Promise<boolean> {
  const res = await client.query(
    `UPDATE staff_qualifications
     SET archived_at = NOW()
     WHERE id = $2 AND staff_id = $1 AND archived_at IS NULL`,
    [staffId, qualificationId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function updateStaffPhotoBytes(
  client: PoolClient,
  staffId: string,
  mimeType: string,
  bytes: Buffer,
  actorUserId: string,
): Promise<boolean> {
  const res = await client.query(
    `UPDATE staff_members
     SET photo_data = $2, photo_mime = $3, updated_by = $4, updated_at = NOW()
     WHERE id = $1`,
    [staffId, bytes, mimeType, actorUserId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function getStaffPhotoBytes(
  staffId: string,
): Promise<{ mimeType: string; bytes: Buffer } | null> {
  const res = await query<{ photo_mime: string | null; photo_data: Buffer | null }>(
    `SELECT photo_mime, photo_data FROM staff_members WHERE id = $1`,
    [staffId],
  );
  const row = res.rows[0];
  if (!row || !row.photo_data || !row.photo_mime) return null;
  return { mimeType: row.photo_mime, bytes: row.photo_data };
}

export async function listStaffDocuments(staffId: string): Promise<StaffDocumentItem[]> {
  const res = await query<{
    id: string;
    document_type: StaffDocumentType;
    title: string;
    original_filename: string;
    mime_type: string;
    file_size_bytes: number;
    notes: string | null;
    uploaded_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT
       d.id, d.document_type, d.title, d.original_filename, d.mime_type,
       d.file_size_bytes, d.notes, u.full_name AS uploaded_by_name, d.created_at
     FROM staff_documents d
     LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE d.staff_id = $1 AND d.archived_at IS NULL
     ORDER BY d.created_at DESC`,
    [staffId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    documentType: r.document_type,
    title: r.title,
    originalFilename: r.original_filename,
    mimeType: r.mime_type,
    fileSizeBytes: r.file_size_bytes,
    notes: r.notes,
    uploadedByName: r.uploaded_by_name,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function insertStaffDocument(
  client: PoolClient,
  input: {
    staffId: string;
    documentType: StaffDocumentType;
    title: string;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    contentBytes: Buffer;
    notes: string | null;
    uploadedBy: string;
  },
): Promise<StaffDocumentItem> {
  const res = await client.query<{
    id: string;
    document_type: StaffDocumentType;
    title: string;
    original_filename: string;
    mime_type: string;
    file_size_bytes: number;
    notes: string | null;
    created_at: Date;
  }>(
    `INSERT INTO staff_documents (
       staff_id, document_type, title, original_filename, mime_type,
       file_size_bytes, content_bytes, notes, uploaded_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, document_type, title, original_filename, mime_type, file_size_bytes, notes, created_at`,
    [
      input.staffId,
      input.documentType,
      input.title,
      input.originalFilename,
      input.mimeType,
      input.fileSizeBytes,
      input.contentBytes,
      input.notes,
      input.uploadedBy,
    ],
  );
  const r = res.rows[0]!;
  return {
    id: r.id,
    documentType: r.document_type,
    title: r.title,
    originalFilename: r.original_filename,
    mimeType: r.mime_type,
    fileSizeBytes: r.file_size_bytes,
    notes: r.notes,
    uploadedByName: null,
    createdAt: r.created_at.toISOString(),
  };
}

export async function getStaffDocumentFile(
  staffId: string,
  documentId: string,
): Promise<{ filename: string; mimeType: string; bytes: Buffer } | null> {
  const res = await query<{ original_filename: string; mime_type: string; content_bytes: Buffer }>(
    `SELECT original_filename, mime_type, content_bytes
     FROM staff_documents
     WHERE id = $2 AND staff_id = $1 AND archived_at IS NULL`,
    [staffId, documentId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { filename: row.original_filename, mimeType: row.mime_type, bytes: row.content_bytes };
}

export async function archiveStaffDocument(
  client: PoolClient,
  staffId: string,
  documentId: string,
): Promise<boolean> {
  const res = await client.query(
    `UPDATE staff_documents
     SET archived_at = NOW()
     WHERE id = $2 AND staff_id = $1 AND archived_at IS NULL`,
    [staffId, documentId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function listStaffAuditLogs(staffId: string): Promise<AuditLogRecord[]> {
  const res = await query<{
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
  }>(
    `SELECT
       a.id, a.event_type, a.severity, a.target_type, a.target_id, a.actor_user_id,
       u.full_name AS actor_name, u.email AS actor_email,
       a.ip_address, a.user_agent, a.metadata, a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.target_type = 'staff' AND a.target_id = $1
     ORDER BY a.created_at DESC
     LIMIT 100`,
    [staffId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    eventType: r.event_type,
    severity: r.severity,
    targetType: r.target_type,
    targetId: r.target_id,
    actorUserId: r.actor_user_id,
    actorName: r.actor_name,
    actorEmail: r.actor_email,
    ipAddress: r.ip_address,
    userAgent: r.user_agent,
    metadata: r.metadata ?? {},
    createdAt: r.created_at.toISOString(),
  }));
}
