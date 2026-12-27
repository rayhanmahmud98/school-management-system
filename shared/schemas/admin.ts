import { z } from 'zod';
import { emailSchema, passwordSchema, USER_ROLES, type UserRole } from './auth.ts';

export const AUDIT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export const uuidParamsSchema = z.object({
  id: z.string().uuid('Invalid identifier.'),
});

export const userSessionParamsSchema = z.object({
  id: z.string().uuid('Invalid user identifier.'),
  sessionId: z.string().uuid('Invalid session identifier.'),
});

export const roleCodeParamsSchema = z.object({
  code: z.enum(USER_ROLES),
});

export const phoneSchema = z
  .string()
  .trim()
  .max(32, 'Phone number is too long.')
  .regex(/^[+0-9()\-\s]*$/, 'Enter a valid phone number.')
  .optional()
  .nullable()
  .transform((value) => (value && value.length > 0 ? value : null));

export const listUsersQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(''),
  role: z.enum([...USER_ROLES, 'all'] as const).optional().default('all'),
  status: z.enum(['all', 'active', 'inactive']).optional().default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.enum(['createdAt', 'fullName', 'email', 'role', 'lastLoginAt']).optional().default('createdAt'),
  sortDir: z.enum(['asc', 'desc']).optional().default('desc'),
});

export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

export const createUserSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Full name must be at least 2 characters.')
    .max(120, 'Full name is too long.'),
  email: emailSchema,
  phone: phoneSchema,
  role: z.enum(USER_ROLES),
  password: passwordSchema,
  mustChangePassword: z.boolean().optional().default(true),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters.')
      .max(120, 'Full name is too long.')
      .optional(),
    email: emailSchema.optional(),
    phone: phoneSchema,
    role: z.enum(USER_ROLES).optional(),
  })
  .refine(
    (data) =>
      data.fullName !== undefined ||
      data.email !== undefined ||
      data.phone !== undefined ||
      data.role !== undefined,
    { message: 'Provide at least one field to update.' },
  );

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const updateUserStatusSchema = z.object({
  isActive: z.boolean(),
  reason: z.string().trim().max(240, 'Reason is too long.').optional(),
});

export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>;

export const resetUserPasswordSchema = z.object({
  newPassword: passwordSchema,
  mustChangePassword: z.boolean().optional().default(true),
  revokeSessions: z.boolean().optional().default(true),
});

export type ResetUserPasswordInput = z.infer<typeof resetUserPasswordSchema>;

export const updateRolePermissionsSchema = z.object({
  permissionCodes: z
    .array(z.string().trim().min(2).max(80))
    .max(200)
    .transform((items) => Array.from(new Set(items))),
});

export type UpdateRolePermissionsInput = z.infer<typeof updateRolePermissionsSchema>;

export const listAuditLogsQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(''),
  eventType: z.string().trim().max(80).optional().default(''),
  targetType: z.string().trim().max(80).optional().default(''),
  severity: z.enum([...AUDIT_SEVERITIES, 'all'] as const).optional().default('all'),
  fromDate: z.string().trim().max(40).optional().default(''),
  toDate: z.string().trim().max(40).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;

export interface PaginationMeta {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  pagination: PaginationMeta;
}

export interface AdminUserRecord {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  activeSessionCount: number;
  lastLoginAt: string | null;
  deactivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionDefinition {
  code: string;
  module: string;
  displayName: string;
  description: string;
}

export interface RoleWithPermissions {
  code: UserRole;
  displayName: string;
  description: string;
  isSystem: boolean;
  userCount: number;
  permissionCodes: string[];
}

export interface AuditLogRecord {
  id: string;
  eventType: string;
  severity: AuditSeverity;
  targetType: string | null;
  targetId: string | null;
  actorUserId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}
