import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().trim().optional(),
  PGHOST: z.string().trim().optional(),
  PGPORT: z.coerce.number().int().min(1).max(65535).default(5432),
  PGDATABASE: z.string().trim().optional(),
  PGUSER: z.string().trim().optional(),
  PGPASSWORD: z.string().optional(),
  PGSSLMODE: z.enum(['disable', 'require', 'verify-full']).default('disable'),
  PGPOOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  PG_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  PG_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
  SESSION_COOKIE_NAME: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid cookie name.')
    .default('sms_session'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const summary = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid server environment configuration: ${summary}`);
}

export const env = {
  ...parsed.data,
  isProduction: parsed.data.NODE_ENV === 'production',
  corsAllowedOrigins: (parsed.data.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
};

export function hasDatabaseConfig(): boolean {
  if (env.DATABASE_URL && env.DATABASE_URL.length > 0) {
    return true;
  }
  return Boolean(env.PGHOST && env.PGDATABASE && env.PGUSER);
}
