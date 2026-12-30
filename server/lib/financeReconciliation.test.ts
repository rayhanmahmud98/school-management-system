import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  APPROVAL_REQUEST_TYPES,
  createReconciliationAdjustmentSchema,
  createReconciliationSessionSchema,
  reconRejectReasonSchema,
  requestReconciliationReopenSchema,
  unmatchReconciliationSchema,
} from '../../shared/schemas/finance.ts';
import { buildSequenceKey, evaluateApprovalDecision } from './financeAccounting.ts';
import {
  RECON_MAX_ATTACHMENT_BYTES,
  STAGE6E_RECON_PERMISSIONS,
  assertCanMatchStatementToBookTx,
  assertReconciliationSessionEditable,
  assertReconciliationSessionTransition,
  buildReconciliationAdjustmentJournalLines,
  calculateReconciliationSummary,
  computeStatementItemFingerprint,
  formatReconciliationNumber,
  hasStage6ePermission,
  parseBankStatementCsv,
  parseSignedMoneyToMinorStrict,
  parseStatementDateStrict,
  scoreMatchCandidate,
  validateAdjustmentAccountingTreatment,
  validateReconciliationAttachment,
} from './financeReconciliation.ts';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';

function makePdfBuffer(extraBytes = 0): Buffer {
  const header = Buffer.from('%PDF-1.7\n%test\n', 'ascii');
  return extraBytes > 0 ? Buffer.concat([header, Buffer.alloc(extraBytes, 0x20)]) : header;
}

describe('Stage 6E Part 3 — Reconciliation RBAC & Sequence Helpers', () => {
  it('blocks student and parent unconditionally even if permission list contains reconciliation codes', () => {
    for (const perm of STAGE6E_RECON_PERMISSIONS) {
      assert.equal(hasStage6ePermission('student', [perm], perm), false);
      assert.equal(hasStage6ePermission('parent', [perm], perm), false);
    }
  });

  it('enforces exact granular permissions with zero silent fallbacks', () => {
    assert.equal(hasStage6ePermission('accountant', ['finance.manage', 'finance.reconciliation.submit'], 'finance.reconciliation.approve'), false);
    assert.equal(hasStage6ePermission('accountant', ['finance.manage', 'finance.approvals.decide'], 'finance.reconciliation.complete'), false);
    assert.equal(hasStage6ePermission('accountant', ['finance.manage'], 'finance.reconciliation.reopen'), false);
    assert.equal(hasStage6ePermission('principal', ['finance.reconciliation.approve'], 'finance.reconciliation.approve'), true);
    assert.equal(hasStage6ePermission('principal', ['finance.reconciliation.approve'], 'finance.reconciliation.complete'), false);
    assert.equal(hasStage6ePermission('admin', [], 'finance.reconciliation.reopen'), true);
  });

  it('formats REC sequence keys and session numbers', () => {
    assert.deepEqual(buildSequenceKey('REC', '2026-12-30'), { key: 'REC:2026', year: '2026' });
    assert.equal(formatReconciliationNumber('2026', 42), 'REC-2026-000042');
  });

  it('includes reconciliation_completion and reconciliation_reopen in APPROVAL_REQUEST_TYPES', () => {
    assert.ok(APPROVAL_REQUEST_TYPES.includes('reconciliation_adjustment'));
    assert.ok(APPROVAL_REQUEST_TYPES.includes('reconciliation_completion'));
    assert.ok(APPROVAL_REQUEST_TYPES.includes('reconciliation_reopen'));
  });
});

