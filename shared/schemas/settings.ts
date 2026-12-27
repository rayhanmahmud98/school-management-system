import { z } from 'zod';

export const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY'] as const;

export const EXPORT_DATASETS = [
  'students',
  'staff',
  'invoices',
  'payments',
  'library-books',
  'attendance',
  'audit-logs',
] as const;

export type ExportDataset = (typeof EXPORT_DATASETS)[number];

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalHttpUrl = z
  .string()
  .trim()
  .max(500)
  .optional()
  .nullable()
  .refine(
    (v) => !v || v.length === 0 || /^https?:\/\//i.test(v),
    'Must start with http:// or https://',
  )
  .transform((v) => (v && v.length > 0 ? v : null));

const optionalEmail = z
  .string()
  .trim()
  .max(160)
  .optional()
  .nullable()
  .refine(
    (v) => !v || v.length === 0 || z.string().email().safeParse(v).success,
    'Provide a valid email address.',
  )
  .transform((v) => (v && v.length > 0 ? v : null));

export const updateSchoolSettingsSchema = z.object({
  schoolName: z.string().trim().min(2, 'School name is required.').max(140),
  schoolCode: optionalTrimmed(40),
  tagline: optionalTrimmed(200),
  address: optionalTrimmed(400),
  phone: optionalTrimmed(40),
  email: optionalEmail,
  website: optionalHttpUrl,
  logoUrl: optionalHttpUrl,
  timezone: z.string().trim().min(2).max(64).default('UTC'),
  currencyCode: z
    .string()
    .trim()
    .length(3, 'Currency code must be 3 letters.')
    .transform((v) => v.toUpperCase()),
  currencySymbol: z.string().trim().min(1).max(6),
  dateFormat: z.enum(DATE_FORMATS).default('YYYY-MM-DD'),
  allowMultipleActiveAcademicYears: z.boolean().default(false),
  reportFooterText: optionalTrimmed(300),
});

export const exportDatasetParamsSchema = z.object({
  dataset: z.enum(EXPORT_DATASETS),
});
