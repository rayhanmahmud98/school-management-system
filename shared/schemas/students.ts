import { z } from 'zod';
import type { AuditLogRecord } from './admin.ts';

export const STUDENT_GENDERS = ['male', 'female', 'other', 'unspecified'] as const;
export type StudentGender = (typeof STUDENT_GENDERS)[number];

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

export const STUDENT_STATUSES = [
  'active',
  'inactive',
  'withdrawn',
  'graduated',
  'archived',
] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

export const GUARDIAN_RELATIONSHIPS = [
  'father',
  'mother',
  'legal_guardian',
  'grandparent',
  'sibling',
  'uncle_aunt',
  'other',
] as const;
export type GuardianRelationship = (typeof GUARDIAN_RELATIONSHIPS)[number];

export const DOCUMENT_TYPES = [
  'birth_certificate',
  'transfer_certificate',
  'photograph',
  'identity_proof',
  'medical_record',
  'academic_transcript',
  'other',
] as const;
export type StudentDocumentType = (typeof DOCUMENT_TYPES)[number];

export const ALLOWED_DOCUMENT_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const ALLOWED_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const ENROLLMENT_EVENT_TYPES = [
  'admission',
  'assignment',
  'promotion',
  'transfer',
  'year_transition',
  'readmission',
] as const;
export type EnrollmentEventType = (typeof ENROLLMENT_EVENT_TYPES)[number];

export const LIFECYCLE_EVENT_TYPES = [
  'admission',
  'assignment',
  'promotion',
  'transfer',
  'year_transition',
  'withdrawal',
  'graduation',
  'readmission',
  'activated',
  'deactivated',
  'archived',
] as const;
export type LifecycleEventType = (typeof LIFECYCLE_EVENT_TYPES)[number];

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.')
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Enter a valid calendar date.');

const safePhotoUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((val) => {
    if (!val) return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }, 'Photo URL must use http:// or https://.')
  .optional()
  .nullable()
  .transform((val) => (val && val.length > 0 ? val : null));

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((val) => (val && val.length > 0 ? val : null));

export const studentRegistrationSchema = z.object({
  studentCode: z
    .string()
    .trim()
    .max(40, 'Student ID is too long.')
    .regex(/^[A-Za-z0-9\-_]*$/, 'Use letters, numbers, hyphens, or underscores.')
    .optional()
    .nullable()
    .transform((val) => (val && val.length > 0 ? val : null)),
  admissionNumber: z
    .string()
    .trim()
    .min(2, 'Admission number is required.')
    .max(60, 'Admission number is too long.'),
  fullName: z.string().trim().min(2, 'Full name is required.').max(140),
  photoUrl: safePhotoUrlSchema,
  dateOfBirth: isoDateSchema,
  gender: z.enum(STUDENT_GENDERS),
  bloodGroup: z
    .enum(BLOOD_GROUPS)
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
  nationality: z.string().trim().min(2, 'Nationality is required.').max(80),
  presentAddress: z.string().trim().min(4, 'Present address is required.').max(400),
  permanentAddress: z.string().trim().min(4, 'Permanent address is required.').max(400),
  admissionDate: isoDateSchema,
  previousSchool: optionalTrimmed(160),
  academicYear: z.string().trim().min(4, 'Academic year is required.').max(30),
  className: z.string().trim().min(1, 'Class is required.').max(60),
  sectionName: z.string().trim().min(1, 'Section is required.').max(40),
  rollNumber: optionalTrimmed(30),
});

export type StudentRegistrationInput = z.infer<typeof studentRegistrationSchema>;

export const updateStudentSchema = z
  .object({
    admissionNumber: z.string().trim().min(2).max(60).optional(),
    fullName: z.string().trim().min(2).max(140).optional(),
    photoUrl: safePhotoUrlSchema,
    dateOfBirth: isoDateSchema.optional(),
    gender: z.enum(STUDENT_GENDERS).optional(),
    bloodGroup: z
      .enum(BLOOD_GROUPS)
      .optional()
      .nullable()
      .or(z.literal('').transform(() => null)),
    nationality: z.string().trim().min(2).max(80).optional(),
    presentAddress: z.string().trim().min(4).max(400).optional(),
    permanentAddress: z.string().trim().min(4).max(400).optional(),
    admissionDate: isoDateSchema.optional(),
    previousSchool: optionalTrimmed(160),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Provide at least one field to update.',
  });

