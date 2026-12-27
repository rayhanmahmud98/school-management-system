import { z } from 'zod';

export const ROUNDING_MODES = ['none', 'half_up', 'floor', 'ceil'] as const;
export const COMPONENT_TYPES = ['written', 'mcq', 'practical', 'oral', 'assignment', 'other'] as const;
export const MARK_ENTRY_STATUSES = ['present', 'absent', 'exempted'] as const;
export const EXAM_STATUSES = ['draft', 'marks_submitted', 'reviewed', 'published', 'archived'] as const;

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

const timeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:MM 24-hour time.')
  .transform((v) => v.slice(0, 5));

export const createGradingScaleSchema = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().min(2).max(30),
  roundingMode: z.enum(ROUNDING_MODES).default('half_up'),
  roundingDecimals: z.coerce.number().int().min(0).max(4).default(2),
  gpaScale: z.coerce.number().positive().max(10).default(5),
  description: z.string().trim().max(300).optional().nullable(),
  isDefault: z.boolean().optional().default(false),
  bands: z
    .array(
      z
        .object({
          gradeLabel: z.string().trim().min(1).max(12),
          minPercent: z.coerce.number().min(0).max(100),
          maxPercent: z.coerce.number().min(0).max(100),
          gradePoint: z.coerce.number().min(0).max(10),
          isPass: z.boolean().default(true),
        })
        .refine((b) => b.maxPercent >= b.minPercent, {
          message: 'Max percent must be >= min percent.',
        }),
    )
    .min(1, 'Provide at least one grade band.'),
});

export const createExamTypeSchema = z.object({
  name: z.string().trim().min(2).max(80),
  code: z.string().trim().min(2).max(30),
  description: z.string().trim().max(300).optional().nullable(),
});

export const createExaminationSchema = z
  .object({
    academicYearId: z.string().uuid(),
    examTypeId: z.string().uuid(),
    gradingScaleId: z.string().uuid(),
    name: z.string().trim().min(2).max(120),
    code: z.string().trim().min(2).max(30),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    instructions: z.string().trim().max(1000).optional().nullable(),
    includeMeritRank: z.boolean().optional().default(true),
    sectionIds: z.array(z.string().uuid()).min(1, 'Select at least one applicable section.'),
  })
  .refine((d) => d.endDate >= d.startDate, {
    path: ['endDate'],
    message: 'End date must be on or after start date.',
  });

export const updateExaminationSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    instructions: z.string().trim().max(1000).optional().nullable(),
    includeMeritRank: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Provide at least one field to update.',
  });

export const createExamScheduleSchema = z
  .object({
    examinationId: z.string().uuid(),
    classId: z.string().uuid(),
    sectionId: z.string().uuid(),
    subjectId: z.string().uuid(),
    examDate: isoDateSchema,
    startTime: timeSchema,
    endTime: timeSchema,
    room: z.string().trim().min(1).max(60),
    invigilatorStaffId: z
      .string()
      .uuid()
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((v) => (v && v.length > 0 ? v : null)),
    notes: z.string().trim().max(300).optional().nullable(),
  })
  .refine((d) => d.endTime > d.startTime, {
    path: ['endTime'],
    message: 'End time must be after start time.',
  });

export const createComponentSchema = z
  .object({
    examinationId: z.string().uuid(),
    subjectId: z.string().uuid(),
    componentName: z.string().trim().min(1).max(60),
    componentType: z.enum(COMPONENT_TYPES),
    fullMarks: z.coerce.number().positive().max(1000),
    passMarks: z.coerce.number().min(0).max(1000),
    weightPercent: z.coerce.number().positive().max(100).default(100),
    displayOrder: z.coerce.number().int().min(0).max(99).default(0),
  })
  .refine((c) => c.passMarks <= c.fullMarks, {
    path: ['passMarks'],
    message: 'Pass marks cannot exceed full marks.',
  });

export const saveMarksBatchSchema = z.object({
  examinationId: z.string().uuid(),
  sectionId: z.string().uuid(),
  subjectId: z.string().uuid(),
  submit: z.boolean().optional().default(false),
  entries: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        componentId: z.string().uuid(),
        entryStatus: z.enum(MARK_ENTRY_STATUSES),
        marksObtained: z.coerce.number().min(0).max(1000).optional().nullable(),
        remarks: z.string().trim().max(240).optional().nullable(),
      }),
    )
    .min(1),
});

export const correctMarkSchema = z.object({
  entryStatus: z.enum(MARK_ENTRY_STATUSES),
  marksObtained: z.coerce.number().min(0).max(1000).optional().nullable(),
  reason: z.string().trim().min(3, 'Provide a reason for this correction.').max(400),
});

export const publishActionSchema = z.object({
  notes: z.string().trim().max(400).optional().nullable(),
});

export type RoundingMode = (typeof ROUNDING_MODES)[number];
export type MarkEntryStatus = (typeof MARK_ENTRY_STATUSES)[number];
export type ExamStatus = (typeof EXAM_STATUSES)[number];

export interface GradingBand {
  gradeLabel: string;
  minPercent: number;
  maxPercent: number;
  gradePoint: number;
  isPass: boolean;
}

export interface GradingPolicy {
  roundingMode: RoundingMode;
  roundingDecimals: number;
  gpaScale: number;
  bands: GradingBand[];
}
