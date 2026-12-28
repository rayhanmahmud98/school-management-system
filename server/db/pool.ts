import { Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { env, hasDatabaseConfig } from '../config/env.ts';
import { AppError, mapPgError } from '../lib/errors.ts';
import { logger } from '../lib/logger.ts';

declare global {
  var _smsPgPool: Pool | undefined;
}

function buildSslConfig(): PoolConfig['ssl'] {
  if (env.PGSSLMODE === 'disable') {
    return false;
  }
  if (env.PGSSLMODE === 'require') {
    return { rejectUnauthorized: false };
  }
  return { rejectUnauthorized: true };
}

function buildPoolConfig(): PoolConfig {
  const base: PoolConfig = {
    max: env.PGPOOL_MAX,
    connectionTimeoutMillis: env.PG_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: env.PG_IDLE_TIMEOUT_MS,
    ssl: buildSslConfig(),
  };

  if (env.DATABASE_URL && env.DATABASE_URL.length > 0) {
    return {
      ...base,
      connectionString: env.DATABASE_URL,
    };
  }

  return {
    ...base,
    host: env.PGHOST,
    port: env.PGPORT,
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
  };
}

export function getPool(): Pool {
  if (!hasDatabaseConfig()) {
    throw new AppError(
      503,
      'DATABASE_NOT_CONFIGURED',
      'PostgreSQL connection is not configured. Set DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD.',
    );
  }

  if (!globalThis._smsPgPool) {
    const pool = new Pool(buildPoolConfig());
    pool.on('error', (err) => {
      logger.error('Unexpected idle PostgreSQL client error', { error: err.message });
    });
    globalThis._smsPgPool = pool;
  }

  return globalThis._smsPgPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: readonly unknown[],
): Promise<QueryResult<T>> {
  const pool = getPool();
  try {
    return await pool.query<T>(text, values ? [...values] : undefined);
  } catch (error) {
    const mapped = mapPgError(error);
    if (mapped) {
      throw mapped;
    }
    throw error;
  }
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = getPool();
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        logger.error('Failed to roll back PostgreSQL transaction', {
          error: rollbackError instanceof Error ? rollbackError.message : 'Unknown error',
        });
      }
    }
    const mapped = mapPgError(error);
    if (mapped) {
      throw mapped;
    }
    throw error;
  } finally {
    client?.release();
  }
}

export async function closePool(): Promise<void> {
  if (globalThis._smsPgPool) {
    const pool = globalThis._smsPgPool;
    globalThis._smsPgPool = undefined;
    await pool.end();
  }
}

