import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  CUTOVER_EXECUTION_CONFIRMATION_PHRASE,
  createCutoverBackupAttestationSchema,
  executeCutoverBatchSchema,
} from '../../shared/schemas/finance.ts';
import {
  BACKUP_ATTESTATION_DECLARATION,
  STAGE6G_CUTOVER_PERMISSIONS,
  buildBalancedCutoverJournalLines,
  collectCutoverExecutionBlockers,
  computeBatchPreviewFingerprint,
  evaluateCutoverExecutionAvailability,
  hasStage6gCutoverPermission,
  isLegacyCutoverExecutionEnabled,
  sanitizeCutoverExecutionError,
  validateGuardedCutoverExecutionPreconditions,
  type GuardedCutoverExecutionPreconditions,
} from '../../server/lib/legacyCutover.ts';
import { AppError } from '../../server/lib/errors.ts';
import {
  createCutoverBackupAttestation,
  executeCutoverBatch,
  getCutoverExecutionAvailability,
  listCutoverBackupAttestations,
  listCutoverExecutionEntries,
  listCutoverExecutions,
} from '../../server/services/financeLegacyCutoverExecutionService.ts';

function readProjectFile(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
}

function makeBaseFingerprint(amount = '1500.00', classification: 'eligible_row_level_bridge' | 'opening_balance_required' = 'eligible_row_level_bridge') {
  return computeBatchPreviewFingerprint({
    cutoverType: 'invoices_row_bridge',
    sourceTable: 'student_fee_invoices',
    targetAccountingScope: 'gl_posted',
    cutoverDate: '2026-12-30',
    academicYearId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    sourcePeriodStart: '2026-07-01',
    sourcePeriodEnd: '2026-12-30',
    totalRows: 1,
    eligibleRows: classification === 'eligible_row_level_bridge' ? 1 : 0,
    openingBalanceRows: classification === 'opening_balance_required' ? 1 : 0,
    alreadyPostedRows: 0,
    ineligibleRows: 0,
    duplicateRows: 0,
    manualReviewRows: 0,
    sourceTotalAmount: amount,
    proposedDebitTotal: amount,
    proposedCreditTotal: amount,
    openingBalanceTotal: classification === 'opening_balance_required' ? amount : '0.00',
    varianceAmount: '0.00',
    rows: [
      {
        sourceRecordType: 'student_fee_invoice',
        sourceRecordId: '11111111-1111-4111-8111-111111111101',
        classification,
        sourceFingerprint: 'a'.repeat(64),
      },
    ],
  });
}

function makeReadyPreconditions(
  overrides: Partial<GuardedCutoverExecutionPreconditions> = {},
): GuardedCutoverExecutionPreconditions {
  const fp = makeBaseFingerprint();
  return {
    featureFlagEnabled: true,
    infrastructureAvailable: true,
    batchStatus: 'approved',
    targetAccountingScope: 'gl_posted',
    isReconciled: true,
    varianceAmount: '0.00',
    proposedDebitTotal: '1500.00',
    proposedCreditTotal: '1500.00',
    ineligibleRows: 0,
    manualReviewRows: 0,
    eligibleRows: 1,
    openingBalanceRows: 0,
    approvalRequestId: 'apr-11111111-1111-4111-8111-111111111101',
    approvalRequestType: 'legacy_cutover',
    approvalTargetId: 'bat-11111111-1111-4111-8111-111111111101',
    batchId: 'bat-11111111-1111-4111-8111-111111111101',
    approvalStatus: 'approved',
    approvalConsumed: false,
    requestedBy: 'maker-user-1',
    approvedBy: 'checker-user-2',
    executedBy: 'executor-user-3',
    hasValidBackupAttestation: true,
    approvedPreviewFingerprint: fp,
    storedPreviewFingerprint: fp,
    livePreviewFingerprint: fp,
    hasCompletedExecution: false,
    hasRunningExecution: false,
    ...overrides,
  };
}

