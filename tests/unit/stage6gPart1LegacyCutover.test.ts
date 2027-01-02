import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { APPROVAL_REQUEST_TYPES } from '../../shared/schemas/finance.ts';
import { evaluateApprovalDecision } from '../../server/lib/financeAccounting.ts';
import {
  assertNoLegacyGlDoubleCount,
  classifyLegacyInvoice,
  classifyLegacyPayment,
  classifyLegacyWaiver,
  computeCutoverSourceFingerprint,
  hasStage6gCutoverPermission,
  STAGE6G_CUTOVER_PERMISSIONS,
  summarizeCutoverPreviewAndReconciliation,
  validateCutoverExecutionGate,
  type CutoverContext,
} from '../../server/lib/legacyCutover.ts';
import {
  assertCutoverExecutionDisabledInPart1,
  cancelCutoverBatch,
  getCutoverBatchDetail,
  listCutoverBatches,
  listCutoverBatchRows,
  listOpeningBalances,
  previewLegacyCutover,
  submitCutoverForApproval,
} from '../../server/services/financeLegacyCutoverService.ts';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makeCtx(overrides: Partial<CutoverContext> = {}): CutoverContext {
  return {
    cutoverDate: '2026-12-30',
    hasOpenFiscalPeriodForDate: (d) => d >= '2026-07-01' && d <= '2027-06-30',
    existingMigratedSourceKeys: new Set<string>(),
    existingLegacyBridgeJournalIds: new Set<string>(),
    seenReferencesInBatch: new Set<string>(),
    seenFingerprintsInBatch: new Set<string>(),
    financialAccountControlCodeById: new Map([
      ['acc-cash', '1000'],
      ['acc-bank', '1010'],
      ['acc-mfs', '1020'],
    ]),
    ...overrides,
  };
}

