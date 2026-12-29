import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 7: Fees & Finance Management', () => {
  test('unauthenticated requests to finance read endpoints return 401', async ({ request }) => {
    const endpoints = [
      '/api/finance/categories',
      '/api/finance/structures',
      '/api/finance/reports/summary',
      '/api/finance/invoices',
      `/api/finance/invoices/${SAMPLE_UUID}`,
      '/api/finance/accounting/overview',
      '/api/finance/ledger/accounts',
      '/api/finance/ledger/journals',
      `/api/finance/ledger/journals/${SAMPLE_UUID}`,
      '/api/finance/ledger/trial-balance',
      '/api/finance/periods',
      '/api/finance/accounts',
      `/api/finance/accounts/${SAMPLE_UUID}/transactions`,
      '/api/finance/approvals',
      `/api/finance/approvals/${SAMPLE_UUID}`,
      `/api/finance/students/${SAMPLE_UUID}/outstanding-invoices`,
      '/api/finance/payments',
      `/api/finance/payments?paymentMethod=cash&financialAccountId=${SAMPLE_UUID}&minAmount=10.00&maxAmount=500.00`,
      `/api/finance/payments/${SAMPLE_UUID}`,
      `/api/finance/payments/${SAMPLE_UUID}/balance-summary`,
      `/api/finance/payments/${SAMPLE_UUID}/allocations`,
      '/api/finance/allocations',
      `/api/finance/allocations/${SAMPLE_UUID}`,
      '/api/finance/receipts',
      `/api/finance/receipts/${SAMPLE_UUID}`,
      `/api/finance/receipts/${SAMPLE_UUID}/print-logs`,
      `/api/finance/payments/${SAMPLE_UUID}/receipts`,
      `/api/finance/payments/${SAMPLE_UUID}/receipts/institutional`,
      `/api/finance/students/${SAMPLE_UUID}/receipts`,
      `/api/finance/students/${SAMPLE_UUID}/wallet`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/transactions`,
      `/api/finance/payments/${SAMPLE_UUID}/refund-disposition`,
      '/api/finance/refunds',
      `/api/finance/students/${SAMPLE_UUID}/refunds`,
      `/api/finance/refunds/${SAMPLE_UUID}`,
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing finance endpoints enforce CSRF before auth', async ({ request }) => {
    const postRoutes = [
      '/api/finance/categories',
      '/api/finance/structures',
      '/api/finance/invoices',
      '/api/finance/invoices/bulk',
      `/api/finance/invoices/${SAMPLE_UUID}/waivers`,
      `/api/finance/invoices/${SAMPLE_UUID}/cancel`,
      '/api/finance/payments',
      '/api/finance/payments/collect',
      `/api/finance/payments/${SAMPLE_UUID}/confirm`,
      `/api/finance/payments/${SAMPLE_UUID}/allocations`,
      `/api/finance/payments/${SAMPLE_UUID}/reverse`,
      `/api/finance/payments/${SAMPLE_UUID}/reversal-requests`,
      `/api/finance/receipts/${SAMPLE_UUID}/print`,
      `/api/finance/receipts/${SAMPLE_UUID}/reprint`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/freeze`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/unfreeze`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/apply`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/adjustments`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/transactions/${SAMPLE_UUID}/reverse`,
      '/api/finance/refunds',
      `/api/finance/refunds/${SAMPLE_UUID}/approve`,
      `/api/finance/refunds/${SAMPLE_UUID}/reject`,
      `/api/finance/refunds/${SAMPLE_UUID}/execute`,
      `/api/finance/payment-reversals/${SAMPLE_UUID}/approve`,
      `/api/finance/payment-reversals/${SAMPLE_UUID}/reject`,
      `/api/finance/payment-reversals/${SAMPLE_UUID}/execute`,
      '/api/finance/ledger/accounts',
      '/api/finance/ledger/journals',
      `/api/finance/ledger/journals/${SAMPLE_UUID}/reversal-requests`,
      '/api/finance/periods/generate-year',
      '/api/finance/periods',
      '/api/finance/accounts',
      '/api/finance/approvals',
      `/api/finance/approvals/${SAMPLE_UUID}/decide`,
      `/api/finance/approvals/${SAMPLE_UUID}/cancel`,
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for POST ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }

    const patchRoutes = [
      `/api/finance/categories/${SAMPLE_UUID}`,
      `/api/finance/structures/${SAMPLE_UUID}`,
      `/api/finance/ledger/accounts/${SAMPLE_UUID}`,
      `/api/finance/periods/${SAMPLE_UUID}/status`,
      `/api/finance/accounts/${SAMPLE_UUID}`,
    ];
    for (const url of patchRoutes) {
      const res = await request.patch(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for PATCH ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
  });

  test('state-changing finance endpoints return 401 without session after CSRF check', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    const postRoutes = [
      '/api/finance/categories',
      '/api/finance/invoices/bulk',
      '/api/finance/payments',
      '/api/finance/payments/collect',
      `/api/finance/payments/${SAMPLE_UUID}/confirm`,
      `/api/finance/payments/${SAMPLE_UUID}/allocations`,
      `/api/finance/payments/${SAMPLE_UUID}/reverse`,
      `/api/finance/payments/${SAMPLE_UUID}/reversal-requests`,
      `/api/finance/receipts/${SAMPLE_UUID}/print`,
      `/api/finance/receipts/${SAMPLE_UUID}/reprint`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/freeze`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/unfreeze`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/apply`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/adjustments`,
      `/api/finance/students/${SAMPLE_UUID}/wallet/transactions/${SAMPLE_UUID}/reverse`,
      '/api/finance/refunds',
      `/api/finance/refunds/${SAMPLE_UUID}/approve`,
      `/api/finance/refunds/${SAMPLE_UUID}/reject`,
      `/api/finance/refunds/${SAMPLE_UUID}/execute`,
      `/api/finance/payment-reversals/${SAMPLE_UUID}/approve`,
      `/api/finance/payment-reversals/${SAMPLE_UUID}/reject`,
      `/api/finance/payment-reversals/${SAMPLE_UUID}/execute`,
      '/api/finance/ledger/journals',
      '/api/finance/periods/generate-year',
      '/api/finance/accounts',
      `/api/finance/approvals/${SAMPLE_UUID}/decide`,
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });
});
