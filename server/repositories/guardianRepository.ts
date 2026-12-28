import type { PoolClient } from 'pg';
import type { PaginatedResponse } from '../../shared/schemas/admin.ts';
import type {
  GuardianInput,
  GuardianRecord,
  GuardianRelationship,
  ListGuardiansQuery,
  StudentGuardianLinkRecord,
} from '../../shared/schemas/students.ts';
import { query } from '../db/pool.ts';

interface GuardianRow {
  id: string;
  full_name: string;
  phone: string;
  email: string | null;
  occupation: string | null;
  address: string;
  linked_student_count: string;
  created_at: Date;
  updated_at: Date;
}

interface StudentGuardianRow {
  link_id: string;
  guardian_id: string;
  full_name: string;
  phone: string;
  email: string | null;
  occupation: string | null;
  address: string;
  relationship: GuardianRelationship;
  is_emergency_contact: boolean;
  is_primary: boolean;
  authorized_pickup: boolean;
  created_at: Date;
}

function mapGuardian(row: GuardianRow): GuardianRecord {
  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    occupation: row.occupation,
    address: row.address,
    linkedStudentCount: Number(row.linked_student_count),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listGuardians(
  filters: ListGuardiansQuery,
  scopePredicate?: { sql: string; params: unknown[] } | null,
): Promise<PaginatedResponse<GuardianRecord>> {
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
      `(g.full_name ILIKE $${idx} OR g.phone ILIKE $${idx} OR COALESCE(g.email, '') ILIKE $${idx})`,
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM guardians g ${whereClause}`,
    values,
  );
  const totalItems = Number(countResult.rows[0]?.count ?? '0');

  const offset = (filters.page - 1) * filters.pageSize;
  const rowsResult = await query<GuardianRow>(
    `SELECT
       g.id, g.full_name, g.phone, g.email, g.occupation, g.address,
       COUNT(sg.id)::text AS linked_student_count,
       g.created_at, g.updated_at
     FROM guardians g
     LEFT JOIN student_guardians sg ON sg.guardian_id = g.id
     ${whereClause}
     GROUP BY g.id
     ORDER BY g.full_name ASC, g.id ASC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, filters.pageSize, offset],
  );

  return {
    items: rowsResult.rows.map(mapGuardian),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / filters.pageSize)),
    },
  };
}

export async function getGuardianById(guardianId: string): Promise<{
  guardian: GuardianRecord;
  students: Array<{
    id: string;
    studentCode: string;
    admissionNumber: string;
    fullName: string;
    status: string;
    relationship: GuardianRelationship;
    isPrimary: boolean;
  }>;
} | null> {
  const result = await query<GuardianRow>(
    `SELECT
       g.id, g.full_name, g.phone, g.email, g.occupation, g.address,
       COUNT(sg.id)::text AS linked_student_count,
       g.created_at, g.updated_at
     FROM guardians g
     LEFT JOIN student_guardians sg ON sg.guardian_id = g.id
     WHERE g.id = $1
     GROUP BY g.id
     LIMIT 1`,
    [guardianId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }

  const studentsResult = await query<{
    id: string;
    student_code: string;
    admission_number: string;
    full_name: string;
    status: string;
    relationship: GuardianRelationship;
    is_primary: boolean;
  }>(
    `SELECT s.id, s.student_code, s.admission_number, s.full_name, s.status, sg.relationship, sg.is_primary
     FROM student_guardians sg
     INNER JOIN students s ON s.id = sg.student_id
     WHERE sg.guardian_id = $1
     ORDER BY s.full_name ASC`,
    [guardianId],
  );

  return {
    guardian: mapGuardian(row),
    students: studentsResult.rows.map((s) => ({
      id: s.id,
      studentCode: s.student_code,
      admissionNumber: s.admission_number,
      fullName: s.full_name,
      status: s.status,
      relationship: s.relationship,
      isPrimary: s.is_primary,
    })),
  };
}

export async function createGuardian(
  client: PoolClient,
  input: GuardianInput,
  actorUserId: string,
): Promise<GuardianRecord> {
  const result = await client.query<GuardianRow>(
    `INSERT INTO guardians (full_name, phone, email, occupation, address, created_by)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id, full_name, phone, email, occupation, address, '0'::text AS linked_student_count, created_at, updated_at`,
    [
      input.fullName,
      input.phone,
      input.email ?? null,
      input.occupation ?? null,
      input.address,
      actorUserId,
    ],
  );
  return mapGuardian(result.rows[0]!);
}

export async function updateGuardian(
  client: PoolClient,
  guardianId: string,
  input: Partial<GuardianInput>,
): Promise<GuardianRecord | null> {
  const sets: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];

  const fields: Array<[keyof GuardianInput, string]> = [
    ['fullName', 'full_name'],
    ['phone', 'phone'],
    ['email', 'email'],
    ['occupation', 'occupation'],
    ['address', 'address'],
  ];

  for (const [key, col] of fields) {
    if (input[key] !== undefined) {
      values.push(input[key]);
      sets.push(`${col} = $${values.length}`);
    }
  }

  values.push(guardianId);
  const result = await client.query<GuardianRow>(
    `UPDATE guardians g
     SET ${sets.join(', ')}
     WHERE g.id = $${values.length}
     RETURNING
       g.id, g.full_name, g.phone, g.email, g.occupation, g.address,
       (SELECT COUNT(*)::text FROM student_guardians sg WHERE sg.guardian_id = g.id) AS linked_student_count,
       g.created_at, g.updated_at`,
    values,
  );
  return result.rows[0] ? mapGuardian(result.rows[0]) : null;
}

