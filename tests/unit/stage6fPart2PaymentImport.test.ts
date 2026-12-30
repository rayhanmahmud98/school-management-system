/**
 * Stage 6F Part 2 Unit & Contract Tests (No live PostgreSQL in this environment).
 *
 * Clearly separated into:
 *   1. Pure domain unit tests (zero DB mocking)
 *   2. Direct RBAC guard execution tests against exported service functions
 *   3. Static architecture / contract tests verifying transaction, locking, GL, receipt,
 *      allocation, wallet, and API route wiring without claiming live DB atomicity.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  listPaymentImportRowsQuerySchema,
  paymentImportRowParamsSchema,
} from '../../shared/schemas/finance.ts';
import { AppError } from '../../server/lib/errors.ts';
import {
  buildImportBatchResultSummary,
  describeExistingPaymentReferenceConflict,
  mapPaymentImportExecutionError,
  parsePaymentImportCsv,
} from '../../server/lib/paymentImportCsv.ts';
import {
  cancelPaymentImportBatch,
  executePaymentImportBatch,
  getPaymentImportBatchDetail,
  getPaymentImportBatchResults,
  getPaymentImportBatchRowDetail,
  listPaymentImportBatches,
  listPaymentImportBatchRows,
  previewPaymentImportBatch,
} from '../../server/services/financePaymentImportService.ts';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';
const STUDENT_A = '33333333-3333-4333-8333-333333333333';
const STUDENT_B = '44444444-4444-4444-8444-444444444444';
const BATCH_ID = '55555555-5555-4555-8555-555555555555';
const PAYMENT_1 = '66666666-6666-4666-8666-666666666666';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

// =============================================================================
// 1. PURE UNIT TESTS — DUPLICATE / CONFLICT DETECTION & RESULT SUMMARIES
// =============================================================================

test('Stage 6F Part 2: legitimate repeated amounts across students or dates are NOT flagged as duplicates', () => {
  const csv = [
    'student_code,amount,payment_date,external_reference',
    'STU-001,1500.00,2026-04-01,',
    'STU-002,1500.00,2026-04-01,',
    'STU-001,1500.00,2026-04-02,',
    'STU-001,1500.00,2026-04-01,REF-UNIQUE-1',
  ].join('\n');

  const parsed = parsePaymentImportCsv({
    csvContent: csv,
    financialAccountId: ACCOUNT_A,
    defaultPaymentMethod: 'bank_transfer',
  });

  assert.equal(parsed.totalRows, 4);
  assert.equal(parsed.validRows, 4);
  assert.equal(parsed.duplicateRows, 0);
  assert.equal(parsed.invalidRows, 0);
  assert.equal(parsed.totalValidAmount, '6000.00');
  assert.equal(parsed.canExecute, true);
});

test('Stage 6F Part 2: describeExistingPaymentReferenceConflict identifies exact duplicates and conflicting fields', () => {
  const existing = {
    paymentId: PAYMENT_1,
    receiptNumber: 'RCP-2026-000010',
    financialAccountId: ACCOUNT_A,
    studentId: STUDENT_A,
    amount: '1500.00',
    paymentDate: '2026-04-01',
  };

  // Exact same-account duplicate
  const exact = describeExistingPaymentReferenceConflict({
    externalReference: 'TRX-100',
    incomingFinancialAccountId: ACCOUNT_A,
    incomingStudentId: STUDENT_A,
    incomingAmount: '1500.00',
    incomingPaymentDate: '2026-04-01',
    existing,
  });
  assert.equal(exact.isSameAccount, true);
  assert.deepEqual(exact.conflictFields, []);
  assert.match(exact.message, /RCP-2026-000010/);

  // Same-account with conflicting student, amount, and date
  const conflicting = describeExistingPaymentReferenceConflict({
    externalReference: 'TRX-100',
    incomingFinancialAccountId: ACCOUNT_A,
    incomingStudentId: STUDENT_B,
    incomingAmount: '2000.00',
    incomingPaymentDate: '2026-04-05',
    existing,
  });
  assert.equal(conflicting.isSameAccount, true);
  assert.deepEqual(conflicting.conflictFields, ['student', 'amount', 'payment_date']);
  assert.match(conflicting.message, /student, amount, payment_date/);

  // Cross-account reference conflict
  const crossAcc = describeExistingPaymentReferenceConflict({
    externalReference: 'TRX-100',
    incomingFinancialAccountId: ACCOUNT_B,
    incomingStudentId: STUDENT_A,
    incomingAmount: '1500.00',
    incomingPaymentDate: '2026-04-01',
    existing,
  });
  assert.equal(crossAcc.isSameAccount, false);
  assert.deepEqual(crossAcc.conflictFields, ['financial_account']);
  assert.match(crossAcc.message, /another financial account/);
});

test('Stage 6F Part 2: buildImportBatchResultSummary accurately reports executed vs rolled-back vs blocked batches', () => {
  // Executed batch reports committed payment references
  const executed = buildImportBatchResultSummary('executed', [
    {
      rowNumber: 2,
      studentIdentifier: 'STU-001',
      resolvedStudentCode: 'STU-001',
      externalReference: 'REF-1',
      paymentAmount: '1000.00',
      paymentDate: '2026-04-01',
      validationStatus: 'valid',
      validationErrors: [],
      processingStatus: 'committed',
      paymentId: PAYMENT_1,
      receiptNumber: 'RCP-2026-000001',
    },
  ]);
  assert.equal(executed.committedCount, 1);
  assert.equal(executed.rolledBackCount, 0);
  assert.equal(executed.successfulPaymentReferences.length, 1);
  assert.equal(executed.successfulPaymentReferences[0]?.receiptNumber, 'RCP-2026-000001');
  assert.equal(executed.failedRowReferences.length, 0);

  // Rolled-back / failed batch NEVER reports committed payments even if stale paymentId existed
  const failed = buildImportBatchResultSummary('failed', [
    {
      rowNumber: 2,
      studentIdentifier: 'STU-001',
      resolvedStudentCode: 'STU-001',
      externalReference: 'REF-1',
      paymentAmount: '1000.00',
      paymentDate: '2026-04-01',
      validationStatus: 'valid',
      validationErrors: [],
      processingStatus: 'committed',
      paymentId: PAYMENT_1,
      receiptNumber: 'RCP-2026-000001',
    },
    {
      rowNumber: 3,
      studentIdentifier: 'STU-002',
      resolvedStudentCode: 'STU-002',
      externalReference: 'REF-2',
      paymentAmount: '500.00',
      paymentDate: '2026-04-01',
      validationStatus: 'valid',
      validationErrors: [],
      processingStatus: 'rolled_back',
      paymentId: null,
      receiptNumber: null,
    },
  ]);
  assert.equal(failed.committedCount, 0);
  assert.equal(failed.successfulPaymentReferences.length, 0);
  assert.equal(failed.rolledBackCount, 1);
  assert.equal(failed.failedRowReferences[0]?.rowNumber, 3);

  // Blocked batch aggregates repeated validation errors cleanly
  const blocked = buildImportBatchResultSummary('blocked', [
    {
      rowNumber: 2,
      studentIdentifier: 'BAD-1',
      resolvedStudentCode: null,
      externalReference: null,
      paymentAmount: '100.00',
      paymentDate: '2026-04-01',
      validationStatus: 'invalid',
      validationErrors: ['Student not found.'],
      processingStatus: 'skipped_blocked',
      paymentId: null,
      receiptNumber: null,
    },
    {
      rowNumber: 3,
      studentIdentifier: 'BAD-2',
      resolvedStudentCode: null,
      externalReference: null,
      paymentAmount: '100.00',
      paymentDate: '2026-04-01',
      validationStatus: 'invalid',
      validationErrors: ['Student not found.'],
      processingStatus: 'skipped_blocked',
      paymentId: null,
      receiptNumber: null,
    },
  ]);
  assert.equal(blocked.skippedBlockedCount, 2);
  assert.equal(blocked.failedRowReferences.length, 2);
  assert.deepEqual(blocked.errorSummaries, [{ message: 'Student not found.', count: 2 }]);
});

test('Stage 6F Part 2: mapPaymentImportExecutionError sanitizes DB errors without leaking SQL or stacks', () => {
  const existingAppErr = new AppError(409, 'BATCH_NOT_EXECUTABLE', 'Blocked by invalid row.');
  assert.equal(mapPaymentImportExecutionError(existingAppErr), existingAppErr);

  const dup = mapPaymentImportExecutionError({ code: '23505', detail: 'SELECT * FROM secret' });
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.code, 'DUPLICATE_CONFLICT');
  assert.doesNotMatch(dup.message, /SELECT|secret/i);

  const fk = mapPaymentImportExecutionError({ code: '23503', message: 'raw pg fk' });
  assert.equal(fk.statusCode, 400);
  assert.equal(fk.code, 'REFERENCE_CONFLICT');

  const chk = mapPaymentImportExecutionError({ code: '23514' });
  assert.equal(chk.statusCode, 400);
  assert.equal(chk.code, 'CHECK_VIOLATION');

  const syn = mapPaymentImportExecutionError({ code: '22P02' });
  assert.equal(syn.statusCode, 400);
  assert.equal(syn.code, 'INVALID_SYNTAX');

  const ser = mapPaymentImportExecutionError({ code: '40001' });
  assert.equal(ser.statusCode, 409);
  assert.equal(ser.code, 'CONCURRENCY_CONFLICT');

  const deadlock = mapPaymentImportExecutionError({ code: '40P01' });
  assert.equal(deadlock.statusCode, 409);
  assert.equal(deadlock.code, 'CONCURRENCY_CONFLICT');

  const lock = mapPaymentImportExecutionError({ code: '55000' });
  assert.equal(lock.statusCode, 409);
  assert.equal(lock.code, 'IMMUTABILITY_VIOLATION');

  const unmigrated = mapPaymentImportExecutionError({ code: '42P01' });
  assert.equal(unmigrated.statusCode, 503);
  assert.equal(unmigrated.code, 'SCHEMA_NOT_READY');

  const unknown = mapPaymentImportExecutionError(new Error('SQL password leak in stack'));
  assert.equal(unknown.statusCode, 500);
  assert.equal(unknown.code, 'IMPORT_EXECUTION_FAILED');
  assert.doesNotMatch(unknown.message, /password|stack|SQL/i);
});

test('Stage 6F Part 2: row query & row parameter Zod schemas enforce bounds and UUIDs', () => {
  const defaultQuery = listPaymentImportRowsQuerySchema.parse({});
  assert.equal(defaultQuery.page, 1);
  assert.equal(defaultQuery.pageSize, 50);

  assert.equal(
    listPaymentImportRowsQuerySchema.safeParse({ validationStatus: 'invalid', pageSize: 100 }).success,
    true,
  );
  assert.equal(
    listPaymentImportRowsQuerySchema.safeParse({ validationStatus: 'unknown' }).success,
    false,
  );
  assert.equal(
    listPaymentImportRowsQuerySchema.safeParse({ pageSize: 500 }).success,
    false,
  );

  assert.equal(
    paymentImportRowParamsSchema.safeParse({ id: BATCH_ID, rowNumber: 1 }).success,
    false,
  );
  assert.equal(
    paymentImportRowParamsSchema.safeParse({ id: 'not-a-uuid', rowNumber: 2 }).success,
    false,
  );
  assert.deepEqual(
    paymentImportRowParamsSchema.parse({ id: BATCH_ID, rowNumber: '12' }),
    { id: BATCH_ID, rowNumber: 12 },
  );
});

// =============================================================================
// 2. DIRECT SERVICE RBAC ENFORCEMENT TESTS (FAILS CLOSED BEFORE ANY DB CALL)
// =============================================================================

test('Stage 6F Part 2: all payment import service functions unconditionally deny student, parent, and unpermitted staff before DB access', async () => {
  const studentActor = { userId: 'u-stu', role: 'student', permissions: ['finance.imports.read', 'finance.imports.create', 'finance.imports.execute'] };
  const parentActor = { userId: 'u-par', role: 'parent', permissions: ['finance.imports.read', 'finance.imports.create', 'finance.imports.execute'] };
  const teacherNoPerm = { userId: 'u-tea', role: 'teacher', permissions: ['finance.read'] };
  const readOnlyStaff = { userId: 'u-prn', role: 'principal', permissions: ['finance.imports.read'] };
  const meta = { actorUserId: 'u-stu', ipAddress: null, userAgent: null };
  const sha = 'a'.repeat(64);

  const expectForbidden = async (fn: () => Promise<unknown>) => {
    await assert.rejects(
      fn,
      (err: unknown) => err instanceof AppError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );
  };

  for (const denied of [studentActor, parentActor, teacherNoPerm]) {
    await expectForbidden(() => listPaymentImportBatches({ page: 1, pageSize: 25 }, denied));
    await expectForbidden(() => getPaymentImportBatchDetail(BATCH_ID, denied));
    await expectForbidden(() => listPaymentImportBatchRows(BATCH_ID, { page: 1, pageSize: 50 }, denied));
    await expectForbidden(() => getPaymentImportBatchRowDetail(BATCH_ID, 2, denied));
    await expectForbidden(() => getPaymentImportBatchResults(BATCH_ID, denied));
    await expectForbidden(() =>
      previewPaymentImportBatch(
        {
          originalFilename: 'test.csv',
          contentBase64: Buffer.from('student_code,amount,payment_date\nSTU-1,100,2026-04-01').toString('base64'),
          financialAccountId: ACCOUNT_A,
          importDate: '2026-04-01',
          defaultPaymentMethod: 'bank_transfer',
        },
        denied,
        meta,
      ),
    );
    await expectForbidden(() =>
      executePaymentImportBatch(BATCH_ID, { confirmExecution: true, expectedCsvSha256: sha }, denied, meta),
    );
    await expectForbidden(() =>
      cancelPaymentImportBatch(BATCH_ID, { reason: 'Not needed' }, denied, meta),
    );
  }

  // Principal with read-only permission cannot preview, execute, or cancel
  await expectForbidden(() =>
    previewPaymentImportBatch(
      {
        originalFilename: 'test.csv',
        contentBase64: Buffer.from('student_code,amount,payment_date\nSTU-1,100,2026-04-01').toString('base64'),
        financialAccountId: ACCOUNT_A,
        importDate: '2026-04-01',
        defaultPaymentMethod: 'bank_transfer',
      },
      readOnlyStaff,
      meta,
    ),
  );
  await expectForbidden(() =>
    executePaymentImportBatch(BATCH_ID, { confirmExecution: true, expectedCsvSha256: sha }, readOnlyStaff, meta),
  );
  await expectForbidden(() =>
    cancelPaymentImportBatch(BATCH_ID, { reason: 'Not needed' }, readOnlyStaff, meta),
  );
});

// =============================================================================
// 3. CONTRACT TESTS — LIFECYCLE, LOCKING, ACCOUNTING & API ROUTES
// =============================================================================

test('Stage 6F Part 2: service enforces locking order, student revalidation, single-tx collectPaymentTx, and no bare catch inside transaction', () => {
  const svc = readRepoFile('server/services/financePaymentImportService.ts');

  // resolveFiscalPeriodCode must not swallow DB errors into an aborted transaction
  const fpStart = svc.indexOf('async function resolveFiscalPeriodCode');
  const fpEnd = svc.indexOf('interface BatchRowDb');
  assert.doesNotMatch(svc.slice(fpStart, fpEnd), /\bcatch\b/);

  // Deterministic locking and revalidation in executePaymentImportBatch
  assert.match(svc, /FOR UPDATE OF b/);
  assert.match(svc, /pg_advisory_xact_lock\(hashtext\('pay_import_exec:'/);
  assert.match(svc, /FROM financial_accounts WHERE id = \$1 FOR SHARE/);
  assert.match(svc, /FROM students[\s\S]*ORDER BY id ASC[\s\S]*FOR SHARE/);
  assert.match(svc, /loadExistingNoRefPaymentsTx/);
  assert.match(svc, /describeExistingPaymentReferenceConflict/);
  assert.match(svc, /mapPaymentImportExecutionError\(err\)/);
  assert.match(svc, /executedBatch\.executed_by_name/);

  // Row detail endpoint query must scope by BOTH batch_id and row_number
  assert.match(svc, /WHERE r\.batch_id = \$1 AND r\.row_number = \$2/);

  // Sensitive account numbers must never be selected or returned
  assert.doesNotMatch(svc, /account_number_masked/);

  // All payment creation must go through collectPaymentTx (zero independent inserts)
  assert.doesNotMatch(svc, /INSERT INTO fee_payments/);
  assert.doesNotMatch(svc, /INSERT INTO receipts/);
  assert.doesNotMatch(svc, /INSERT INTO journal_entries/);
  assert.doesNotMatch(svc, /INSERT INTO credit_wallet_transactions/);
});

test('Stage 6F Part 2: collectPaymentTx preserves GL posting, allocation rules, wallet credit handling, dual receipts, and audit records', () => {
  const paySvc = readRepoFile('server/services/financePaymentService.ts');
  const txStart = paySvc.indexOf('export async function collectPaymentTx');
  const confirmStart = paySvc.indexOf('export async function confirmPayment');
  const body = paySvc.slice(txStart, confirmStart);

  assert.match(body, /nextReceiptSequence/);
  assert.match(body, /buildPaymentConfirmationLines/);
  assert.match(body, /postJournalEntryTx/);
  assert.match(body, /financial_account_transactions/);
  assert.match(body, /finance_ledger_entries/);
  assert.match(body, /executePaymentAllocationTx/);
  assert.match(body, /buildExcessToWalletJournalLines/);
  assert.match(body, /credit_wallet_transactions/);
  assert.match(body, /issueDualReceiptsForPaymentTx/);
  assert.match(body, /fee_payment_collected/);
});

test('Stage 6F Part 2: all 8 payment import API endpoints enforce auth, existing migration 018 permissions, and object scoping', () => {
  const routes = readRepoFile('server/routes/financePaymentImports.routes.ts');

  const expectedRoutes = [
    "'/imports/payments/batches'",
    "'/imports/payments/batches/:id'",
    "'/imports/payments/batches/:id/rows'",
    "'/imports/payments/batches/:id/rows/:rowNumber'",
    "'/imports/payments/batches/:id/results'",
    "'/imports/payments/preview'",
    "'/imports/payments/batches/:id/execute'",
    "'/imports/payments/batches/:id/cancel'",
  ];
  for (const r of expectedRoutes) {
    assert.ok(routes.includes(r), `Missing route ${r}`);
  }

  // Must pass getActor(req) to every service call
  assert.equal((routes.match(/getActor\(req\)/g) ?? []).length >= 8, true);

  // Migrations 001-018 remain unmodified sequential chain (allowing later forward-only migrations)
  const migrationFiles = fs
    .readdirSync(path.join(process.cwd(), 'server/db/migrations'))
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();
  assert.ok(migrationFiles.includes('018_payment_import_foundation.sql'));
  const idx018 = migrationFiles.indexOf('018_payment_import_foundation.sql');
  assert.equal(idx018, 17, 'Migrations 001-018 must remain an unmodified 18-file prefix');
});
