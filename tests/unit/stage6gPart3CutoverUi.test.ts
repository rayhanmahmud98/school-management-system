import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ApiClientError } from '../../src/lib/api.ts';
import { CUTOVER_EXECUTION_CONFIRMATION_PHRASE } from '../../shared/schemas/finance.ts';
import {
  BACKUP_ATTESTATION_NOTICE,
  DEFAULT_CUTOVER_CURRENCY,
  EXECUTION_DISABLED_MESSAGE,
  EXECUTION_WARNING_MESSAGE,
  computeCutoverDashboardStats,
  evaluateCutoverApprovalEligibility,
  evaluateCutoverExecutionUiState,
  extractBatchBlockers,
  extractBatchPreviewFingerprint,
  filterCutoverRowsClientSide,
  formatCutoverApiError,
  formatCutoverMoney,
  formatMinorUnitsExact,
  generateCutoverExecutionIdempotencyKey,
  getCutoverBatchStatusMeta,
  getCutoverClassificationMeta,
  hasStage6gPermissionUi,
  parseMoneyMinorSafe,
  validateBackupAttestationForm,
} from '../../src/components/finance/stage6gHelpers.ts';
import type {
  CutoverBackupAttestationDto,
  CutoverBatchDto,
  CutoverExecutionAvailabilityDto,
  CutoverRowDto,
} from '../../src/components/finance/types.ts';

const ROOT = process.cwd();
const VALID_FINGERPRINT = 'a'.repeat(64);

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function makeBatch(overrides: Partial<CutoverBatchDto> = {}): CutoverBatchDto {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    batchNumber: 'CUT-2026-0001',
    name: 'Historical Tuition Bridge Preview',
    status: 'previewed',
    targetAccountingScope: 'gl_bridge',
    cutoffDate: '2026-06-30',
    sourceStartDate: '2025-07-01',
    sourceEndDate: '2026-06-30',
    fiscalPeriodId: null,
    currencyCode: 'BDT',
    counts: {
      totalRows: 12,
      eligibleRows: 10,
      openingBalanceRows: 1,
      alreadyPostedRows: 1,
      duplicateRows: 0,
      ineligibleRows: 0,
      manualReviewRows: 0,
    },
    reconciliation: {
      legacyReceivablesTotal: '150000.00',
      legacyPaymentsTotal: '120000.00',
      legacyWaiversTotal: '5000.00',
      glEligibleTotal: '150000.00',
      openingBalanceTotal: '25000.00',
      alreadyPostedTotal: '0.00',
      excludedTotal: '0.00',
      varianceAmount: '0.00',
      isReconciled: true,
      summary: { previewFingerprint: VALID_FINGERPRINT, blockers: [] },
    },
    approvalRequestId: null,
    approvedBy: null,
    approvedAt: null,
    rejectionReason: null,
    cancelledBy: null,
    cancelledAt: null,
    cancellationReason: null,
    previewedAt: '2026-12-30T10:00:00.000Z',
    executedAt: null,
    createdBy: '00000000-0000-4000-8000-000000000010',
    createdByName: 'Finance Manager',
    createdAt: '2026-12-30T09:50:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
    ...overrides,
  };
}

function makeRow(overrides: Partial<CutoverRowDto> = {}): CutoverRowDto {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    batchId: '00000000-0000-4000-8000-000000000001',
    sourceRecordType: 'student_fee_invoice',
    sourceRecordId: '00000000-0000-4000-8000-000000000201',
    sourceReference: 'INV-2026-0101',
    sourceDate: '2026-01-15',
    sourceAmount: '15000.00',
    normalizedAmount: '15000.00',
    classification: 'eligible_row_level_bridge',
    exclusionReason: null,
    targetDebitAccountCode: '1100',
    targetCreditAccountCode: '4000',
    targetJournalEntryId: null,
    existingJournalEntryId: null,
    idempotencyKey: 'cutover:inv:201',
    ...overrides,
  };
}

function makeAvailability(
  overrides: Partial<CutoverExecutionAvailabilityDto> = {},
): CutoverExecutionAvailabilityDto {
  return {
    executionEnabled: false,
    infrastructureAvailable: true,
    confirmationPhrase: CUTOVER_EXECUTION_CONFIRMATION_PHRASE,
    blockingConditions: [
      { code: 'CUTOVER_EXECUTION_DISABLED', message: EXECUTION_DISABLED_MESSAGE },
    ],
    ...overrides,
  };
}