describe('Stage 6E Part 3 — Session Schemas & Lifecycle Guards', () => {
  it('rejects session where periodEndDate precedes periodStartDate', () => {
    const res = createReconciliationSessionSchema.safeParse({
      financialAccountId: UUID_1,
      periodStartDate: '2026-12-31',
      periodEndDate: '2026-12-01',
      statementOpeningBalance: '1000.00',
      statementClosingBalance: '1200.00',
    });
    assert.equal(res.success, false);
  });

  it('accepts valid signed opening/closing balances including negative bank overdraft', () => {
    const res = createReconciliationSessionSchema.safeParse({
      financialAccountId: UUID_1,
      periodStartDate: '2026-12-01',
      periodEndDate: '2026-12-31',
      statementOpeningBalance: '-500.25',
      statementClosingBalance: '250.50',
      statementSource: 'csv_import',
    });
    assert.equal(res.success, true);
  });

  it('enforces controlled session lifecycle transitions', () => {
    assertReconciliationSessionEditable('draft', 'edit');
    assertReconciliationSessionEditable('reopened', 'edit');
    assert.throws(() => assertReconciliationSessionEditable('in_review', 'edit'));
    assert.throws(() => assertReconciliationSessionEditable('approved', 'edit'));
    assert.throws(() => assertReconciliationSessionEditable('completed', 'edit'));
    assert.throws(() => assertReconciliationSessionEditable('cancelled', 'edit'));

    assertReconciliationSessionTransition('draft', 'in_review');
    assertReconciliationSessionTransition('in_review', 'approved');
    assertReconciliationSessionTransition('in_review', 'draft');
    assertReconciliationSessionTransition('approved', 'completed');
    assertReconciliationSessionTransition('completed', 'reopened');
    assertReconciliationSessionTransition('reopened', 'in_review');

    assert.throws(() => assertReconciliationSessionTransition('draft', 'completed'));
    assert.throws(() => assertReconciliationSessionTransition('completed', 'draft'));
    assert.throws(() => assertReconciliationSessionTransition('completed', 'cancelled'));
    assert.throws(() => assertReconciliationSessionTransition('cancelled', 'draft'));
  });

  it('requires documented reasons (>= 3 chars) for unmatch, reopen, and reject', () => {
    assert.equal(unmatchReconciliationSchema.safeParse({ reason: 'no' }).success, false);
    assert.equal(unmatchReconciliationSchema.safeParse({ reason: 'Wrong date line' }).success, true);
    assert.equal(requestReconciliationReopenSchema.safeParse({ reason: 'x' }).success, false);
    assert.equal(reconRejectReasonSchema.safeParse({ reason: '  ' }).success, false);
  });
});

describe('Stage 6E Part 3 — Statement Attachment Validation', () => {
  it('accepts valid PDF and safe UTF-8 CSV attachments and returns SHA-256 checksum', () => {
    const pdf = makePdfBuffer(64);
    const pdfRes = validateReconciliationAttachment({
      contentBase64: pdf.toString('base64'),
      declaredMimeType: 'application/pdf',
      originalFilename: 'bank-dec-2026.pdf',
    });
    assert.equal(pdfRes.mimeType, 'application/pdf');
    assert.equal(pdfRes.checksumSha256.length, 64);

    const csvBytes = Buffer.from('date,description,amount\n2026-12-01,Deposit,1000.00\n', 'utf8');
    const csvRes = validateReconciliationAttachment({
      contentBase64: csvBytes.toString('base64'),
      declaredMimeType: 'text/csv',
      originalFilename: 'statement.csv',
    });
    assert.equal(csvRes.mimeType, 'text/csv');
    assert.equal(csvRes.checksumSha256.length, 64);
  });

  it('validates a near-8MB PDF base64 payload in linear time without stack overflow', () => {
    const largePdf = makePdfBuffer(RECON_MAX_ATTACHMENT_BYTES - 64);
    const res = validateReconciliationAttachment({
      contentBase64: largePdf.toString('base64'),
      declaredMimeType: 'application/pdf',
      originalFilename: 'large-statement.pdf',
    });
    assert.equal(res.bytes.length, largePdf.length);
  });

  it('rejects oversized, spoofed, HTML/script CSV, null-byte CSV, and PDF-as-CSV attachments', () => {
    const oversized = makePdfBuffer(RECON_MAX_ATTACHMENT_BYTES + 1);
    assert.throws(() =>
      validateReconciliationAttachment({
        contentBase64: oversized.toString('base64'),
        declaredMimeType: 'application/pdf',
        originalFilename: 'too-big.pdf',
      }),
    );

    // HTML disguised as CSV
    assert.throws(() =>
      validateReconciliationAttachment({
        contentBase64: Buffer.from('<html><script>alert(1)</script></html>', 'utf8').toString('base64'),
        declaredMimeType: 'text/csv',
        originalFilename: 'evil.csv',
      }),
    );

    // PDF disguised as CSV
    assert.throws(() =>
      validateReconciliationAttachment({
        contentBase64: makePdfBuffer(16).toString('base64'),
        declaredMimeType: 'text/csv',
        originalFilename: 'fake.csv',
      }),
    );

    // Binary null bytes inside CSV
    assert.throws(() =>
      validateReconciliationAttachment({
        contentBase64: Buffer.from([0x61, 0x2c, 0x00, 0x62]).toString('base64'),
        declaredMimeType: 'text/csv',
        originalFilename: 'null.csv',
      }),
    );

    // Wrong extension on CSV
    assert.throws(() =>
      validateReconciliationAttachment({
        contentBase64: Buffer.from('date,description,amount\n2026-12-01,Test,10.00\n', 'utf8').toString('base64'),
        declaredMimeType: 'text/csv',
        originalFilename: 'statement.txt',
      }),
    );

    // ZIP signature disguised as CSV
    assert.throws(() =>
      validateReconciliationAttachment({
        contentBase64: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x20, 0x20]).toString('base64'),
        declaredMimeType: 'text/csv',
        originalFilename: 'archive.csv',
      }),
    );
  });
});

