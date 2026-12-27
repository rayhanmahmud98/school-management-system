import {
  studentRegistrationSchema,
  type BulkImportResponse,
  type BulkImportRowResult,
  type EnrollmentEventType,
  type PlacementActionInput,
  type Student360Profile,
  type StudentDetailRecord,
  type StudentRegistrationInput,
  type StudentStatusChangeInput,
  type UpdateStudentInput,
  type WithdrawalOrGraduationInput,
} from '../../shared/schemas/students.ts';
import { withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { listStudentGuardians } from '../repositories/guardianRepository.ts';
import {
  closeCurrentEnrollment,
  findExistingAdmissionNumbers,
  generateNextStudentCode,
  getCurrentEnrollment,
  getStudentDetailById,
  insertEnrollment,
  insertLifecycleEvent,
  insertStudent,
  listEnrollmentHistory,
  listLifecycleHistory,
  listStudentAuditLogs,
  listStudentDocuments,
  setStudentStatus,
  updateStudentProfile,
} from '../repositories/studentRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

interface RequestMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export async function registerStudent(
  input: StudentRegistrationInput,
  meta: RequestMeta,
): Promise<StudentDetailRecord> {
  return withTransaction(async (client) => {
    const studentCode =
      input.studentCode ?? (await generateNextStudentCode(client, input.admissionDate));

    const studentId = await insertStudent(client, input, studentCode, meta.actorUserId);
    const enrollment = await insertEnrollment(client, {
      studentId,
      academicYear: input.academicYear,
      className: input.className,
      sectionName: input.sectionName,
      rollNumber: input.rollNumber ?? null,
      eventType: 'admission',
      effectiveDate: input.admissionDate,
      notes: 'Initial admission placement',
      recordedBy: meta.actorUserId,
    });

    await insertLifecycleEvent(client, {
      studentId,
      eventType: 'admission',
      effectiveDate: input.admissionDate,
      to: {
        academicYear: enrollment.academicYear,
        className: enrollment.className,
        sectionName: enrollment.sectionName,
        rollNumber: enrollment.rollNumber,
      },
      recordedBy: meta.actorUserId,
    });

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'student_registered',
      targetType: 'student',
      targetId: studentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        studentCode,
        admissionNumber: input.admissionNumber,
        className: input.className,
        sectionName: input.sectionName,
      },
    });

    const detail = await getStudentDetailById(studentId, client);
    if (!detail) {
      throw new AppError(500, 'STUDENT_READ_FAILED', 'Unable to load newly registered student.');
    }
    return detail;
  });
}

export async function editStudentProfile(
  studentId: string,
  input: UpdateStudentInput,
  meta: RequestMeta,
): Promise<StudentDetailRecord> {
  return withTransaction(async (client) => {
    const existing = await getStudentDetailById(studentId, client);
    if (!existing) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
    }

    await updateStudentProfile(client, studentId, input, meta.actorUserId);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'student_updated',
      targetType: 'student',
      targetId: studentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { updatedFields: Object.keys(input) },
    });

    const updated = await getStudentDetailById(studentId, client);
    if (!updated) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
    }
    return updated;
  });
}

export async function changeStudentStatus(
  studentId: string,
  input: StudentStatusChangeInput,
  meta: RequestMeta,
): Promise<StudentDetailRecord> {
  return withTransaction(async (client) => {
    const existing = await getStudentDetailById(studentId, client);
    if (!existing) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
    }

    const isActive = input.status === 'active';
    const eventType =
      input.status === 'active'
        ? 'activated'
        : input.status === 'archived'
          ? 'archived'
          : 'deactivated';

    await setStudentStatus(client, {
      studentId,
      status: input.status,
      isActive,
      reason: input.reason?.trim() || null,
      actorUserId: meta.actorUserId,
    });

    await insertLifecycleEvent(client, {
      studentId,
      eventType,
      effectiveDate: new Date().toISOString().slice(0, 10),
      reason: input.reason?.trim() || null,
      recordedBy: meta.actorUserId,
    });

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `student_${eventType}`,
      targetType: 'student',
      targetId: studentId,
      severity: input.status === 'active' ? 'info' : 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { previousStatus: existing.status, nextStatus: input.status, reason: input.reason },
    });

    return (await getStudentDetailById(studentId, client))!;
  });
}

