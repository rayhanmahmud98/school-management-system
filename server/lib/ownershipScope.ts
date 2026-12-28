import type { UserRole } from '../../shared/schemas/auth.ts';
import { query } from '../db/pool.ts';
import { hasSchoolWideStudentAccess } from './accessControl.ts';
import { AppError } from './errors.ts';

export interface AuthActor {
  userId: string;
  role: UserRole;
  permissions: ReadonlyArray<string>;
}

/**
 * Returns a parameterized SQL predicate restricting `students` rows (aliased `alias`)
 * to records the actor is authorized to access (SEC-01, SEC-05).
 * Returns `null` for school-wide administrative roles.
 */
export function buildStudentScopePredicate(
  actor: AuthActor,
  nextParamIndex: number,
  studentAlias = 's',
): { sql: string; params: unknown[] } | null {
  if (hasSchoolWideStudentAccess(actor.role)) {
    return null;
  }

  if (actor.role === 'student') {
    return {
      sql: `${studentAlias}.user_id = $${nextParamIndex}`,
      params: [actor.userId],
    };
  }

  if (actor.role === 'parent') {
    return {
      sql: `EXISTS (
        SELECT 1 FROM student_guardians sg_scope
        INNER JOIN guardians g_scope ON g_scope.id = sg_scope.guardian_id
        WHERE sg_scope.student_id = ${studentAlias}.id
          AND g_scope.user_id = $${nextParamIndex}
      )`,
      params: [actor.userId],
    };
  }

  if (actor.role === 'teacher') {
    return {
      sql: `EXISTS (
        SELECT 1 FROM student_enrollments e_scope
        INNER JOIN class_sections cs_scope ON cs_scope.id = e_scope.section_id
        INNER JOIN staff_members sf_scope ON sf_scope.user_id = $${nextParamIndex}
        WHERE e_scope.student_id = ${studentAlias}.id
          AND e_scope.is_current = TRUE
          AND (
            cs_scope.class_teacher_staff_id = sf_scope.id
            OR EXISTS (
              SELECT 1 FROM teacher_assignments ta_scope
              WHERE ta_scope.section_id = cs_scope.id
                AND ta_scope.staff_id = sf_scope.id
                AND ta_scope.status = 'active'
            )
          )
      )`,
      params: [actor.userId],
    };
  }

  return { sql: 'FALSE', params: [] };
}

/**
 * Verifies the authenticated actor may read a specific student record (SEC-01, SEC-05).
 * Throws 403/404 if unauthorized without leaking existence to outsiders.
 */
export async function assertCanAccessStudent(actor: AuthActor, studentId: string): Promise<void> {
  const scope = buildStudentScopePredicate(actor, 2, 's');
  if (!scope) {
    return;
  }
  const res = await query<{ allowed: boolean }>(
    `SELECT TRUE AS allowed FROM students s WHERE s.id = $1 AND (${scope.sql}) LIMIT 1`,
    [studentId, ...scope.params],
  );
  if (res.rows.length === 0) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this student record.');
  }
}

/**
 * Returns a parameterized SQL predicate restricting `guardians` rows (aliased `alias`).
 */
export function buildGuardianScopePredicate(
  actor: AuthActor,
  nextParamIndex: number,
  guardianAlias = 'g',
): { sql: string; params: unknown[] } | null {
  if (hasSchoolWideStudentAccess(actor.role)) {
    return null;
  }

  if (actor.role === 'parent') {
    return {
      sql: `${guardianAlias}.user_id = $${nextParamIndex}`,
      params: [actor.userId],
    };
  }

  if (actor.role === 'student') {
    return {
      sql: `EXISTS (
        SELECT 1 FROM student_guardians sg_scope
        INNER JOIN students s_scope ON s_scope.id = sg_scope.student_id
        WHERE sg_scope.guardian_id = ${guardianAlias}.id
          AND s_scope.user_id = $${nextParamIndex}
      )`,
      params: [actor.userId],
    };
  }

  if (actor.role === 'teacher') {
    return {
      sql: `EXISTS (
        SELECT 1 FROM student_guardians sg_scope
        INNER JOIN student_enrollments e_scope ON e_scope.student_id = sg_scope.student_id AND e_scope.is_current = TRUE
        INNER JOIN class_sections cs_scope ON cs_scope.id = e_scope.section_id
        INNER JOIN staff_members sf_scope ON sf_scope.user_id = $${nextParamIndex}
        WHERE sg_scope.guardian_id = ${guardianAlias}.id
          AND (
            cs_scope.class_teacher_staff_id = sf_scope.id
            OR EXISTS (
              SELECT 1 FROM teacher_assignments ta_scope
              WHERE ta_scope.section_id = cs_scope.id
                AND ta_scope.staff_id = sf_scope.id
                AND ta_scope.status = 'active'
            )
          )
      )`,
      params: [actor.userId],
    };
  }

  return { sql: 'FALSE', params: [] };
}

export async function assertCanAccessGuardian(actor: AuthActor, guardianId: string): Promise<void> {
  const scope = buildGuardianScopePredicate(actor, 2, 'g');
  if (!scope) {
    return;
  }
  const res = await query<{ allowed: boolean }>(
    `SELECT TRUE AS allowed FROM guardians g WHERE g.id = $1 AND (${scope.sql}) LIMIT 1`,
    [guardianId, ...scope.params],
  );
  if (res.rows.length === 0) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this guardian record.');
  }
}

/**
 * Ensures a teacher is actively assigned (as class teacher or subject teacher) to a section (SEC-04, SEC-05).
 */
export async function assertTeacherAssignedToSection(
  actor: AuthActor,
  sectionId: string,
): Promise<void> {
  if (actor.role !== 'teacher') {
    return;
  }
  const res = await query<{ ok: boolean }>(
    `SELECT TRUE AS ok
     FROM class_sections cs
     INNER JOIN staff_members sf ON sf.user_id = $2
     WHERE cs.id = $1
       AND (
         cs.class_teacher_staff_id = sf.id
         OR EXISTS (
           SELECT 1 FROM teacher_assignments ta
           WHERE ta.section_id = cs.id
             AND ta.staff_id = sf.id
             AND ta.status = 'active'
         )
       )
     LIMIT 1`,
    [sectionId, actor.userId],
  );
  if (res.rows.length === 0) {
    throw new AppError(403, 'FORBIDDEN', 'You are not assigned to this class section.');
  }
}

/**
 * Ensures a teacher is actively assigned to a specific section + subject (SEC-02, SEC-04).
 */
export async function assertTeacherAssignedToSectionSubject(
  actor: AuthActor,
  sectionId: string,
  subjectId: string,
): Promise<void> {
  if (actor.role !== 'teacher') {
    return;
  }
  const res = await query<{ ok: boolean }>(
    `SELECT TRUE AS ok
     FROM teacher_assignments ta
     INNER JOIN staff_members sf ON sf.user_id = $3
     WHERE ta.section_id = $1
       AND ta.subject_id = $2
       AND ta.staff_id = sf.id
       AND ta.status = 'active'
     LIMIT 1`,
    [sectionId, subjectId, actor.userId],
  );
  if (res.rows.length === 0) {
    throw new AppError(403, 'FORBIDDEN', 'You are not assigned to teach this subject in the selected section.');
  }
}
