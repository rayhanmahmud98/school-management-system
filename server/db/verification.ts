import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface DiscoveredMigration {
  version: string;
  filename: string;
  sql: string;
  checksum: string;
  hasCrlf: boolean;
}

export interface AppliedMigrationRecord {
  version: string;
  filename?: string;
  checksum: string;
  applied_at: string;
}

export interface MigrationDiscoveryResult {
  files: DiscoveredMigration[];
  duplicateVersions: Array<{ version: string; filenames: string[] }>;
  missingVersions: string[];
  crlfFiles: string[];
  outOfOrder: boolean;
}

export interface MigrationReconciliationResult {
  discoveredCount: number;
  applied: DiscoveredMigration[];
  pending: DiscoveredMigration[];
  checksumMismatches: Array<{
    version: string;
    filename: string;
    expectedChecksum: string;
    recordedChecksum: string;
  }>;
  filenameMismatches: Array<{
    version: string;
    fileFilename: string;
    recordedFilename: string;
  }>;
  missingFiles: AppliedMigrationRecord[];
  unexpectedHistory: AppliedMigrationRecord[];
  isHealthy: boolean;
}

export interface SchemaCatalogSnapshot {
  tables: Set<string>;
  columns: Map<string, Set<string>>;
  primaryKeyTables: Set<string>;
  foreignKeyTables: Set<string>;
  checkConstraints: Map<string, Set<string>>;
  uniqueIndexes: Set<string>;
  triggers: Set<string>;
  functions: Set<string>;
}

export interface SchemaVerificationResult {
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  missingPrimaryKeys: string[];
  missingForeignKeys: string[];
  missingCheckConstraints: Array<{ table: string; constraint: string }>;
  missingUniqueIndexes: string[];
  missingTriggers: string[];
  missingFunctions: string[];
  checkedCounts: {
    tables: number;
    columns: number;
    primaryKeys: number;
    foreignKeys: number;
    checkConstraints: number;
    uniqueIndexes: number;
    triggers: number;
    functions: number;
  };
  isHealthy: boolean;
}

export interface SafeDatabaseDiagnostic {
  code: string;
  category:
    | 'config_missing'
    | 'connection_refused'
    | 'auth_failed'
    | 'database_not_found'
    | 'permission_denied'
    | 'ssl_error'
    | 'timeout'
    | 'migration_error'
    | 'schema_mismatch'
    | 'unknown';
  summary: string;
  windowsHint: string;
}

export const EXPECTED_MIGRATION_VERSIONS = Array.from({ length: 20 }, (_, idx) =>
  String(idx + 1).padStart(3, '0'),
);

/**
 * Exact inventory of all 103 application tables defined across migrations 001–020.
 */
export const EXPECTED_TABLES = [
  // 001
  'users',
  'sessions',
  'audit_logs',
  // 002
  'roles',
  'permissions',
  'role_permissions',
  // 003
  'students',
  'student_enrollments',
  'student_lifecycle_events',
  'guardians',
  'student_guardians',
  'student_documents',
  // 004
  'staff_members',
  'staff_employment_history',
  'staff_qualifications',
  'staff_documents',
  // 005
  'academic_years',
  'school_classes',
  'class_sections',
  'subjects',
  'class_subjects',
  'teacher_assignments',
  'class_routines',
  // 006
  'student_attendance_sessions',
  'student_attendance_records',
  'staff_attendance_records',
  // 007
  'grading_scales',
  'grading_scale_bands',
  'exam_types',
  'examinations',
  'exam_sections',
  'exam_schedules',
  'exam_assessment_components',
  'exam_marks_entries',
  'exam_mark_corrections',
  'exam_results',
  'exam_result_subjects',
  'exam_publication_history',
  // 008
  'finance_sequences',
  'fee_categories',
  'fee_structures',
  'student_fee_invoices',
  'student_fee_invoice_items',
  'fee_waivers',
  'fee_payments',
  'finance_ledger_entries',
  // 009
  'library_settings',
  'library_categories',
  'library_authors',
  'library_publishers',
  'library_languages',
  'library_locations',
  'library_books',
  'library_book_copies',
  'library_inventory_adjustments',
  'library_loans',
  'library_loan_renewals',
  'library_reservations',
  'library_fines',
  // 010
  'transport_vehicles',
  'transport_routes',
  'transport_route_stops',
  'transport_assignments',
  'transport_maintenance_logs',
  // 011
  'announcements',
  'announcement_audiences',
  'announcement_publication_history',
  'academic_calendar_events',
  'notifications',
  'notification_delivery_logs',
  // 012
  'school_settings',
  'export_audit_logs',
  // 014
  'ledger_accounts',
  'fiscal_periods',
  'finance_approval_requests',
  'financial_accounts',
  'journal_entries',
  'journal_entry_lines',
  'financial_account_transactions',
  // 015
  'payment_allocations',
  'payment_allocation_items',
  'receipts',
  'receipt_print_logs',
  'student_credit_wallets',
  'credit_wallet_transactions',
  'finance_refunds',
  // 016
  'expense_categories',
  'account_transfers',
  'expense_vouchers',
  'expense_attachments',
  // 017
  'reconciliation_sessions',
  'reconciliation_statement_attachments',
  'reconciliation_statement_items',
  'reconciliation_matches',
  'reconciliation_adjustments',
  // 018
  'payment_import_batches',
  'payment_import_rows',
  // 019
  'legacy_cutover_batches',
  'legacy_cutover_rows',
  'legacy_opening_balances',
  // 020
  'legacy_cutover_backup_attestations',
  'legacy_cutover_executions',
  'legacy_cutover_execution_entries',
] as const;