describe('Stage 6G Part 1 — Legacy Financial Cutover Classification & Reconciliation', () => {
  it('classifies complete open-period legacy_unposted invoice as eligible_row_level_bridge with DR 1100 / CR 4000', () => {
    const row = classifyLegacyInvoice(
      {
        id: '11111111-1111-4111-8111-111111111101',
        invoiceNumber: 'INV-2026-000101',
        studentId: 'stu-1',
        academicYearId: 'ay-1',
        issueDate: '2026-09-01',
        status: 'unpaid',
        subtotalAmount: '1500.00',
        discountAmount: '0.00',
        netAmount: '1500.00',
        paidAmount: '0.00',
        balanceAmount: '1500.00',
        accountingStatus: 'legacy_unposted',
        recognitionJournalEntryId: null,
        itemsSumAmount: '1500.00',
        itemCount: 1,
        allCategoriesMappedToRevenueAccount: true,
      },
      makeCtx(),
    );

    assert.equal(row.classification, 'eligible_row_level_bridge');
    assert.equal(row.eligibilityStatus, 'eligible');
    assert.equal(row.targetDebitAccountCode, '1100');
    assert.equal(row.targetCreditAccountCode, '4000');
    assert.equal(row.proposedDebitAmount, '1500.00');
    assert.equal(row.proposedCreditAmount, '1500.00');
  });

  it('excludes already GL-posted invoices and payments and prevents legacy_bridge double-counting', () => {
    const ctx = makeCtx({
      existingLegacyBridgeJournalIds: new Set(['33333333-3333-4333-8333-333333333303']),
    });

    const glInv = classifyLegacyInvoice(
      {
        id: '11111111-1111-4111-8111-111111111102',
        invoiceNumber: 'INV-2026-000102',
        studentId: 'stu-1',
        academicYearId: 'ay-1',
        issueDate: '2026-09-01',
        status: 'unpaid',
        subtotalAmount: '500.00',
        discountAmount: '0.00',
        netAmount: '500.00',
        paidAmount: '0.00',
        balanceAmount: '500.00',
        accountingStatus: 'gl_posted',
        recognitionJournalEntryId: 'je-existing-1',
        itemsSumAmount: '500.00',
        itemCount: 1,
        allCategoriesMappedToRevenueAccount: true,
      },
      ctx,
    );
    assert.equal(glInv.classification, 'already_gl_posted');
    assert.equal(glInv.proposedDebitAmount, '0.00');

    const glPay = classifyLegacyPayment(
      {
        id: '22222222-2222-4222-8222-222222222202',
        receiptNumber: 'RCP-2026-000202',
        studentId: 'stu-1',
        invoiceId: 'inv-1',
        financialAccountId: 'acc-bank',
        amount: '500.00',
        unallocatedAmount: '0.00',
        paymentMethod: 'bank_transfer',
        paymentDate: '2026-09-05',
        status: 'completed',
        accountingStatus: 'gl_posted',
        journalEntryId: 'je-pay-1',
      },
      ctx,
    );
    assert.equal(glPay.classification, 'already_gl_posted');
    assert.equal(glPay.proposedDebitAmount, '0.00');

    const alreadyBridged = assertNoLegacyGlDoubleCount({
      sourceRecordType: 'student_fee_invoice',
      sourceRecordId: '33333333-3333-4333-8333-333333333303',
      accountingStatus: 'legacy_unposted',
      journalEntryId: null,
      existingLegacyBridgeJournalIds: ctx.existingLegacyBridgeJournalIds,
      existingMigratedSourceKeys: new Set(),
    });
    assert.equal(alreadyBridged.safe, false);
    assert.match(alreadyBridged.reason ?? '', /legacy_bridge/i);
  });

  it('flags missing source data, arithmetic mismatches, and duplicate records', () => {
    const ctx = makeCtx();

    const missing = classifyLegacyInvoice(
      {
        id: 'inv-missing',
        invoiceNumber: 'INV-MISSING',
        studentId: null,
        academicYearId: 'ay-1',
        issueDate: '2026-09-01',
        status: 'unpaid',
        subtotalAmount: '100.00',
        discountAmount: '0.00',
        netAmount: '100.00',
        paidAmount: '0.00',
        balanceAmount: '100.00',
        accountingStatus: 'legacy_unposted',
        recognitionJournalEntryId: null,
        itemsSumAmount: '0.00',
        itemCount: 0,
        allCategoriesMappedToRevenueAccount: false,
      },
      ctx,
    );
    assert.equal(missing.classification, 'ineligible_missing_source_data');

    const mismatch = classifyLegacyInvoice(
      {
        id: 'inv-mismatch',
        invoiceNumber: 'INV-MISMATCH',
        studentId: 'stu-1',
        academicYearId: 'ay-1',
        issueDate: '2026-09-01',
        status: 'unpaid',
        subtotalAmount: '1000.00',
        discountAmount: '0.00',
        netAmount: '1000.00',
        paidAmount: '0.00',
        balanceAmount: '1000.00',
        accountingStatus: 'legacy_unposted',
        recognitionJournalEntryId: null,
        itemsSumAmount: '900.00',
        itemCount: 1,
        allCategoriesMappedToRevenueAccount: true,
      },
      ctx,
    );
    assert.equal(mismatch.classification, 'requires_manual_review');

    const dup = classifyLegacyInvoice(
      {
        id: 'inv-dup-2',
        invoiceNumber: 'INV-MISMATCH',
        studentId: 'stu-1',
        academicYearId: 'ay-1',
        issueDate: '2026-09-01',
        status: 'unpaid',
        subtotalAmount: '1000.00',
        discountAmount: '0.00',
        netAmount: '1000.00',
        paidAmount: '0.00',
        balanceAmount: '1000.00',
        accountingStatus: 'legacy_unposted',
        recognitionJournalEntryId: null,
        itemsSumAmount: '1000.00',
        itemCount: 1,
        allCategoriesMappedToRevenueAccount: true,
      },
      ctx,
    );
    assert.equal(dup.classification, 'duplicate_source_record');
  });

  it('classifies legacy payments without financial_account_id and unmapped open invoices as opening_balance_required', () => {
    const ctx = makeCtx();

    const obInvoice = classifyLegacyInvoice(
      {
        id: 'inv-ob-1',
        invoiceNumber: 'INV-2025-0001',
        studentId: 'stu-1',
        academicYearId: 'ay-old',
        issueDate: '2025-02-01',
        status: 'unpaid',
        subtotalAmount: '2000.00',
        discountAmount: '0.00',
        netAmount: '2000.00',
        paidAmount: '500.00',
        balanceAmount: '1500.00',
        accountingStatus: 'legacy_unposted',
        recognitionJournalEntryId: null,
        itemsSumAmount: '2000.00',
        itemCount: 1,
        allCategoriesMappedToRevenueAccount: false,
      },
      ctx,
    );
    assert.equal(obInvoice.classification, 'opening_balance_required');
    assert.equal(obInvoice.targetDebitAccountCode, '1100');
    assert.equal(obInvoice.targetCreditAccountCode, '3000');
    assert.equal(obInvoice.sourceAmount, '1500.00');

    const obPayUnalloc = classifyLegacyPayment(
      {
        id: 'pay-legacy-1',
        receiptNumber: 'RCP-2025-0001',
        studentId: 'stu-1',
        invoiceId: 'inv-old',
        financialAccountId: null,
        amount: '500.00',
        unallocatedAmount: '200.00',
        paymentMethod: 'cash',
        paymentDate: '2025-02-10',
        status: 'completed',
        accountingStatus: 'legacy_unposted',
        journalEntryId: null,
      },
      ctx,
    );
    assert.equal(obPayUnalloc.classification, 'opening_balance_required');
    assert.equal(obPayUnalloc.targetDebitAccountCode, '3000');
    assert.equal(obPayUnalloc.targetCreditAccountCode, '2100');
    assert.equal(obPayUnalloc.sourceAmount, '200.00');

    const eligibleWaiver = classifyLegacyWaiver(
      {
        id: 'wav-1',
        invoiceId: 'inv-1',
        studentId: 'stu-1',
        waiverType: 'scholarship',
        amount: '300.00',
        reason: 'Merit scholarship',
        createdAt: '2026-09-10T10:00:00.000Z',
        parentInvoiceAccountingStatus: 'legacy_unposted',
        parentInvoiceJournalEntryId: null,
      },
      ctx,
    );
    assert.equal(eligibleWaiver.classification, 'eligible_row_level_bridge');
    assert.equal(eligibleWaiver.targetDebitAccountCode, '5900');
    assert.equal(eligibleWaiver.targetCreditAccountCode, '1100');
  });

  it('produces deterministic SHA-256 fingerprints and enforces zero-variance reconciliation', () => {
    const f1 = computeCutoverSourceFingerprint({
      sourceRecordType: 'fee_payment',
      sourceRecordId: 'ABC-123',
      sourceReference: '  RCP-001 ',
      sourceDate: '2026-09-01',
      amount: '500',
      studentId: 'STU-1',
    });
    const f2 = computeCutoverSourceFingerprint({
      sourceRecordType: 'fee_payment',
      sourceRecordId: 'abc-123',
      sourceReference: 'rcp-001',
      sourceDate: '2026-09-01',
      amount: '500.00',
      studentId: 'stu-1',
    });
    assert.equal(f1, f2);
    assert.match(f1, /^[0-9a-f]{64}$/);

    const ctx = makeCtx();
    const okInv = classifyLegacyInvoice(
      {
        id: 'inv-ok',
        invoiceNumber: 'INV-OK',
        studentId: 'stu-1',
        academicYearId: 'ay-1',
        issueDate: '2026-09-01',
        status: 'unpaid',
        subtotalAmount: '1000.00',
        discountAmount: '0.00',
        netAmount: '1000.00',
        paidAmount: '0.00',
        balanceAmount: '1000.00',
        accountingStatus: 'legacy_unposted',
        recognitionJournalEntryId: null,
        itemsSumAmount: '1000.00',
        itemCount: 1,
        allCategoriesMappedToRevenueAccount: true,
      },
      ctx,
    );
    const reconciled = summarizeCutoverPreviewAndReconciliation([okInv]);
    assert.equal(reconciled.isReconciled, true);
    assert.equal(reconciled.varianceAmount, '0.00');
    assert.equal(reconciled.proposedDebitTotal, '1000.00');
    assert.equal(reconciled.proposedCreditTotal, '1000.00');

    // Manual review item blocks reconciliation and approval
    const reviewRow = classifyLegacyInvoice(
      {
        id: 'inv-rev',
        invoiceNumber: 'INV-REV',
        studentId: 'stu-1',
        academicYearId: 'ay-1',
        issueDate: '2026-09-01',
        status: 'unpaid',
        subtotalAmount: '500.00',
        discountAmount: '0.00',
        netAmount: '500.00',
        paidAmount: '0.00',
        balanceAmount: '500.00',
        accountingStatus: 'verified_legacy',
        recognitionJournalEntryId: null,
        itemsSumAmount: '500.00',
        itemCount: 1,
        allCategoriesMappedToRevenueAccount: true,
      },
      ctx,
    );
    const blocked = summarizeCutoverPreviewAndReconciliation([okInv, reviewRow]);
    assert.equal(blocked.isReconciled, false);
    assert.ok(blocked.blockers.length >= 1);
  });

  it('enforces execution gate, variance block, maker/checker separation (even for admin), and Part 1 execution lock', () => {
    assert.ok(APPROVAL_REQUEST_TYPES.includes('legacy_cutover'));
    assert.ok(APPROVAL_REQUEST_TYPES.includes('cutover_opening_balance'));

    // Self-approval blocked even for admin role
    assert.throws(
      () =>
        evaluateApprovalDecision({
          status: 'pending',
          requestedBy: 'admin-1',
          actorUserId: 'admin-1',
          actorRole: 'admin',
          actorPermissions: ['finance.cutover.approve'],
          requiredPermission: 'finance.cutover.approve',
          action: 'approve',
          reason: null,
        }),
      /SELF_APPROVAL_FORBIDDEN|cannot approve/i,
    );

    // Distinct checker approved
    assert.doesNotThrow(() =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: 'accountant-1',
        actorUserId: 'principal-1',
        actorRole: 'principal',
        actorPermissions: ['finance.cutover.approve'],
        requiredPermission: 'finance.cutover.approve',
        action: 'approve',
        reason: null,
      }),
    );

    // Unexplained variance blocks execution
    assert.throws(
      () =>
        validateCutoverExecutionGate({
          status: 'approved',
          approvalRequestId: 'apr-1',
          requestedBy: 'u1',
          approvedBy: 'u2',
          isReconciled: false,
          varianceAmount: '12.50',
          proposedDebitTotal: '100.00',
          proposedCreditTotal: '87.50',
          manualReviewRows: 0,
          eligibleRows: 1,
          openingBalanceRows: 0,
        }),
      /unexplained reconciliation variance/i,
    );

    // Part 1 explicitly blocks real historical GL posting
    assert.throws(
      () =>
        assertCutoverExecutionDisabledInPart1(
          { userId: 'admin-2', role: 'admin', permissions: [...STAGE6G_CUTOVER_PERMISSIONS] },
          {
            status: 'approved',
            approvalRequestId: 'apr-1',
            requestedBy: 'u1',
            approvedBy: 'admin-2',
            isReconciled: true,
            varianceAmount: '0.00',
            proposedDebitTotal: '1000.00',
            proposedCreditTotal: '1000.00',
            manualReviewRows: 0,
            eligibleRows: 1,
            openingBalanceRows: 0,
          },
        ),
      /disabled in Stage 6G Part 1/i,
    );
  });

  it('denies student, parent, and unpermitted staff before any DB access', async () => {
    for (const perm of STAGE6G_CUTOVER_PERMISSIONS) {
      assert.equal(hasStage6gCutoverPermission('student', [perm], perm), false);
      assert.equal(hasStage6gCutoverPermission('parent', [perm], perm), false);
      assert.equal(hasStage6gCutoverPermission('teacher', [], perm), false);
    }

    const denied = { userId: 'stu-1', role: 'student', permissions: [...STAGE6G_CUTOVER_PERMISSIONS] };
    const meta = { actorUserId: 'stu-1', ipAddress: null, userAgent: null };

    await assert.rejects(
      () => listCutoverBatches({ page: 1, pageSize: 25 }, denied),
      /Students and parents/i,
    );
    await assert.rejects(() => getCutoverBatchDetail('batch-1', denied), /Students and parents/i);
    await assert.rejects(
      () => listCutoverBatchRows('batch-1', { page: 1, pageSize: 50 }, denied),
      /Students and parents/i,
    );
    await assert.rejects(() => listOpeningBalances(denied), /Students and parents/i);
    await assert.rejects(
      () => previewLegacyCutover({ cutoverType: 'comprehensive_dry_run', cutoverDate: '2026-12-30' }, denied, meta),
      /Students and parents/i,
    );
    await assert.rejects(
      () => submitCutoverForApproval('batch-1', { reason: 'Ready for review' }, denied, meta),
      /Students and parents/i,
    );
    await assert.rejects(
      () => cancelCutoverBatch('batch-1', { reason: 'No longer needed' }, denied, meta),
      /Students and parents/i,
    );
  });
});

