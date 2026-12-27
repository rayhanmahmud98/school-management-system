import { z } from 'zod';

export const COPY_STATUSES = [
  'available',
  'issued',
  'reserved',
  'lost',
  'damaged',
  'under_maintenance',
] as const;

export const BORROWER_TYPES = ['student', 'staff'] as const;
export const RETURN_OUTCOMES = ['returned', 'lost', 'damaged'] as const;
export const FINE_TYPES = ['late_return', 'lost_book', 'damage'] as const;
export const FINE_STATUSES = ['assessed', 'waived', 'invoiced', 'settled'] as const;

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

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

const optionalSafeUrl = z
  .string()
  .trim()
  .max(500)
  .optional()
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : null))
  .refine(
    (v) => v === null || /^https?:\/\//i.test(v),
    'Cover image URL must start with http:// or https://',
  );

export const updateLibrarySettingsSchema = z.object({
  libraryName: z.string().trim().min(2).max(120),
  openingHours: optionalTrimmed(160),
  contactEmail: z
    .string()
    .trim()
    .email()
    .max(160)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : null)),
  contactPhone: optionalTrimmed(40),
  studentMaxBooks: z.coerce.number().int().min(0).max(50),
  staffMaxBooks: z.coerce.number().int().min(0).max(50),
  studentLoanDays: z.coerce.number().int().min(1).max(365),
  staffLoanDays: z.coerce.number().int().min(1).max(365),
  maxRenewals: z.coerce.number().int().min(0).max(20),
  gracePeriodDays: z.coerce.number().int().min(0).max(30),
  dailyLateFee: z.coerce.number().min(0).max(100000),
  maxLateFee: z.coerce.number().min(0).max(1000000),
  defaultLostCharge: z.coerce.number().min(0).max(1000000),
  defaultDamageCharge: z.coerce.number().min(0).max(1000000),
  blockOnOverdue: z.boolean(),
  reservationHoldDays: z.coerce.number().int().min(1).max(30),
});

export const createLibraryCategorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  code: z.string().trim().min(2).max(30),
  description: optionalTrimmed(300),
});

export const createLibraryAuthorSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  biography: optionalTrimmed(500),
});

export const createLibraryPublisherSchema = z.object({
  name: z.string().trim().min(2).max(120),
  website: optionalSafeUrl,
});

export const createLibraryLanguageSchema = z.object({
  name: z.string().trim().min(2).max(60),
  code: z.string().trim().min(2).max(16),
});

export const createLibraryLocationSchema = z.object({
  name: z.string().trim().min(2).max(80),
  shelfCode: z.string().trim().min(1).max(40),
  floorLabel: optionalTrimmed(40),
  description: optionalTrimmed(300),
});

export const createBookSchema = z.object({
  title: z.string().trim().min(1).max(200),
  isbn: optionalTrimmed(32),
  authorId: optionalUuid,
  publisherId: optionalUuid,
  categoryId: optionalUuid,
  languageId: optionalUuid,
  edition: optionalTrimmed(60),
  publicationYear: z.coerce
    .number()
    .int()
    .min(1400)
    .max(2100)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (typeof v === 'number' && !Number.isNaN(v) ? v : null)),
  description: optionalTrimmed(1000),
  coverImageUrl: optionalSafeUrl,
  defaultLocationId: optionalUuid,
});

export const bulkImportBooksSchema = z.object({
  books: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        isbn: optionalTrimmed(32),
        edition: optionalTrimmed(60),
        publicationYear: z.coerce.number().int().min(1400).max(2100).optional().nullable(),
        description: optionalTrimmed(500),
        accessionNumber: optionalTrimmed(60),
      }),
    )
    .min(1)
    .max(200),
});

export const listBooksQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  categoryId: z.string().uuid().optional(),
  authorId: z.string().uuid().optional(),
  languageId: z.string().uuid().optional(),
  includeArchived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  sortBy: z.enum(['title', 'publication_year', 'created_at']).default('title'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const createCopySchema = z.object({
  bookId: z.string().uuid(),
  accessionNumber: z.string().trim().min(2).max(60),
  locationId: optionalUuid,
  purchaseDate: isoDateSchema.optional().nullable().or(z.literal('')).transform((v) => (v && v.length > 0 ? v : null)),
  purchasePrice: z.coerce.number().min(0).max(1000000).optional().nullable(),
  conditionNotes: optionalTrimmed(300),
});

export const adjustCopySchema = z.object({
  actionType: z.enum(['status_change', 'shelf_transfer']),
  newStatus: z.enum(COPY_STATUSES).optional(),
  newLocationId: optionalUuid,
  reason: z.string().trim().min(3, 'Provide an audit reason for this adjustment.').max(300),
});

export const issueBookSchema = z
  .object({
    copyId: z.string().uuid(),
    borrowerType: z.enum(BORROWER_TYPES),
    studentId: optionalUuid,
    staffId: optionalUuid,
    issueDate: isoDateSchema,
    dueDate: isoDateSchema.optional(),
    notes: optionalTrimmed(300),
  })
  .refine(
    (d) =>
      (d.borrowerType === 'student' && Boolean(d.studentId) && !d.staffId) ||
      (d.borrowerType === 'staff' && Boolean(d.staffId) && !d.studentId),
    { message: 'Select exactly one student or staff borrower matching borrowerType.' },
  );

export const returnBookSchema = z.object({
  returnDate: isoDateSchema,
  outcome: z.enum(RETURN_OUTCOMES).default('returned'),
  returnCondition: optionalTrimmed(120),
  damageCharge: z.coerce.number().min(0).max(1000000).optional(),
  remarks: optionalTrimmed(300),
});

export const renewLoanSchema = z.object({
  reason: optionalTrimmed(240),
});

export const createReservationSchema = z
  .object({
    bookId: z.string().uuid(),
    borrowerType: z.enum(BORROWER_TYPES),
    studentId: optionalUuid,
    staffId: optionalUuid,
    notes: optionalTrimmed(300),
  })
  .refine(
    (d) =>
      (d.borrowerType === 'student' && Boolean(d.studentId) && !d.staffId) ||
      (d.borrowerType === 'staff' && Boolean(d.staffId) && !d.studentId),
    { message: 'Select exactly one student or staff borrower.' },
  );

export const waiveFineSchema = z.object({
  amount: z.coerce.number().positive(),
  reason: z.string().trim().min(3, 'Provide a reason for waiving this fine.').max(300),
});

export const invoiceFineSchema = z.object({
  dueDate: isoDateSchema,
});

export type CopyStatus = (typeof COPY_STATUSES)[number];
export type BorrowerType = (typeof BORROWER_TYPES)[number];
