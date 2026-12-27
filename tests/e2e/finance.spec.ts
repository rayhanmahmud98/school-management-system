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
      `/api/finance/payments/${SAMPLE_UUID}/reverse`,
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for POST ${url}`).toBe(403);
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
      `/api/finance/payments/${SAMPLE_UUID}/reverse`,
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });
});
