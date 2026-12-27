import { z } from 'zod';

export const USER_ROLES = [
  'admin',
  'principal',
  'teacher',
  'accountant',
  'staff',
  'student',
  'parent',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address.')
  .max(255, 'Email address is too long.');

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters.')
  .max(128, 'Password must be at most 128 characters.');

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.').max(128),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const bootstrapAdminSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters.')
      .max(120, 'Full name is too long.'),
    email: emailSchema,
    password: passwordSchema,
    confirmPassword: z.string().min(1, 'Confirm your password.'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

export type BootstrapAdminInput = z.infer<typeof bootstrapAdminSchema>;

export const sessionIdParamsSchema = z.object({
  id: z.string().uuid('Invalid session identifier.'),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.').max(128),
    newPassword: passwordSchema,
    confirmPassword: z.string().min(1, 'Confirm your new password.'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must be different from your current password.',
    path: ['newPassword'],
  });

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: UserRole;
  mustChangePassword: boolean;
  permissions: string[];
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuthSessionState {
  authenticated: boolean;
  user: AuthenticatedUser | null;
  sessionId: string | null;
  databaseConfigured: boolean;
  databaseReady: boolean;
  setupRequired: boolean | null;
}

export interface ActiveSessionRecord {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  isCurrent: boolean;
}
