import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';
import { hasStage6ePermission, STAGE6E_RECON_PERMISSIONS } from '../../server/lib/financeReconciliation.ts';
import { FinanceView } from '../../src/components/finance/FinanceView.tsx';
import { ReconciliationHistoryPanel } from '../../src/components/finance/ReconciliationHistoryPanel.tsx';
import { ReconciliationSummaryView } from '../../src/components/finance/ReconciliationPanel.tsx';
import { canDecideApprovalUi, summarizeApprovalRequest } from '../../src/components/finance/stage6dHelpers.ts';
import {
  buildReconciliationAuditTimeline,
  canDecideReconAdjustmentUi,
  computeReconOverviewStats,
  filterEligibleAdjustmentLedgerAccounts,
  getReconSessionAvailableActions,
  hasStage6ePermissionUi,
  RECON_MAX_ATTACHMENT_BYTES,
  RECON_MAX_CSV_BYTES,
  resolveReconAttachmentMime,
  STAGE6E_UI_PERMISSIONS,
  validateCreateReconSessionInput,
  validateManualStatementItemInput,
  validateReconAdjustmentInput,
  validateReconAttachmentFileMeta,
  validateReconCsvFileMeta,
  validateReconMatchInput,
  validateReopenReason,
  validateUnmatchReason,
} from '../../src/components/finance/stage6eHelpers.ts';
import type {
  ApprovalRequestItem,
  LedgerAccountItem,
  ReconApprovalHistoryItemDto,
  ReconMatchHistoryItemDto,
  ReconSessionDetailDto,
  ReconSessionListItemDto,
  ReconSummaryDto,
} from '../../src/components/finance/types.ts';

function makeUser(
  role: AuthenticatedUser['role'],
  permissions: string[],
  id = 'user-1',
): AuthenticatedUser {
  return {
    id,
    email: `${role}@school.test`,
    fullName: `${role} User`,
    role,
    status: 'active',
    permissions,
    isMfaEnabled: false,
  } as AuthenticatedUser;
}

const sampleSession: ReconSessionListItemDto = {
  id: 'sess-1',
  sessionNumber: 'REC-2026-000001',
  financialAccountId: 'acct-1',
  accountCode: 'BANK-01',
  accountName: 'Main Operating Bank',
  accountType: 'bank',
  periodStartDate: '2026-11-01',
  periodEndDate: '2026-11-30',
  currencyCode: 'BDT',
  statementOpeningBalance: '10000.00',
  statementClosingBalance: '12500.00',
  bookOpeningBalance: '10000.00',
  bookClosingBalance: '12650.00',
  adjustedStatementBalance: '12500.00',
  adjustedBookBalance: '12650.00',
  varianceAmount: '-150.00',
  statementSource: 'csv_import',
  statementReference: 'STMT-2026-11',
  statementImportSha256: 'abcdef1234567890',
  status: 'draft',
  version: 1,
  notes: 'November bank reconciliation',
  exceptionReason: null,
  approvalRequestId: null,
  reopenApprovalRequestId: null,
  reopenReason: null,
  createdBy: 'maker-1',
  submittedBy: null,
  approvedBy: null,
  completedBy: null,
  reopenedBy: null,
  submittedAt: null,
  approvedAt: null,
  completedAt: null,
  reopenedAt: null,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
};