describe('Stage 6G Part 1 — Migration 019 & Architecture Contracts', () => {
  it('defines forward-only migration 019 with immutability, self-approval, variance, and duplicate prevention guards', () => {
    const sql = readProjectFile('server/db/migrations/019_legacy_cutover_foundation.sql');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS legacy_cutover_batches/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS legacy_cutover_rows/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS legacy_opening_balances/);
    assert.match(sql, /'legacy_cutover'/);
    assert.match(sql, /'cutover_opening_balance'/);
    assert.match(sql, /legacy_cutover_batches_no_self_approval/);
    assert.match(sql, /legacy_cutover_batches_reconciled_invariant/);
    assert.match(sql, /idx_legacy_cutover_batches_active_scope_unique/);
    assert.match(sql, /idx_legacy_cutover_batches_completed_scope_unique/);
    assert.match(sql, /idx_legacy_cutover_rows_migrated_source_unique/);
    assert.match(sql, /idx_legacy_cutover_rows_migrated_fingerprint_unique/);
    assert.match(sql, /idx_legacy_opening_balances_active_unique/);
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT);/m);
    assert.doesNotMatch(sql, /\bDROP TABLE\b|\bTRUNCATE\b/i);
  });

  it('wires approval engine, routes, and read-only preview with zero legacy table mutations', () => {
    const service = readProjectFile('server/services/financeLegacyCutoverService.ts');
    const routes = readProjectFile('server/routes/financeLegacyCutover.routes.ts');
    const acctRepo = readProjectFile('server/repositories/accountingRepository.ts');

    assert.doesNotMatch(
      service,
      /\b(INSERT INTO|UPDATE|DELETE FROM)\s+(student_fee_invoices|fee_payments|fee_waivers|payment_allocations|journal_entries|journal_entry_lines|financial_account_transactions|credit_wallet_transactions)/i,
    );
    assert.doesNotMatch(service, /account_number_masked/);
    assert.match(routes, /'\/cutover\/batches\/:id\/execute'/);
    assert.match(routes, /requireCutoverPermission\('finance\.cutover\.execute'\)/);
    assert.match(routes, /validate\(\{ body: executeCutoverBatchSchema \}\)/);
    assert.match(acctRepo, /case 'legacy_cutover':/);
    assert.match(acctRepo, /approveLegacyCutoverApprovalTx/);
  });
});
