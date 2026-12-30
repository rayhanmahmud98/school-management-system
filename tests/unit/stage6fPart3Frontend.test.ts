import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ApiClientError } from '../../src/lib/api.ts';
import {
  ALL_OR_NOTHING_WARNING,
  computeLoadedImportDashboardStats,
  filterImportBatchesClientSide,
  formatPaymentImportApiError,
  getPaymentImportBatchActions,
  getPaymentImportStatusBadgeClass,
  getProcessedPaymentCountForBatch,
  getRowProcessingBadgeClass,
  getRowValidationBadgeClass,
  hasStage6fPermissionUi,
  mapPaymentImportStatusLabel,
  mapRowProcessingLabel,
  mapRowValidationLabel,
  PAYMENT_IMPORT_MAX_CSV_BYTES,
  STAGE6F_UI_PERMISSIONS,
  validatePaymentImportCsvFileMeta,
} from '../../src/components/finance/stage6fHelpers.ts';
import type { PaymentImportBatchDto } from '../../src/components/finance/types.ts';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makeBatch(overrides: Partial<PaymentImportBatchDto> = {}): PaymentImportBatchDto {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    batchNumber: 'IMP-2026-0001',
    originalFilename: 'bank-payments.csv',
    csvSha256: 'a'.repeat(64),
    uploadedBy: 'user-1',
    uploadedByName: 'Amina Accountant',
    uploadedAt: '2026-12-30T10:00:00.000Z',
    financialAccountId: '22222222-2222-4222-8222-222222222222',
    financialAccountCode: 'BANK-01',
    financialAccountName: 'Main Operating Bank',
    importDate: '2026-12-30',
    fiscalPeriodCode: 'FY2026-12',
    defaultPaymentMethod: 'bank_transfer',
    totalRows: 5,
    validRows: 5,
    invalidRows: 0,
    duplicateRows: 0,
    totalValidAmount: '2500.00',
    status: 'previewed',
    processingSummary: {},
    failureReason: null,
    executedBy: null,
    executedByName: null,
    executedAt: null,
    completedAt: null,
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
    canExecute: true,
    blockers: [],
    ...overrides,
  };
}