function makeAttestation(
  overrides: Partial<CutoverBackupAttestationDto> = {},
): CutoverBackupAttestationDto {
  return {
    id: '00000000-0000-4000-8000-000000000301',
    batchId: '00000000-0000-4000-8000-000000000001',
    backupReference: 'pg_dump-2026-12-30-verified.sql.gz',
    backupVerifiedConfirmed: true,
    notes: 'Checksum matched offline archive.',
    attestedBy: '00000000-0000-4000-8000-000000000010',
    attestedByName: 'Finance Manager',
    attestedAt: '2026-12-30T11:00:00.000Z',
    ...overrides,
  };
}

// Note: These are pure helper unit tests and static component/API contract checks.
// Live PostgreSQL integration and authenticated browser flows remain NOT VERIFIED while PostgreSQL is unavailable.

test('1. FinanceView wires Legacy Cutover tab and shared Approvals tab visibility', () => {
  const financeView = readRepoFile('src/components/finance/FinanceView.tsx');
  assert.match(financeView, /\| 'cutover'/);
  assert.match(financeView, /import \{ LegacyCutoverPanel \} from '\.\/LegacyCutoverPanel\.tsx';/);
  assert.match(financeView, /canReadCutover && \(/);
  assert.match(financeView, /<LegacyCutoverPanel/);
  assert.match(financeView, /canManageCutover \|\|\s*canApproveCutover/);
  assert.match(financeView, /tab === 'cutover' && canReadCutover/);
  assert.match(financeView, /onOpenSharedApprovals=\{\(\) => setTab\('approvals'\)\}/);
  assert.doesNotMatch(financeView, /react-router/i);
});

test('2. Batch listing KPIs aggregate statuses, counts, and exact BigInt variance', () => {
  const batches = [
    makeBatch({ id: 'b1', status: 'draft' }),
    makeBatch({ id: 'b2', status: 'previewed' }),
    makeBatch({ id: 'b3', status: 'pending_approval' }),
    makeBatch({ id: 'b4', status: 'approved' }),
    makeBatch({ id: 'b5', status: 'completed' }),
    makeBatch({
      id: 'b6',
      status: 'failed',
      counts: {
        totalRows: 5,
        eligibleRows: 2,
        openingBalanceRows: 0,
        alreadyPostedRows: 0,
        duplicateRows: 0,
        ineligibleRows: 2,
        manualReviewRows: 1,
      },
      reconciliation: {
        ...makeBatch().reconciliation,
        varianceAmount: '-125.50',
        isReconciled: false,
      },
    }),
  ];

  const stats = computeCutoverDashboardStats(batches);
  assert.equal(stats.totalBatches, 6);
  assert.equal(stats.draftBatches, 2);
  assert.equal(stats.pendingApprovalBatches, 1);
  assert.equal(stats.approvedBatches, 1);
  assert.equal(stats.executedBatches, 1);
  assert.equal(stats.blockedBatches, 1);
  assert.equal(stats.totalSourceRecords, 65);
  assert.equal(stats.totalEligibleRecords, 52);
  assert.equal(stats.totalManualReviewRecords, 1);
  assert.equal(stats.totalVarianceMinor, -12550n);
  assert.equal(stats.totalVarianceFormatted, 'BDT -125.50');
  assert.equal(getCutoverBatchStatusMeta('completed').label, 'Executed');
});

test('3. Exact BigInt monetary parsing/formatting uses BDT default and avoids float drift', () => {
  assert.equal(DEFAULT_CUTOVER_CURRENCY, 'BDT');
  assert.equal(parseMoneyMinorSafe('123456789012345.67'), 12345678901234567n);
  assert.equal(parseMoneyMinorSafe('-0.01'), -1n);
  assert.equal(parseMoneyMinorSafe('invalid'), 0n);
  assert.equal(formatMinorUnitsExact(12345678901234567n), 'BDT 123,456,789,012,345.67');
  assert.equal(formatCutoverMoney('15000.5'), 'BDT 15,000.50');
  assert.equal(formatCutoverMoney('0.00', 'USD'), 'USD 0.00');
});

test('4. Classification filtering handles all 6 classifications and case-insensitive search', () => {
  const rows: CutoverRowDto[] = [
    makeRow({ id: 'r1', classification: 'eligible_row_level_bridge', sourceReference: 'INV-1' }),
    makeRow({ id: 'r2', classification: 'opening_balance_required', sourceReference: 'INV-2' }),
    makeRow({ id: 'r3', classification: 'already_gl_posted', sourceReference: 'PAY-3', targetJournalEntryId: 'je-99' }),
    makeRow({ id: 'r4', classification: 'duplicate_source_record', sourceReference: 'PAY-4' }),
    makeRow({ id: 'r5', classification: 'ineligible_missing_source_data', exclusionReason: 'Missing student ID' }),
    makeRow({ id: 'r6', classification: 'requires_manual_review', exclusionReason: 'Partial refund mismatch' }),
  ];

  const classes = [
    'eligible_row_level_bridge',
    'opening_balance_required',
    'already_gl_posted',
    'duplicate_source_record',
    'ineligible_missing_source_data',
    'requires_manual_review',
  ] as const;

  for (const cls of classes) {
    const filtered = filterCutoverRowsClientSide(rows, '', cls);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]!.classification, cls);
    assert.ok(getCutoverClassificationMeta(cls).label.length > 0);
  }

  assert.equal(filterCutoverRowsClientSide(rows, 'partial refund', '').length, 1);
  assert.equal(filterCutoverRowsClientSide(rows, 'je-99', '').length, 1);
  assert.equal(filterCutoverRowsClientSide(rows, 'nonexistent', '').length, 0);
});

