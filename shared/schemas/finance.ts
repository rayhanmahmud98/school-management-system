import { z } from 'zod';

export const FEE_FREQUENCIES = ['monthly', 'term', 'annual', 'one_time'] as const;
export const INVOICE_STATUSES = ['unpaid', 'partial', 'paid', 'overdue', 'cancelled'] as const;
export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other'] as const;
export const WAIVER_TYPES = ['scholarship', 'discount', 'sibling', 'hardship', 'other'] as const;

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

export const createFeeCategorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  code: z.string().trim().min(2).max(30),
  frequency: z.enum(FEE_FREQUENCIES).default('monthly'),
  description: optionalTrimmed(300),
});

export const createFeeStructureSchema = z.object({
  academicYearId: z.string().uuid(),
  classId: z.string().uuid(),
  categoryId: z.string().uuid(),
  amount: z.coerce.number().positive('Amount must be greater than zero.').max(10000000),
  dueDay: z.coerce.number().int().min(1).max(28).default(10),
  description: optionalTrimmed(300),
});

export const createSingleInvoiceSchema = z
  .object({
    studentId: z.string().uuid(),
    academicYearId: z.string().uuid(),
    billingPeriod: z.string().trim().min(2).max(60),
    issueDate: isoDateSchema,
    dueDate: isoDateSchema,
    notes: optionalTrimmed(400),
    items: z
      .array(
        z.object({
          categoryId: z.string().uuid().optional().nullable(),
          description: z.string().trim().min(2).max(160),
          amount: z.coerce.number().positive().max(10000000),
        }),
      )
      .min(1, 'Add at least one fee line item.'),
  })
  .refine((d) => d.dueDate >= d.issueDate, {
    path: ['dueDate'],
    message: 'Due date must be on or after issue date.',
  });

export const generateBulkInvoicesSchema = z
  .object({
    academicYearId: z.string().uuid(),
    classId: z.string().uuid(),
    billingPeriod: z.string().trim().min(2).max(60),
    issueDate: isoDateSchema,
    dueDate: isoDateSchema,
    notes: optionalTrimmed(400),
  })
  .refine((d) => d.dueDate >= d.issueDate, {
    path: ['dueDate'],
    message: 'Due date must be on or after issue date.',
  });

export const applyWaiverSchema = z.object({
  waiverType: z.enum(WAIVER_TYPES),
  amount: z.coerce.number().positive('Waiver amount must be greater than zero.').max(10000000),
  reason: z.string().trim().min(3, 'Provide a reason for this waiver.').max(400),
});

export const recordPaymentSchema = z.object({
  invoiceId: z.string().uuid(),
  amount: z.coerce.number().positive('Payment amount must be greater than zero.').max(10000000),
  paymentMethod: z.enum(PAYMENT_METHODS),
  referenceNumber: optionalTrimmed(80),
  paymentDate: isoDateSchema,
  notes: optionalTrimmed(400),
});

export const reversePaymentSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a mandatory reason for payment reversal.').max(400),
});

export const cancelInvoiceSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a reason for cancelling this invoice.').max(400),
});

export const listInvoicesQuerySchema = z.object({
  status: z.enum(INVOICE_STATUSES).optional(),
  search: z.string().trim().max(120).optional(),
  academicYearId: z.string().uuid().optional(),
  studentId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type FeeFrequency = (typeof FEE_FREQUENCIES)[number];
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type WaiverType = (typeof WAIVER_TYPES)[number];
