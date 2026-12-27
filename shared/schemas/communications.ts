import { z } from 'zod';

export const ANNOUNCEMENT_CATEGORIES = [
  'general',
  'academic',
  'examination',
  'finance',
  'event',
  'urgent',
  'holiday',
] as const;

export const ANNOUNCEMENT_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const AUDIENCE_TYPES = ['all_school', 'role', 'academic_year', 'class', 'section'] as const;
export const ROLE_CODES = ['admin', 'principal', 'teacher', 'accountant', 'staff', 'student', 'parent'] as const;

export const CALENDAR_CATEGORIES = [
  'academic',
  'holiday',
  'closure',
  'exam',
  'parent_meeting',
  'activity',
  'sports',
  'deadline',
  'event',
] as const;

export const CALENDAR_SCOPES = [
  'all_school',
  'staff_only',
  'teachers_only',
  'students_parents',
  'class_section',
] as const;

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalUuid = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => (v && v.length > 0 ? v : null));

export const audienceSchema = z.object({
  audienceType: z.enum(AUDIENCE_TYPES),
  roleCode: z.enum(ROLE_CODES).optional().nullable(),
  academicYearId: optionalUuid,
  classId: optionalUuid,
  sectionId: optionalUuid,
});

export const createAnnouncementSchema = z.object({
  title: z.string().trim().min(2).max(160),
  content: z.string().trim().min(2).max(8000),
  category: z.enum(ANNOUNCEMENT_CATEGORIES).default('general'),
  priority: z.enum(ANNOUNCEMENT_PRIORITIES).default('normal'),
  expiresAt: z.string().trim().optional().nullable().transform((v) => (v && v.length > 0 ? v : null)),
  audiences: z
    .array(audienceSchema)
    .min(1)
    .default([
      {
        audienceType: 'all_school',
        roleCode: null,
        academicYearId: null,
        classId: null,
        sectionId: null,
      },
    ]),
});

export const updateAnnouncementSchema = createAnnouncementSchema.partial();

export const scheduleAnnouncementSchema = z.object({
  scheduledFor: z.string().trim().min(10, 'Provide a valid ISO date/time.'),
});

export const createCalendarEventSchema = z
  .object({
    title: z.string().trim().min(2).max(160),
    description: optionalTrimmed(1000),
    category: z.enum(CALENDAR_CATEGORIES).default('event'),
    startAt: z.string().trim().min(10),
    endAt: z.string().trim().min(10),
    isAllDay: z.boolean().default(false),
    location: optionalTrimmed(160),
    academicYearId: optionalUuid,
    classId: optionalUuid,
    sectionId: optionalUuid,
    audienceScope: z.enum(CALENDAR_SCOPES).default('all_school'),
  })
  .refine((d) => Date.parse(d.endAt) >= Date.parse(d.startAt), {
    path: ['endAt'],
    message: 'Event end date/time must be on or after start date/time.',
  });

export const dispatchExternalSchema = z.object({
  channel: z.enum(['email', 'sms']),
});