describe('Stage 6F Part 3 — Payment CSV Import Frontend Helpers', () => {
  it('enforces exact finance.imports.* permissions and unconditionally blocks student/parent', () => {
    assert.deepEqual([...STAGE6F_UI_PERMISSIONS], [
      'finance.imports.read',
      'finance.imports.create',
      'finance.imports.execute',
    ]);

    for (const perm of STAGE6F_UI_PERMISSIONS) {
      assert.equal(hasStage6fPermissionUi(null, perm), false);
      assert.equal(hasStage6fPermissionUi({ role: 'student', permissions: [perm] }, perm), false);
      assert.equal(hasStage6fPermissionUi({ role: 'parent', permissions: [perm] }, perm), false);
      assert.equal(hasStage6fPermissionUi({ role: 'admin', permissions: [] }, perm), true);
      assert.equal(hasStage6fPermissionUi({ role: 'accountant', permissions: [] }, perm), false);
      assert.equal(hasStage6fPermissionUi({ role: 'accountant', permissions: [perm] }, perm), true);
    }

    // No fallback from finance.payments.record or finance.reconciliation.read
    assert.equal(
      hasStage6fPermissionUi(
        {
          role: 'accountant',
          permissions: ['finance.payments.record', 'finance.reconciliation.read', 'finance.reports.read'],
        },
        'finance.imports.read',
      ),
      false,
    );
  });

  it('validates CSV file metadata and rejects XLSX, non-CSV, empty, path-traversal, and oversized files', () => {
    assert.deepEqual(
      validatePaymentImportCsvFileMeta({ name: 'payments-dec.csv', size: 1024, type: 'text/csv' }),
      { valid: true, error: null },
    );

    assert.equal(validatePaymentImportCsvFileMeta(null).valid, false);
    assert.equal(
      validatePaymentImportCsvFileMeta({ name: 'empty.csv', size: 0 }).valid,
      false,
    );
    assert.match(
      validatePaymentImportCsvFileMeta({ name: 'sheet.xlsx', size: 1024 }).error ?? '',
      /excel|xlsx/i,
    );
    assert.match(
      validatePaymentImportCsvFileMeta({ name: 'legacy.xls', size: 1024 }).error ?? '',
      /excel|xlsx/i,
    );
    assert.equal(
      validatePaymentImportCsvFileMeta({ name: 'notes.txt', size: 1024 }).valid,
      false,
    );
    assert.equal(
      validatePaymentImportCsvFileMeta({ name: '../secrets.csv', size: 1024 }).valid,
      false,
    );
    assert.match(
      validatePaymentImportCsvFileMeta({
        name: 'huge.csv',
        size: PAYMENT_IMPORT_MAX_CSV_BYTES + 1,
      }).error ?? '',
      /2 MB/i,
    );
    assert.equal(
      validatePaymentImportCsvFileMeta({
        name: 'exact-limit.csv',
        size: PAYMENT_IMPORT_MAX_CSV_BYTES,
      }).valid,
      true,
    );
  });

  it('maps statuses and validation/processing badges clearly without misrepresentation', () => {
    assert.equal(mapPaymentImportStatusLabel('previewed'), 'Ready for confirmation');
    assert.equal(mapPaymentImportStatusLabel('blocked'), 'Blocked');
    assert.equal(mapPaymentImportStatusLabel('executed'), 'Completed');
    assert.equal(mapPaymentImportStatusLabel('failed'), 'Failed');
    assert.equal(mapPaymentImportStatusLabel('cancelled'), 'Cancelled');
    assert.equal(mapPaymentImportStatusLabel('previewed', true), 'Processing');

    assert.match(getPaymentImportStatusBadgeClass('executed'), /emerald/);
    assert.match(getPaymentImportStatusBadgeClass('failed'), /rose/);
    assert.match(getPaymentImportStatusBadgeClass('blocked'), /amber/);
    assert.match(getPaymentImportStatusBadgeClass('previewed'), /indigo/);
    assert.match(getPaymentImportStatusBadgeClass('cancelled'), /slate/);

    assert.equal(mapRowValidationLabel('valid'), 'Valid');
    assert.equal(mapRowValidationLabel('invalid'), 'Invalid');
    assert.equal(mapRowValidationLabel('duplicate'), 'Duplicate');
    assert.match(getRowValidationBadgeClass('invalid'), /rose/);
    assert.match(getRowValidationBadgeClass('duplicate'), /amber/);

    assert.equal(mapRowProcessingLabel('committed'), 'Committed');
    assert.equal(mapRowProcessingLabel('rolled_back'), 'Rolled back');
    assert.equal(mapRowProcessingLabel('skipped_blocked'), 'Skipped / Blocked');
    assert.match(getRowProcessingBadgeClass('rolled_back'), /rose/);
  });

  it('gates execute and cancel actions strictly for valid, invalid, duplicate, executed, failed, cancelled, and processing batches', () => {
    const fullActor = {
      role: 'accountant',
      permissions: ['finance.imports.read', 'finance.imports.create', 'finance.imports.execute'],
    };
    const readOnlyActor = {
      role: 'accountant',
      permissions: ['finance.imports.read'],
    };

    // Valid ready batch
    const ready = makeBatch();
    assert.equal(getPaymentImportBatchActions(ready, fullActor, false).canExecute, true);
    assert.equal(getPaymentImportBatchActions(ready, fullActor, false).canCancel, true);
    assert.equal(getPaymentImportBatchActions(ready, readOnlyActor, false).canExecute, false);
    assert.equal(getPaymentImportBatchActions(ready, readOnlyActor, false).canCancel, false);

    // In-flight execution prevents duplicate submission
    const processingActs = getPaymentImportBatchActions(ready, fullActor, true);
    assert.equal(processingActs.canExecute, false);
    assert.equal(processingActs.canCancel, false);
    assert.equal(processingActs.canRefresh, false);

    // Invalid row blocks execution
    const invalidBatch = makeBatch({ status: 'blocked', invalidRows: 1, validRows: 4, canExecute: false });
    assert.equal(getPaymentImportBatchActions(invalidBatch, fullActor, false).canExecute, false);
    assert.equal(getPaymentImportBatchActions(invalidBatch, fullActor, false).canCancel, true);

    // Even if backend status were previewed, non-zero duplicateRows blocks UI execute
    const dupBatch = makeBatch({ status: 'previewed', duplicateRows: 2, canExecute: true });
    assert.equal(getPaymentImportBatchActions(dupBatch, fullActor, false).canExecute, false);

    // Executed, failed, and cancelled batches cannot be re-executed or cancelled
    for (const status of ['executed', 'failed', 'cancelled'] as const) {
      const doneBatch = makeBatch({ status, canExecute: false });
      const acts = getPaymentImportBatchActions(doneBatch, fullActor, false);
      assert.equal(acts.canExecute, false);
      assert.equal(acts.canCancel, false);
      assert.equal(acts.canRefresh, true);
    }

    // Student / parent unconditionally blocked
    const student = { role: 'student', permissions: ['finance.imports.read', 'finance.imports.execute'] };
    const studentActs = getPaymentImportBatchActions(ready, student, false);
    assert.equal(studentActs.canView, false);
    assert.equal(studentActs.canExecute, false);
    assert.equal(studentActs.canCancel, false);
  });

  it('computes dashboard counts strictly from API batches and never reports failed batches as processed', () => {
    const batches = [
      makeBatch({ id: 'b1', status: 'previewed', totalRows: 4, validRows: 4 }),
      makeBatch({ id: 'b2', status: 'blocked', totalRows: 6, validRows: 4, invalidRows: 1, duplicateRows: 1, canExecute: false }),
      makeBatch({
        id: 'b3',
        status: 'executed',
        totalRows: 3,
        validRows: 3,
        canExecute: false,
        processingSummary: { executedPaymentCount: 3 },
      }),
      makeBatch({ id: 'b4', status: 'failed', totalRows: 5, validRows: 5, canExecute: false }),
    ];

    const stats = computeLoadedImportDashboardStats(batches, 10);
    assert.equal(stats.totalBatches, 10);
    assert.equal(stats.loadedBatchCount, 4);
    assert.equal(stats.isPartialView, true);
    assert.equal(stats.readyForConfirmationCount, 1);
    assert.equal(stats.blockedCount, 1);
    assert.equal(stats.completedCount, 1);
    assert.equal(stats.failedCount, 1);
    assert.equal(stats.totalLoadedRows, 18);
    assert.equal(stats.processedPaymentsCount, 3);
    assert.equal(stats.invalidOrDuplicateRowsCount, 2);

    assert.equal(getProcessedPaymentCountForBatch(batches[2]!), 3);
    assert.equal(getProcessedPaymentCountForBatch(batches[3]!), 0);
  });

  it('filters loaded batch history client-side by ref, filename, account, and uploader', () => {
    const b1 = makeBatch({ id: '1', batchNumber: 'IMP-2026-0001', originalFilename: 'bkash-may.csv', financialAccountCode: 'MFS-01', uploadedByName: 'Sadia' });
    const b2 = makeBatch({ id: '2', batchNumber: 'IMP-2026-0002', originalFilename: 'bank-june.csv', financialAccountCode: 'BANK-02', uploadedByName: 'Rahim' });

    assert.equal(filterImportBatchesClientSide([b1, b2], '').length, 2);
    assert.deepEqual(filterImportBatchesClientSide([b1, b2], 'bkash').map((b) => b.id), ['1']);
    assert.deepEqual(filterImportBatchesClientSide([b1, b2], 'IMP-2026-0002').map((b) => b.id), ['2']);
    assert.deepEqual(filterImportBatchesClientSide([b1, b2], 'mfs-01').map((b) => b.id), ['1']);
    assert.deepEqual(filterImportBatchesClientSide([b1, b2], 'rahim').map((b) => b.id), ['2']);
  });

  it('formats HTTP 409 conflict, 403 forbidden, 413 oversized, 503 unavailable, and sanitizes SQL leakage', () => {
    const err409 = new ApiClientError(409, 'CONFLICT', 'Batch already executed by another user.');
    assert.match(formatPaymentImportApiError(err409, 'Fallback'), /already executed/i);

    const err403 = new ApiClientError(403, 'FORBIDDEN', 'Missing required permission: finance.imports.execute.');
    assert.match(formatPaymentImportApiError(err403, 'Fallback'), /finance\.imports\.execute/i);

    const err413 = new ApiClientError(413, 'PAYLOAD_TOO_LARGE', 'Too large');
    assert.match(formatPaymentImportApiError(err413, 'Fallback'), /2 MB/i);

    const err503 = new ApiClientError(503, 'DB_UNAVAILABLE', 'Database offline');
    assert.match(formatPaymentImportApiError(err503, 'Fallback'), /unavailable|No changes/i);

    const sqlLeak = new Error('SELECT * FROM payment_import_batches failed');
    assert.equal(formatPaymentImportApiError(sqlLeak, 'Safe fallback.'), 'Safe fallback.');
  });

  it('preserves the exact required all-or-nothing warning text', () => {
    assert.equal(
      ALL_OR_NOTHING_WARNING,
      'All-or-nothing import: if any row fails server-side revalidation or payment processing, the entire financial transaction will roll back.',
    );
  });
});