export type UpdateStudentInput = z.infer<typeof updateStudentSchema>;

export const studentStatusChangeSchema = z.object({
  status: z.enum(['active', 'inactive', 'archived']),
  reason: z.string().trim().max(240).optional(),
});

export type StudentStatusChangeInput = z.infer<typeof studentStatusChangeSchema>;

export const listStudentsQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(''),
  status: z.enum([...STUDENT_STATUSES, 'all'] as const).optional().default('all'),
  academicYear: z.string().trim().max(30).optional().default(''),
  className: z.string().trim().max(60).optional().default(''),
  sectionName: z.string().trim().max(40).optional().default(''),
  gender: z.enum([...STUDENT_GENDERS, 'all'] as const).optional().default('all'),
  sortBy: z
    .enum(['createdAt', 'fullName', 'admissionNumber', 'studentCode', 'admissionDate', 'className'])
    .optional()
    .default('createdAt'),
  sortDir: z.enum(['asc', 'desc']).optional().default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListStudentsQuery = z.infer<typeof listStudentsQuerySchema>;

export const placementActionSchema = z.object({
  academicYear: z.string().trim().min(4, 'Academic year is required.').max(30),
  className: z.string().trim().min(1, 'Class is required.').max(60),
  sectionName: z.string().trim().min(1, 'Section is required.').max(40),
  rollNumber: optionalTrimmed(30),
  effectiveDate: isoDateSchema,
  notes: optionalTrimmed(400),
});

export type PlacementActionInput = z.infer<typeof placementActionSchema>;

export const withdrawalOrGraduationSchema = z.object({
  effectiveDate: isoDateSchema,
  reason: z.string().trim().min(3, 'Provide a reason for this action.').max(300),
  notes: optionalTrimmed(400),
});

export type WithdrawalOrGraduationInput = z.infer<typeof withdrawalOrGraduationSchema>;

export const guardianFieldsSchema = z.object({
  fullName: z.string().trim().min(2, 'Guardian name is required.').max(140),
  phone: z
    .string()
    .trim()
    .min(5, 'Phone number is required.')
    .max(32)
    .regex(/^[+0-9()\-\s]+$/, 'Enter a valid phone number.'),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Enter a valid email address.')
    .max(255)
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
  occupation: optionalTrimmed(120),
  address: z.string().trim().min(4, 'Address is required.').max(400),
});

export type GuardianInput = z.infer<typeof guardianFieldsSchema>;

export const updateGuardianSchema = guardianFieldsSchema
  .partial()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Provide at least one field to update.',
  });

export const linkGuardianSchema = z.object({
  guardianId: z.string().uuid('Select a valid guardian.').optional(),
  guardian: guardianFieldsSchema.optional(),
  relationship: z.enum(GUARDIAN_RELATIONSHIPS),
  isEmergencyContact: z.boolean().optional().default(false),
  isPrimary: z.boolean().optional().default(false),
  authorizedPickup: z.boolean().optional().default(false),
}).refine((data) => Boolean(data.guardianId) !== Boolean(data.guardian), {
  message: 'Provide either an existing guardian ID or new guardian details.',
});

export type LinkGuardianInput = z.infer<typeof linkGuardianSchema>;

export const updateGuardianLinkSchema = z.object({
  relationship: z.enum(GUARDIAN_RELATIONSHIPS).optional(),
  isEmergencyContact: z.boolean().optional(),
  isPrimary: z.boolean().optional(),
  authorizedPickup: z.boolean().optional(),
});

export const listGuardiansQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListGuardiansQuery = z.infer<typeof listGuardiansQuerySchema>;

export const bulkImportStudentsSchema = z.object({
  dryRun: z.boolean().optional().default(true),
  rows: z.array(z.record(z.string(), z.unknown())).min(1, 'Provide at least one row.').max(200),
});

export const uploadStudentPhotoSchema = z.object({
  mimeType: z.enum(ALLOWED_PHOTO_MIMES),
  contentBase64: z.string().min(10, 'Image payload is required.').max(3_200_000),
});