export async function checkDatabaseReadiness(): Promise<{
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  message?: string;
}> {
  if (!hasDatabaseConfig()) {
    return {
      configured: false,
      connected: false,
      schemaReady: false,
      message: 'Set DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD.',
    };
  }

  try {
    await query('SELECT 1');
  } catch (error) {
    console.error('[db] readiness check failed:', error instanceof Error ? error.message : error);
    const isProd = process.env.NODE_ENV === 'production';
    return {
      configured: true,
      connected: false,
      schemaReady: false,
      message: isProd
        ? 'Unable to connect to PostgreSQL database.'
        : error instanceof Error
          ? error.message
          : 'Unable to connect to PostgreSQL database.',
    };
  }

  try {
    const result = await query<{
      users_table: string | null;
      sessions_table: string | null;
      roles_table: string | null;
      permissions_table: string | null;
      role_permissions_table: string | null;
      students_table: string | null;
      enrollments_table: string | null;
      guardians_table: string | null;
      documents_table: string | null;
      staff_table: string | null;
      staff_history_table: string | null;
      staff_qualifications_table: string | null;
      staff_documents_table: string | null;
      academic_years_table: string | null;
      school_classes_table: string | null;
      class_sections_table: string | null;
      subjects_table: string | null;
      teacher_assignments_table: string | null;
      class_routines_table: string | null;
      student_att_sessions_table: string | null;
      student_att_records_table: string | null;
      staff_att_records_table: string | null;
      grading_scales_table: string | null;
      exam_types_table: string | null;
      examinations_table: string | null;
      exam_schedules_table: string | null;
      exam_components_table: string | null;
      exam_marks_table: string | null;
      exam_results_table: string | null;
      fee_categories_table: string | null;
      fee_structures_table: string | null;
      fee_invoices_table: string | null;
      fee_payments_table: string | null;
      finance_ledger_table: string | null;
      library_books_table: string | null;
      library_copies_table: string | null;
      library_loans_table: string | null;
      transport_vehicles_table: string | null;
      transport_routes_table: string | null;
      transport_assignments_table: string | null;
      announcements_table: string | null;
      calendar_events_table: string | null;
      notifications_table: string | null;
      delivery_logs_table: string | null;
      school_settings_table: string | null;
      export_audit_logs_table: string | null;
    }>(
      `SELECT
         to_regclass('public.users') AS users_table,
         to_regclass('public.sessions') AS sessions_table,
         to_regclass('public.roles') AS roles_table,
         to_regclass('public.permissions') AS permissions_table,
         to_regclass('public.role_permissions') AS role_permissions_table,
         to_regclass('public.students') AS students_table,
         to_regclass('public.student_enrollments') AS enrollments_table,
         to_regclass('public.guardians') AS guardians_table,
         to_regclass('public.student_documents') AS documents_table,
         to_regclass('public.staff_members') AS staff_table,
         to_regclass('public.staff_employment_history') AS staff_history_table,
         to_regclass('public.staff_qualifications') AS staff_qualifications_table,
         to_regclass('public.staff_documents') AS staff_documents_table,
         to_regclass('public.academic_years') AS academic_years_table,
         to_regclass('public.school_classes') AS school_classes_table,
         to_regclass('public.class_sections') AS class_sections_table,
         to_regclass('public.subjects') AS subjects_table,
         to_regclass('public.teacher_assignments') AS teacher_assignments_table,
         to_regclass('public.class_routines') AS class_routines_table,
         to_regclass('public.student_attendance_sessions') AS student_att_sessions_table,
         to_regclass('public.student_attendance_records') AS student_att_records_table,
         to_regclass('public.staff_attendance_records') AS staff_att_records_table,
         to_regclass('public.grading_scales') AS grading_scales_table,
         to_regclass('public.exam_types') AS exam_types_table,
         to_regclass('public.examinations') AS examinations_table,
         to_regclass('public.exam_schedules') AS exam_schedules_table,
         to_regclass('public.exam_assessment_components') AS exam_components_table,
         to_regclass('public.exam_marks_entries') AS exam_marks_table,
         to_regclass('public.exam_results') AS exam_results_table,
         to_regclass('public.fee_categories') AS fee_categories_table,
         to_regclass('public.fee_structures') AS fee_structures_table,
         to_regclass('public.student_fee_invoices') AS fee_invoices_table,
         to_regclass('public.fee_payments') AS fee_payments_table,
         to_regclass('public.finance_ledger_entries') AS finance_ledger_table,
         to_regclass('public.library_books') AS library_books_table,
         to_regclass('public.library_book_copies') AS library_copies_table,
         to_regclass('public.library_loans') AS library_loans_table,
         to_regclass('public.transport_vehicles') AS transport_vehicles_table,
         to_regclass('public.transport_routes') AS transport_routes_table,
         to_regclass('public.transport_assignments') AS transport_assignments_table,
         to_regclass('public.announcements') AS announcements_table,
         to_regclass('public.academic_calendar_events') AS calendar_events_table,
         to_regclass('public.notifications') AS notifications_table,
         to_regclass('public.notification_delivery_logs') AS delivery_logs_table,
         to_regclass('public.school_settings') AS school_settings_table,
         to_regclass('public.export_audit_logs') AS export_audit_logs_table`,
    );
    const row = result.rows[0];
    const schemaReady = Boolean(
      row?.users_table &&
        row?.sessions_table &&
        row?.roles_table &&
        row?.permissions_table &&
        row?.role_permissions_table &&
        row?.students_table &&
        row?.enrollments_table &&
        row?.guardians_table &&
        row?.documents_table &&
        row?.staff_table &&
        row?.staff_history_table &&
        row?.staff_qualifications_table &&
        row?.staff_documents_table &&
        row?.academic_years_table &&
        row?.school_classes_table &&
        row?.class_sections_table &&
        row?.subjects_table &&
        row?.teacher_assignments_table &&
        row?.class_routines_table &&
        row?.student_att_sessions_table &&
        row?.student_att_records_table &&
        row?.staff_att_records_table &&
        row?.grading_scales_table &&
        row?.exam_types_table &&
        row?.examinations_table &&
        row?.exam_schedules_table &&
        row?.exam_components_table &&
        row?.exam_marks_table &&
        row?.exam_results_table &&
        row?.fee_categories_table &&
        row?.fee_structures_table &&
        row?.fee_invoices_table &&
        row?.fee_payments_table &&
        row?.finance_ledger_table &&
        row?.library_books_table &&
        row?.library_copies_table &&
        row?.library_loans_table &&
        row?.transport_vehicles_table &&
        row?.transport_routes_table &&
        row?.transport_assignments_table &&
        row?.announcements_table &&
        row?.calendar_events_table &&
        row?.notifications_table &&
        row?.delivery_logs_table &&
        row?.school_settings_table &&
        row?.export_audit_logs_table,
    );
    return {
      configured: true,
      connected: true,
      schemaReady,
      ...(schemaReady
        ? {}
        : {
            message:
              'Connected to PostgreSQL, but pending migrations have not been applied yet. Run npm run db:migrate.',
          }),
    };
  } catch (error) {
    return {
      configured: true,
      connected: true,
      schemaReady: false,
      message: error instanceof Error ? error.message : 'Failed to inspect database schema.',
    };
  }
}