describe('Stage 6E Part 3 — Strict RFC-4180 CSV Parser & Fingerprinting', () => {
  it('parses BOM, CRLF, quoted commas, escaped quotes, DD/MM/YYYY, and genuine repeated rows', () => {
    const csv = [
      '\uFEFFDate,Description,Reference,Amount,Balance',
      '01/12/2026,"Fee, ""Grade 10""",REF-01,"1,250.50","11,250.50"',
      '2026-12-02,SMS Banking Fee,,-50.00,"11,200.50"',
      '2026-12-02,SMS Banking Fee,,-50.00,"11,150.50"',
    ].join('\r\n');

    const parsed = parseBankStatementCsv({
      csvContent: csv,
      sessionId: UUID_1,
      periodStartDate: '2026-12-01',
      periodEndDate: '2026-12-31',
    });

    assert.equal(parsed.rowErrors.length, 0);
    assert.equal(parsed.validRows.length, 3);
    assert.equal(parsed.validRows[0]!.statementDate, '2026-12-01');
    assert.equal(parsed.validRows[0]!.description, 'Fee, "Grade 10"');
    assert.equal(parsed.validRows[0]!.signedAmount, '1250.50');
    assert.equal(parsed.validRows[1]!.occurrenceIndex, 1);
    assert.equal(parsed.validRows[2]!.occurrenceIndex, 2);
    assert.notEqual(
      parsed.validRows[1]!.duplicateFingerprint,
      parsed.validRows[2]!.duplicateFingerprint,
    );

    // Re-importing the exact same CSV produces identical fingerprints for duplicate detection.
    const reparsed = parseBankStatementCsv({
      csvContent: csv,
      sessionId: UUID_1,
      periodStartDate: '2026-12-01',
      periodEndDate: '2026-12-31',
    });
    assert.equal(reparsed.csvSha256, parsed.csvSha256);
    assert.equal(reparsed.validRows[1]!.duplicateFingerprint, parsed.validRows[1]!.duplicateFingerprint);
    assert.equal(reparsed.validRows[2]!.duplicateFingerprint, parsed.validRows[2]!.duplicateFingerprint);
  });

  it('parses split debit and credit columns and rejects rows with both positive or zero amounts', () => {
    const csv = [
      'date,narration,debit,credit',
      '2026-12-01,Cash Deposit,,5000.00',
      '2026-12-02,Bank Charge,25.00,',
      '2026-12-03,Bad Both,10.00,10.00',
      '2026-12-04,Zero Row,0.00,0.00',
      '2026-02-30,Bad Calendar Date,10.00,',
      '2026-11-30,Outside Period,10.00,',
    ].join('\n');

    const parsed = parseBankStatementCsv({
      csvContent: csv,
      sessionId: UUID_1,
      periodStartDate: '2026-12-01',
      periodEndDate: '2026-12-31',
    });

    assert.equal(parsed.validRows.length, 2);
    assert.equal(parsed.validRows[0]!.signedAmount, '5000.00');
    assert.equal(parsed.validRows[1]!.signedAmount, '-25.00');
    assert.equal(parsed.rowErrors.length, 4);
  });

  it('rejects unclosed quotes, HTML payloads, and strict money edge cases', () => {
    assert.throws(() =>
      parseBankStatementCsv({
        csvContent: 'date,description,amount\n2026-12-01,"Unclosed,100.00',
      }),
    );
    assert.throws(() =>
      parseBankStatementCsv({
        csvContent: '<!doctype html><html><body>bad</body></html>',
      }),
    );
    assert.equal(parseSignedMoneyToMinorStrict('(1,250.25)'), -125025n);
    assert.equal(parseSignedMoneyToMinorStrict('10.123'), null);
    assert.equal(parseSignedMoneyToMinorStrict('1e5'), null);
    assert.equal(parseStatementDateStrict('2026-02-29'), null);
    assert.equal(parseStatementDateStrict('2024-02-29'), '2024-02-29');

    const fp1 = computeStatementItemFingerprint({
      sessionId: UUID_1,
      statementDate: '2026-12-01',
      signedAmount: '100.00',
      description: '  Fee   Payment ',
      externalReference: 'REF-1',
      occurrenceIndex: 1,
    });
    const fp2 = computeStatementItemFingerprint({
      sessionId: UUID_1,
      statementDate: '2026-12-01',
      signedAmount: '100',
      description: 'fee payment',
      externalReference: 'ref-1',
      occurrenceIndex: 1,
    });
    assert.equal(fp1, fp2);
  });
});