export const EXPECTED_KEY_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  users: ['id', 'email', 'password_hash', 'role', 'is_active'],
  sessions: ['id', 'user_id', 'token_hash', 'expires_at'],
  audit_logs: ['id', 'actor_user_id', 'event_type', 'metadata', 'created_at'],
  ledger_accounts: ['id', 'code', 'name', 'account_type', 'normal_balance'],
  fiscal_periods: ['id', 'code', 'fiscal_year_start_year', 'period_number', 'start_date', 'end_date'],
  finance_approval_requests: ['id', 'request_number', 'request_type'],
  financial_accounts: ['id', 'code', 'name', 'account_type', 'ledger_account_id'],
  journal_entries: ['id', 'entry_number', 'entry_date', 'fiscal_period_id', 'source_type'],
  journal_entry_lines: ['id', 'journal_entry_id', 'line_number', 'ledger_account_id', 'debit_amount', 'credit_amount'],
  financial_account_transactions: ['id', 'financial_account_id', 'journal_entry_id', 'direction', 'amount', 'source_type'],
  payment_allocations: ['id', 'payment_id', 'student_id', 'total_allocated_amount', 'status', 'journal_entry_id'],
  receipts: ['id', 'payment_id', 'receipt_type', 'receipt_number', 'snapshot_json', 'status'],
  student_credit_wallets: ['id', 'student_id', 'status'],
  finance_refunds: ['id', 'refund_number', 'payment_id', 'student_id', 'refund_amount', 'refund_status'],
  expense_categories: ['id', 'code', 'name', 'ledger_account_id', 'status'],
  account_transfers: ['id', 'transfer_number', 'source_account_id', 'destination_account_id', 'amount'],
  expense_vouchers: ['id', 'voucher_number', 'category_id', 'expense_date', 'amount'],
  expense_attachments: ['id', 'voucher_id', 'original_filename', 'mime_type', 'file_size_bytes', 'content_bytes'],
  reconciliation_sessions: ['id', 'session_number', 'financial_account_id', 'period_start_date', 'period_end_date'],
  reconciliation_statement_items: ['id', 'session_id', 'statement_date', 'signed_amount'],
  reconciliation_matches: ['id', 'session_id', 'statement_item_id', 'account_transaction_id', 'status'],
  reconciliation_adjustments: ['id', 'session_id', 'statement_item_id', 'adjustment_type'],
  payment_import_batches: ['id', 'batch_number', 'original_filename', 'csv_sha256', 'financial_account_id'],
  payment_import_rows: ['id', 'batch_id', 'row_number', 'raw_data', 'payment_amount', 'payment_date'],
  legacy_cutover_batches: ['id', 'batch_number', 'cutover_type', 'status', 'variance_amount', 'is_reconciled'],
  legacy_cutover_rows: ['id', 'batch_id', 'source_record_id', 'source_record_type'],
  legacy_opening_balances: ['id', 'reference_number', 'batch_id', 'ledger_account_id', 'balance_category'],
  legacy_cutover_backup_attestations: ['id', 'batch_id', 'backup_reference', 'backup_verified_confirmed', 'attested_by', 'attested_at'],
  legacy_cutover_executions: ['id', 'batch_id', 'approval_request_id', 'backup_attestation_id', 'approved_preview_fingerprint', 'idempotency_key', 'executed_by', 'executed_at', 'status'],
  legacy_cutover_execution_entries: ['id', 'execution_id', 'batch_id', 'cutover_row_id', 'opening_balance_id', 'source_table'],
};