describe('Stage 6F Part 3 — Frontend Component Contracts', () => {
  it('wires FinanceView tab, permissions, and onOpenReceipts cleanly', () => {
    const financeView = readProjectFile('src/components/finance/FinanceView.tsx');
    assert.match(financeView, /\| 'imports'/);
    assert.match(financeView, /hasStage6fPermissionUi\(currentUser, 'finance\.imports\.read'\)/);
    assert.match(financeView, /PaymentImportsPanel/);
    assert.match(financeView, /onOpenReceipts=\{handleOpenReceipts\}/);
    assert.match(financeView, /Payment imports/);
  });

  it('wires PaymentImportsPanel & PaymentImportDetailPanel to exact backend API routes without XLSX, mocks, or dangerouslySetInnerHTML', () => {
    const panel = readProjectFile('src/components/finance/PaymentImportsPanel.tsx');
    const detail = readProjectFile('src/components/finance/PaymentImportDetailPanel.tsx');
    const combined = `${panel}\n${detail}`;

    // Exact Stage 6F API routes
    assert.match(panel, /\/api\/finance\/imports\/payments\/batches\?/);
    assert.match(panel, /\/api\/finance\/imports\/payments\/preview/);
    assert.match(panel, /\/api\/finance\/accounts/);
    assert.match(detail, /\/api\/finance\/imports\/payments\/batches\/\$\{batchId\}/);
    assert.match(detail, /\/rows\?/);
    assert.match(detail, /\/rows\/\$\{rowNumber\}/);
    assert.match(detail, /\/results/);
    assert.match(detail, /\/execute/);
    assert.match(detail, /\/cancel/);

    // Safety & policy contracts
    assert.match(detail, /confirmExecution:\s*true/);
    assert.match(detail, /expectedCsvSha256:\s*batch\.csvSha256/);
    assert.match(detail, /executingRef\.current/);
    assert.match(panel, /uploadingRef\.current/);
    assert.match(detail, /role="dialog"/);
    assert.match(detail, /aria-modal="true"/);
    assert.match(detail, /ALL_OR_NOTHING_WARNING/);
    assert.match(detail, /onOpenReceipts/);

    // Prohibited patterns
    assert.doesNotMatch(combined, /dangerouslySetInnerHTML/);
    assert.doesNotMatch(combined, /accountNumberMasked/);
    assert.doesNotMatch(combined, /import\s+.*from\s+['"](xlsx|exceljs)['"]/i);
    assert.doesNotMatch(combined, /react-router/i);
    assert.doesNotMatch(combined, /window\.alert|window\.confirm|window\.open/);
  });
});
