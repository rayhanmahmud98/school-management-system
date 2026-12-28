import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  listReceiptsQuerySchema,
  printReceiptSchema,
  reprintReceiptSchema,
} from '../../shared/schemas/finance.ts';
import {
  buildDualReceiptSnapshots,
  buildReceiptSequenceKey,
  computeNextPrintMetadata,
  evaluateReceiptAccess,
  formatReceiptNumber,
  sanitizeMaskedAccountNumber,
  type BuildDualReceiptSnapshotsInput,
} from './financeReceipts.ts';

function sampleSnapshotInput(
  overrides: Partial<BuildDualReceiptSnapshotsInput> = {},
): BuildDualReceiptSnapshotsInput {
  return {
    studentReceiptNumber: 'RCP-SG-2026-000001',
    institutionalReceiptNumber: 'RCP-IO-2026-000001',
    issuedAt: '2026-12-28T10:00:00.000Z',
    school: {
      schoolName: 'School Monitor Academy',
      schoolCode: 'SMA-01',
      tagline: 'Excellence in Learning',
      address: '100 Education Ave',
      phone: '+880-1700-000000',
      email: 'office@schoolmonitor.example',
      website: 'https://schoolmonitor.example',
      logoUrl: null,
      currencyCode: 'BDT',
      currencySymbol: '৳',
      reportFooterText: 'Preserve for official records.',
    },
    student: {
      id: '11111111-1111-4111-8111-111111111111',
      studentCode: 'STU-2026-0042',
      fullName: 'Amina Rahman',
      academicYear: '2026',
      className: 'Grade 8',
      sectionName: 'A',
      rollNumber: '12',
    },
    payer: {
      name: 'Tariq Rahman',
      relation: 'Father',
    },
    payment: {
      method: 'bank_transfer',
      referenceNumber: 'TXN-998877',
      paymentDate: '2026-12-28',
      paymentSource: 'direct_multi',
      amount: '5500.00',
      allocatedAmount: '4500.00',
      unallocatedAmount: '0.00',
      creditedToWalletAmount: '1000.00',
      legacyReceiptNumber: 'RCP-2026-000001',
      notes: 'Paid December fees plus advance credit.',
    },
    financialAccount: {
      id: '22222222-2222-4222-8222-222222222222',
      code: 'BANK-01',
      name: 'Sonali Bank Tuition A/C',
      accountType: 'bank',
      providerName: 'Sonali Bank',
      accountNumberMasked: '****4321',
      branchName: 'Motijheel',
    },
    allocations: [
      {
        invoiceId: '33333333-3333-4333-8333-333333333333',
        invoiceNumber: 'INV-2026-000101',
        billingPeriod: 'December 2026',
        academicYearName: '2026',
        className: 'Grade 8',
        invoiceNetAmount: '4500.00',
        allocatedAmount: '4500.00',
        remainingBalanceAfter: '0.00',
        items: [
          {
            invoiceItemId: '44444444-4444-4444-8444-444444444444',
            categoryId: '55555555-5555-4555-8555-555555555555',
            categoryName: 'Tuition Fee',
            description: 'Monthly Tuition',
            allocatedAmount: '3500.00',
          },
          {
            invoiceItemId: '66666666-6666-4666-8666-666666666666',
            categoryId: '77777777-7777-4777-8777-777777777777',
            categoryName: 'Lab Fee',
            description: 'Science Lab Fee',
            allocatedAmount: '1000.00',
          },
        ],
      },
    ],
    institutional: {
      paymentId: '88888888-8888-4888-8888-888888888888',
      journalEntryId: '99999999-9999-4999-8999-999999999999',
      journalEntryNumber: 'JV-2026-000015',
      allocationJournalEntryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      allocationJournalEntryNumber: 'JV-2026-000016',
      walletJournalEntryId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      walletJournalEntryNumber: 'JV-2026-000017',
      collectorUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      collectorName: 'Nasima Akter',
    },
    ...overrides,
  };
}