export async function listStudentGuardians(
  studentId: string,
): Promise<StudentGuardianLinkRecord[]> {
  const result = await query<StudentGuardianRow>(
    `SELECT
       sg.id AS link_id,
       g.id AS guardian_id,
       g.full_name,
       g.phone,
       g.email,
       g.occupation,
       g.address,
       sg.relationship,
       sg.is_emergency_contact,
       sg.is_primary,
       sg.authorized_pickup,
       sg.created_at
     FROM student_guardians sg
     INNER JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = $1
     ORDER BY sg.is_primary DESC, sg.created_at ASC`,
    [studentId],
  );
  return result.rows.map((row) => ({
    linkId: row.link_id,
    guardianId: row.guardian_id,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    occupation: row.occupation,
    address: row.address,
    relationship: row.relationship,
    isEmergencyContact: row.is_emergency_contact,
    isPrimary: row.is_primary,
    authorizedPickup: row.authorized_pickup,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function linkGuardianToStudent(
  client: PoolClient,
  params: {
    studentId: string;
    guardianId: string;
    relationship: GuardianRelationship;
    isEmergencyContact: boolean;
    isPrimary: boolean;
    authorizedPickup: boolean;
    actorUserId: string;
  },
): Promise<string> {
  if (params.isPrimary) {
    await client.query(
      `UPDATE student_guardians SET is_primary = FALSE WHERE student_id = $1 AND is_primary = TRUE`,
      [params.studentId],
    );
  }
  const result = await client.query<{ id: string }>(
    `INSERT INTO student_guardians (
       student_id, guardian_id, relationship, is_emergency_contact, is_primary, authorized_pickup, created_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id`,
    [
      params.studentId,
      params.guardianId,
      params.relationship,
      params.isEmergencyContact,
      params.isPrimary,
      params.authorizedPickup,
      params.actorUserId,
    ],
  );
  return result.rows[0]!.id;
}

export async function updateStudentGuardianLink(
  client: PoolClient,
  params: {
    studentId: string;
    linkId: string;
    relationship?: GuardianRelationship;
    isEmergencyContact?: boolean;
    isPrimary?: boolean;
    authorizedPickup?: boolean;
  },
): Promise<boolean> {
  if (params.isPrimary === true) {
    await client.query(
      `UPDATE student_guardians
       SET is_primary = FALSE
       WHERE student_id = $1 AND is_primary = TRUE AND id <> $2`,
      [params.studentId, params.linkId],
    );
  }

  const sets: string[] = [];
  const values: unknown[] = [];

  if (params.relationship !== undefined) {
    values.push(params.relationship);
    sets.push(`relationship = $${values.length}`);
  }
  if (params.isEmergencyContact !== undefined) {
    values.push(params.isEmergencyContact);
    sets.push(`is_emergency_contact = $${values.length}`);
  }
  if (params.isPrimary !== undefined) {
    values.push(params.isPrimary);
    sets.push(`is_primary = $${values.length}`);
  }
  if (params.authorizedPickup !== undefined) {
    values.push(params.authorizedPickup);
    sets.push(`authorized_pickup = $${values.length}`);
  }

  if (sets.length === 0) {
    return true;
  }

  values.push(params.linkId, params.studentId);
  const result = await client.query(
    `UPDATE student_guardians
     SET ${sets.join(', ')}
     WHERE id = $${values.length - 1} AND student_id = $${values.length}`,
    values,
  );
  return (result.rowCount ?? 0) > 0;
}

export async function unlinkGuardianFromStudent(
  client: PoolClient,
  studentId: string,
  linkId: string,
): Promise<{ deleted: boolean; guardianId?: string }> {
  const result = await client.query<{ guardian_id: string }>(
    `DELETE FROM student_guardians
     WHERE id = $1 AND student_id = $2
     RETURNING guardian_id`,
    [linkId, studentId],
  );
  const row = result.rows[0];
  return row ? { deleted: true, guardianId: row.guardian_id } : { deleted: false };
}
