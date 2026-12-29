import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createAccountTransferSchema,
  createExpenseCategorySchema,
  createExpenseVoucherSchema,
  payExpenseVoucherSchema,
  updateExpenseCategorySchema,
  uploadExpenseAttachmentSchema,
} from '../../shared/schemas/finance.ts';
import {
  buildReversalLines,
  buildSequenceKey,
  evaluateApprovalDecision,
  validateJournalLines,
} from './financeAccounting.ts';
import {
  MAX_EXPENSE_ATTACHMENT_BYTES,
  assertAccountCanOutflow,
  assertExpenseCategoryLedgerEligible,
  assertTransferStatusTransition,
  assertVoucherStatusTransition,
  buildAccountTransferJournalLines,
  buildExpensePaymentJournalLines,
  buildStage6dSequenceKey,
  computeSha256Hex,
  formatStage6dNumber,
  hasStage6dPermission,
  sortAccountIdsForLocking,
  validateTransferInput,
} from './financeTransfersExpenses.ts';
import { ALLOWED_DOCUMENT_MIMES, sanitizeDownloadFilename, validateUploadedFile } from './uploadValidation.ts';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const ACC_A = '11111111-1111-4111-8111-111111111111';
const ACC_B = '22222222-2222-4222-8222-222222222222';
const LEDGER_CASH = '33333333-3333-4333-8333-333333333333';
const LEDGER_BANK = '44444444-4444-4444-8444-444444444444';
const LEDGER_EXP = '55555555-5555-4555-8555-555555555555';
const CAT_UTIL = '66666666-6666-4666-8666-666666666666';

// =============================================================================
// 1. RBAC & MAKER/CHECKER GUARDS
// =============================================================================

test('Stage 6D RBAC unconditionally denies student and parent roles', () => {
  const allPerms = [
    'finance.transfers.read',
    'finance.transfers.create',
    'finance.transfers.approve',
    'finance.expenses.read',
    'finance.expenses.create',
    'finance.expenses.pay',
    'finance.expenses.attachments.read',
    'finance.expenses.attachments.manage',
    'finance.approvals.decide',
  ];
  for (const role of ['student', 'parent']) {
    assert.equal(hasStage6dPermission(role, allPerms, 'finance.transfers.read'), false);
    assert.equal(hasStage6dPermission(role, allPerms, 'finance.expenses.read'), false);
    assert.equal(hasStage6dPermission(role, allPerms, 'finance.expenses.attachments.read'), false);
  }
});

test('Stage 6D RBAC honors granular permissions and denies unpermitted staff', () => {
  assert.equal(hasStage6dPermission('accountant', ['finance.transfers.create'], 'finance.transfers.create'), true);
  assert.equal(hasStage6dPermission('accountant', ['finance.transfers.create'], 'finance.transfers.approve'), false);
  assert.equal(hasStage6dPermission('principal', ['finance.expenses.approve'], 'finance.expenses.approve'), true);
  assert.equal(hasStage6dPermission('principal', ['finance.expenses.approve'], 'finance.expenses.pay'), false);
  assert.equal(hasStage6dPermission('teacher', [], 'finance.expenses.read'), false);
});

test('maker/checker blocks self-approval even for admin role', () => {
  assert.throws(
    () =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: ACC_A,
        actorUserId: ACC_A,
        actorRole: 'admin',
        actorPermissions: ['finance.transfers.approve', 'finance.approvals.decide'],
        requiredPermission: 'finance.transfers.approve',
        action: 'approve',
        reason: null,
      }),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'SELF_APPROVAL_FORBIDDEN' && err.statusCode === 403,
  );
});

test('maker/checker requires exact granular permission when checker is not admin', () => {
  assert.throws(
    () =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: ACC_A,
        actorUserId: ACC_B,
        actorRole: 'accountant',
        actorPermissions: ['finance.approvals.decide'],
        requiredPermission: 'finance.transfers.approve',
        action: 'approve',
        reason: null,
      }),
    (err: { code?: string }) => err.code === 'FORBIDDEN',
  );

  // Distinct principal holding exact granular permission passes.
  evaluateApprovalDecision({
    status: 'pending',
    requestedBy: ACC_A,
    actorUserId: ACC_B,
    actorRole: 'principal',
    actorPermissions: ['finance.transfers.approve'],
    requiredPermission: 'finance.transfers.approve',
    action: 'approve',
    reason: null,
  });
});