export const EXPECTED_FOREIGN_KEY_TABLES = [
  'sessions',
  'role_permissions',
  'student_enrollments',
  'student_guardians',
  'financial_accounts',
  'journal_entries',
  'journal_entry_lines',
  'financial_account_transactions',
  'payment_allocations',
  'payment_allocation_items',
  'receipts',
  'credit_wallet_transactions',
  'finance_refunds',
  'account_transfers',
  'expense_vouchers',
  'expense_attachments',
  'reconciliation_sessions',
  'reconciliation_statement_items',
  'reconciliation_matches',
  'reconciliation_adjustments',
  'payment_import_rows',
  'legacy_cutover_rows',
  'legacy_opening_balances',
  'legacy_cutover_backup_attestations',
  'legacy_cutover_executions',
  'legacy_cutover_execution_entries',
] as const;

export const EXPECTED_CHECK_CONSTRAINTS: ReadonlyArray<{ table: string; constraint: string }> = [
  { table: 'ledger_accounts', constraint: 'ledger_accounts_normal_balance_check' },
  { table: 'fiscal_periods', constraint: 'fiscal_periods_date_order' },
  { table: 'finance_approval_requests', constraint: 'approval_no_self_decision' },
  { table: 'journal_entries', constraint: 'journal_no_self_reversal' },
  { table: 'journal_entry_lines', constraint: 'journal_line_single_sided_positive' },
  { table: 'financial_account_transactions', constraint: 'fin_acct_tx_signed_amount' },
  { table: 'financial_account_transactions', constraint: 'financial_account_transactions_source_type_check' },
  { table: 'account_transfers', constraint: 'account_transfers_distinct_accounts' },
  { table: 'account_transfers', constraint: 'account_transfers_no_self_approval' },
  { table: 'expense_vouchers', constraint: 'expense_vouchers_no_self_approval' },
  { table: 'reconciliation_sessions', constraint: 'reconciliation_sessions_no_self_approval' },
  { table: 'reconciliation_adjustments', constraint: 'reconciliation_adjustments_no_self_approval' },
  { table: 'payment_import_batches', constraint: 'payment_import_batches_counts_sum' },
  { table: 'payment_import_batches', constraint: 'payment_import_batches_executed_all_valid' },
  { table: 'legacy_cutover_batches', constraint: 'legacy_cutover_batches_reconciled_invariant' },
  { table: 'legacy_cutover_batches', constraint: 'legacy_cutover_batches_no_self_approval' },
  { table: 'legacy_cutover_executions', constraint: 'legacy_cutover_exec_no_self_approval' },
  { table: 'legacy_cutover_executions', constraint: 'legacy_cutover_exec_distinct_executor' },
  { table: 'legacy_cutover_executions', constraint: 'legacy_cutover_exec_completed_balanced' },
  { table: 'legacy_cutover_execution_entries', constraint: 'legacy_cutover_exec_entry_posted_requires_je' },
];

