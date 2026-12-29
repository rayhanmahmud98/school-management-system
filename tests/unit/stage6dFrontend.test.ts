import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';
import { hasStage6dPermission } from '../../server/lib/financeTransfersExpenses.ts';
import { ApiClientError } from '../../src/lib/api.ts';
import { AccountTransfersPanel } from '../../src/components/finance/AccountTransfersPanel.tsx';
import { ApprovalsPanel } from '../../src/components/finance/ApprovalsPanel.tsx';
import { ExpenseCategoriesPanel } from '../../src/components/finance/ExpenseCategoriesPanel.tsx';
import { ExpenseVouchersPanel } from '../../src/components/finance/ExpenseVouchersPanel.tsx';
import { FinanceView } from '../../src/components/finance/FinanceView.tsx';
import {
  MAX_ATTACHMENT_BYTES,
  canDecideApprovalUi,
  downloadAttachmentBlob,
  extractSafeErrorMessage,
  filterEligibleExpenseLedgerAccounts,
  formatFileSize,
  getStatusBadgeClass,
  getTransferAvailableActions,
  getVoucherAvailableActions,
  hasStage6dPermissionUi,
  sanitizeDisplayFilename,
  summarizeApprovalRequest,
  validateAttachmentFileMeta,
  validateExpenseCategoryFormInput,
  validateExpensePayInput,
  validateExpenseVoucherDraftInput,
  validateTransferFormInput,
  type Stage6dUiPermission,
} from '../../src/components/finance/stage6dHelpers.ts';
import type { ApprovalRequestItem, LedgerAccountItem } from '../../src/components/finance/types.ts';

function makeUser(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id: 'user-1',
    email: 'staff@school.test',
    fullName: 'Staff User',
    phone: null,
    role: 'accountant',
    permissions: [],
    mustChangePassword: false,
    createdAt: '2026-01-01T00:00:00Z',
    lastLoginAt: null,
    ...overrides,
  };
}

function makeApproval(overrides: Partial<ApprovalRequestItem> = {}): ApprovalRequestItem {
  return {
    id: 'apr-1',
    requestNumber: 'APR-2026-0001',
    requestType: 'account_transfer',
    targetType: 'account_transfer',
    targetId: 'trf-1',
    amount: '5000.00',
    reason: 'Replenish petty cash',
    payload: {
      transferNumber: 'TRF-2026-000001',
      sourceAccountCode: 'BANK-01',
      destinationAccountCode: 'CASH-01',
      transferDate: '2026-06-15',
    },
    requiredPermission: 'finance.transfers.approve',
    status: 'pending',
    requestedBy: 'user-maker',
    requestedByName: 'Maker User',
    requestedAt: '2026-06-15T09:00:00Z',
    decidedBy: null,
    decidedByName: null,
    decidedAt: null,
    decisionReason: null,
    executedAt: null,
    supersedesRequestId: null,
    ...overrides,
  };
}