const blockedSummary: ReconSummaryDto = {
  statementOpeningBalance: '10000.00',
  statementClosingBalance: '12500.00',
  statementMovement: '2500.00',
  bookOpeningBalance: '10000.00',
  bookClosingBalance: '12650.00',
  bookMovement: '2650.00',
  rawClosingVariance: '-150.00',
  matchedStatementCount: 10,
  matchedStatementTotal: '2650.00',
  matchedBookCount: 10,
  matchedBookTotal: '2650.00',
  unmatchedStatementCount: 1,
  unmatchedStatementTotal: '-150.00',
  unmatchedBookCount: 0,
  unmatchedBookTotal: '0.00',
  adjustedStatementItemCount: 0,
  adjustedStatementItemTotal: '0.00',
  timingDifferenceItemCount: 0,
  timingDifferenceTotal: '0.00',
  postedAdjustmentCount: 0,
  postedAdjustmentTotal: '0.00',
  pendingAdjustmentCount: 1,
  pendingAdjustmentTotal: '-150.00',
  adjustedStatementBalance: '12500.00',
  adjustedBookBalance: '12650.00',
  unexplainedDifference: '-150.00',
  isBalanced: false,
  canComplete: false,
  completionBlockers: [
    '1 unmatched statement item(s) remain unresolved.',
    '1 pending reconciliation adjustment(s) await approval.',
  ],
};

const balancedSummary: ReconSummaryDto = {
  ...blockedSummary,
  unmatchedStatementCount: 0,
  unmatchedStatementTotal: '0.00',
  pendingAdjustmentCount: 0,
  pendingAdjustmentTotal: '0.00',
  adjustedStatementItemCount: 1,
  adjustedStatementItemTotal: '-150.00',
  postedAdjustmentCount: 1,
  postedAdjustmentTotal: '-150.00',
  bookClosingBalance: '12500.00',
  adjustedBookBalance: '12500.00',
  unexplainedDifference: '0.00',
  isBalanced: true,
  canComplete: true,
  completionBlockers: [],
};

const ledgerAccounts: LedgerAccountItem[] = [
  {
    id: 'la-bank-fee',
    code: '5210',
    name: 'Bank Charges',
    accountType: 'expense',
    normalBalance: 'debit',
    isActive: true,
    isControlAccount: false,
  },
  {
    id: 'la-variance',
    code: '5800',
    name: 'Reconciliation Variance',
    accountType: 'expense',
    normalBalance: 'debit',
    isActive: true,
    isControlAccount: false,
  },
  {
    id: 'la-interest',
    code: '4410',
    name: 'Bank Interest Income',
    accountType: 'revenue',
    normalBalance: 'credit',
    isActive: true,
    isControlAccount: false,
  },
  {
    id: 'la-control',
    code: '1200',
    name: 'Accounts Receivable',
    accountType: 'asset',
    normalBalance: 'debit',
    isActive: true,
    isControlAccount: true,
  },
  {
    id: 'la-inactive',
    code: '5999',
    name: 'Old Expense',
    accountType: 'expense',
    normalBalance: 'debit',
    isActive: false,
    isControlAccount: false,
  },
] as LedgerAccountItem[];

describe('Stage 6E Frontend: Permissions & Role Gating', () => {
  it('matches exact 9 backend permission codes with zero silent fallbacks', () => {
    assert.deepEqual([...STAGE6E_UI_PERMISSIONS], [...STAGE6E_RECON_PERMISSIONS]);

    const roles: AuthenticatedUser['role'][] = ['admin', 'principal', 'accountant', 'teacher', 'student', 'parent'];
    const permSets = [
      [],
      ['finance.manage', 'finance.reports.read', 'finance.approvals.decide'],
      ['finance.reconciliation.read'],
      ['finance.reconciliation.read', 'finance.reconciliation.approve'],
      ['finance.reconciliation.read', 'finance.reconciliation.reopen'],
    ];
    for (const role of roles) {
      for (const perms of permSets) {
        const u = makeUser(role, perms);
        for (const p of STAGE6E_UI_PERMISSIONS) {
          assert.equal(
            hasStage6ePermissionUi(u, p),
            hasStage6ePermission(role, perms, p),
            `Mismatch for role=${role}, perms=${perms.join(',')}, perm=${p}`,
          );
        }
      }
    }
  });

  it('shows Reconciliation tab in FinanceView only to authorized non-student/parent roles', () => {
    const adminHtml = renderToStaticMarkup(
      React.createElement(FinanceView, { currentUser: makeUser('admin', []) }),
    );
    assert.match(adminHtml, />Reconciliation<\/button>/);

    const accountantWithRead = renderToStaticMarkup(
      React.createElement(FinanceView, {
        currentUser: makeUser('accountant', ['finance.reconciliation.read']),
      }),
    );
    assert.match(accountantWithRead, />Reconciliation<\/button>/);

    const legacyManageOnly = renderToStaticMarkup(
      React.createElement(FinanceView, {
        currentUser: makeUser('accountant', ['finance.reports.read', 'finance.accounts.read']),
      }),
    );
    assert.doesNotMatch(legacyManageOnly, />Reconciliation<\/button>/);

    const reconApproverOnly = renderToStaticMarkup(
      React.createElement(FinanceView, {
        currentUser: makeUser('principal', ['finance.reconciliation.read', 'finance.reconciliation.approve']),
      }),
    );
    assert.match(reconApproverOnly, />Reconciliation<\/button>/);
    assert.match(reconApproverOnly, />Approvals<\/button>/);

    for (const restricted of ['student', 'parent'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(FinanceView, {
          currentUser: makeUser(restricted, [...STAGE6E_UI_PERMISSIONS]),
        }),
      );
      assert.doesNotMatch(html, />Reconciliation<\/button>/);
    }
  });
});