export async function applyPlacementTransition(
  studentId: string,
  eventType: EnrollmentEventType,
  input: PlacementActionInput,
  meta: RequestMeta,
): Promise<StudentDetailRecord> {
  return withTransaction(async (client) => {
    const existing = await getStudentDetailById(studentId, client);
    if (!existing) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
    }

    if (eventType === 'readmission') {
      if (!['withdrawn', 'inactive', 'archived'].includes(existing.status)) {
        throw new AppError(
          409,
          'INVALID_LIFECYCLE_STATE',
          'Only withdrawn, inactive, or archived students can be re-admitted.',
        );
      }
      await setStudentStatus(client, {
        studentId,
        status: 'active',
        isActive: true,
        reason: null,
        actorUserId: meta.actorUserId,
      });
    } else if (existing.status !== 'active') {
      throw new AppError(
        409,
        'STUDENT_NOT_ACTIVE',
        `Cannot perform ${eventType.replace('_', ' ')} while student status is "${existing.status}". Re-admit or activate the student first.`,
      );
    }

    const previous = await getCurrentEnrollment(studentId, client);
    if (previous) {
      // Preserve historical record — never overwrite previous placement fields.
      await closeCurrentEnrollment(client, studentId, input.effectiveDate);
    }

    const created = await insertEnrollment(client, {
      studentId,
      academicYear: input.academicYear,
      className: input.className,
      sectionName: input.sectionName,
      rollNumber: input.rollNumber ?? null,
      eventType,
      effectiveDate: input.effectiveDate,
      notes: input.notes ?? null,
      recordedBy: meta.actorUserId,
    });

    await insertLifecycleEvent(client, {
      studentId,
      eventType,
      effectiveDate: input.effectiveDate,
      from: previous
        ? {
            academicYear: previous.academicYear,
            className: previous.className,
            sectionName: previous.sectionName,
            rollNumber: previous.rollNumber,
          }
        : null,
      to: {
        academicYear: created.academicYear,
        className: created.className,
        sectionName: created.sectionName,
        rollNumber: created.rollNumber,
      },
      notes: input.notes ?? null,
      recordedBy: meta.actorUserId,
    });

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `student_${eventType}`,
      targetType: 'student',
      targetId: studentId,
      severity: eventType === 'readmission' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        from: previous
          ? `${previous.academicYear} / ${previous.className}-${previous.sectionName}`
          : null,
        to: `${created.academicYear} / ${created.className}-${created.sectionName}`,
        rollNumber: created.rollNumber,
      },
    });

    return (await getStudentDetailById(studentId, client))!;
  });
}

export async function withdrawOrGraduateStudent(
  studentId: string,
  action: 'withdrawal' | 'graduation',
  input: WithdrawalOrGraduationInput,
  meta: RequestMeta,
): Promise<StudentDetailRecord> {
  return withTransaction(async (client) => {
    const existing = await getStudentDetailById(studentId, client);
    if (!existing) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
    }

    if (['withdrawn', 'graduated', 'archived'].includes(existing.status)) {
      throw new AppError(
        409,
        'INVALID_LIFECYCLE_STATE',
        `Student is already marked as "${existing.status}".`,
      );
    }

    const previous = await getCurrentEnrollment(studentId, client);
    if (previous) {
      await closeCurrentEnrollment(client, studentId, input.effectiveDate);
    }

    const nextStatus = action === 'withdrawal' ? 'withdrawn' : 'graduated';
    await setStudentStatus(client, {
      studentId,
      status: nextStatus,
      isActive: false,
      reason: input.reason,
      actorUserId: meta.actorUserId,
    });

    await insertLifecycleEvent(client, {
      studentId,
      eventType: action,
      effectiveDate: input.effectiveDate,
      from: previous
        ? {
            academicYear: previous.academicYear,
            className: previous.className,
            sectionName: previous.sectionName,
            rollNumber: previous.rollNumber,
          }
        : null,
      reason: input.reason,
      notes: input.notes ?? null,
      recordedBy: meta.actorUserId,
    });

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `student_${action}`,
      targetType: 'student',
      targetId: studentId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { reason: input.reason, effectiveDate: input.effectiveDate },
    });

    return (await getStudentDetailById(studentId, client))!;
  });
}

export async function getStudent360Profile(studentId: string): Promise<Student360Profile> {
  const student = await getStudentDetailById(studentId);
  if (!student) {
    throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
  }

  const [guardians, enrollmentHistory, lifecycleHistory, documents, auditLogs] = await Promise.all(
    [
      listStudentGuardians(studentId),
      listEnrollmentHistory(studentId),
      listLifecycleHistory(studentId),
      listStudentDocuments(studentId),
      listStudentAuditLogs(studentId),
    ],
  );

  return {
    student,
    guardians,
    enrollmentHistory,
    lifecycleHistory,
    documents,
    auditLogs,
  };
}