function makeLedgerAccount(overrides: Partial<LedgerAccountItem> = {}): LedgerAccountItem {
  return {
    id: '1',
    code: '5010',
    name: 'Utilities',
    accountType: 'expense',
    normalBalance: 'debit',
    parentId: null,
    parentCode: null,
    parentName: null,
    isControlAccount: false,
    isSystem: false,
    isActive: true,
    description: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const ALL_STAGE6D_PERMS: Stage6dUiPermission[] = [
  'finance.transfers.read',
  'finance.transfers.create',
  'finance.transfers.approve',
  'finance.transfers.execute',
  'finance.transfers.reverse',
  'finance.expenses.categories.manage',
  'finance.expenses.read',
  'finance.expenses.create',
  'finance.expenses.approve',
  'finance.expenses.pay',
  'finance.expenses.reverse',
  'finance.expenses.attachments.read',
  'finance.expenses.attachments.manage',
  'finance.expenses.reports.read',
];

const fmtMoney = (v: number | string) => `৳ ${v}`;

test('hasStage6dPermissionUi mirrors backend hasStage6dPermission across roles and permissions', () => {
  const roleCases: Array<{ role: AuthenticatedUser['role']; permissions: string[] }> = [
    { role: 'student', permissions: [...ALL_STAGE6D_PERMS, 'finance.reports.read', 'finance.approvals.decide'] },
    { role: 'parent', permissions: [...ALL_STAGE6D_PERMS, 'finance.accounts.manage', 'finance.settings.manage'] },
    { role: 'admin', permissions: [] },
    { role: 'accountant', permissions: ['finance.accounts.read', 'finance.reports.read', 'finance.approvals.request'] },
    { role: 'principal', permissions: ['finance.approvals.decide', 'finance.reports.read'] },
    { role: 'teacher', permissions: ['finance.transfers.read'] },
    { role: 'staff', permissions: ['finance.expenses.categories.manage', 'finance.expenses.pay'] },
    { role: 'accountant', permissions: [] },
  ];

  for (const tc of roleCases) {
    const user = makeUser({ role: tc.role, permissions: tc.permissions });
    for (const perm of ALL_STAGE6D_PERMS) {
      assert.equal(
        hasStage6dPermissionUi(user, perm),
        hasStage6dPermission(tc.role, tc.permissions, perm),
        `Mismatch for role=${tc.role} perm=${perm}`,
      );
    }
  }
});

test('getTransferAvailableActions enforces strict maker/checker self-approval blocking even for admin', () => {
  const adminMaker = makeUser({ id: 'admin-1', role: 'admin' });
  const checker = makeUser({ id: 'principal-1', role: 'principal', permissions: ['finance.transfers.approve'] });
  const reader = makeUser({ id: 'staff-1', role: 'staff', permissions: ['finance.transfers.read'] });

  const pending = {
    status: 'pending_approval' as const,
    requestedBy: 'admin-1',
    reversalApprovalRequestId: null,
  };

  const adminSelf = getTransferAvailableActions(pending, adminMaker);
  assert.equal(adminSelf.isSelfRequest, true);
  assert.equal(adminSelf.canApprove, false);
  assert.equal(adminSelf.canReject, false);
  assert.equal(adminSelf.canCancel, true);
  assert.equal(adminSelf.canReverse, false);

  const checkerActions = getTransferAvailableActions(pending, checker);
  assert.equal(checkerActions.isSelfRequest, false);
  assert.equal(checkerActions.canApprove, true);
  assert.equal(checkerActions.canReject, true);
  assert.equal(checkerActions.canCancel, false);
  assert.equal(checkerActions.canReverse, false);

  const readerActions = getTransferAvailableActions(pending, reader);
  assert.equal(readerActions.canApprove, false);
  assert.equal(readerActions.canReject, false);
  assert.equal(readerActions.canCancel, false);

  const executed = { ...pending, status: 'executed' as const };
  assert.equal(getTransferAvailableActions(executed, checker).canReverse, false);
  assert.equal(
    getTransferAvailableActions(executed, makeUser({ id: 'u2', permissions: ['finance.transfers.reverse'] }))
      .canReverse,
    true,
  );

  for (const terminal of ['rejected', 'cancelled', 'reversed'] as const) {
    const acts = getTransferAvailableActions({ ...pending, status: terminal }, adminMaker);
    assert.equal(acts.canApprove, false);
    assert.equal(acts.canReject, false);
    assert.equal(acts.canCancel, false);
    assert.equal(acts.canReverse, false);
  }
});

test('getVoucherAvailableActions enforces full 7-status action and attachment matrix', () => {
  const maker = makeUser({
    id: 'maker-1',
    role: 'accountant',
    permissions: ['finance.expenses.create', 'finance.expenses.attachments.manage', 'finance.expenses.attachments.read'],
  });
  const checker = makeUser({
    id: 'checker-1',
    role: 'principal',
    permissions: ['finance.expenses.approve', 'finance.expenses.attachments.read'],
  });
  const payer = makeUser({
    id: 'payer-1',
    role: 'accountant',
    permissions: ['finance.expenses.pay', 'finance.expenses.reverse'],
  });
  const adminMaker = makeUser({ id: 'maker-1', role: 'admin' });

  const draftActs = getVoucherAvailableActions({ status: 'draft', createdBy: 'maker-1', requestedBy: null }, maker);
  assert.equal(draftActs.canEdit, true);
  assert.equal(draftActs.canSubmit, true);
  assert.equal(draftActs.canCancel, true);
  assert.equal(draftActs.canUploadAttachment, true);
  assert.equal(draftActs.canArchiveAttachment, true);
  assert.equal(draftActs.canDownloadAttachment, true);
  assert.equal(draftActs.canPay, false);
  assert.equal(draftActs.canReverse, false);

  const pendingAdminSelf = getVoucherAvailableActions(
    { status: 'pending_approval', createdBy: 'maker-1', requestedBy: 'maker-1' },
    adminMaker,
  );
  assert.equal(pendingAdminSelf.canEdit, false);
  assert.equal(pendingAdminSelf.canApprove, false);
  assert.equal(pendingAdminSelf.canReject, false);
  assert.equal(pendingAdminSelf.canCancel, true);

  const pendingChecker = getVoucherAvailableActions(
    { status: 'pending_approval', createdBy: 'maker-1', requestedBy: 'maker-1' },
    checker,
  );
  assert.equal(pendingChecker.canApprove, true);
  assert.equal(pendingChecker.canReject, true);
  assert.equal(pendingChecker.canPay, false);

  const approvedPayer = getVoucherAvailableActions(
    { status: 'approved', createdBy: 'maker-1', requestedBy: 'maker-1' },
    payer,
  );
  assert.equal(approvedPayer.canPay, true);
  assert.equal(approvedPayer.canEdit, false);
  assert.equal(approvedPayer.canArchiveAttachment, false);
  assert.equal(approvedPayer.canDownloadAttachment, false);

  const paidAdmin = getVoucherAvailableActions(
    { status: 'paid', createdBy: 'maker-1', requestedBy: 'maker-1' },
    adminMaker,
  );
  assert.equal(paidAdmin.canEdit, false);
  assert.equal(paidAdmin.canCancel, false);
  assert.equal(paidAdmin.canUploadAttachment, false);
  assert.equal(paidAdmin.canArchiveAttachment, false);
  assert.equal(paidAdmin.canReverse, true);

  const rejectedMaker = getVoucherAvailableActions(
    { status: 'rejected', createdBy: 'maker-1', requestedBy: 'maker-1' },
    maker,
  );
  assert.equal(rejectedMaker.canArchiveAttachment, true);
  assert.equal(rejectedMaker.canUploadAttachment, false);
  assert.equal(rejectedMaker.canCancel, false);
});

test('canDecideApprovalUi blocks self-approval, decided requests, and family roles', () => {
  const req = makeApproval({ requestedBy: 'user-maker' });

  assert.equal(canDecideApprovalUi(req, makeUser({ id: 'user-maker', role: 'admin' })), false);
  assert.equal(canDecideApprovalUi({ ...req, status: 'approved' }, makeUser({ id: 'other', role: 'admin' })), false);
  assert.equal(canDecideApprovalUi({ ...req, status: 'rejected' }, makeUser({ id: 'other', role: 'admin' })), false);
  assert.equal(
    canDecideApprovalUi(req, makeUser({ id: 'stu', role: 'student', permissions: ['finance.transfers.approve', 'finance.approvals.decide'] })),
    false,
  );
  assert.equal(
    canDecideApprovalUi(req, makeUser({ id: 'par', role: 'parent', permissions: ['finance.transfers.approve'] })),
    false,
  );
  // Exact granular permission is required (mirrors backend evaluateApprovalDecision — no fallback).
  assert.equal(
    canDecideApprovalUi(req, makeUser({ id: 'chk1', role: 'principal', permissions: ['finance.transfers.approve'] })),
    true,
  );
  assert.equal(
    canDecideApprovalUi(req, makeUser({ id: 'chk2', role: 'principal', permissions: ['finance.approvals.decide'] })),
    false,
  );
  assert.equal(
    canDecideApprovalUi(
      makeApproval({ requestType: 'transfer_reversal', requiredPermission: 'finance.transfers.reverse' }),
      makeUser({ id: 'chk4', role: 'accountant', permissions: ['finance.approvals.request'] }),
    ),
    false,
  );
  // Transfer and voucher action helpers also require exact approve permissions
  assert.equal(
    getTransferAvailableActions(
      { status: 'pending_approval', requestedBy: 'maker-1', reversalApprovalRequestId: null },
      makeUser({ id: 'chk-fallback', role: 'principal', permissions: ['finance.approvals.decide'] }),
    ).canApprove,
    false,
  );
  assert.equal(
    getVoucherAvailableActions(
      { status: 'pending_approval', createdBy: 'maker-1', requestedBy: 'maker-1' },
      makeUser({ id: 'chk-fallback', role: 'principal', permissions: ['finance.approvals.decide'] }),
    ).canApprove,
    false,
  );
  // Non-Stage-6D permission does not fall back to unrelated perms
  assert.equal(
    canDecideApprovalUi(
      makeApproval({ requestType: 'refund', requiredPermission: 'finance.refund.approve' }),
      makeUser({ id: 'chk3', role: 'principal', permissions: ['finance.approvals.decide'] }),
    ),
    false,
  );
});

test('validateTransferFormInput uses BigInt decimal parsing and blocks same-account transfers', () => {
  assert.match(
    validateTransferFormInput({
      sourceAccountId: 'a1',
      destinationAccountId: 'a1',
      amount: '100.00',
      transferDate: '2026-06-15',
      reason: 'Move cash',
    }) ?? '',
    /different/i,
  );

  for (const bad of ['0', '-50', '10.123', 'abc', '']) {
    assert.ok(
      validateTransferFormInput({
        sourceAccountId: 'a1',
        destinationAccountId: 'a2',
        amount: bad,
        transferDate: '2026-06-15',
        reason: 'Move cash',
      }),
      `Expected error for amount=${bad}`,
    );
  }

  assert.ok(
    validateTransferFormInput({
      sourceAccountId: 'a1',
      destinationAccountId: 'a2',
      amount: '100.00',
      transferDate: '2026-06-15',
      reason: 'no',
    }),
  );

  assert.equal(
    validateTransferFormInput({
      sourceAccountId: 'a1',
      destinationAccountId: 'a2',
      amount: '999999999999.99',
      transferDate: '2026-06-15',
      reason: 'Valid high-value bank deposit',
    }),
    null,
  );
});

test('filterEligibleExpenseLedgerAccounts and validateExpenseCategoryFormInput enforce active non-control expense accounts and immutable code on edit', () => {
  const accounts: LedgerAccountItem[] = [
    makeLedgerAccount({ id: '1', code: '5010', name: 'Utilities', accountType: 'expense', isControlAccount: false, isActive: true }),
    makeLedgerAccount({ id: '2', code: '5000', name: 'Expense Control', accountType: 'expense', isControlAccount: true, isSystem: true, isActive: true }),
    makeLedgerAccount({ id: '3', code: '5090', name: 'Old Expense', accountType: 'expense', isControlAccount: false, isActive: false }),
    makeLedgerAccount({ id: '4', code: '1010', name: 'Cash', accountType: 'asset', normalBalance: 'debit', isControlAccount: false, isActive: true }),
    makeLedgerAccount({ id: '5', code: '4010', name: 'Tuition Revenue', accountType: 'revenue', normalBalance: 'credit', isControlAccount: false, isActive: true }),
    makeLedgerAccount({ id: '6', code: '2010', name: 'Payables', accountType: 'liability', normalBalance: 'credit', isControlAccount: true, isSystem: true, isActive: true }),
    makeLedgerAccount({ id: '7', code: '3010', name: 'Fund Equity', accountType: 'equity', normalBalance: 'credit', isControlAccount: false, isActive: true }),
  ];

  const eligible = filterEligibleExpenseLedgerAccounts(accounts);
  assert.deepEqual(eligible.map((a) => a.id), ['1']);
  const idSet = new Set(eligible.map((a) => a.id));

  assert.ok(validateExpenseCategoryFormInput({ code: 'X', name: 'Utilities', ledgerAccountId: '1' }, { isEdit: false, eligibleLedgerIds: idSet }));
  assert.ok(validateExpenseCategoryFormInput({ code: 'BAD CODE!', name: 'Utilities', ledgerAccountId: '1' }, { isEdit: false, eligibleLedgerIds: idSet }));
  assert.ok(validateExpenseCategoryFormInput({ code: 'UTIL-01', name: 'Utilities', ledgerAccountId: '2' }, { isEdit: false, eligibleLedgerIds: idSet }));
  assert.equal(validateExpenseCategoryFormInput({ code: 'UTIL-01', name: 'Utilities', ledgerAccountId: '1' }, { isEdit: false, eligibleLedgerIds: idSet }), null);

  assert.equal(validateExpenseCategoryFormInput({ code: '', name: 'Utilities & Power', ledgerAccountId: '1' }, { isEdit: true, eligibleLedgerIds: idSet }), null);
});

test('validateExpenseVoucherDraftInput and validateExpensePayInput enforce required fields and precision', () => {
  assert.ok(validateExpenseVoucherDraftInput({ categoryId: '', expenseDate: '2026-06-15', description: 'Paper', amount: '50', payeeName: 'Stationers' }));
  assert.ok(validateExpenseVoucherDraftInput({ categoryId: 'c1', expenseDate: 'bad', description: 'Paper', amount: '50', payeeName: 'Stationers' }));
  assert.ok(validateExpenseVoucherDraftInput({ categoryId: 'c1', expenseDate: '2026-06-15', description: 'ab', amount: '50', payeeName: 'Stationers' }));
  assert.ok(validateExpenseVoucherDraftInput({ categoryId: 'c1', expenseDate: '2026-06-15', description: 'Paper', amount: '50', payeeName: 'a' }));
  assert.ok(validateExpenseVoucherDraftInput({ categoryId: 'c1', expenseDate: '2026-06-15', description: 'Paper', amount: '50.555', payeeName: 'Stationers' }));
  assert.equal(validateExpenseVoucherDraftInput({ categoryId: 'c1', expenseDate: '2026-06-15', description: 'Exam printing paper', amount: '1250.75', payeeName: 'City Press' }), null);

  assert.ok(validateExpensePayInput({ financialAccountId: '', paymentMethod: 'cash', paymentDate: '2026-06-15' }));
  assert.ok(validateExpensePayInput({ financialAccountId: 'acc-1', paymentMethod: '', paymentDate: '2026-06-15' }));
  assert.ok(validateExpensePayInput({ financialAccountId: 'acc-1', paymentMethod: 'bank_transfer', paymentDate: '15-06-2026' }));
  assert.equal(validateExpensePayInput({ financialAccountId: 'acc-1', paymentMethod: 'bank_transfer', paymentDate: '2026-06-15' }), null);
});

test('attachment helpers enforce 8 MB limit, allowed MIMEs/extensions, and safe filenames', () => {
  assert.equal(validateAttachmentFileMeta({ name: 'bill.pdf', type: 'application/pdf', size: 1024 }), null);
  assert.equal(validateAttachmentFileMeta({ name: 'scan.JPEG', type: 'image/jpeg', size: 2048 }), null);
  assert.equal(validateAttachmentFileMeta({ name: 'receipt.png', type: 'image/png', size: MAX_ATTACHMENT_BYTES }), null);
  assert.equal(validateAttachmentFileMeta({ name: 'photo.webp', type: 'image/webp', size: 512 }), null);

  assert.match(validateAttachmentFileMeta({ name: 'big.pdf', type: 'application/pdf', size: MAX_ATTACHMENT_BYTES + 1 }) ?? '', /8 MB/i);
  assert.match(validateAttachmentFileMeta({ name: 'empty.pdf', type: 'application/pdf', size: 0 }) ?? '', /empty/i);
  assert.match(validateAttachmentFileMeta({ name: 'evil.html', type: 'text/html', size: 100 }) ?? '', /PDF, JPEG, PNG, and WebP/i);
  assert.match(validateAttachmentFileMeta({ name: 'run.exe', type: 'application/octet-stream', size: 100 }) ?? '', /PDF, JPEG, PNG, and WebP/i);
  assert.match(validateAttachmentFileMeta({ name: 'fake.png', type: 'application/pdf', size: 100 }) ?? '', /extension does not match/i);

  assert.equal(sanitizeDisplayFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeDisplayFilename('C:\\temp\\my<script>bill..pdf'), 'my_script_bill.pdf');
  assert.equal(sanitizeDisplayFilename('   '), 'attachment');

  assert.equal(formatFileSize(500), '500 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.00 MB');
  assert.equal(formatFileSize(-5), '0 B');
});

test('summarizeApprovalRequest formats Stage 6D and Stage 6C request types cleanly', () => {
  const trf = summarizeApprovalRequest(makeApproval());
  assert.equal(trf.reference, 'TRF-2026-000001');
  assert.deepEqual(
    trf.details.map((d) => `${d.label}=${d.value}`),
    ['Source=BANK-01', 'Destination=CASH-01', 'Transfer date=2026-06-15'],
  );

  const trfRev = summarizeApprovalRequest(
    makeApproval({
      requestType: 'transfer_reversal',
      payload: { transferNumber: 'TRF-2026-000002', reversalDate: '2026-06-20' },
    }),
  );
  assert.equal(trfRev.reference, 'TRF-2026-000002');
  assert.equal(trfRev.details.find((d) => d.label === 'Reversal date')?.value, '2026-06-20');

  const exp = summarizeApprovalRequest(
    makeApproval({
      requestType: 'expense_payment',
      payload: { voucherNumber: 'EXP-2026-000010', categoryName: 'Utilities', payeeName: 'DESCO', expenseDate: '2026-06-18' },
    }),
  );
  assert.equal(exp.reference, 'EXP-2026-000010');
  assert.equal(exp.details.find((d) => d.label === 'Payee / Vendor')?.value, 'DESCO');

  const expRev = summarizeApprovalRequest(
    makeApproval({
      requestType: 'expense_reversal',
      payload: { voucherNumber: 'EXP-2026-000011', reversalDate: '2026-06-21' },
    }),
  );
  assert.equal(expRev.reference, 'EXP-2026-000011');
  assert.equal(expRev.details.find((d) => d.label === 'Original voucher')?.value, 'EXP-2026-000011');

  const refund = summarizeApprovalRequest(
    makeApproval({ requestType: 'refund', payload: { refundNumber: 'RFD-2026-0005' } }),
  );
  assert.equal(refund.reference, 'RFD-2026-0005');
  assert.deepEqual(refund.details, []);
});

test('extractSafeErrorMessage surfaces ApiClientError details safely and hides internal errors', () => {
  const apiErr = new ApiClientError(400, 'VALIDATION_ERROR', 'Invalid input.', [
    { field: 'amount', message: 'Amount must be positive.' },
  ]);
  assert.equal(extractSafeErrorMessage(apiErr, 'Fallback'), 'Invalid input. Amount must be positive.');
  assert.equal(extractSafeErrorMessage(new Error('SELECT secret FROM users'), 'Safe fallback.'), 'Safe fallback.');
  assert.ok(getStatusBadgeClass('pending_approval').includes('amber'));
  assert.ok(getStatusBadgeClass('unknown_status').includes('slate'));
});

test('downloadAttachmentBlob throws clear ApiClientError on 403 and 404 without swallowing', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Attachment read denied.' } }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () => downloadAttachmentBlob('/api/finance/expenses/1/attachments/2', 'bill.pdf'),
      (err: unknown) => err instanceof ApiClientError && err.status === 403 && err.message === 'Attachment read denied.',
    );

    globalThis.fetch = (async () => new Response('Not found', { status: 404 })) as typeof fetch;
    await assert.rejects(
      () => downloadAttachmentBlob('/api/finance/expenses/1/attachments/99', 'bill.pdf'),
      (err: unknown) => err instanceof ApiClientError && err.status === 404 && /not found/i.test(err.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SSR render checks: FinanceView tab visibility and Stage 6D panels render cleanly per role', () => {
  const adminHtml = renderToStaticMarkup(
    React.createElement(FinanceView, { currentUser: makeUser({ role: 'admin' }) }),
  );
  for (const label of ['Transfers', 'Expense categories', 'Expense vouchers', 'Approvals', 'Accounts']) {
    assert.ok(adminHtml.includes(label), `Admin FinanceView missing tab: ${label}`);
  }

  for (const familyRole of ['student', 'parent'] as const) {
    const html = renderToStaticMarkup(
      React.createElement(FinanceView, {
        currentUser: makeUser({ role: familyRole, permissions: ALL_STAGE6D_PERMS }),
      }),
    );
    assert.equal(html.includes('>Transfers<'), false, `${familyRole} must not see Transfers tab`);
    assert.equal(html.includes('>Expense categories<'), false, `${familyRole} must not see Expense categories tab`);
    assert.equal(html.includes('>Expense vouchers<'), false, `${familyRole} must not see Expense vouchers tab`);
    assert.equal(html.includes('>Approvals<'), false, `${familyRole} must not see Approvals tab`);
  }

  const transferApproverOnlyHtml = renderToStaticMarkup(
    React.createElement(FinanceView, {
      currentUser: makeUser({ role: 'staff', permissions: ['finance.transfers.read', 'finance.transfers.approve'] }),
    }),
  );
  assert.ok(transferApproverOnlyHtml.includes('>Transfers<'));
  assert.equal(transferApproverOnlyHtml.includes('>Approvals<'), false);

  const transfersHtml = renderToStaticMarkup(
    React.createElement(AccountTransfersPanel, {
      currentUser: makeUser({ role: 'accountant', permissions: ['finance.transfers.read', 'finance.transfers.create'] }),
      today: '2026-06-15',
      money: fmtMoney,
    }),
  );
  assert.ok(transfersHtml.includes('New transfer'));

  const categoriesHtml = renderToStaticMarkup(
    React.createElement(ExpenseCategoriesPanel, {
      currentUser: makeUser({ role: 'staff', permissions: ['finance.expenses.read'] }),
    }),
  );
  assert.equal(categoriesHtml.includes('New category'), false);

  const categoriesAdminHtml = renderToStaticMarkup(
    React.createElement(ExpenseCategoriesPanel, {
      currentUser: makeUser({ role: 'admin' }),
    }),
  );
  assert.ok(categoriesAdminHtml.includes('New category'));

  const vouchersHtml = renderToStaticMarkup(
    React.createElement(ExpenseVouchersPanel, {
      currentUser: makeUser({ role: 'accountant', permissions: ['finance.expenses.read', 'finance.expenses.create'] }),
      today: '2026-06-15',
      money: fmtMoney,
    }),
  );
  assert.ok(vouchersHtml.includes('New draft voucher'));

  const approvalsHtml = renderToStaticMarkup(
    React.createElement(ApprovalsPanel, {
      currentUser: makeUser({ role: 'principal', permissions: ['finance.approvals.decide'] }),
      canDecide: true,
      canRequest: false,
      money: fmtMoney,
    }),
  );
  assert.ok(approvalsHtml.includes('self-approval is strictly blocked even for administrators'));
});

test('Stage 6D frontend panels do not import raw HTML sinks or read content_bytes in UI', () => {
  const dir = path.resolve(process.cwd(), 'src/components/finance');
  for (const name of ['AccountTransfersPanel.tsx', 'ExpenseCategoriesPanel.tsx', 'ExpenseVouchersPanel.tsx', 'stage6dHelpers.ts']) {
    const src = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.equal(src.includes('dangerouslySetInnerHTML'), false, `${name} must not use dangerouslySetInnerHTML`);
    assert.equal(src.includes('content_bytes'), false, `${name} must not reference raw content_bytes`);
    assert.equal(src.includes('window.alert'), false, `${name} must not use window.alert`);
    assert.equal(src.includes('window.open'), false, `${name} must not use window.open`);
  }
});
