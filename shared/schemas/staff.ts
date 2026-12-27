import { z } from 'zod';
import type { AuditLogRecord } from './admin.ts';

export const staffTypes = [
  'teacher',
  'administrator',
  'support',
  'librarian',
  'accountant',
  'driver',
  'other',
] as const;

export const employmentTypes = ['full_time', 'part_time', 'contract', 'visiting'] as const;

export const employmentStatuses = [
  'active',
  'on_leave',
  'suspended',
  'resigned',
  'terminated',
  'retired',
  'archived',
] as const;

export const staffGenders = ['male', 'female', 'other', 'unspecified'] as const;

export const staffBloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

export const qualificationTypes = [
  'degree',
  'diploma',
  'certification',
  'training',
  'license',
] as const;

export const staffDocumentTypes = [
  'cv_resume',
  'identity_proof',
  'degree_certificate',
  'contract_letter',
  'experience_letter',
  'medical_record',
  'other',
] as const;

export const staffAssignmentEventTypes = ['promotion', 'transfer', 'role_change'] as const;

export const staffDocumentMimeTypes = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const staffPhotoMimeTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const staffTypeSchema = z.enum(staffTypes);
export const employmentTypeSchema = z.enum(employmentTypes);
export const employmentStatusSchema = z.enum(employmentStatuses);
export const staffGenderSchema = z.enum(staffGenders);
export const staffBloodGroupSchema = z.enum(staffBloodGroups);
export const qualificationTypeSchema = z.enum(qualificationTypes);
export const staffDocumentTypeSchema = z.enum(staffDocumentTypes);
export const staffAssignmentEventTypeSchema = z.enum(staffAssignmentEventTypes);

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

const optionalTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalEmailSchema = z
  .string()
  .trim()
  .email('Enter a valid email address.')
  .max(254)
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => (v && v.length > 0 ? v.toLowerCase() : null));

const optionalUuidSchema = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => (v && v.length > 0 ? v : null));

export const staffChildParamsSchema = z.object({
  id: z.string().uuid('Invalid staff ID.'),
  itemId: z.string().uuid('Invalid record ID.'),
});

export const listStaffQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  staffType: staffTypeSchema.optional(),
  department: z.string().trim().max(100).optional(),
  employmentType: employmentTypeSchema.optional(),
  status: employmentStatusSchema.optional(),
  sortBy: z.enum(['fullName', 'employeeCode', 'joiningDate', 'department', 'createdAt']).default('fullName'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(20),
});

export const createStaffSchema = z.object({
  employeeCode: optionalTrimmedString(40),
  userId: optionalUuidSchema,
  staffType: staffTypeSchema,
  fullName: z.string().trim().min(2, 'Full name is required.').max(150),
  email: optionalEmailSchema,
  phone: z.string().trim().min(5, 'Phone number is required.').max(40),
  dateOfBirth: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.')
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : null)),
  gender: staffGenderSchema.default('unspecified'),
  bloodGroup: staffBloodGroupSchema
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : null)),
  nationality: optionalTrimmedString(80),
  presentAddress: z.string().trim().min(3, 'Present address is required.').max(400),
  permanentAddress: z.string().trim().min(3, 'Permanent address is required.').max(400),
  emergencyContactName: optionalTrimmedString(120),
  emergencyContactPhone: optionalTrimmedString(40),
  emergencyContactRelation: optionalTrimmedString(60),
  joiningDate: isoDateSchema,
  employmentType: employmentTypeSchema.default('full_time'),
  department: z.string().trim().min(2, 'Department is required.').max(100),
  designation: z.string().trim().min(2, 'Designation is required.').max(120),
  primarySubject: optionalTrimmedString(120),
  salaryGrade: optionalTrimmedString(60),
  notes: optionalTrimmedString(500),
});

export const updateStaffSchema = z
  .object({
    userId: optionalUuidSchema,
    staffType: staffTypeSchema.optional(),
    fullName: z.string().trim().min(2).max(150).optional(),
    email: optionalEmailSchema,
    phone: z.string().trim().min(5).max(40).optional(),
    dateOfBirth: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.')
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null)),
    gender: staffGenderSchema.optional(),
    bloodGroup: staffBloodGroupSchema
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null)),
    nationality: optionalTrimmedString(80),
    presentAddress: z.string().trim().min(3).max(400).optional(),
    permanentAddress: z.string().trim().min(3).max(400).optional(),
    emergencyContactName: optionalTrimmedString(120),
    emergencyContactPhone: optionalTrimmedString(40),
    emergencyContactRelation: optionalTrimmedString(60),
    primarySubject: optionalTrimmedString(120),
    salaryGrade: optionalTrimmedString(60),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