describe('Stage 6E Part 3 — Matching Rules & Authoritative Calculation', () => {
  it('scores candidates for assistance only without ignoring date/ref differences', () => {
    const strong = scoreMatchCandidate(
      { statementDate: '2026-12-05', signedAmount: '500.00', externalReference: 'CHQ-101' },
      { transactionDate: '2026-12-05', amount: '500.00', externalReference: 'chq-101' },
    );
    const weak = scoreMatchCandidate(
      { statementDate: '2026-12-05', signedAmount: '500.00', externalReference: 'CHQ-101' },
      { transactionDate: '2026-12-20', amount: '500.00', externalReference: 'CHQ-999' },
    );
    assert.equal(strong.exactAmount, true);
    assert.equal(strong.exactDate, true);
    assert.equal(strong.exactReference, true);
    assert.equal(strong.score, 100);
    assert.equal(weak.exactReference, false);
    assert.ok(strong.score > weak.score);
  });

  it('rejects cross-session, cross-account, duplicate, adjusted, and amount-mismatched matches', () => {
    const base = {
      sessionId: UUID_1,
      sessionStatus: 'draft' as const,
      sessionFinancialAccountId: UUID_2,
      statementItemSessionId: UUID_1,
      statementItemSignedAmount: '250.00',
      statementItemMatchStatus: 'unmatched',
      bookTxFinancialAccountId: UUID_2,
      bookTxSignedAmount: '250.00',
      statementHasActiveMatch: false,
      bookTxHasActiveMatch: false,
    };

    assert.doesNotThrow(() => assertCanMatchStatementToBookTx(base));
    assert.throws(() => assertCanMatchStatementToBookTx({ ...base, sessionStatus: 'completed' }));
    assert.throws(() => assertCanMatchStatementToBookTx({ ...base, statementItemSessionId: UUID_3 }));
    assert.throws(() => assertCanMatchStatementToBookTx({ ...base, bookTxFinancialAccountId: UUID_4 }));
    assert.throws(() => assertCanMatchStatementToBookTx({ ...base, statementHasActiveMatch: true }));
    assert.throws(() => assertCanMatchStatementToBookTx({ ...base, bookTxHasActiveMatch: true }));
    assert.throws(() => assertCanMatchStatementToBookTx({ ...base, statementItemMatchStatus: 'adjusted' }));
    assert.throws(() => assertCanMatchStatementToBookTx({ ...base, bookTxSignedAmount: '249.99' }));
  });

  it('calculates balanced reconciliation exactly in BigInt minor units and handles posted adjustments', () => {
    const balanced = calculateReconciliationSummary({
      statementOpeningBalance: '1000.00',
      statementClosingBalance: '1000.30',
      bookOpeningBalance: '1000.00',
      bookClosingBalance: '1000.30',
      statementItems: [
        { signedAmount: '0.10', matchStatus: 'matched', hasActiveMatch: true },
        { signedAmount: '0.20', matchStatus: 'matched', hasActiveMatch: true },
      ],
      bookTransactionsInPeriod: [
        { amount: '0.10', hasActiveMatch: true, sourceType: 'payment' },
        { amount: '0.20', hasActiveMatch: true, sourceType: 'payment' },
      ],
      adjustments: [],
    });
    assert.equal(balanced.unexplainedDifference, '0.00');
    assert.equal(balanced.isBalanced, true);
    assert.equal(balanced.canComplete, true);
    assert.equal(balanced.completionBlockers.length, 0);

    // Bank charge adjusted and posted: must NOT count as unmatched book tx or block completion.
    const withPostedAdj = calculateReconciliationSummary({
      statementOpeningBalance: '1000.00',
      statementClosingBalance: '975.00',
      bookOpeningBalance: '1000.00',
      bookClosingBalance: '975.00',
      statementItems: [{ signedAmount: '-25.00', matchStatus: 'adjusted', hasActiveMatch: false }],
      bookTransactionsInPeriod: [
        { amount: '-25.00', hasActiveMatch: false, sourceType: 'reconciliation_adj' },
      ],
      adjustments: [{ signedAmount: '-25.00', status: 'posted' }],
    });
    assert.equal(withPostedAdj.adjustedStatementItemCount, 1);
    assert.equal(withPostedAdj.unmatchedBookCount, 0);
    assert.equal(withPostedAdj.canComplete, true);
  });

  it('blocks completion on unmatched items, timing differences, pending adjustments, or variance', () => {
    const blocked = calculateReconciliationSummary({
      statementOpeningBalance: '1000.00',
      statementClosingBalance: '1100.00',
      bookOpeningBalance: '1000.00',
      bookClosingBalance: '1200.00',
      statementItems: [
        { signedAmount: '-20.00', matchStatus: 'unmatched', hasActiveMatch: false },
        { signedAmount: '15.00', matchStatus: 'timing_difference', hasActiveMatch: false },
      ],
      bookTransactionsInPeriod: [
        { amount: '120.00', hasActiveMatch: false, sourceType: 'payment' },
      ],
      adjustments: [{ signedAmount: '-20.00', status: 'pending_approval' }],
    });
    assert.equal(blocked.canComplete, false);
    assert.equal(blocked.adjustedStatementBalance, '1220.00');
    assert.equal(blocked.adjustedBookBalance, '1200.00');
    assert.equal(blocked.unexplainedDifference, '20.00');
    assert.ok(blocked.completionBlockers.length >= 4);
  });
});