describe('Stage 6C Part 4 — Dual Receipt Sequence & Formatting', () => {
  it('uses separate sequence keys for student_guardian and institutional_office', () => {
    const sg = buildReceiptSequenceKey('student_guardian', '2026-12-28');
    const io = buildReceiptSequenceKey('institutional_office', '2026-12-28');
    assert.deepEqual(sg, { prefix: 'RCP-SG', key: 'RCP-SG:2026', year: '2026' });
    assert.deepEqual(io, { prefix: 'RCP-IO', key: 'RCP-IO:2026', year: '2026' });
    assert.notEqual(sg.key, io.key);
    assert.notEqual(sg.key, 'RCP:2026');
  });

  it('formats distinct sequential receipt numbers cleanly', () => {
    assert.equal(formatReceiptNumber('RCP-SG', '2026', 1), 'RCP-SG-2026-000001');
    assert.equal(formatReceiptNumber('RCP-IO', '2026', 42), 'RCP-IO-2026-000042');
    assert.throws(() => formatReceiptNumber('RCP-SG', '2026', 0));
  });
});

describe('Stage 6C Part 4 — Immutable Dual Snapshots & Account Masking', () => {
  it('builds distinct student_guardian and institutional_office snapshots without leaking internal fields to students', () => {
    const input = sampleSnapshotInput();
    const { studentGuardianSnapshot, institutionalOfficeSnapshot } = buildDualReceiptSnapshots(input);

    assert.equal(studentGuardianSnapshot.copyType, 'student_guardian');
    assert.equal(studentGuardianSnapshot.receiptNumber, 'RCP-SG-2026-000001');
    assert.equal('institutional' in studentGuardianSnapshot, false);
    assert.equal('pairedStudentReceiptNumber' in studentGuardianSnapshot, false);
    assert.ok(studentGuardianSnapshot.signatureBlock);

    assert.equal(institutionalOfficeSnapshot.copyType, 'institutional_office');
    assert.equal(institutionalOfficeSnapshot.receiptNumber, 'RCP-IO-2026-000001');
    assert.equal(institutionalOfficeSnapshot.pairedStudentReceiptNumber, 'RCP-SG-2026-000001');
    assert.equal(institutionalOfficeSnapshot.institutional.collectorName, 'Nasima Akter');
    assert.equal(institutionalOfficeSnapshot.institutional.journalEntryNumber, 'JV-2026-000015');
    assert.equal(
      institutionalOfficeSnapshot.institutional.allocationJournalEntryNumber,
      'JV-2026-000016',
    );
    assert.equal(
      institutionalOfficeSnapshot.institutional.walletJournalEntryNumber,
      'JV-2026-000017',
    );
  });

  it('preserves category-wise allocations and accurate BigInt totals in both snapshots', () => {
    const { studentGuardianSnapshot, institutionalOfficeSnapshot } = buildDualReceiptSnapshots(
      sampleSnapshotInput(),
    );

    for (const snap of [studentGuardianSnapshot, institutionalOfficeSnapshot]) {
      assert.equal(snap.totals.paymentAmount, '5500.00');
      assert.equal(snap.totals.totalAllocated, '4500.00');
      assert.equal(snap.totals.walletCreditAdded, '1000.00');
      assert.equal(snap.totals.unallocatedBalance, '0.00');
      assert.equal(snap.allocations.length, 1);
      assert.equal(snap.allocations[0]!.items.length, 2);
      assert.equal(snap.allocations[0]!.items[0]!.categoryName, 'Tuition Fee');
      assert.equal(snap.allocations[0]!.items[1]!.allocatedAmount, '1000.00');
    }
  });

  it('rejects identical receipt numbers between student and institutional copies', () => {
    assert.throws(() =>
      buildDualReceiptSnapshots(
        sampleSnapshotInput({
          studentReceiptNumber: 'RCP-SG-2026-000001',
          institutionalReceiptNumber: 'RCP-SG-2026-000001',
        }),
      ),
    );
  });

  it('sanitizes accidental raw account numbers to trailing 4 digits only', () => {
    assert.equal(sanitizeMaskedAccountNumber('1234-5678-9012-4321'), '****4321');
    assert.equal(sanitizeMaskedAccountNumber('01712345678'), '****5678');
    assert.equal(sanitizeMaskedAccountNumber('****4321'), '****4321');
    assert.equal(sanitizeMaskedAccountNumber(null), null);
  });

  it('ensures snapshots never embed raw account numbers when caller passes unmasked input', () => {
    const input = sampleSnapshotInput({
      financialAccount: {
        id: '22222222-2222-4222-8222-222222222222',
        code: 'BANK-01',
        name: 'Tuition Bank',
        accountType: 'bank',
        providerName: 'Example Bank',
        accountNumberMasked: '9988776655443322',
        branchName: 'Main',
      },
    });
    const { studentGuardianSnapshot, institutionalOfficeSnapshot } = buildDualReceiptSnapshots(input);
    assert.equal(studentGuardianSnapshot.financialAccount.accountNumberMasked, '****3322');
    assert.equal(institutionalOfficeSnapshot.financialAccount.accountNumberMasked, '****3322');
    assert.ok(!JSON.stringify(studentGuardianSnapshot).includes('9988776655443322'));
    assert.ok(!JSON.stringify(institutionalOfficeSnapshot).includes('9988776655443322'));
  });
});