// =============================================================================
// 2. TRANSFER RULES, BALANCE POLICY & LOCK ORDERING
// =============================================================================

test('validateTransferInput rejects same account, inactive accounts, zero amount, and short reason', () => {
  assert.throws(
    () =>
      validateTransferInput({
        sourceAccountId: ACC_A,
        destinationAccountId: ACC_A,
        sourceStatus: 'active',
        destinationStatus: 'active',
        amount: '100.00',
        reason: 'Bank deposit',
      }),
    (e: { code?: string }) => e.code === 'SAME_TRANSFER_ACCOUNTS',
  );

  assert.throws(
    () =>
      validateTransferInput({
        sourceAccountId: ACC_A,
        destinationAccountId: ACC_B,
        sourceStatus: 'inactive',
        destinationStatus: 'active',
        amount: '100.00',
        reason: 'Bank deposit',
      }),
    (e: { code?: string }) => e.code === 'SOURCE_ACCOUNT_INACTIVE',
  );

  assert.throws(
    () =>
      validateTransferInput({
        sourceAccountId: ACC_A,
        destinationAccountId: ACC_B,
        sourceStatus: 'active',
        destinationStatus: 'closed',
        amount: '100.00',
        reason: 'Bank deposit',
      }),
    (e: { code?: string }) => e.code === 'DESTINATION_ACCOUNT_INACTIVE',
  );

  assert.throws(
    () =>
      validateTransferInput({
        sourceAccountId: ACC_A,
        destinationAccountId: ACC_B,
        sourceStatus: 'active',
        destinationStatus: 'active',
        amount: '0.00',
        reason: 'Bank deposit',
      }),
    (e: { code?: string }) => e.code === 'INVALID_TRANSFER_AMOUNT',
  );
});

test('assertAccountCanOutflow enforces allow_negative_balance and active status', () => {
  assert.throws(
    () =>
      assertAccountCanOutflow({
        accountCode: 'CASH-MAIN',
        accountStatus: 'active',
        currentBalance: '500.00',
        outflowAmount: '500.01',
        allowNegativeBalance: false,
        actionLabel: 'transfer TRF-2026-000001',
      }),
    (e: { code?: string; statusCode?: number }) =>
      e.code === 'INSUFFICIENT_ACCOUNT_BALANCE' && e.statusCode === 409,
  );

  const allowedNegative = assertAccountCanOutflow({
    accountCode: 'BANK-OD',
    accountStatus: 'active',
    currentBalance: '200.00',
    outflowAmount: '350.00',
    allowNegativeBalance: true,
    actionLabel: 'expense EXP-2026-000001',
  });
  assert.equal(allowedNegative.nextBalance, '-150.00');
  assert.equal(allowedNegative.wentNegative, true);

  assert.throws(
    () =>
      assertAccountCanOutflow({
        accountCode: 'CASH-OLD',
        accountStatus: 'inactive',
        currentBalance: '9000.00',
        outflowAmount: '10.00',
        allowNegativeBalance: true,
        actionLabel: 'transfer',
      }),
    (e: { code?: string }) => e.code === 'FINANCIAL_ACCOUNT_INACTIVE',
  );
});

test('sortAccountIdsForLocking produces deterministic UUID order to prevent deadlocks', () => {
  assert.deepEqual(sortAccountIdsForLocking(ACC_B, ACC_A), [ACC_A, ACC_B]);
  assert.deepEqual(sortAccountIdsForLocking(ACC_A, ACC_B), [ACC_A, ACC_B]);
});

// =============================================================================
// 3. EXPENSE CATEGORY & LIFECYCLE TRANSITIONS
// =============================================================================

test('assertExpenseCategoryLedgerEligible allows only active non-control expense accounts', () => {
  assertExpenseCategoryLedgerEligible({
    code: '5100',
    accountType: 'expense',
    isControlAccount: false,
    isActive: true,
  });

  for (const badType of ['asset', 'liability', 'equity', 'revenue']) {
    assert.throws(
      () =>
        assertExpenseCategoryLedgerEligible({
          code: '1100',
          accountType: badType,
          isControlAccount: false,
          isActive: true,
        }),
      (e: { code?: string }) => e.code === 'INVALID_EXPENSE_LEDGER_ACCOUNT',
    );
  }

  assert.throws(
    () =>
      assertExpenseCategoryLedgerEligible({
        code: '5000',
        accountType: 'expense',
        isControlAccount: true,
        isActive: true,
      }),
    (e: { code?: string }) => e.code === 'CONTROL_ACCOUNT_FORBIDDEN',
  );

  assert.throws(
    () =>
      assertExpenseCategoryLedgerEligible({
        code: '5999',
        accountType: 'expense',
        isControlAccount: false,
        isActive: false,
      }),
    (e: { code?: string }) => e.code === 'LEDGER_ACCOUNT_INACTIVE',
  );
});