export const EXPECTED_UNIQUE_INDEXES = [
  'idx_ledger_accounts_code_lower',
  'idx_fiscal_periods_code_lower',
  'idx_financial_accounts_code_lower',
  'idx_journal_lines_entry_number',
  'idx_fin_acct_tx_source_unique',
  'idx_fee_payments_idempotency_key',
  'idx_payment_allocations_idempotency',
  'idx_receipts_active_payment_type',
  'idx_wallet_tx_idempotency',
  'idx_finance_refunds_idempotency',
  'idx_account_transfers_idempotency',
  'idx_expense_vouchers_idempotency',
  'idx_recon_sessions_active_exact',
  'idx_recon_matches_active_stmt',
  'idx_recon_matches_active_tx',
  'idx_payment_import_batches_idempotency',
  'idx_payment_import_batches_executed_sha_unique',
  'idx_legacy_cutover_batches_idempotency',
  'idx_legacy_cutover_batches_completed_scope_unique',
  'idx_legacy_cutover_rows_migrated_source_unique',
  'idx_legacy_cutover_executions_completed_batch_unique',
  'idx_legacy_cutover_executions_running_batch_unique',
  'idx_legacy_cutover_executions_completed_approval_unique',
  'idx_cutover_exec_entries_posted_source_unique',
  'idx_cutover_exec_entries_posted_fingerprint_unique',
  'idx_cutover_exec_entries_posted_ob_unique',
] as const;

export const EXPECTED_TRIGGERS = [
  // 013
  'trg_finance_ledger_immutable',
  'trg_audit_logs_immutable',
  // 014
  'trg_ledger_accounts_guard',
  'trg_fiscal_periods_guard',
  'trg_finance_approvals_guard',
  'trg_financial_accounts_guard',
  'trg_journal_entries_insert_guard',
  'trg_journal_entries_immutable',
  'trg_journal_lines_insert_guard',
  'trg_journal_lines_immutable',
  'trg_fin_acct_tx_immutable',
  // 015
  'trg_fee_invoices_accounting_guard',
  'trg_fee_payments_guard',
  'trg_payment_allocations_guard',
  'trg_payment_alloc_items_guard',
  'trg_receipts_guard',
  'trg_receipt_print_logs_immutable',
  'trg_student_credit_wallets_guard',
  'trg_wallet_tx_insert_guard',
  'trg_wallet_tx_immutable',
  'trg_finance_refunds_guard',
  // 016
  'trg_expense_categories_guard',
  'trg_account_transfers_guard',
  'trg_expense_vouchers_guard',
  'trg_expense_attachments_guard',
  // 017
  'trg_recon_sessions_guard',
  'trg_recon_attachments_guard',
  'trg_recon_stmt_items_guard',
  'trg_recon_matches_guard',
  'trg_recon_adjustments_guard',
  // 018
  'trg_payment_import_batches_guard',
  'trg_payment_import_rows_guard',
  'trg_fee_payments_import_batch_guard',
  // 019
  'trg_legacy_cutover_batches_guard',
  'trg_legacy_cutover_rows_guard',
  'trg_legacy_opening_balances_guard',
  // 020
  'trg_legacy_cutover_backup_attestations_immutable',
  'trg_legacy_cutover_executions_guard',
  'trg_legacy_cutover_execution_entries_immutable',
] as const;

export const EXPECTED_FUNCTIONS = [
  'prevent_finance_ledger_mutation',
  'prevent_audit_log_mutation',
  'guard_ledger_account_mutation',
  'guard_fiscal_period_integrity',
  'guard_finance_approval_request_mutation',
  'guard_financial_account_mutation',
  'guard_journal_entry_insert',
  'prevent_append_only_gl_mutation',
  'guard_journal_line_insert',
  'validate_journal_entry_balance',
  'guard_invoice_accounting_link',
  'guard_fee_payment_mutation',
  'guard_payment_allocation_integrity',
  'guard_payment_allocation_item_integrity',
  'guard_receipt_mutation',
  'guard_student_credit_wallet_mutation',
  'guard_wallet_tx_insert',
  'guard_finance_refund_integrity',
  'guard_expense_category_integrity',
  'guard_account_transfer_integrity',
  'guard_expense_voucher_integrity',
  'guard_expense_attachment_integrity',
  'guard_reconciliation_session_integrity',
  'guard_reconciliation_attachment_integrity',
  'guard_reconciliation_statement_item_integrity',
  'guard_reconciliation_match_integrity',
  'guard_reconciliation_adjustment_integrity',
  'guard_payment_import_batch_mutation',
  'guard_payment_import_row_mutation',
  'guard_fee_payment_import_batch_link',
  'guard_legacy_cutover_batch_mutation',
  'guard_legacy_cutover_row_mutation',
  'guard_legacy_opening_balance_mutation',
  'prevent_legacy_cutover_append_only_mutation',
  'guard_legacy_cutover_execution_mutation',
] as const;