describe('Stage 6E Frontend: Validation & Accounting Rules', () => {
  it('validates session creation dates and monetary amounts', () => {
    assert.equal(
      validateCreateReconSessionInput({
        financialAccountId: 'acct-1',
        periodStartDate: '2026-11-01',
        periodEndDate: '2026-11-30',
        statementOpeningBalance: '1000.00',
        statementClosingBalance: '1500.50',
      }),
      null,
    );
    assert.match(
      validateCreateReconSessionInput({
        financialAccountId: 'acct-1',
        periodStartDate: '2026-11-30',
        periodEndDate: '2026-11-01',
        statementOpeningBalance: '1000.00',
        statementClosingBalance: '1500.50',
      }) ?? '',
      /on or after/i,
    );
    assert.match(
      validateCreateReconSessionInput({
        financialAccountId: '',
        periodStartDate: '2026-11-01',
        periodEndDate: '2026-11-30',
        statementOpeningBalance: '1000.00',
        statementClosingBalance: '1500.50',
      }) ?? '',
      /account/i,
    );
    assert.match(
      validateCreateReconSessionInput({
        financialAccountId: 'acct-1',
        periodStartDate: '2026-11-01',
        periodEndDate: '2026-11-30',
        statementOpeningBalance: 'abc',
        statementClosingBalance: '1500.50',
      }) ?? '',
      /opening balance/i,
    );
  });

  it('validates attachment & CSV file constraints including 8 MB and 2 MB limits', () => {
    assert.equal(
      resolveReconAttachmentMime({ name: 'statement.csv', type: 'application/vnd.ms-excel' }),
      'text/csv',
    );
    assert.equal(
      validateReconAttachmentFileMeta({ name: 'bank.pdf', type: 'application/pdf', size: 1024 }),
      null,
    );
    assert.equal(
      validateReconAttachmentFileMeta({ name: 'bank.csv', type: '', size: 1024 }),
      null,
    );
    assert.match(
      validateReconAttachmentFileMeta({
        name: 'huge.pdf',
        type: 'application/pdf',
        size: RECON_MAX_ATTACHMENT_BYTES + 1,
      }) ?? '',
      /8 MB/,
    );
    assert.match(
      validateReconAttachmentFileMeta({
        name: 'script.exe',
        type: 'application/x-msdownload',
        size: 100,
      }) ?? '',
      /Only PDF, CSV/i,
    );
    assert.match(
      validateReconCsvFileMeta({
        name: 'big.csv',
        type: 'text/csv',
        size: RECON_MAX_CSV_BYTES + 1,
      }) ?? '',
      /2 MB/,
    );
    assert.match(
      validateReconCsvFileMeta({ name: 'notes.txt', type: 'text/plain', size: 10 }) ?? '',
      /\.csv/i,
    );
  });

  it('validates manual statement line, matching, unmatching, and reopen reasons', () => {
    assert.equal(
      validateManualStatementItemInput({
        statementDate: '2026-11-15',
        description: 'SMS alert fee',
        signedAmount: '-50.00',
      }),
      null,
    );
    assert.match(
      validateManualStatementItemInput({
        statementDate: '2026-11-15',
        description: 'Zero line',
        signedAmount: '0.00',
      }) ?? '',
      /non-zero/i,
    );

    assert.equal(
      validateReconMatchInput({
        statementItem: { id: 's1', signedAmount: '500.00', matchStatus: 'unmatched' },
        bookTransaction: { id: 'b1', amount: '500.00' },
      }),
      null,
    );
    assert.match(
      validateReconMatchInput({
        statementItem: { id: 's1', signedAmount: '500.00', matchStatus: 'unmatched' },
        bookTransaction: { id: 'b1', amount: '450.00' },
      }) ?? '',
      /match exactly/i,
    );
    assert.match(validateUnmatchReason('no') ?? '', /3 characters/i);
    assert.match(validateReopenReason(' ') ?? '', /3 characters/i);
  });

  it('enforces counterpart ledger eligibility and blocks 5800 for bank charges and interest', () => {
    const bankChargeEligible = filterEligibleAdjustmentLedgerAccounts(ledgerAccounts, 'bank_charge');
    assert.deepEqual(
      bankChargeEligible.map((a) => a.code),
      ['5210'],
    );
    const interestEligible = filterEligibleAdjustmentLedgerAccounts(ledgerAccounts, 'interest_income');
    assert.deepEqual(
      interestEligible.map((a) => a.code),
      ['4410'],
    );

    assert.match(
      validateReconAdjustmentInput(
        {
          adjustmentType: 'bank_charge',
          direction: 'outflow',
          amount: '150.00',
          counterpartLedgerAccountId: 'la-variance',
          adjustmentDate: '2026-11-30',
          description: 'Monthly maintenance fee',
        },
        ledgerAccounts.find((a) => a.code === '5800'),
      ) ?? '',
      /5800/,
    );
    assert.match(
      validateReconAdjustmentInput(
        {
          adjustmentType: 'interest_income',
          direction: 'outflow',
          amount: '200.00',
          counterpartLedgerAccountId: 'la-interest',
          adjustmentDate: '2026-11-30',
          description: 'Savings interest',
        },
        ledgerAccounts.find((a) => a.code === '4410'),
      ) ?? '',
      /inflow/i,
    );
    assert.equal(
      validateReconAdjustmentInput(
        {
          adjustmentType: 'bank_charge',
          direction: 'outflow',
          amount: '150.00',
          counterpartLedgerAccountId: 'la-bank-fee',
          adjustmentDate: '2026-11-30',
          description: 'Monthly maintenance fee',
        },
        ledgerAccounts.find((a) => a.code === '5210'),
      ),
      null,
    );
  });
});