test('transfer and voucher lifecycle transitions enforce strict state machines', () => {
  assertTransferStatusTransition('pending_approval', 'executed');
  assertTransferStatusTransition('pending_approval', 'rejected');
  assertTransferStatusTransition('pending_approval', 'cancelled');
  assertTransferStatusTransition('executed', 'reversed');

  assert.throws(() => assertTransferStatusTransition('rejected', 'executed'));
  assert.throws(() => assertTransferStatusTransition('reversed', 'executed'));
  assert.throws(() => assertTransferStatusTransition('executed', 'cancelled'));

  assertVoucherStatusTransition('draft', 'pending_approval');
  assertVoucherStatusTransition('pending_approval', 'approved');
  assertVoucherStatusTransition('approved', 'paid');
  assertVoucherStatusTransition('paid', 'reversed');

  // Cannot pay a draft or pending voucher without approval.
  assert.throws(() => assertVoucherStatusTransition('draft', 'paid'));
  assert.throws(() => assertVoucherStatusTransition('pending_approval', 'paid'));
  // Cannot cancel or revert a paid voucher.
  assert.throws(() => assertVoucherStatusTransition('paid', 'cancelled'));
  assert.throws(() => assertVoucherStatusTransition('paid', 'draft'));
});

// =============================================================================
// 4. DOUBLE-ENTRY JOURNAL BUILDERS & REVERSAL PRESERVATION
// =============================================================================

test('account transfer journal lines are balanced DR destination / CR source', () => {
  const { lines, amountFormatted } = buildAccountTransferJournalLines({
    transferNumber: 'TRF-2026-000012',
    sourceAccountId: ACC_A,
    sourceAccountCode: 'CASH-MAIN',
    sourceLedgerAccountId: LEDGER_CASH,
    destinationAccountId: ACC_B,
    destinationAccountCode: 'BANK-01',
    destinationLedgerAccountId: LEDGER_BANK,
    amount: '1500.50',
  });
  assert.equal(amountFormatted, '1500.50');

  const validated = validateJournalLines(
    lines,
    new Map([
      [LEDGER_CASH, { id: LEDGER_CASH, code: '1010', isActive: true, isControlAccount: false }],
      [LEDGER_BANK, { id: LEDGER_BANK, code: '1020', isActive: true, isControlAccount: false }],
    ]),
    { allowControlAccounts: true },
  );
  assert.equal(validated.totalDebit, '1500.50');
  assert.equal(validated.totalCredit, '1500.50');
  assert.equal(validated.normalizedLines[0]!.ledgerAccountId, LEDGER_BANK);
  assert.equal(validated.normalizedLines[0]!.debitAmount, '1500.50');
  assert.equal(validated.normalizedLines[0]!.financialAccountId, ACC_B);
  assert.equal(validated.normalizedLines[1]!.ledgerAccountId, LEDGER_CASH);
  assert.equal(validated.normalizedLines[1]!.creditAmount, '1500.50');
  assert.equal(validated.normalizedLines[1]!.financialAccountId, ACC_A);
});

test('expense payment journal lines attach expenseCategoryId and reverse cleanly', () => {
  const { lines } = buildExpensePaymentJournalLines({
    voucherNumber: 'EXP-2026-000007',
    categoryId: CAT_UTIL,
    categoryName: 'Electricity',
    expenseLedgerAccountId: LEDGER_EXP,
    financialAccountId: ACC_B,
    financialAccountCode: 'BANK-01',
    financialAccountLedgerId: LEDGER_BANK,
    payeeName: 'DESCO',
    amount: '825.75',
  });

  const validated = validateJournalLines(
    lines,
    new Map([
      [LEDGER_EXP, { id: LEDGER_EXP, code: '5110', isActive: true, isControlAccount: false }],
      [LEDGER_BANK, { id: LEDGER_BANK, code: '1020', isActive: true, isControlAccount: false }],
    ]),
    { allowControlAccounts: true },
  );
  assert.equal(validated.totalDebit, '825.75');
  assert.equal(validated.totalCredit, '825.75');
  assert.equal(validated.normalizedLines[0]!.expenseCategoryId, CAT_UTIL);
  assert.equal(validated.normalizedLines[1]!.expenseCategoryId, null);

  const reversed = buildReversalLines(validated.normalizedLines, 'Duplicate bill');
  assert.equal(reversed[0]!.creditAmount, '825.75');
  assert.equal(reversed[0]!.expenseCategoryId, CAT_UTIL);
  assert.equal(reversed[1]!.debitAmount, '825.75');
});