test('5. Reconciliation helpers extract fingerprint/blockers and preserve explicit unextracted notice', () => {
  const okBatch = makeBatch();
  assert.equal(extractBatchPreviewFingerprint(okBatch), VALID_FINGERPRINT);
  assert.deepEqual(extractBatchBlockers(okBatch), []);

  const badBatch = makeBatch({
    reconciliation: {
      ...makeBatch().reconciliation,
      varianceAmount: '0.01',
      isReconciled: false,
      summary: { previewFingerprint: 'not-a-sha256', blockers: ['Variance mismatch', ''] },
    },
  });
  assert.equal(extractBatchPreviewFingerprint(badBatch), null);
  assert.deepEqual(extractBatchBlockers(badBatch), ['Variance mismatch']);

  const detail = readRepoFile('src/components/finance/LegacyCutoverDetailPanel.tsx');
  assert.match(detail, /unallocated receipts, student credit wallet liabilities, and refund liabilities/i);
  assert.match(detail, /\/api\/finance\/cutover\/batches\/\$\{batchId\}/);
  assert.match(detail, /\/api\/finance\/cutover\/batches\/\$\{batchId\}\/rows/);
  assert.match(detail, /\/api\/finance\/cutover\/batches\/\$\{batch\.id\}\/cancel/);
});

test('6. Approval submission eligibility blocks dry_run_only, variance, blockers, missing fingerprint, and unauthorized roles', () => {
  const manager = { id: 'u-mgr', role: 'accountant', permissions: ['finance.cutover.read', 'finance.cutover.manage'] };
  const viewer = { id: 'u-view', role: 'accountant', permissions: ['finance.cutover.read'] };

  assert.equal(evaluateCutoverApprovalEligibility(makeBatch(), manager).canSubmit, true);
  assert.equal(evaluateCutoverApprovalEligibility(makeBatch(), viewer).canSubmit, false);
  assert.equal(
    evaluateCutoverApprovalEligibility(makeBatch({ targetAccountingScope: 'dry_run_only' }), manager).canSubmit,
    false,
  );
  assert.equal(
    evaluateCutoverApprovalEligibility(makeBatch({ status: 'draft' }), manager).canSubmit,
    false,
  );
  assert.equal(
    evaluateCutoverApprovalEligibility(
      makeBatch({ reconciliation: { ...makeBatch().reconciliation, varianceAmount: '1.00', isReconciled: false } }),
      manager,
    ).canSubmit,
    false,
  );
  assert.equal(
    evaluateCutoverApprovalEligibility(
      makeBatch({ counts: { ...makeBatch().counts, ineligibleRows: 1 } }),
      manager,
    ).canSubmit,
    false,
  );
  assert.equal(
    evaluateCutoverApprovalEligibility(
      makeBatch({ counts: { ...makeBatch().counts, manualReviewRows: 1 } }),
      manager,
    ).canSubmit,
    false,
  );
  assert.equal(
    evaluateCutoverApprovalEligibility(
      makeBatch({ reconciliation: { ...makeBatch().reconciliation, summary: {} } }),
      manager,
    ).canSubmit,
    false,
  );
});