describe('Stage 6C Part 4 — Print / Reprint Log Rules & Watermark', () => {
  it('records copy #1 as original with no duplicate watermark', () => {
    const meta = computeNextPrintMetadata({
      existingPrintCount: 0,
      requestedMode: 'original',
    });
    assert.deepEqual(meta, {
      copyNumber: 1,
      printType: 'original',
      reprintReason: null,
      showDuplicateWatermark: false,
    });
  });

  it('blocks a second original print attempt', () => {
    assert.throws(
      () => computeNextPrintMetadata({ existingPrintCount: 1, requestedMode: 'original' }),
      /already been printed/i,
    );
  });

  it('requires mandatory reason (>= 3 chars) and sets DUPLICATE / REPRINT watermark on reprints', () => {
    assert.throws(
      () => computeNextPrintMetadata({ existingPrintCount: 1, requestedMode: 'reprint', reason: '  ' }),
      /at least 3 characters/i,
    );
    assert.throws(
      () => computeNextPrintMetadata({ existingPrintCount: 0, requestedMode: 'reprint', reason: 'Lost copy' }),
      /before recording a reprint/i,
    );
    const meta = computeNextPrintMetadata({
      existingPrintCount: 2,
      requestedMode: 'reprint',
      reason: 'Guardian misplaced previous receipt',
    });
    assert.deepEqual(meta, {
      copyNumber: 3,
      printType: 'reprint',
      reprintReason: 'Guardian misplaced previous receipt',
      showDuplicateWatermark: true,
    });
  });
});

