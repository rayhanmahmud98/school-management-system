import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { listPaymentsQuerySchema } from '../../shared/schemas/finance.ts';
import {
  computeCollectionPreview,
  computeWalletApplicationPreview,
  formatMinorToDecimal,
  parseMoneyToMinor,
} from '../../src/components/finance/financeCalculations.ts';

function readProjectFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Stage 6C Part 6: Finance UI BigInt preview calculations', () => {
  it('parses and formats exact minor units without floating-point drift', () => {
    assert.equal(parseMoneyToMinor('0.10'), 10n);
    assert.equal(parseMoneyToMinor('1234.5'), 123450n);
    assert.equal(parseMoneyToMinor('999999999999.99'), 99999999999999n);
    assert.equal(parseMoneyToMinor('-50.25'), -5025n);
    assert.equal(parseMoneyToMinor('12.345'), null);
    assert.equal(parseMoneyToMinor('abc'), null);
    assert.equal(formatMinorToDecimal(0n), '0.00');
    assert.equal(formatMinorToDecimal(1005n), '10.05');
    assert.equal(formatMinorToDecimal(-5025n), '-50.25');
  });

  it('computes multi-invoice allocation preview with unallocated remainder', () => {
    const res = computeCollectionPreview({
      paymentAmount: '1000.00',
      invoiceAllocations: [
        { invoiceId: 'i1', amount: '400.10', invoiceBalanceAmount: '500.00', itemAmounts: [] },
        { invoiceId: 'i2', amount: '299.90', invoiceBalanceAmount: '300.00', itemAmounts: [] },
      ],
      creditExcessToWallet: false,
    });
    assert.equal(res.totalAllocated, '700.00');
    assert.equal(res.unallocatedAmount, '300.00');
    assert.equal(res.walletCreditAmount, '0.00');
    assert.equal(res.overAllocated, false);
    assert.equal(res.validationMessage, null);
  });

  it('routes excess to wallet credit when creditExcessToWallet is enabled', () => {
    const res = computeCollectionPreview({
      paymentAmount: '500.00',
      invoiceAllocations: [
        { invoiceId: 'i1', amount: '350.00', invoiceBalanceAmount: '350.00', itemAmounts: [] },
      ],
      creditExcessToWallet: true,
    });
    assert.equal(res.totalAllocated, '350.00');
    assert.equal(res.unallocatedAmount, '0.00');
    assert.equal(res.walletCreditAmount, '150.00');
    assert.equal(res.validationMessage, null);
  });

  it('flags over-allocation, invoice excess, item excess, and item sum mismatch', () => {
    const overAlloc = computeCollectionPreview({
      paymentAmount: '100.00',
      invoiceAllocations: [
        { invoiceId: 'i1', amount: '120.00', invoiceBalanceAmount: '200.00', itemAmounts: [] },
      ],
      creditExcessToWallet: false,
    });
    assert.equal(overAlloc.overAllocated, true);
    assert.ok(overAlloc.validationMessage?.includes('exceeds payment amount'));

    const invExcess = computeCollectionPreview({
      paymentAmount: '500.00',
      invoiceAllocations: [
        { invoiceId: 'i1', amount: '250.00', invoiceBalanceAmount: '200.00', itemAmounts: [] },
      ],
      creditExcessToWallet: false,
    });
    assert.equal(invExcess.exceedsInvoiceBalance, true);

    const itemMismatch = computeCollectionPreview({
      paymentAmount: '500.00',
      invoiceAllocations: [
        {
          invoiceId: 'i1',
          amount: '200.00',
          invoiceBalanceAmount: '300.00',
          itemAmounts: [
            { invoiceItemId: 'it1', amount: '100.00', remainingItemAmount: '150.00' },
            { invoiceItemId: 'it2', amount: '50.00', remainingItemAmount: '150.00' },
          ],
        },
      ],
      creditExcessToWallet: false,
    });
    assert.ok(itemMismatch.validationMessage?.includes('sum exactly'));
  });

  it('computes wallet application preview and validates limits', () => {
    const ok = computeWalletApplicationPreview({
      walletBalance: '500.00',
      invoiceBalance: '300.00',
      applyAmount: '125.45',
    });
    assert.equal(ok.isValid, true);
    assert.equal(ok.remainingWalletBalance, '374.55');
    assert.equal(ok.remainingInvoiceBalance, '174.55');

    const overWallet = computeWalletApplicationPreview({
      walletBalance: '100.00',
      invoiceBalance: '300.00',
      applyAmount: '150.00',
    });
    assert.equal(overWallet.isValid, false);
    assert.ok(overWallet.errorMessage?.includes('wallet balance'));

    const overInv = computeWalletApplicationPreview({
      walletBalance: '500.00',
      invoiceBalance: '100.00',
      applyAmount: '120.00',
    });
    assert.equal(overInv.isValid, false);
    assert.ok(overInv.errorMessage?.includes('invoice balance'));
  });
});