export async function bulkImportStudents(
  rows: Array<Record<string, unknown>>,
  dryRun: boolean,
  meta: RequestMeta,
): Promise<BulkImportResponse> {
  const validatedInputs: Array<{ rowNumber: number; input: StudentRegistrationInput }> = [];
  const results: BulkImportRowResult[] = [];
  const seenAdmissions = new Set<string>();
  const candidateAdmissions: string[] = [];

  rows.forEach((rawRow, index) => {
    const rowNumber = index + 1;
    const rawAdm =
      typeof rawRow.admissionNumber === 'string' ? rawRow.admissionNumber.trim() : '';
    const rawName = typeof rawRow.fullName === 'string' ? rawRow.fullName.trim() : '';

    const parsed = studentRegistrationSchema.safeParse(rawRow);
    if (!parsed.success) {
      results.push({
        rowNumber,
        admissionNumber: rawAdm,
        fullName: rawName,
        status: 'invalid',
        errors: parsed.error.issues.map(
          (issue) => `${issue.path.join('.') || 'row'}: ${issue.message}`,
        ),
      });
      return;
    }

    const admKey = parsed.data.admissionNumber.toLowerCase();
    if (seenAdmissions.has(admKey)) {
      results.push({
        rowNumber,
        admissionNumber: parsed.data.admissionNumber,
        fullName: parsed.data.fullName,
        status: 'duplicate',
        errors: ['Duplicate admission number within this import batch.'],
      });
      return;
    }

    seenAdmissions.add(admKey);
    candidateAdmissions.push(parsed.data.admissionNumber);
    validatedInputs.push({ rowNumber, input: parsed.data });
  });

  const existingInDb = await findExistingAdmissionNumbers(candidateAdmissions);
  const readyToInsert: StudentRegistrationInput[] = [];

  for (const item of validatedInputs) {
    if (existingInDb.has(item.input.admissionNumber.toLowerCase())) {
      results.push({
        rowNumber: item.rowNumber,
        admissionNumber: item.input.admissionNumber,
        fullName: item.input.fullName,
        status: 'duplicate',
        errors: ['Admission number already exists in the database.'],
      });
    } else {
      results.push({
        rowNumber: item.rowNumber,
        admissionNumber: item.input.admissionNumber,
        fullName: item.input.fullName,
        status: 'valid',
        errors: [],
      });
      readyToInsert.push(item.input);
    }
  }

  results.sort((a, b) => a.rowNumber - b.rowNumber);

  const validCount = results.filter((r) => r.status === 'valid').length;
  const duplicateCount = results.filter((r) => r.status === 'duplicate').length;
  const invalidCount = results.filter((r) => r.status === 'invalid').length;

  let importedCount = 0;
  if (!dryRun && readyToInsert.length > 0) {
    if (invalidCount > 0 || duplicateCount > 0) {
      throw new AppError(
        409,
        'IMPORT_CONTAINS_ERRORS',
        'Resolve invalid and duplicate rows before committing the import.',
      );
    }

    await withTransaction(async (client) => {
      for (const input of readyToInsert) {
        const studentCode =
          input.studentCode ?? (await generateNextStudentCode(client, input.admissionDate));
        const studentId = await insertStudent(client, input, studentCode, meta.actorUserId);
        await insertEnrollment(client, {
          studentId,
          academicYear: input.academicYear,
          className: input.className,
          sectionName: input.sectionName,
          rollNumber: input.rollNumber ?? null,
          eventType: 'admission',
          effectiveDate: input.admissionDate,
          notes: 'Imported via bulk admission batch',
          recordedBy: meta.actorUserId,
        });
        await insertLifecycleEvent(client, {
          studentId,
          eventType: 'admission',
          effectiveDate: input.admissionDate,
          to: {
            academicYear: input.academicYear,
            className: input.className,
            sectionName: input.sectionName,
            rollNumber: input.rollNumber ?? null,
          },
          notes: 'Bulk import',
          recordedBy: meta.actorUserId,
        });
        importedCount += 1;
      }

      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'students_bulk_imported',
        targetType: 'student_import',
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { importedCount },
      });
    });
  }

  return {
    dryRun,
    totalRows: rows.length,
    validCount,
    duplicateCount,
    invalidCount,
    importedCount,
    results,
  };
}