export const staffAssignmentChangeSchema = z.object({
  eventType: staffAssignmentEventTypeSchema,
  department: z.string().trim().min(2, 'Department is required.').max(100),
  designation: z.string().trim().min(2, 'Designation is required.').max(120),
  employmentType: employmentTypeSchema,
  effectiveDate: isoDateSchema,
  reason: z.string().trim().min(2, 'Reason is required.').max(300),
  notes: optionalTrimmedString(500),
});

export const staffStatusChangeSchema = z.object({
  status: employmentStatusSchema,
  effectiveDate: isoDateSchema,
  reason: z.string().trim().min(2, 'Provide a reason for this status change.').max(300),
  notes: optionalTrimmedString(500),
});

export const createStaffQualificationSchema = z.object({
  qualificationType: qualificationTypeSchema,
  title: z.string().trim().min(2, 'Qualification title is required.').max(160),
  institution: z.string().trim().min(2, 'Institution is required.').max(200),
  fieldOfStudy: optionalTrimmedString(140),
  yearCompleted: z.coerce.number().int().min(1950).max(2100).optional().nullable(),
  gradeOrScore: optionalTrimmedString(60),
  notes: optionalTrimmedString(400),
});

export const uploadStaffPhotoSchema = z.object({
  mimeType: z.enum(staffPhotoMimeTypes),
  contentBase64: z.string().min(16, 'Photo data is required.').max(3_200_000),
});

export const uploadStaffDocumentSchema = z.object({
  documentType: staffDocumentTypeSchema,
  title: z.string().trim().min(2, 'Document title is required.').max(160),
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.enum(staffDocumentMimeTypes),
  contentBase64: z.string().min(8, 'Document file content is required.').max(7_200_000),
  notes: optionalTrimmedString(400),
});

export type StaffType = (typeof staffTypes)[number];
export type EmploymentType = (typeof employmentTypes)[number];
export type EmploymentStatus = (typeof employmentStatuses)[number];
export type StaffGender = (typeof staffGenders)[number];
export type StaffBloodGroup = (typeof staffBloodGroups)[number];
export type QualificationType = (typeof qualificationTypes)[number];
export type StaffDocumentType = (typeof staffDocumentTypes)[number];

export interface StaffListItem {
  id: string;
  employeeCode: string;
  userId: string | null;
  linkedUserEmail: string | null;
  staffType: StaffType;
  fullName: string;
  email: string | null;
  phone: string;
  department: string;
  designation: string;
  employmentType: EmploymentType;
  primarySubject: string | null;
  joiningDate: string;
  employmentStatus: EmploymentStatus;
  isActive: boolean;
  hasPhoto: boolean;
  createdAt: string;
}

export interface StaffDetail {
  id: string;
  employeeCode: string;
  userId: string | null;
  linkedUserEmail: string | null;
  linkedUserName: string | null;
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
  employmentStatus: EmploymentStatus;
  statusReason: string | null;
  isActive: boolean;
  hasPhoto: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StaffEmploymentHistoryItem {
  id: string;
  eventType: string;
  department: string;
  designation: string;
  employmentType: EmploymentType;
  effectiveDate: string;
  endedDate: string | null;
  isCurrent: boolean;
  reason: string | null;
  notes: string | null;
  recordedByName: string | null;
  createdAt: string;
}

export interface StaffQualificationItem {
  id: string;
  qualificationType: QualificationType;
  title: string;
  institution: string;
  fieldOfStudy: string | null;
  yearCompleted: number | null;
  gradeOrScore: string | null;
  notes: string | null;
  createdAt: string;
}

export interface StaffDocumentItem {
  id: string;
  documentType: StaffDocumentType;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  notes: string | null;
  uploadedByName: string | null;
  createdAt: string;
}

export interface StaffLinkableUser {
  id: string;
  fullName: string;
  email: string;
  role: string;
}

export interface StaffFilterOptions {
  departments: string[];
  staffTypes: StaffType[];
  employmentTypes: EmploymentType[];
  statuses: EmploymentStatus[];
}

export interface StaffDetailProfile {
  staff: StaffDetail;
  employmentHistory: StaffEmploymentHistoryItem[];
  qualifications: StaffQualificationItem[];
  documents: StaffDocumentItem[];
  auditActivity: AuditLogRecord[];
  upcomingModules: {
    academicAssignments: { implemented: false; moduleName: string; reason: string };
    attendance: { implemented: false; moduleName: string; reason: string };
    payroll: { implemented: false; moduleName: string; reason: string };
  };
}