describe('Stage 6E Part 3 — Adjustment Accounting Treatment & Self-Approval', () => {
  const bankLedgerId = UUID_1;
  const bankChargeExpense = {
    id: UUID_2,
    code: '5400',
    name: 'Bank Charges',
    accountType: 'expense' as const,
    isActive: true,
    isControlAccount: false,
  };
  const varianceAccount = {
    id: UUID_3,
    code: '5800',
    name: 'Reconciliation Variance',
    accountType: 'expense' as const,
    isActive: true,
    isControlAccount: false,
  };
  const interestRevenue = {
    id: UUID_4,
    code: '4500',
    name: 'Bank Interest Income',
    accountType: 'revenue' as const,
    isActive: true,
    isControlAccount: false,
  };

  it('enforces proper accounting directions and prevents forcing 5800 on bank charges / interest', () => {
    assert.doesNotThrow(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'bank_charge',
        direction: 'outflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: bankChargeExpense,
      }),
    );
    assert.throws(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'bank_charge',
        direction: 'inflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: bankChargeExpense,
      }),
    );
    assert.throws(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'bank_charge',
        direction: 'outflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: varianceAccount,
      }),
    );
    assert.doesNotThrow(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'interest_income',
        direction: 'inflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: interestRevenue,
      }),
    );
    assert.throws(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'interest_income',
        direction: 'inflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: varianceAccount,
      }),
    );
    assert.throws(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'cash_shortage',
        direction: 'outflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: { ...bankChargeExpense, id: bankLedgerId },
      }),
    );
    assert.throws(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'other',
        direction: 'outflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: { ...bankChargeExpense, isControlAccount: true },
      }),
    );
    assert.throws(() =>
      validateAdjustmentAccountingTreatment({
        adjustmentType: 'other',
        direction: 'outflow',
        accountLedgerAccountId: bankLedgerId,
        counterpart: { ...bankChargeExpense, isActive: false },
      }),
    );
    assert.equal(
      createReconciliationAdjustmentSchema.safeParse({
        adjustmentType: 'bank_charge',
        direction: 'outflow',
        amount: '0.00',
        counterpartLedgerAccountId: UUID_2,
        adjustmentDate: '2026-12-31',
        description: 'Zero fee',
      }).success,
      false,
    );
  });

  it('builds balanced journal lines with financialAccountId on the bank/cash line only', () => {
    const outflow = buildReconciliationAdjustmentJournalLines({
      financialAccountId: UUID_4,
      accountLedgerAccountId: bankLedgerId,
      counterpartLedgerAccountId: bankChargeExpense.id,
      direction: 'outflow',
      amount: '150.00',
      description: 'Monthly bank fee',
    });
    assert.equal(outflow[0]!.ledgerAccountId, bankChargeExpense.id);
    assert.equal(outflow[0]!.debitAmount, '150.00');
    assert.equal(outflow[0]!.financialAccountId, undefined);
    assert.equal(outflow[1]!.ledgerAccountId, bankLedgerId);
    assert.equal(outflow[1]!.creditAmount, '150.00');
    assert.equal(outflow[1]!.financialAccountId, UUID_4);

    const inflow = buildReconciliationAdjustmentJournalLines({
      financialAccountId: UUID_4,
      accountLedgerAccountId: bankLedgerId,
      counterpartLedgerAccountId: interestRevenue.id,
      direction: 'inflow',
      amount: '75.50',
      description: 'December interest',
    });
    assert.equal(inflow[0]!.ledgerAccountId, bankLedgerId);
    assert.equal(inflow[0]!.debitAmount, '75.50');
    assert.equal(inflow[0]!.financialAccountId, UUID_4);
    assert.equal(inflow[1]!.ledgerAccountId, interestRevenue.id);
    assert.equal(inflow[1]!.creditAmount, '75.50');
    assert.equal(inflow[1]!.financialAccountId, undefined);
  });

  it('blocks self-approval even for admin users', () => {
    assert.throws(() =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: UUID_1,
        actorUserId: UUID_1,
        actorRole: 'admin',
        actorPermissions: [...STAGE6E_RECON_PERMISSIONS],
        requiredPermission: 'finance.reconciliation.approve',
        action: 'approve',
        reason: null,
      }),
    );
  });
});