describe('Stage 6C Part 4 — RBAC & Ownership Policy Matrix', () => {
  it('allows parent/student to view and print original of own student_guardian copy only', () => {
    for (const role of ['student', 'parent']) {
      assert.equal(
        evaluateReceiptAccess({
          role,
          permissions: ['finance.read'],
          receiptType: 'student_guardian',
          ownsStudent: true,
          action: 'view_receipt',
        }).allowed,
        true,
      );
      assert.equal(
        evaluateReceiptAccess({
          role,
          permissions: ['finance.read'],
          receiptType: 'student_guardian',
          ownsStudent: true,
          action: 'print_original',
        }).allowed,
        true,
      );
      assert.equal(
        evaluateReceiptAccess({
          role,
          permissions: ['finance.read'],
          receiptType: 'student_guardian',
          ownsStudent: false,
          action: 'view_receipt',
        }).allowed,
        false,
      );
      assert.equal(
        evaluateReceiptAccess({
          role,
          permissions: ['finance.read'],
          receiptType: 'institutional_office',
          ownsStudent: true,
          action: 'view_receipt',
        }).allowed,
        false,
      );
      assert.equal(
        evaluateReceiptAccess({
          role,
          permissions: ['finance.read'],
          receiptType: 'student_guardian',
          ownsStudent: true,
          action: 'reprint',
        }).allowed,
        false,
      );
      assert.equal(
        evaluateReceiptAccess({
          role,
          permissions: ['finance.read'],
          receiptType: 'student_guardian',
          ownsStudent: true,
          action: 'view_print_history',
        }).allowed,
        false,
      );
    }
  });

  it('allows accountant with finance.payments.record to view both copies, reprint, and inspect print history', () => {
    const perms = ['finance.read', 'finance.payments.record'];
    assert.equal(
      evaluateReceiptAccess({
        role: 'accountant',
        permissions: perms,
        receiptType: 'institutional_office',
        ownsStudent: true,
        action: 'view_receipt',
      }).allowed,
      true,
    );
    assert.equal(
      evaluateReceiptAccess({
        role: 'accountant',
        permissions: perms,
        receiptType: 'student_guardian',
        ownsStudent: true,
        action: 'reprint',
      }).allowed,
      true,
    );
    assert.equal(
      evaluateReceiptAccess({
        role: 'accountant',
        permissions: perms,
        receiptType: 'institutional_office',
        ownsStudent: true,
        action: 'view_print_history',
      }).allowed,
      true,
    );
  });

  it('rejects unauthorized roles without finance permissions', () => {
    assert.equal(
      evaluateReceiptAccess({
        role: 'teacher',
        permissions: ['attendance.mark'],
        receiptType: 'student_guardian',
        ownsStudent: true,
        action: 'view_receipt',
      }).allowed,
      false,
    );
  });
});

describe('Stage 6C Part 4 — Zod Schemas & Static Integration Wiring', () => {
  it('validates receipt query, print, and reprint request schemas', () => {
    assert.ok(listReceiptsQuerySchema.safeParse({ page: '1', pageSize: '25' }).success);
    assert.ok(!listReceiptsQuerySchema.safeParse({ receiptType: 'invalid' }).success);
    assert.ok(printReceiptSchema.safeParse({}).success);
    assert.ok(!printReceiptSchema.safeParse({ extra: true }).success);
    assert.ok(!reprintReceiptSchema.safeParse({ reason: 'ab' }).success);
    assert.ok(reprintReceiptSchema.safeParse({ reason: 'Misplaced original' }).success);
  });

  it('wires atomic dual receipt issuance inside collectPayment and protects routes/locking', () => {
    const paymentService = fs.readFileSync(
      path.resolve('server/services/financePaymentService.ts'),
      'utf8',
    );
    const receiptService = fs.readFileSync(
      path.resolve('server/services/financeReceiptService.ts'),
      'utf8',
    );
    const routes = fs.readFileSync(
      path.resolve('server/routes/finance.routes.ts'),
      'utf8',
    );
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };

    // Atomic dual receipt issuance + idempotency replay inside collectPayment.
    assert.match(paymentService, /issueDualReceiptsForPaymentTx\(/);
    assert.match(paymentService, /getPaymentReceiptSummariesTx\(/);

    // Advisory lock + row-level lock for print logging + audit logging.
    assert.match(receiptService, /pg_advisory_xact_lock\(hashtext\('dual_receipts:'/);
    assert.match(receiptService, /FOR UPDATE OF r/);
    assert.match(receiptService, /dual_receipts_issued/);
    assert.match(receiptService, /receipt_reprinted/);
    assert.match(receiptService, /account_number_masked/);

    // All 8 endpoints mounted.
    for (const route of [
      "'/receipts'",
      "'/receipts/:id'",
      "'/receipts/:id/print-logs'",
      "'/receipts/:id/print'",
      "'/receipts/:id/reprint'",
      "'/payments/:id/receipts'",
      "'/payments/:id/receipts/institutional'",
      "'/students/:studentId/receipts'",
    ]) {
      assert.ok(routes.includes(route), `Missing route ${route}`);
    }

    // No React Router or PDF libraries added.
    assert.equal(pkg.dependencies?.['react-router'], undefined);
    assert.equal(pkg.dependencies?.['react-router-dom'], undefined);
    assert.equal(pkg.dependencies?.['pdfkit'], undefined);
  });
});