describe('Stage 6E Frontend: Maker/Checker Lifecycle & Shared Approvals Integration', () => {
  it('blocks self-approval even for admin on sessions, adjustments, and shared ApprovalsPanel', () => {
    const adminMaker = makeUser('admin', [], 'admin-maker');
    const adminChecker = makeUser('admin', [], 'admin-checker');

    const inReviewSession = { status: 'in_review' as const, submittedBy: 'admin-maker', createdBy: 'admin-maker' };
    assert.equal(getReconSessionAvailableActions(inReviewSession, balancedSummary, adminMaker).canApproveSession, false);
    assert.equal(getReconSessionAvailableActions(inReviewSession, balancedSummary, adminMaker).isSubmitterSelf, true);
    assert.equal(getReconSessionAvailableActions(inReviewSession, balancedSummary, adminChecker).canApproveSession, true);

    assert.equal(
      canDecideReconAdjustmentUi({ status: 'pending_approval', requestedBy: 'admin-maker' }, 'draft', adminMaker),
      false,
    );
    assert.equal(
      canDecideReconAdjustmentUi({ status: 'pending_approval', requestedBy: 'admin-maker' }, 'draft', adminChecker),
      true,
    );
    assert.equal(
      canDecideReconAdjustmentUi({ status: 'pending_approval', requestedBy: 'admin-maker' }, 'completed', adminChecker),
      false,
    );

    const reconApprovalItem = {
      status: 'pending' as const,
      requestedBy: 'maker-1',
      requiredPermission: 'finance.reconciliation.approve',
      requestType: 'reconciliation_completion' as const,
    };
    assert.equal(canDecideApprovalUi(reconApprovalItem, makeUser('principal', ['finance.reconciliation.approve'], 'checker-1')), true);
    assert.equal(canDecideApprovalUi(reconApprovalItem, makeUser('principal', ['finance.approvals.decide'], 'checker-2')), false);
    assert.equal(canDecideApprovalUi(reconApprovalItem, makeUser('admin', [], 'maker-1')), false);
  });

  it('prevents submitting or completing sessions with blockers', () => {
    const maker = makeUser('accountant', ['finance.reconciliation.submit', 'finance.reconciliation.complete'], 'maker-1');
    assert.equal(getReconSessionAvailableActions(sampleSession, blockedSummary, maker).canSubmit, false);
    assert.equal(getReconSessionAvailableActions(sampleSession, balancedSummary, maker).canSubmit, true);
    assert.equal(
      getReconSessionAvailableActions({ ...sampleSession, status: 'approved' }, blockedSummary, maker).canComplete,
      false,
    );
    assert.equal(
      getReconSessionAvailableActions({ ...sampleSession, status: 'approved' }, balancedSummary, maker).canComplete,
      true,
    );
  });

  it('summarizes all 3 reconciliation approval request types accurately', () => {
    const adjSummary = summarizeApprovalRequest({
      requestType: 'reconciliation_adjustment',
      payload: {
        sessionNumber: 'REC-2026-000001',
        adjustmentType: 'bank_charge',
        direction: 'outflow',
        counterpartCode: '5210',
        adjustmentDate: '2026-11-30',
      },
    } as ApprovalRequestItem);
    assert.equal(adjSummary.reference, 'REC-2026-000001');
    assert.ok(adjSummary.details.some((d) => d.label === 'Counterpart' && d.value === '5210'));

    const compSummary = summarizeApprovalRequest({
      requestType: 'reconciliation_completion',
      payload: {
        sessionNumber: 'REC-2026-000002',
        periodStartDate: '2026-11-01',
        periodEndDate: '2026-11-30',
        adjustedStatementBalance: '12500.00',
        adjustedBookBalance: '12500.00',
        unexplainedDifference: '0.00',
      },
    } as ApprovalRequestItem);
    assert.equal(compSummary.reference, 'REC-2026-000002');
    assert.ok(compSummary.details.some((d) => d.label === 'Unexplained diff' && d.value === '0.00'));

    const reopenSummary = summarizeApprovalRequest({
      requestType: 'reconciliation_reopen',
      payload: {
        sessionNumber: 'REC-2026-000003',
        previousVersion: 2,
        previousAdjustedStatementBalance: '12500.00',
        previousAdjustedBookBalance: '12500.00',
        reopenReason: 'Bank issued revised statement',
      },
    } as ApprovalRequestItem);
    assert.equal(reopenSummary.reference, 'REC-2026-000003');
    assert.ok(reopenSummary.details.some((d) => d.label === 'Previous version' && d.value === '2'));
  });
});

