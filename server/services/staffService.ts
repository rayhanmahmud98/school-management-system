import type {
  EmploymentStatus,
  EmploymentType,
  StaffBloodGroup,
  StaffDetail,
  StaffDetailProfile,
  StaffGender,
  StaffType,
} from '../../shared/schemas/staff.ts';
import { withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  closeCurrentEmploymentHistory,
  generateNextEmployeeCode,
  getStaffDetailById,
  insertEmploymentHistory,
  insertStaffMember,
  listEmploymentHistory,
  listStaffAuditLogs,
  listStaffDocuments,
  listStaffQualifications,
  updateStaffAssignmentColumns,
  updateStaffProfileFields,
  updateStaffStatusColumns,
} from '../repositories/staffRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

export interface StaffRequestMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export async function registerStaffMember(
  input: {
    employeeCode: string | null;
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
    notes: string | null;
  },
  meta: StaffRequestMeta,
): Promise<StaffDetail> {
  return withTransaction(async (client) => {
    const employeeCode =
      input.employeeCode ?? (await generateNextEmployeeCode(client, input.joiningDate));

    const staffId = await insertStaffMember(client, {
      ...input,
      employeeCode,
      actorUserId: meta.actorUserId,
    });

    await insertEmploymentHistory(client, {
      staffId,
      eventType: 'hired',
      department: input.department,
      designation: input.designation,
      employmentType: input.employmentType,
      effectiveDate: input.joiningDate,
      isCurrent: true,
      reason: 'Initial onboarding',
      notes: input.notes ?? null,
      recordedBy: meta.actorUserId,
    });

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'staff_registered',
      targetType: 'staff',
      targetId: staffId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        employeeCode,
        staffType: input.staffType,
        department: input.department,
        designation: input.designation,
      },
    });

    const created = await getStaffDetailById(staffId, client);
    if (!created) {
      throw new AppError(500, 'STAFF_READ_FAILED', 'Unable to load newly registered staff record.');
    }
    return created;
  });
}

export async function editStaffProfile(
  staffId: string,
  fields: Record<string, unknown>,
  meta: StaffRequestMeta,
): Promise<StaffDetail> {
  return withTransaction(async (client) => {
    const existing = await getStaffDetailById(staffId, client);
    if (!existing) {
      throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found.');
    }

    await updateStaffProfileFields(client, staffId, fields, meta.actorUserId);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'staff_updated',
      targetType: 'staff',
      targetId: staffId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { updatedFields: Object.keys(fields) },
    });

    return (await getStaffDetailById(staffId, client))!;
  });
}

export async function recordStaffAssignmentChange(
  staffId: string,
  input: {
    eventType: 'promotion' | 'transfer' | 'role_change';
    department: string;
    designation: string;
    employmentType: EmploymentType;
    effectiveDate: string;
    reason: string;
    notes: string | null;
  },
  meta: StaffRequestMeta,
): Promise<StaffDetail> {
  return withTransaction(async (client) => {
    const existing = await getStaffDetailById(staffId, client);
    if (!existing) {
      throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found.');
    }
    if (['resigned', 'terminated', 'retired', 'archived'].includes(existing.employmentStatus)) {
      throw new AppError(
        409,
        'STAFF_INACTIVE_STATUS',
        `Cannot record ${input.eventType.replace('_', ' ')} while staff status is "${existing.employmentStatus}". Reinstate the staff member first.`,
      );
    }

    await closeCurrentEmploymentHistory(client, staffId, input.effectiveDate);

    await insertEmploymentHistory(client, {
      staffId,
      eventType: input.eventType,
      department: input.department,
      designation: input.designation,
      employmentType: input.employmentType,
      effectiveDate: input.effectiveDate,
      isCurrent: true,
      reason: input.reason,
      notes: input.notes ?? null,
      recordedBy: meta.actorUserId,
    });

    await updateStaffAssignmentColumns(client, staffId, {
      department: input.department,
      designation: input.designation,
      employmentType: input.employmentType,
      actorUserId: meta.actorUserId,
    });

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `staff_${input.eventType}`,
      targetType: 'staff',
      targetId: staffId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        fromDepartment: existing.department,
        fromDesignation: existing.designation,
        toDepartment: input.department,
        toDesignation: input.designation,
        reason: input.reason,
      },
    });

    return (await getStaffDetailById(staffId, client))!;
  });
}

export async function changeStaffStatus(
  staffId: string,
  input: {
    status: EmploymentStatus;
    effectiveDate: string;
    reason: string;
    notes: string | null;
  },
  meta: StaffRequestMeta,
): Promise<StaffDetail> {
  return withTransaction(async (client) => {
    const existing = await getStaffDetailById(staffId, client);
    if (!existing) {
      throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found.');
    }
    if (existing.employmentStatus === input.status) {
      throw new AppError(
        409,
        'STAFF_STATUS_UNCHANGED',
        `Staff member is already marked as "${input.status}".`,
      );
    }

    const isActive = input.status === 'active';
    const historyEventType = input.status === 'active' ? 'reinstated' : input.status;

    await closeCurrentEmploymentHistory(client, staffId, input.effectiveDate);

    await insertEmploymentHistory(client, {
      staffId,
      eventType: historyEventType,
      department: existing.department,
      designation: existing.designation,
      employmentType: existing.employmentType,
      effectiveDate: input.effectiveDate,
      isCurrent: true,
      reason: input.reason,
      notes: input.notes ?? null,
      recordedBy: meta.actorUserId,
    });

    await updateStaffStatusColumns(client, staffId, {
      status: input.status,
      isActive,
      reason: input.reason,
      actorUserId: meta.actorUserId,
    });

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `staff_status_${historyEventType}`,
      targetType: 'staff',
      targetId: staffId,
      severity: isActive ? 'info' : 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        previousStatus: existing.employmentStatus,
        nextStatus: input.status,
        reason: input.reason,
      },
    });

    return (await getStaffDetailById(staffId, client))!;
  });
}

export async function getStaffDetailProfile(staffId: string): Promise<StaffDetailProfile> {
  const staff = await getStaffDetailById(staffId);
  if (!staff) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found.');
  }

  const [employmentHistory, qualifications, documents, auditActivity] = await Promise.all([
    listEmploymentHistory(staffId),
    listStaffQualifications(staffId),
    listStaffDocuments(staffId),
    listStaffAuditLogs(staffId),
  ]);

  return {
    staff,
    employmentHistory,
    qualifications,
    documents,
    auditActivity,
    upcomingModules: {
      academicAssignments: {
        implemented: false,
        moduleName: 'Academic Years, Classes, Subjects & Routines',
        reason: 'Teaching assignments and class routines will be connected once Module 4 is implemented.',
      },
      attendance: {
        implemented: false,
        moduleName: 'Student & Staff Attendance',
        reason: 'Daily staff attendance records will appear here once Module 5 is implemented.',
      },
      payroll: {
        implemented: false,
        moduleName: 'Fees & Finance Management',
        reason: 'Staff salary disbursements and payroll history will appear here once Module 7 is implemented.',
      },
    },
  };
}