describe('Stage 6C Part 6: Backend query schema & frontend static contracts', () => {
  it('validates extended listPaymentsQuerySchema filters', () => {
    const parsed = listPaymentsQuerySchema.parse({
      paymentMethod: 'bank_transfer',
      financialAccountId: '00000000-0000-4000-8000-000000000001',
      minAmount: '100.00',
      maxAmount: '500.50',
      from: '2026-01-01',
      to: '2026-12-31',
      status: 'completed',
      page: '1',
      pageSize: '25',
    });
    assert.equal(parsed.paymentMethod, 'bank_transfer');
    assert.equal(parsed.minAmount, '100.00');
    assert.equal(parsed.maxAmount, '500.50');
  });

  it('integrates all Stage 6C tabs cleanly in FinanceView without React Router', () => {
    const fv = readProjectFile('src/components/finance/FinanceView.tsx');
    for (const component of [
      'PaymentCollectionPanel',
      'PaymentHistoryPanel',
      'AllocationsPanel',
      'ReceiptsPanel',
      'WalletsPanel',
      'RefundsPanel',
      'PaymentReversalsPanel',
      'ApprovalsPanel',
      'FinanceOverviewPanel',
    ]) {
      assert.ok(fv.includes(component), `FinanceView must mount ${component}`);
    }
    assert.equal(fv.includes('react-router'), false, 'React Router must not be introduced');
    assert.ok(fv.includes("tab === 'collect' && !isStudentOrParent && canRecordPayments"));
    assert.ok(fv.includes("tab === 'allocations' && canViewAllocations"));
    assert.ok(fv.includes("tab === 'reversals' && canViewReversals"));
  });

  it('prevents raw UUID refund forms and ensures wallet_credit uses credit transaction IDs', () => {
    const refunds = readProjectFile('src/components/finance/RefundsPanel.tsx');
    assert.equal(refunds.includes('placeholder="Student UUID"'), false);
    assert.equal(refunds.includes('placeholder="Payment UUID"'), false);
    assert.equal(refunds.includes('placeholder="Source Reference UUID"'), false);
    assert.ok(refunds.includes('/api/students?'));
    assert.ok(refunds.includes('/refund-disposition'));
    assert.ok(refunds.includes('/allocations'));
    assert.ok(refunds.includes('/wallet/transactions'));
  });

  it('keeps overview GL and legacy operational totals segregated', () => {
    const overview = readProjectFile('src/components/finance/FinanceOverviewPanel.tsx');
    assert.ok(overview.includes('GL-Recognized Totals'));
    assert.ok(overview.includes('Authoritative GL Control Balances'));
    assert.ok(overview.includes('Operational Sub-Ledger Activity'));
    assert.ok(overview.includes('Legacy Operational Fee Sub-Ledger'));
    assert.ok(!overview.includes('Wallet Liability (2200)'));
  });

  it('ensures no direct payment reversal bypass exists in frontend panels', () => {
    const rev = readProjectFile('src/components/finance/PaymentReversalsPanel.tsx');
    const hist = readProjectFile('src/components/finance/PaymentHistoryPanel.tsx');
    assert.ok(rev.includes('/reversal-requests'));
    assert.ok(rev.includes('/payment-reversals/'));
    assert.ok(hist.includes('/reversal-requests'));
    assert.ok(rev.includes('!isSelf'));
  });
});