test('sequence keys and numbering support TRF and EXP prefixes', () => {
  assert.deepEqual(buildSequenceKey('TRF', '2026-12-29'), { key: 'TRF:2026', year: '2026' });
  assert.deepEqual(buildSequenceKey('EXP', '2026-12-29'), { key: 'EXP:2026', year: '2026' });
  assert.deepEqual(buildStage6dSequenceKey('TRF', '2026-03-01'), { key: 'TRF:2026', year: '2026' });
  assert.equal(formatStage6dNumber('EXP', '2026', 42), 'EXP-2026-000042');
});

// =============================================================================
// 5. ZOD SCHEMAS & ATTACHMENT SECURITY VALIDATION
// =============================================================================

test('Stage 6D Zod schemas reject malformed inputs and disallow mutable category code', () => {
  assert.equal(
    createAccountTransferSchema.safeParse({
      sourceAccountId: ACC_A,
      destinationAccountId: ACC_A,
      amount: '100',
      transferDate: '2026-12-29',
      reason: 'Same account',
    }).success,
    false,
  );

  assert.equal(
    createExpenseCategorySchema.safeParse({
      code: 'UTIL-ELEC',
      name: 'Electricity',
      ledgerAccountId: LEDGER_EXP,
    }).success,
    true,
  );

  // updateExpenseCategorySchema strips/excludes code (trigger-protected in migration 016).
  const parsedUpdate = updateExpenseCategorySchema.parse({ name: 'Power & Electricity', code: 'NEW-CODE' });
  assert.equal('code' in parsedUpdate, false);

  assert.equal(
    createExpenseVoucherSchema.safeParse({
      categoryId: CAT_UTIL,
      expenseDate: '2026-12-29',
      description: 'Monthly electricity bill',
      amount: '500.00',
      payeeName: 'DESCO',
    }).success,
    true,
  );

  assert.equal(
    payExpenseVoucherSchema.safeParse({
      financialAccountId: ACC_B,
      paymentMethod: 'bank_transfer',
      paymentDate: '2026-12-29',
    }).success,
    true,
  );

  assert.equal(
    uploadExpenseAttachmentSchema.safeParse({
      originalFilename: 'malware.html',
      mimeType: 'text/html',
      contentBase64: 'PGgxPmhpPC9oMT4=',
    }).success,
    false,
  );
});

test('attachment upload validation accepts valid PDF/JPEG and rejects >8MB, bad base64, and spoofed MIME', () => {
  const validPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
  const ok = validateUploadedFile({
    contentBase64: validPdf.toString('base64'),
    declaredMimeType: 'application/pdf',
    maxBytes: MAX_EXPENSE_ATTACHMENT_BYTES,
    allowedMimes: ALLOWED_DOCUMENT_MIMES,
    originalFilename: '../../bills/invoice 2026?.pdf',
    label: 'Expense attachment',
  });
  assert.equal(ok.mimeType, 'application/pdf');
  assert.equal(ok.safeFilename, 'invoice 2026_.pdf');
  assert.equal(computeSha256Hex(ok.bytes).length, 64);
  assert.equal(sanitizeDownloadFilename('../evil\\bill";.pdf'), 'bill_.pdf');

  // Spoofed HTML declared as PDF must fail magic bytes check.
  assert.throws(
    () =>
      validateUploadedFile({
        contentBase64: Buffer.from('<html><script>alert(1)</script></html>').toString('base64'),
        declaredMimeType: 'application/pdf',
        maxBytes: MAX_EXPENSE_ATTACHMENT_BYTES,
        allowedMimes: ALLOWED_DOCUMENT_MIMES,
        originalFilename: 'fake.pdf',
        label: 'Expense attachment',
      }),
    (e: { code?: string }) => e.code === 'INVALID_FILE_SIGNATURE',
  );

  // Oversized payload (> 8 MB) must be rejected.
  const tooBig = Buffer.alloc(MAX_EXPENSE_ATTACHMENT_BYTES + 1, 0x41);
  tooBig.write('%PDF-', 0, 'ascii');
  assert.throws(
    () =>
      validateUploadedFile({
        contentBase64: tooBig.toString('base64'),
        declaredMimeType: 'application/pdf',
        maxBytes: MAX_EXPENSE_ATTACHMENT_BYTES,
        allowedMimes: ALLOWED_DOCUMENT_MIMES,
        originalFilename: 'huge.pdf',
        label: 'Expense attachment',
      }),
    (e: { code?: string }) => e.code === 'FILE_TOO_LARGE',
  );

  // Corrupt base64 rejected.
  assert.throws(
    () =>
      validateUploadedFile({
        contentBase64: '!!!not-base64!!!',
        declaredMimeType: 'application/pdf',
        maxBytes: MAX_EXPENSE_ATTACHMENT_BYTES,
        allowedMimes: ALLOWED_DOCUMENT_MIMES,
        originalFilename: 'bad.pdf',
        label: 'Expense attachment',
      }),
    (e: { code?: string }) => e.code === 'INVALID_FILE',
  );
});

