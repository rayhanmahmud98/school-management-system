import { z } from 'zod';

export const ACADEMIC_YEAR_STATUSES = ['planned', 'active', 'archived'] as const;
export const RECORD_STATUSES = ['active', 'archived'] as const;
export const SUBJECT_TYPES = ['core', 'elective', 'optional', 'lab', 'activity'] as const;
export const DAYS_OF_WEEK = [0, 1, 2, 3, 4, 5, 6] as const;

export const DAY_LABELS: Record<number, string> = {
  0: 'Sunday',
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
};

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

const timeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:MM 24-hour time format.')
  .transform((val) => val.slice(0, 5));

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((val) => (val && val.length > 0 ? val : null));

// Academic Years
export const createAcademicYearSchema = z
  .object({
    name: z.string().trim().min(2, 'Name is required.').max(80),
    code: z.string().trim().min(2, 'Code is required.').max(30),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    allowOverlap: z.boolean().optional().default(false),
    description: optionalTrimmed(300),
  })
  .refine((data) => data.endDate > data.startDate, {
    path: ['endDate'],
    message: 'End date must be after start date.',
  });

export const updateAcademicYearSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    code: z.string().trim().min(2).max(30).optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    allowOverlap: z.boolean().optional(),
    description: optionalTrimmed(300),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

// Classes
export const createClassSchema = z.object({
  name: z.string().trim().min(1, 'Class name is required.').max(80),
  code: z.string().trim().min(1, 'Class code is required.').max(30),
  displayOrder: z.coerce.number().int().min(0).max(999).default(0),
  capacity: z.coerce.number().int().min(1).max(2000).optional().nullable(),
  description: optionalTrimmed(300),
});

export const updateClassSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    code: z.string().trim().min(1).max(30).optional(),
    displayOrder: z.coerce.number().int().min(0).max(999).optional(),
    capacity: z.coerce.number().int().min(1).max(2000).optional().nullable(),
    description: optionalTrimmed(300),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

// Sections
export const createSectionSchema = z.object({
  classId: z.string().uuid('Select a valid class.'),
  academicYearId: z.string().uuid('Select a valid academic year.'),
  name: z.string().trim().min(1, 'Section name is required.').max(40),
  roomLabel: optionalTrimmed(60),
  capacity: z.coerce.number().int().min(1, 'Capacity must be at least 1.').max(500),
  classTeacherStaffId: z
    .string()
    .uuid()
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const updateSectionSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    roomLabel: optionalTrimmed(60),
    capacity: z.coerce.number().int().min(1).max(500).optional(),
    classTeacherStaffId: z
      .string()
      .uuid()
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null)),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

// Subjects
export const createSubjectSchema = z
  .object({
    name: z.string().trim().min(2, 'Subject name is required.').max(120),
    code: z.string().trim().min(1, 'Subject code is required.').max(30),
    subjectType: z.enum(SUBJECT_TYPES).default('core'),
    description: optionalTrimmed(400),
    fullMarks: z.coerce.number().positive('Full marks must be greater than zero.').max(1000),
    passMarks: z.coerce.number().min(0, 'Pass marks cannot be negative.').max(1000),
    isOptional: z.boolean().optional().default(false),
    applicableClassIds: z.array(z.string().uuid()).optional().default([]),
  })
  .refine((data) => data.passMarks <= data.fullMarks, {
    path: ['passMarks'],
    message: 'Pass marks cannot exceed full marks.',
  });

export const updateSubjectSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    code: z.string().trim().min(1).max(30).optional(),
    subjectType: z.enum(SUBJECT_TYPES).optional(),
    description: optionalTrimmed(400),
    fullMarks: z.coerce.number().positive().max(1000).optional(),
    passMarks: z.coerce.number().min(0).max(1000).optional(),
    isOptional: z.boolean().optional(),
    applicableClassIds: z.array(z.string().uuid()).optional(),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

// Teacher Assignments
export const createTeacherAssignmentSchema = z.object({
  academicYearId: z.string().uuid('Select a valid academic year.'),
  classId: z.string().uuid('Select a valid class.'),
  sectionId: z.string().uuid('Select a valid section.'),
  subjectId: z.string().uuid('Select a valid subject.'),
  staffId: z.string().uuid('Select a valid teacher.'),
  effectiveFrom: isoDateSchema,
  notes: optionalTrimmed(400),
});

export const endTeacherAssignmentSchema = z.object({
  effectiveTo: isoDateSchema,
  notes: optionalTrimmed(400),
});