describe('Stage 6E Part 3 — Static Wiring, Auth Ordering & Security Guards', () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  it('bypasses global 1mb JSON limit only for reconciliation attachment uploads', () => {
    const appSrc = read('server/app.ts');
    assert.match(appSrc, /express\.json\(\{\s*limit:\s*'1mb'\s*\}\)/);
    assert.match(appSrc, /\\\/api\\\/finance\\\/reconciliation\\\/sessions\\\/\[\^\/\]\+\\\/attachments/);
  });

  it('enforces RBAC before route-scoped 12mb parser and hardens attachment downloads', () => {
    const routeSrc = read('server/routes/financeReconciliation.routes.ts');
    assert.match(routeSrc, /req\.auth\.user\.role === 'student' \|\| req\.auth\.user\.role === 'parent'/);
    const permIdx = routeSrc.indexOf("requireStage6ePermission('finance.reconciliation.import'),\n  reconAttachmentJsonParser");
    assert.ok(permIdx > 0, 'requireStage6ePermission must execute BEFORE reconAttachmentJsonParser');
    assert.match(routeSrc, /Content-Disposition', `attachment; filename=/);
    assert.match(routeSrc, /X-Content-Type-Options', 'nosniff'/);
  });

  it('mounts financeReconciliationRouter before financeAccountingRouter', () => {
    const financeRoutes = read('server/routes/finance.routes.ts');
    const reconIdx = financeRoutes.indexOf('financeRouter.use(financeReconciliationRouter)');
    const acctIdx = financeRoutes.indexOf('financeRouter.use(financeAccountingRouter)');
    assert.ok(reconIdx > 0 && acctIdx > reconIdx);
  });

  it('blocks generic journal reversal on reconciliation_adj and dispatches all 3 approval types', () => {
    const repoSrc = read('server/repositories/accountingRepository.ts');
    assert.equal((repoSrc.match(/'reconciliation_adj'/g) ?? []).length >= 2, true);
    assert.match(repoSrc, /case 'reconciliation_adjustment':[\s\S]*?return 'finance\.reconciliation\.approve'/);
    assert.match(repoSrc, /case 'reconciliation_reopen':[\s\S]*?return 'finance\.reconciliation\.reopen'/);
    assert.match(repoSrc, /executeReconciliationAdjustmentApprovalTx/);
    assert.match(repoSrc, /rejectReconciliationAdjustmentApprovalTx/);
    assert.match(repoSrc, /approveReconciliationCompletionTx/);
    assert.match(repoSrc, /rejectReconciliationCompletionTx/);
    assert.match(repoSrc, /executeReconciliationReopenApprovalTx/);
    assert.match(repoSrc, /rejectReconciliationReopenApprovalTx/);
  });

  it('uses sourceId: adj.id (not session.id) and omits content_bytes in normal detail queries', () => {
    const svcSrc = read('server/services/financeReconciliationService.ts');
    assert.match(svcSrc, /sourceType:\s*'reconciliation_adj',\s*sourceId:\s*adj\.id/);
    assert.match(svcSrc, /idempotencyKey:\s*`reconciliation_adj:\$\{adj\.id\}`/);
    // Detail query attachment select must NOT include content_bytes.
    const detailSlice = svcSrc.slice(
      svcSrc.indexOf('export async function getReconciliationSessionDetail'),
      svcSrc.indexOf('export async function updateReconciliationSession'),
    );
    const attSelectMatch = detailSlice.match(/SELECT id, original_filename[\s\S]*?FROM reconciliation_statement_attachments/);
    assert.ok(attSelectMatch, 'Expected attachment metadata SELECT query in getReconciliationSessionDetail');
    assert.equal(attSelectMatch[0].includes('content_bytes'), false);
    // Ensure Tx approval handlers do not open nested withTransaction.
    const txSlice = svcSrc.slice(
      svcSrc.indexOf('export async function executeReconciliationAdjustmentApprovalTx'),
      svcSrc.indexOf('export async function rejectReconciliationAdjustmentApprovalTx'),
    );
    assert.equal(txSlice.includes('withTransaction'), false);
  });
});