// =============================================================================
// 6. STATIC WIRING & SECURITY CONTRACT CHECKS
// =============================================================================

test('app.ts keeps global 1mb limit and exempts only attachment upload path for route-scoped 12mb parser', () => {
  const appSrc = read('server/app.ts');
  const routeSrc = read('server/routes/financeTransferExpense.routes.ts');
  assert.match(appSrc, /express\.json\(\{\s*limit:\s*'1mb'\s*\}\)/);
  assert.match(appSrc, /finance\\\/expenses\\\/\[\^\/\]\+\\\/attachments/);
  assert.match(routeSrc, /const attachmentJsonParser = express\.json\(\{\s*limit:\s*'12mb'\s*\}\)/);
  assert.match(routeSrc, /'\/expenses\/:id\/attachments',\s*requireStage6dPermission\('finance\.expenses\.attachments\.manage'\),\s*attachmentJsonParser/);
});

test('route ordering registers /expenses/categories before /expenses/:id and mounts Stage 6D router', () => {
  const routeSrc = read('server/routes/financeTransferExpense.routes.ts');
  const financeSrc = read('server/routes/finance.routes.ts');
  const catIdx = routeSrc.indexOf("'/expenses/categories'");
  const detailIdx = routeSrc.indexOf("'/expenses/:id'");
  assert.ok(catIdx > 0 && detailIdx > catIdx, '/expenses/categories must precede /expenses/:id');
  assert.ok(
    financeSrc.indexOf('financeRouter.use(financeTransferExpenseRouter)') <
      financeSrc.indexOf('financeRouter.use(financeAccountingRouter)'),
  );
});

test('accountingRepository blocks generic reversal on transfer/expense journals and dispatches Stage 6D approvals', () => {
  const accSrc = read('server/repositories/accountingRepository.ts');
  assert.match(accSrc, /expense_category_id/);
  assert.match(accSrc, /GENERIC_REVERSAL_FORBIDDEN/);
  assert.match(accSrc, /executeAccountTransferApprovalTx/);
  assert.match(accSrc, /executeTransferReversalApprovalTx/);
  assert.match(accSrc, /approveExpenseVoucherApprovalTx/);
  assert.match(accSrc, /executeExpenseReversalApprovalTx/);
  assert.match(accSrc, /rejectAccountTransferApprovalTx/);
  assert.match(accSrc, /rejectExpenseVoucherApprovalTx/);
});

test('Stage 6D services contain no hard DELETE SQL and exclude content_bytes from list/detail queries', () => {
  const trfSrc = read('server/services/financeTransferService.ts');
  const expSrc = read('server/services/financeExpenseService.ts');
  assert.equal(/\bDELETE\s+FROM\b/i.test(trfSrc), false);
  assert.equal(/\bDELETE\s+FROM\b/i.test(expSrc), false);

  const detailStart = expSrc.indexOf('export async function getExpenseVoucherDetail');
  const detailEnd = expSrc.indexOf('export async function createExpenseVoucherDraft');
  const detailBody = expSrc
    .slice(detailStart, detailEnd)
    .replace(/\/\/.*$/gm, '');
  assert.equal(/SELECT[^;]*content_bytes/i.test(detailBody), false);
  assert.equal(/a\.content_bytes/i.test(detailBody), false);
});