// Class Routines
export const createRoutinePeriodSchema = z
  .object({
    academicYearId: z.string().uuid('Select a valid academic year.'),
    classId: z.string().uuid('Select a valid class.'),
    sectionId: z.string().uuid('Select a valid section.'),
    dayOfWeek: z.coerce.number().int().min(0).max(6),
    periodNumber: z.coerce.number().int().min(1).max(20),
    startTime: timeSchema,
    endTime: timeSchema,
    subjectId: z.string().uuid('Select a valid subject.'),
    teacherStaffId: z.string().uuid('Select a valid teacher.'),
    room: z.string().trim().min(1, 'Room is required.').max(60),
    notes: optionalTrimmed(300),
  })
  .refine((data) => data.endTime > data.startTime, {
    path: ['endTime'],
    message: 'End time must be after start time.',
  });

export const updateRoutinePeriodSchema = z
  .object({
    dayOfWeek: z.coerce.number().int().min(0).max(6).optional(),
    periodNumber: z.coerce.number().int().min(1).max(20).optional(),
    startTime: timeSchema.optional(),
    endTime: timeSchema.optional(),
    subjectId: z.string().uuid().optional(),
    teacherStaffId: z.string().uuid().optional(),
    room: z.string().trim().min(1).max(60).optional(),
    notes: optionalTrimmed(300),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

export const copyRoutineSchema = z.object({
  academicYearId: z.string().uuid(),
  sourceSectionId: z.string().uuid(),
  sourceDayOfWeek: z.coerce.number().int().min(0).max(6),
  targetSectionId: z.string().uuid(),
  targetDayOfWeek: z.coerce.number().int().min(0).max(6),
});

export const listRoutinesQuerySchema = z.object({
  academicYearId: z.string().uuid().optional(),
  classId: z.string().uuid().optional(),
  sectionId: z.string().uuid().optional(),
  teacherStaffId: z.string().uuid().optional(),
  room: z.string().trim().max(60).optional(),
  dayOfWeek: z.coerce.number().int().min(0).max(6).optional(),
  includeArchived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

// Student Placement Integration
export const assignStudentPlacementSchema = z.object({
  studentId: z.string().uuid('Select a valid student.'),
  academicYearId: z.string().uuid('Select a valid academic year.'),
  classId: z.string().uuid('Select a valid class.'),
  sectionId: z.string().uuid('Select a valid section.'),
  rollNumber: optionalTrimmed(30),
  effectiveDate: isoDateSchema,
  eventType: z
    .enum(['assignment', 'promotion', 'transfer', 'year_transition', 'readmission'])
    .default('assignment'),
  notes: optionalTrimmed(400),
});

export type AcademicYearStatus = (typeof ACADEMIC_YEAR_STATUSES)[number];
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export interface AcademicYearRecord {
  id: string;
  name: string;
  code: string;
  startDate: string;
  endDate: string;
  status: AcademicYearStatus;
  isActive: boolean;
  allowOverlap: boolean;
  description: string | null;
  sectionCount: number;
  enrollmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClassRecord {
  id: string;
  name: string;
  code: string;
  displayOrder: number;
  capacity: number | null;
  description: string | null;
  status: 'active' | 'archived';
  sectionCount: number;
  studentCount: number;
  sections: Array<{
    id: string;
    name: string;
    academicYearName: string;
    status: 'active' | 'archived';
    studentCount: number;
    capacity: number;
  }>;
  createdAt: string;
}

export interface SectionRecord {
  id: string;
  classId: string;
  className: string;
  classCode: string;
  academicYearId: string;
  academicYearName: string;
  name: string;
  roomLabel: string | null;
  capacity: number;
  classTeacherStaffId: string | null;
  classTeacherName: string | null;
  status: 'active' | 'archived';
  enrolledCount: number;
  createdAt: string;
}

export interface SubjectRecord {
  id: string;
  name: string;
  code: string;
  subjectType: SubjectType;
  description: string | null;
  fullMarks: number;
  passMarks: number;
  isOptional: boolean;
  status: 'active' | 'archived';
  applicableClasses: Array<{ id: string; name: string; code: string }>;
  createdAt: string;
}

export interface TeacherAssignmentRecord {
  id: string;
  academicYearId: string;
  academicYearName: string;
  classId: string;
  className: string;
  sectionId: string;
  sectionName: string;
  subjectId: string;
  subjectName: string;
  subjectCode: string;
  staffId: string;
  teacherName: string;
  teacherEmployeeCode: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: 'active' | 'ended';
  notes: string | null;
  createdAt: string;
}

export interface RoutinePeriodRecord {
  id: string;
  academicYearId: string;
  academicYearName: string;
  classId: string;
  className: string;
  sectionId: string;
  sectionName: string;
  dayOfWeek: number;
  periodNumber: number;
  startTime: string;
  endTime: string;
  subjectId: string;
  subjectName: string;
  subjectCode: string;
  teacherStaffId: string;
  teacherName: string;
  teacherEmployeeCode: string;
  room: string;
  status: 'active' | 'archived';
  notes: string | null;
}

export interface EligibleTeacherOption {
  id: string;
  employeeCode: string;
  fullName: string;
  department: string;
  designation: string;
  primarySubject: string | null;
}