describe('Stage 6G Part 2 — Feature Flag, Backup Attestation & Execution Preconditions (Unit Tests)', () => {
  it('1 & 2. keeps execution disabled by default and activates only for exact "true"', () => {
    assert.equal(isLegacyCutoverExecutionEnabled(undefined), false);
    assert.equal(isLegacyCutoverExecutionEnabled(''), false);
    assert.equal(isLegacyCutoverExecutionEnabled('false'), false);
    assert.equal(isLegacyCutoverExecutionEnabled('0'), false);
    assert.equal(isLegacyCutoverExecutionEnabled('1'), false);
    assert.equal(isLegacyCutoverExecutionEnabled('yes'), false);
    assert.equal(isLegacyCutoverExecutionEnabled('TRUE'), false);
    assert.equal(isLegacyCutoverExecutionEnabled('True'), false);
    assert.equal(isLegacyCutoverExecutionEnabled('true'), true);
    assert.equal(isLegacyCutoverExecutionEnabled('  true  '), true);

    const disabledAvailability = evaluateCutoverExecutionAvailability({
      featureFlagEnabled: false,
      infrastructureAvailable: false,
      hasExecutePermission: true,
    });
    assert.equal(disabledAvailability.executionEnabled, false);
    assert.equal(disabledAvailability.canAttemptExecution, false);
    assert.ok(
      disabledAvailability.blockingConditions.some((b) => b.code === 'CUTOVER_EXECUTION_DISABLED'),
    );
    assert.ok(
      disabledAvailability.blockingConditions.some((b) => b.code === 'DATABASE_UNAVAILABLE'),
    );
  });

  it('3. validates backup attestation input strictly and rejects client-supplied user/timestamp fields', () => {
    assert.match(BACKUP_ATTESTATION_DECLARATION, /does NOT prove/i);

    const valid = createCutoverBackupAttestationSchema.safeParse({
      backupReference: 'pg_dump-staging-2026-12-30T10:00Z.sha256',
      backupVerifiedConfirmed: true,
      attestationNote: 'Verified checksum and restore into scratch DB.',
    });
    assert.equal(valid.success, true);

    const unconfirmed = createCutoverBackupAttestationSchema.safeParse({
      backupReference: 'pg_dump-staging-2026-12-30',
      backupVerifiedConfirmed: false,
    });
    assert.equal(unconfirmed.success, false);

    const spoofedUser = createCutoverBackupAttestationSchema.safeParse({
      backupReference: 'pg_dump-staging-2026-12-30',
      backupVerifiedConfirmed: true,
      attestedBy: '00000000-0000-4000-8000-000000000099',
    });
    assert.equal(spoofedUser.success, false);

    const spoofedTs = createCutoverBackupAttestationSchema.safeParse({
      backupReference: 'pg_dump-staging-2026-12-30',
      backupVerifiedConfirmed: true,
      attestedAt: '2026-01-01T00:00:00Z',
    });
    assert.equal(spoofedTs.success, false);
  });

  it('4–10. blocks execution on missing backup, invalid approval, self-approval, executor=approver, variance, stale fingerprint, source drift, and ineligible/manual-review rows', () => {
    // Baseline ready passes
    assert.doesNotThrow(() => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions()));

    // 4. Missing backup attestation
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ hasValidBackupAttestation: false })),
      (err: unknown) => err instanceof AppError && err.code === 'BACKUP_ATTESTATION_REQUIRED' && err.statusCode === 409,
    );

    // 5. Invalid approval (wrong target / wrong status)
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ approvalTargetId: 'other-batch' })),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_APPROVAL_MISSING',
    );
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ approvalStatus: 'pending' })),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_APPROVAL_NOT_VALID',
    );

    // 6. Self-approval & executor === approver (no admin bypass)
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ approvedBy: 'maker-user-1' })),
      (err: unknown) => err instanceof AppError && err.code === 'SELF_APPROVAL_FORBIDDEN' && err.statusCode === 403,
    );
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ executedBy: 'checker-user-2' })),
      (err: unknown) => err instanceof AppError && err.code === 'EXECUTOR_EQUALS_APPROVER_FORBIDDEN' && err.statusCode === 403,
    );

    // 7. Non-zero reconciliation variance
    assert.throws(
      () =>
        validateGuardedCutoverExecutionPreconditions(
          makeReadyPreconditions({ isReconciled: false, varianceAmount: '0.01' }),
        ),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_UNRECONCILED_VARIANCE',
    );

    // 8. Stale preview fingerprint
    assert.throws(
      () =>
        validateGuardedCutoverExecutionPreconditions(
          makeReadyPreconditions({ storedPreviewFingerprint: 'b'.repeat(64) }),
        ),
      (err: unknown) => err instanceof AppError && err.code === 'STALE_PREVIEW_FINGERPRINT',
    );

    // 9. Changed source records after approval
    assert.throws(
      () =>
        validateGuardedCutoverExecutionPreconditions(
          makeReadyPreconditions({ livePreviewFingerprint: makeBaseFingerprint('1500.01') }),
        ),
      (err: unknown) => err instanceof AppError && err.code === 'SOURCE_RECORDS_CHANGED',
    );

    // 10. Ineligible missing-data & manual-review classifications blocked
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ ineligibleRows: 2 })),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_INELIGIBLE_RECORDS_PRESENT',
    );
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ manualReviewRows: 1 })),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_MANUAL_REVIEW_PENDING',
    );

    // Dry-run scope never executes
    assert.throws(
      () =>
        validateGuardedCutoverExecutionPreconditions(
          makeReadyPreconditions({ targetAccountingScope: 'dry_run_only' }),
        ),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_DRY_RUN_ONLY',
    );

    // Already completed / concurrent running / consumed approval blocked
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ hasCompletedExecution: true })),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_ALREADY_EXECUTED',
    );
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ hasRunningExecution: true })),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_EXECUTION_IN_PROGRESS',
    );
    assert.throws(
      () => validateGuardedCutoverExecutionPreconditions(makeReadyPreconditions({ approvalConsumed: true })),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_APPROVAL_ALREADY_CONSUMED',
    );

    const blockers = collectCutoverExecutionBlockers(
      makeReadyPreconditions({ featureFlagEnabled: false, hasValidBackupAttestation: false }),
    );
    assert.equal(blockers.length, 2);
  });

  it('14. builds balanced double-entry lines and forbids liability-as-revenue or missing physical account', () => {
    const bridge = buildBalancedCutoverJournalLines({
      classification: 'eligible_row_level_bridge',
      sourceRecordType: 'fee_payment',
      debitAccountCode: '1010',
      creditAccountCode: '2100',
      debitLedgerAccountId: 'la-1010',
      creditLedgerAccountId: 'la-2100',
      amount: '2500.50',
      studentId: 'stu-1',
      financialAccountId: 'fa-bank-1',
      memo: 'Payment bridge',
    });
    assert.equal(bridge.sourceType, 'legacy_bridge');
    assert.equal(bridge.lines[0]?.debitAmount, '2500.50');
    assert.equal(bridge.lines[1]?.creditAmount, '2500.50');
    assert.equal(bridge.lines[0]?.financialAccountId, 'fa-bank-1');

    // Opening balance never attaches fabricated physical financialAccountId
    const ob = buildBalancedCutoverJournalLines({
      classification: 'opening_balance_required',
      sourceRecordType: 'fee_payment',
      debitAccountCode: '3000',
      creditAccountCode: '2100',
      debitLedgerAccountId: 'la-3000',
      creditLedgerAccountId: 'la-2100',
      amount: '750.00',
      studentId: 'stu-1',
      financialAccountId: null,
      memo: 'Opening balance',
    });
    assert.equal(ob.sourceType, 'opening_balance');
    assert.equal(ob.lines[0]?.financialAccountId, null);

    // Strictly forbid wallet (2200), refund (2300), or unallocated receipt (2100) as revenue (4xxx)
    for (const code of ['2100', '2200', '2300']) {
      assert.throws(
        () =>
          buildBalancedCutoverJournalLines({
            classification: 'eligible_row_level_bridge',
            sourceRecordType: 'student_fee_invoice',
            debitAccountCode: code,
            creditAccountCode: '4000',
            debitLedgerAccountId: `la-${code}`,
            creditLedgerAccountId: 'la-4000',
            amount: '100.00',
            studentId: 'stu-1',
            financialAccountId: null,
            memo: 'Invalid revenue recognition',
          }),
        (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_LIABILITY_AS_REVENUE_FORBIDDEN',
      );
    }

    // Never debit cash/bank/MFS for bridge payment without physical financial account
    assert.throws(
      () =>
        buildBalancedCutoverJournalLines({
          classification: 'eligible_row_level_bridge',
          sourceRecordType: 'fee_payment',
          debitAccountCode: '1010',
          creditAccountCode: '2100',
          debitLedgerAccountId: 'la-1010',
          creditLedgerAccountId: 'la-2100',
          amount: '100.00',
          studentId: 'stu-1',
          financialAccountId: null,
          memo: 'Missing physical account',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_MISSING_FINANCIAL_ACCOUNT',
    );
  });

  it('validates execute request schema strictly and sanitizes DB errors without leaking SQL', () => {
    assert.equal(
      executeCutoverBatchSchema.safeParse({
        idempotencyKey: 'cutover-exec-key-001',
        confirmationPhrase: CUTOVER_EXECUTION_CONFIRMATION_PHRASE,
      }).success,
      true,
    );
    assert.equal(
      executeCutoverBatchSchema.safeParse({
        idempotencyKey: 'cutover-exec-key-001',
        confirmationPhrase: 'YES',
      }).success,
      false,
    );
    assert.equal(
      executeCutoverBatchSchema.safeParse({
        idempotencyKey: 'cutover-exec-key-001',
        confirmationPhrase: CUTOVER_EXECUTION_CONFIRMATION_PHRASE,
        featureFlagEnabled: true,
      }).success,
      false,
    );

    const pgDup = sanitizeCutoverExecutionError({
      code: '23505',
      message: 'duplicate key value violates unique constraint "idx_cutover_exec_entries_posted_source_unique" DETAIL: student_id=secret',
    });
    assert.equal(pgDup.code, 'CUTOVER_DUPLICATE_CONFLICT');
    assert.doesNotMatch(pgDup.message, /SELECT|constraint|student_id|idx_/i);

    const unknown = sanitizeCutoverExecutionError(new Error('ERROR: relation "secret_table" failed'));
    assert.equal(unknown.code, 'CUTOVER_EXECUTION_FAILED');
    assert.doesNotMatch(unknown.message, /secret_table|relation/i);
  });

  it('23. denies student, parent, and unpermitted staff before DB access & blocks disabled feature flag in service', async () => {
    const meta = { actorUserId: 'stu-1', ipAddress: '127.0.0.1', userAgent: 'node-test' };
    for (const role of ['student', 'parent'] as const) {
      const denied = { userId: `${role}-1`, role, permissions: [...STAGE6G_CUTOVER_PERMISSIONS] };
      await assert.rejects(() => getCutoverExecutionAvailability(denied), /Students and parents/i);
      await assert.rejects(
        () =>
          createCutoverBackupAttestation(
            'bat-1',
            { backupReference: 'bkp-001', backupVerifiedConfirmed: true },
            denied,
            meta,
          ),
        /Students and parents/i,
      );
      await assert.rejects(() => listCutoverBackupAttestations('bat-1', denied), /Students and parents/i);
      await assert.rejects(
        () => listCutoverExecutions('bat-1', { page: 1, pageSize: 25 }, denied),
        /Students and parents/i,
      );
      await assert.rejects(
        () => listCutoverExecutionEntries('exec-1', { page: 1, pageSize: 50 }, denied),
        /Students and parents/i,
      );
      await assert.rejects(
        () =>
          executeCutoverBatch(
            'bat-1',
            {
              idempotencyKey: 'exec-denied-001',
              confirmationPhrase: CUTOVER_EXECUTION_CONFIRMATION_PHRASE,
            },
            denied,
            meta,
          ),
        /Students and parents/i,
      );
    }

    // Even admin cannot execute when LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED is unset/false.
    const admin = { userId: 'admin-1', role: 'admin', permissions: [...STAGE6G_CUTOVER_PERMISSIONS] };
    assert.equal(hasStage6gCutoverPermission('teacher', [], 'finance.cutover.execute'), false);
    await assert.rejects(
      () =>
        executeCutoverBatch(
          'bat-1',
          {
            idempotencyKey: 'exec-disabled-001',
            confirmationPhrase: CUTOVER_EXECUTION_CONFIRMATION_PHRASE,
          },
          admin,
          meta,
        ),
      (err: unknown) => err instanceof AppError && err.code === 'CUTOVER_EXECUTION_DISABLED' && err.statusCode === 503,
    );
  });
});

describe('Stage 6G Part 2 — Migration 020 & Guarded Execution Architecture Contracts', () => {
  it('11–20. migration 020 defines backup attestations, execution lifecycle, unique duplicate/opening/concurrency/approval-consumption indexes, and immutability triggers', () => {
    const sql = readProjectFile('server/db/migrations/020_legacy_cutover_execution.sql');
    assert.match(sql, /'legacy_bridge'/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS legacy_cutover_backup_attestations/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS legacy_cutover_executions/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS legacy_cutover_execution_entries/);
    assert.match(sql, /backup_verified_confirmed = TRUE/);
    assert.match(sql, /legacy_cutover_exec_no_self_approval/);
    assert.match(sql, /legacy_cutover_exec_distinct_executor/);
    assert.match(sql, /legacy_cutover_exec_completed_balanced/);
    assert.match(sql, /idx_legacy_cutover_executions_completed_batch_unique/);
    assert.match(sql, /idx_legacy_cutover_executions_running_batch_unique/);
    assert.match(sql, /idx_legacy_cutover_executions_completed_approval_unique/);
    assert.match(sql, /idx_cutover_exec_entries_posted_source_unique/);
    assert.match(sql, /idx_cutover_exec_entries_posted_fingerprint_unique/);
    assert.match(sql, /idx_cutover_exec_entries_posted_ob_unique/);
    assert.match(sql, /trg_legacy_cutover_backup_attestations_immutable/);
    assert.match(sql, /trg_legacy_cutover_executions_guard/);
    assert.match(sql, /trg_legacy_cutover_execution_entries_immutable/);
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT);/m);
    assert.doesNotMatch(sql, /\bDROP TABLE\b|\bTRUNCATE\b/i);
  });

  it('preserves migrations 001–019, enforces advisory lock + postJournalEntryTx reuse + zero operational-table mutations, and keeps flag unset in .env.example', () => {
    const migrationFiles = fs
      .readdirSync(path.join(process.cwd(), 'server/db/migrations'))
      .filter((f) => /^\d{3}_.+\.sql$/.test(f))
      .sort();
    assert.equal(migrationFiles.at(-1), '020_legacy_cutover_execution.sql');
    assert.equal(migrationFiles.indexOf('019_legacy_cutover_foundation.sql'), 18);

    const execService = readProjectFile('server/services/financeLegacyCutoverExecutionService.ts');
    assert.match(execService, /pg_advisory_xact_lock\(hashtext\('school_monitor_cutover_exec:'/);
    assert.match(execService, /postJournalEntryTx/);
    assert.match(execService, /allowSoftClosedOverride:\s*false/);
    assert.match(execService, /skipped_already_posted/);
    assert.match(execService, /skipped_duplicate/);
    assert.match(execService, /opening_balance_posted/);
    assert.match(execService, /status = 'executed'/);
    assert.match(execService, /recordFailedExecutionAuditBestEffort/);
    assert.doesNotMatch(
      execService,
      /\b(INSERT INTO|UPDATE|DELETE FROM)\s+(student_fee_invoices|fee_payments|fee_waivers|payment_allocations|credit_wallet_transactions|journal_entries|journal_entry_lines)\b/i,
    );
    assert.doesNotMatch(execService, /account_number_masked/);

    const routes = readProjectFile('server/routes/financeLegacyCutover.routes.ts');
    for (const r of [
      "'/cutover/execution-availability'",
      "'/cutover/batches/:id/backup-attestations'",
      "'/cutover/batches/:id/executions'",
      "'/cutover/executions/:executionId/entries'",
      "'/cutover/batches/:id/execute'",
    ]) {
      assert.ok(routes.includes(r), `Missing route ${r}`);
    }

    const envExample = readProjectFile('.env.example');
    assert.match(envExample, /^LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED=\s*$/m);
    assert.doesNotMatch(envExample, /LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED=true/i);
  });
});