test('7. Maker/checker forbids executor === approver even for admin role', () => {
  const adminSameAsApprover = { id: 'u-admin', role: 'admin', permissions: [] };
  const approvedBatch = makeBatch({ status: 'approved', approvedBy: 'u-admin' });

  const state = evaluateCutoverExecutionUiState({
    batch: approvedBatch,
    user: adminSameAsApprover,
    availability: makeAvailability({ executionEnabled: true, blockingConditions: [] }),
    latestAttestation: makeAttestation(),
  });

  assert.equal(state.canClickExecute, false);
  assert.ok(state.unmetPreconditions.some((p) => p.code === 'EXECUTOR_EQUALS_APPROVER_FORBIDDEN'));
});

test('8. Backup attestation validation and declaration-only UI contract', () => {
  assert.equal(validateBackupAttestationForm('ab', true).valid, false);
  assert.equal(validateBackupAttestationForm('x'.repeat(201), true).valid, false);
  assert.equal(validateBackupAttestationForm('pg-backup-001', false).valid, false);
  assert.equal(validateBackupAttestationForm('pg-backup-001', true).valid, true);

  assert.equal(
    BACKUP_ATTESTATION_NOTICE,
    'The application records the operator declaration only. It does not independently verify backup integrity or restorability.',
  );

  const execPanel = readRepoFile('src/components/finance/LegacyCutoverExecutionPanel.tsx');
  assert.match(execPanel, /BACKUP_ATTESTATION_NOTICE/);
  assert.match(execPanel, /\/api\/finance\/cutover\/batches\/\$\{batch\.id\}\/backup-attestations/);
  // Must never send client-supplied attestedBy or attestedAt in request body
  assert.doesNotMatch(execPanel, /JSON\.stringify\(\{[^}]*attested(By|At)/s);
});

test('9. Execution disabled state enforces server flag verbatim with no client override', () => {
  assert.equal(
    EXECUTION_DISABLED_MESSAGE,
    'Legacy financial cutover execution is currently disabled.',
  );

  const executor = {
    id: 'u-exec',
    role: 'accountant',
    permissions: ['finance.cutover.read', 'finance.cutover.execute'],
  };
  const approvedBatch = makeBatch({ status: 'approved', approvedBy: 'u-approver' });

  const disabled = evaluateCutoverExecutionUiState({
    batch: approvedBatch,
    user: executor,
    availability: makeAvailability({ executionEnabled: false }),
    latestAttestation: makeAttestation(),
  });

  assert.equal(disabled.executionEnabled, false);
  assert.equal(disabled.canClickExecute, false);
  assert.ok(disabled.unmetPreconditions.some((p) => p.code === 'CUTOVER_EXECUTION_DISABLED'));

  const enabledReady = evaluateCutoverExecutionUiState({
    batch: approvedBatch,
    user: executor,
    availability: makeAvailability({ executionEnabled: true, blockingConditions: [] }),
    latestAttestation: makeAttestation(),
  });
  assert.equal(enabledReady.executionEnabled, true);
  assert.equal(enabledReady.canClickExecute, true);
  assert.equal(enabledReady.unmetPreconditions.length, 0);

  const panel = readRepoFile('src/components/finance/LegacyCutoverPanel.tsx');
  assert.match(panel, /\/api\/finance\/cutover\/execution-availability/);
  assert.match(panel, /EXECUTION_DISABLED_MESSAGE/);
});

test('10. Execution confirmation, warning, duplicate-submit guard, and idempotency key', () => {
  assert.equal(CUTOVER_EXECUTION_CONFIRMATION_PHRASE, 'EXECUTE APPROVED CUTOVER');
  assert.equal(
    EXECUTION_WARNING_MESSAGE,
    'Executing this operation will post historical financial balances and journal entries. This operation must only proceed after verified backup and reconciliation.',
  );

  const k1 = generateCutoverExecutionIdempotencyKey('CUT-2026-0001');
  const k2 = generateCutoverExecutionIdempotencyKey('CUT-2026-0001');
  assert.match(k1, /^[a-zA-Z0-9._:-]+$/);
  assert.ok(k1.length >= 8 && k1.length <= 160);
  assert.notEqual(k1, k2);

  const execPanel = readRepoFile('src/components/finance/LegacyCutoverExecutionPanel.tsx');
  assert.match(execPanel, /EXECUTION_WARNING_MESSAGE/);
  assert.match(execPanel, /executingRef\.current/);
  assert.match(execPanel, /\/api\/finance\/cutover\/batches\/\$\{batch\.id\}\/execute/);
  assert.match(execPanel, /alreadyExecuted/);
  assert.match(execPanel, /executeResult/);
});

test('11. Execution error sanitization hides raw SQL details and maps 401/403/503', () => {
  assert.equal(
    formatCutoverApiError(new ApiClientError(401, 'UNAUTHORIZED', 'Nope'), 'Fallback'),
    'Your session has expired. Please sign in again.',
  );
  assert.equal(
    formatCutoverApiError(new ApiClientError(403, 'FORBIDDEN', 'Role denied'), 'Fallback'),
    'Role denied',
  );
  assert.equal(
    formatCutoverApiError(new ApiClientError(503, 'DISABLED', ''), 'Fallback'),
    EXECUTION_DISABLED_MESSAGE,
  );
  assert.equal(
    formatCutoverApiError(new ApiClientError(500, 'DB_ERR', 'SELECT * FROM fee_payments failed'), 'Safe error'),
    'Safe error',
  );
  assert.equal(
    formatCutoverApiError(new Error('insert violates unique constraint idx_cutover'), 'Safe error'),
    'Safe error',
  );
});

test('12. Execution history, traceability, permission denial for student/parent, and UI safety contracts', () => {
  assert.equal(
    hasStage6gPermissionUi({ role: 'student', permissions: ['finance.cutover.read', 'finance.cutover.execute'] }, 'finance.cutover.read'),
    false,
  );
  assert.equal(
    hasStage6gPermissionUi({ role: 'parent', permissions: ['finance.cutover.manage', 'finance.cutover.approve'] }, 'finance.cutover.manage'),
    false,
  );
  assert.equal(
    hasStage6gPermissionUi({ role: 'admin', permissions: [] }, 'finance.cutover.execute'),
    true,
  );
  assert.equal(
    hasStage6gPermissionUi({ role: 'accountant', permissions: ['finance.cutover.read'] }, 'finance.cutover.execute'),
    false,
  );
  assert.equal(hasStage6gPermissionUi(null, 'finance.cutover.read'), false);

  const files = [
    'src/components/finance/LegacyCutoverPanel.tsx',
    'src/components/finance/LegacyCutoverDetailPanel.tsx',
    'src/components/finance/LegacyCutoverExecutionPanel.tsx',
    'src/components/finance/stage6gHelpers.ts',
  ];
  for (const file of files) {
    const src = readRepoFile(file);
    assert.doesNotMatch(src, /dangerouslySetInnerHTML/);
    assert.doesNotMatch(src, /react-router/i);
    assert.doesNotMatch(src, /LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED/);
  }

  const execPanel = readRepoFile('src/components/finance/LegacyCutoverExecutionPanel.tsx');
  assert.match(execPanel, /\/api\/finance\/cutover\/batches\/\$\{batch\.id\}\/executions/);
  assert.match(execPanel, /\/api\/finance\/cutover\/executions\/\$\{executionId\}\/entries/);
  assert.match(execPanel, /\/api\/finance\/cutover\/batches\/\$\{batch\.id\}\/submit-approval/);

  const panel = readRepoFile('src/components/finance/LegacyCutoverPanel.tsx');
  assert.match(panel, /\/api\/finance\/cutover\/batches\?/);
  assert.match(panel, /\/api\/finance\/cutover\/preview/);
});