export function redactSensitiveConnectionText(message: string): string {
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]')
    .replace(/(password\s*[=:]\s*)([^\s&;,'"]+)/gi, '$1[REDACTED]')
    .replace(/(PGPASSWORD\s*=\s*)([^\s]+)/gi, '$1[REDACTED]');
}

export function analyzeMigrationFiles(
  entries: ReadonlyArray<{ filename: string; sql: string }>,
  expectedVersions: readonly string[] = EXPECTED_MIGRATION_VERSIONS,
): MigrationDiscoveryResult {
  const matched = entries.filter((e) => /^\d+_.+\.sql$/.test(e.filename));
  const inputOrder = matched.map((e) => e.filename);
  const sorted = [...matched].sort((a, b) => a.filename.localeCompare(b.filename));
  const outOfOrder = inputOrder.some((name, idx) => name !== sorted[idx]?.filename);

  const byVersion = new Map<string, string[]>();
  const crlfFiles: string[] = [];
  const files: DiscoveredMigration[] = [];

  for (const entry of sorted) {
    const version = entry.filename.split('_')[0] ?? entry.filename;
    const list = byVersion.get(version) ?? [];
    list.push(entry.filename);
    byVersion.set(version, list);

    const hasCrlf = entry.sql.includes('\r\n');
    if (hasCrlf) crlfFiles.push(entry.filename);

    files.push({
      version,
      filename: entry.filename,
      sql: entry.sql,
      checksum: crypto.createHash('sha256').update(entry.sql).digest('hex'),
      hasCrlf,
    });
  }

  const duplicateVersions = [...byVersion.entries()]
    .filter(([, names]) => names.length > 1)
    .map(([version, filenames]) => ({ version, filenames }));

  const presentVersions = new Set(byVersion.keys());
  const missingVersions = expectedVersions.filter((v) => !presentVersions.has(v));

  return {
    files,
    duplicateVersions,
    missingVersions,
    crlfFiles,
    outOfOrder,
  };
}

export async function loadDiscoveredMigrationsFromDisk(
  migrationsDir: string,
): Promise<MigrationDiscoveryResult> {
  const dirents = await fs.readdir(migrationsDir, { withFileTypes: true });
  const sqlEntries = dirents
    .filter((entry) => entry.isFile() && /^\d+_.+\.sql$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const resolvedRoot = path.resolve(migrationsDir);
  const loaded: Array<{ filename: string; sql: string }> = [];
  for (const filename of sqlEntries) {
    const fullPath = path.resolve(resolvedRoot, filename);
    if (!fullPath.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Invalid migration path: ${filename}`);
    }
    const sql = await fs.readFile(fullPath, 'utf-8');
    loaded.push({ filename, sql });
  }

  return analyzeMigrationFiles(loaded);
}

export function reconcileMigrations(
  discovery: MigrationDiscoveryResult,
  appliedRows: ReadonlyArray<AppliedMigrationRecord>,
): MigrationReconciliationResult {
  const fileByVersion = new Map<string, DiscoveredMigration>();
  for (const f of discovery.files) {
    if (!fileByVersion.has(f.version)) {
      fileByVersion.set(f.version, f);
    }
  }

  const appliedByVersion = new Map<string, AppliedMigrationRecord>();
  const unexpectedHistory: AppliedMigrationRecord[] = [];
  const missingFiles: AppliedMigrationRecord[] = [];

  for (const row of appliedRows) {
    if (appliedByVersion.has(row.version)) {
      unexpectedHistory.push(row);
      continue;
    }
    appliedByVersion.set(row.version, row);
    const file = fileByVersion.get(row.version);
    if (!file) {
      missingFiles.push(row);
      unexpectedHistory.push(row);
    }
  }

  const applied: DiscoveredMigration[] = [];
  const pending: DiscoveredMigration[] = [];
  const checksumMismatches: MigrationReconciliationResult['checksumMismatches'] = [];
  const filenameMismatches: MigrationReconciliationResult['filenameMismatches'] = [];

  for (const file of discovery.files) {
    const row = appliedByVersion.get(file.version);
    if (!row) {
      pending.push(file);
      continue;
    }
    applied.push(file);
    if (row.checksum !== file.checksum) {
      checksumMismatches.push({
        version: file.version,
        filename: file.filename,
        expectedChecksum: file.checksum,
        recordedChecksum: row.checksum,
      });
    }
    if (row.filename && row.filename !== file.filename) {
      filenameMismatches.push({
        version: file.version,
        fileFilename: file.filename,
        recordedFilename: row.filename,
      });
    }
  }

  const isHealthy =
    discovery.duplicateVersions.length === 0 &&
    discovery.missingVersions.length === 0 &&
    pending.length === 0 &&
    checksumMismatches.length === 0 &&
    filenameMismatches.length === 0 &&
    missingFiles.length === 0 &&
    unexpectedHistory.length === 0;

  return {
    discoveredCount: discovery.files.length,
    applied,
    pending,
    checksumMismatches,
    filenameMismatches,
    missingFiles,
    unexpectedHistory,
    isHealthy,
  };
}

export function evaluateSchemaIntegrity(
  snapshot: SchemaCatalogSnapshot,
): SchemaVerificationResult {
  const missingTables = EXPECTED_TABLES.filter((t) => !snapshot.tables.has(t));

  const missingColumns: Array<{ table: string; column: string }> = [];
  let columnCheckCount = 0;
  for (const [table, cols] of Object.entries(EXPECTED_KEY_COLUMNS)) {
    const present = snapshot.columns.get(table);
    for (const column of cols) {
      columnCheckCount += 1;
      if (!present || !present.has(column)) {
        missingColumns.push({ table, column });
      }
    }
  }

  const missingPrimaryKeys = EXPECTED_TABLES.filter(
    (t) => snapshot.tables.has(t) && !snapshot.primaryKeyTables.has(t),
  );
  const missingForeignKeys = EXPECTED_FOREIGN_KEY_TABLES.filter(
    (t) => snapshot.tables.has(t) && !snapshot.foreignKeyTables.has(t),
  );

  const missingCheckConstraints = EXPECTED_CHECK_CONSTRAINTS.filter(({ table, constraint }) => {
    const set = snapshot.checkConstraints.get(table);
    return !set || !set.has(constraint);
  });

  const missingUniqueIndexes = EXPECTED_UNIQUE_INDEXES.filter(
    (idx) => !snapshot.uniqueIndexes.has(idx),
  );

  const missingTriggers = EXPECTED_TRIGGERS.filter((trg) => !snapshot.triggers.has(trg));
  const missingFunctions = EXPECTED_FUNCTIONS.filter((fn) => !snapshot.functions.has(fn));

  const isHealthy =
    missingTables.length === 0 &&
    missingColumns.length === 0 &&
    missingPrimaryKeys.length === 0 &&
    missingForeignKeys.length === 0 &&
    missingCheckConstraints.length === 0 &&
    missingUniqueIndexes.length === 0 &&
    missingTriggers.length === 0 &&
    missingFunctions.length === 0;

  return {
    missingTables,
    missingColumns,
    missingPrimaryKeys,
    missingForeignKeys,
    missingCheckConstraints,
    missingUniqueIndexes,
    missingTriggers,
    missingFunctions,
    checkedCounts: {
      tables: EXPECTED_TABLES.length,
      columns: columnCheckCount,
      primaryKeys: EXPECTED_TABLES.length,
      foreignKeys: EXPECTED_FOREIGN_KEY_TABLES.length,
      checkConstraints: EXPECTED_CHECK_CONSTRAINTS.length,
      uniqueIndexes: EXPECTED_UNIQUE_INDEXES.length,
      triggers: EXPECTED_TRIGGERS.length,
      functions: EXPECTED_FUNCTIONS.length,
    },
    isHealthy,
  };
}

export function diagnoseDatabaseError(error: unknown): SafeDatabaseDiagnostic {
  const errObj =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown; message?: unknown })
      : {};
  const pgCode = typeof errObj.code === 'string' ? errObj.code : '';
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const safeMsg = redactSensitiveConnectionText(rawMessage);

  if (
    pgCode === 'DATABASE_NOT_CONFIGURED' ||
    /not configured|Set DATABASE_URL/i.test(safeMsg)
  ) {
    return {
      code: 'DATABASE_NOT_CONFIGURED',
      category: 'config_missing',
      summary: 'PostgreSQL connection is not configured.',
      windowsHint:
        'Copy .env.example to .env in PowerShell (Copy-Item .env.example .env) and set DATABASE_URL or PGHOST, PGPORT, PGDATABASE, PGUSER, and PGPASSWORD.',
    };
  }

  if (pgCode === 'ECONNREFUSED' || /ECONNREFUSED|connect\s+ECONNREFUSED/i.test(safeMsg)) {
    return {
      code: pgCode || 'ECONNREFUSED',
      category: 'connection_refused',
      summary: 'PostgreSQL refused the TCP connection.',
      windowsHint:
        'Check the Windows service with "Get-Service postgresql*" and start it if stopped. Confirm PGHOST and PGPORT (default 5432) match your local PostgreSQL instance.',
    };
  }

  if (pgCode === '28P01' || /password authentication failed/i.test(safeMsg)) {
    return {
      code: '28P01',
      category: 'auth_failed',
      summary: 'PostgreSQL authentication failed for the configured user.',
      windowsHint:
        'Verify PGUSER and PGPASSWORD in .env. If using DATABASE_URL with special characters in the password, URL-encode them or switch to discrete PG* variables.',
    };
  }

  if (pgCode === '3D000' || /database ".*" does not exist/i.test(safeMsg)) {
    return {
      code: '3D000',
      category: 'database_not_found',
      summary: 'The target PostgreSQL database does not exist.',
      windowsHint:
        'Create the database via psql as postgres superuser: CREATE DATABASE school_monitor OWNER school_monitor_app; (never drop an existing database).',
    };
  }

  if (pgCode === '42501' || /permission denied/i.test(safeMsg)) {
    return {
      code: '42501',
      category: 'permission_denied',
      summary: 'The configured database user lacks required privileges.',
      windowsHint:
        'Grant schema/database privileges to your app role (read-only verification requires CONNECT and SELECT privileges on public schema tables and catalog views).',
    };
  }

  if (/SSL|certificate|self[- ]signed/i.test(safeMsg)) {
    return {
      code: pgCode || 'SSL_ERROR',
      category: 'ssl_error',
      summary: 'PostgreSQL TLS/SSL negotiation failed.',
      windowsHint:
        'For local loopback Windows PostgreSQL without TLS, set PGSSLMODE=disable in .env. Use PGSSLMODE=verify-full for production.',
    };
  }

  if (pgCode === 'ETIMEDOUT' || /timeout/i.test(safeMsg)) {
    return {
      code: pgCode || 'ETIMEDOUT',
      category: 'timeout',
      summary: 'PostgreSQL connection timed out.',
      windowsHint:
        'Check Windows Defender Firewall rules, verify PostgreSQL listen_addresses/pg_hba.conf, and confirm PGHOST/PGPORT are reachable.',
    };
  }

  if (/checksum mismatch/i.test(safeMsg)) {
    return {
      code: 'MIGRATION_CHECKSUM_MISMATCH',
      category: 'migration_error',
      summary: safeMsg,
      windowsHint:
        'Restore original LF line endings on server/db/migrations/*.sql (verify .gitattributes is present). Applied migrations are immutable — never edit them.',
    };
  }

  if (/duplicate migration|missing migration|schema mismatch/i.test(safeMsg)) {
    return {
      code: 'SCHEMA_OR_MIGRATION_MISMATCH',
      category: 'schema_mismatch',
      summary: safeMsg,
      windowsHint:
        'Run "npm run db:status" and compare server/db/migrations/ with schema_migrations. Do not manually alter migration history.',
    };
  }

  return {
    code: pgCode || 'DB_ERROR',
    category: 'unknown',
    summary: safeMsg || 'Unexpected PostgreSQL error.',
    windowsHint:
      'Check PostgreSQL service status ("Get-Service postgresql*"), verify .env settings without exposing credentials, and inspect PostgreSQL logs.',
  };
}