describe('Stage 6E Frontend: SSR Rendering, Overview Stats & Timeline', () => {
  const money = (v: number | string) => `৳${Number(v).toFixed(2)}`;

  it('renders backend-authoritative summary blockers and pending adjustment warning', () => {
    const html = renderToStaticMarkup(
      React.createElement(ReconciliationSummaryView, {
        session: sampleSession,
        summary: blockedSummary,
        money,
      }),
    );
    assert.match(html, /Completion blockers \(2\)/);
    assert.match(html, /Not yet posted/);
    assert.match(html, /1 unmatched statement item/);

    const okHtml = renderToStaticMarkup(
      React.createElement(ReconciliationSummaryView, {
        session: sampleSession,
        summary: balancedSummary,
        money,
      }),
    );
    assert.match(okHtml, /zero unexplained difference/i);
  });

  it('aggregates overview stats purely from backend DTOs and renders real audit timeline', () => {
    const stats = computeReconOverviewStats(
      [sampleSession, { ...sampleSession, id: 'sess-2', status: 'completed' }],
      { 'sess-1': blockedSummary },
    );
    assert.equal(stats.totalLoaded, 2);
    assert.equal(stats.draftCount, 1);
    assert.equal(stats.completedCount, 1);
    assert.equal(stats.activeUnmatchedStatementCount, 1);
    assert.equal(stats.activePendingAdjustmentCount, 1);
    assert.equal(stats.activeUnexplainedDiffMinor, -15000n);

    const detail: ReconSessionDetailDto = {
      session: sampleSession,
      summary: blockedSummary,
      attachments: [
        {
          id: 'att-1',
          originalFilename: 'nov-bank.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          checksumSha256: '1234567890abcdef1234567890abcdef',
          description: 'Signed PDF',
          uploadedBy: 'maker-1',
          createdAt: '2026-12-01T10:00:00.000Z',
        },
      ],
      statementItems: [],
      adjustments: [],
    };
    const matches: ReconMatchHistoryItemDto[] = [
      {
        id: 'm-1',
        statementItemId: 'stmt-11111111',
        accountTransactionId: 'tx-22222222',
        matchMethod: 'manual',
        status: 'unmatched',
        matchReason: 'Initial match',
        matchedBy: 'maker-1',
        matchedAt: '2026-12-01T11:00:00.000Z',
        unmatchedBy: 'maker-1',
        unmatchedAt: '2026-12-01T11:30:00.000Z',
        unmatchReason: 'Wrong date line',
      },
    ];
    const approvals: ReconApprovalHistoryItemDto[] = [];

    const events = buildReconciliationAuditTimeline(detail, matches, approvals);
    assert.equal(events.length, 4);
    assert.equal(events[0]?.id, 'unmatch-m-1');

    const historyHtml = renderToStaticMarkup(
      React.createElement(ReconciliationHistoryPanel, { detail, matches, approvals }),
    );
    assert.match(historyHtml, /REC-2026-000001/);
    assert.match(historyHtml, /Wrong date line/);
    assert.match(historyHtml, /nov-bank\.pdf/);
  });
});

describe('Stage 6E Frontend: Static Security Checks', () => {
  it('contains no unsafe HTML injection, binary content_bytes exposure, or window.alert/open', () => {
    const files = [
      'src/components/finance/stage6eHelpers.ts',
      'src/components/finance/ReconciliationPanel.tsx',
      'src/components/finance/ReconciliationCsvPanel.tsx',
      'src/components/finance/ReconciliationMatchingPanel.tsx',
      'src/components/finance/ReconciliationAdjustmentsPanel.tsx',
      'src/components/finance/ReconciliationHistoryPanel.tsx',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.doesNotMatch(content, /dangerouslySetInnerHTML/, `${rel} must not use dangerouslySetInnerHTML`);
      assert.doesNotMatch(content, /content_bytes/, `${rel} must not reference raw content_bytes`);
      assert.doesNotMatch(content, /\bwindow\.alert\s*\(/, `${rel} must not call window.alert`);
      assert.doesNotMatch(content, /\bwindow\.open\s*\(/, `${rel} must not call window.open`);
    }
  });
});