export const uploadStudentDocumentSchema = z.object({
  documentType: z.enum(DOCUMENT_TYPES),
  title: z.string().trim().min(2, 'Document title is required.').max(140),
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.enum(ALLOWED_DOCUMENT_MIMES),
  contentBase64: z.string().min(10, 'File payload is required.').max(7_500_000),
  notes: optionalTrimmed(300),
});

export const studentGuardianParamsSchema = z.object({
  id: z.string().uuid('Invalid student identifier.'),
  linkId: z.string().uuid('Invalid guardian link identifier.'),
});

export const studentDocumentParamsSchema = z.object({
  id: z.string().uuid('Invalid student identifier.'),
  documentId: z.string().uuid('Invalid document identifier.'),
});

export interface StudentEnrollmentRecord {
  id: string;
  studentId: string;
  academicYear: string;
  className: string;
  sectionName: string;
  rollNumber: string | null;
  eventType: EnrollmentEventType;
  isCurrent: boolean;
  effectiveDate: string;
  endedDate: string | null;
  notes: string | null;
  recordedByName: string | null;
  createdAt: string;
}

export interface StudentLifecycleEventRecord {
  id: string;
  studentId: string;
  eventType: LifecycleEventType;
  effectiveDate: string;
  fromAcademicYear: string | null;
  fromClass: string | null;
  fromSection: string | null;
  fromRoll: string | null;
  toAcademicYear: string | null;
  toClass: string | null;
  toSection: string | null;
  toRoll: string | null;
  reason: string | null;
  notes: string | null;
  recordedByName: string | null;
  createdAt: string;
}

export interface GuardianRecord {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  occupation: string | null;
  address: string;
  linkedStudentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface StudentGuardianLinkRecord {
  linkId: string;
  guardianId: string;
  fullName: string;
  phone: string;
  email: string | null;
  occupation: string | null;
  address: string;
  relationship: GuardianRelationship;
  isEmergencyContact: boolean;
  isPrimary: boolean;
  authorizedPickup: boolean;
  createdAt: string;
}

export interface StudentDocumentRecord {
  id: string;
  studentId: string;
  documentType: StudentDocumentType;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  notes: string | null;
  uploadedByName: string | null;
  createdAt: string;
}

export interface StudentListRecord {
  id: string;
  studentCode: string;
  admissionNumber: string;
  fullName: string;
  photoUrl: string | null;
  hasUploadedPhoto: boolean;
  dateOfBirth: string;
  gender: StudentGender;
  bloodGroup: BloodGroup | null;
  nationality: string;
  admissionDate: string;
  status: StudentStatus;
  isActive: boolean;
  academicYear: string | null;
  className: string | null;
  sectionName: string | null;
  rollNumber: string | null;
  primaryGuardianName: string | null;
  primaryGuardianPhone: string | null;
  createdAt: string;
}

export interface StudentDetailRecord {
  id: string;
  studentCode: string;
  admissionNumber: string;
  fullName: string;
  photoUrl: string | null;
  hasUploadedPhoto: boolean;
  dateOfBirth: string;
  gender: StudentGender;
  bloodGroup: BloodGroup | null;
  nationality: string;
  presentAddress: string;
  permanentAddress: string;
  admissionDate: string;
  previousSchool: string | null;
  status: StudentStatus;
  statusReason: string | null;
  isActive: boolean;
  currentPlacement: StudentEnrollmentRecord | null;
  createdAt: string;
  updatedAt: string;
}

export interface Student360Profile {
  student: StudentDetailRecord;
  guardians: StudentGuardianLinkRecord[];
  enrollmentHistory: StudentEnrollmentRecord[];
  lifecycleHistory: StudentLifecycleEventRecord[];
  documents: StudentDocumentRecord[];
  auditLogs: AuditLogRecord[];
}

export interface StudentFilterOptions {
  academicYears: string[];
  classes: string[];
  sections: string[];
}

export interface BulkImportRowResult {
  rowNumber: number;
  admissionNumber: string;
  fullName: string;
  status: 'valid' | 'duplicate' | 'invalid';
  errors: string[];
}

export interface BulkImportResponse {
  dryRun: boolean;
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  importedCount: number;
  results: BulkImportRowResult[];
}
