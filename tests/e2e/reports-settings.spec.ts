import { expect, test } from '@playwright/test';

test.describe('Module 11: Reports, Exports & Institutional Settings', () => {
  test('unauthenticated requests to reports and settings endpoints return 401', async ({
    request,
  }) => {
    const endpoints = [
      '/api/reports/overview',
      '/api/reports/exports/history',
      '/api/reports/export/students',
      '/api/reports/export/invoices',
      '/api/reports/export/audit-logs',
      '/api/settings',
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('PUT /api/settings enforces CSRF before auth', async ({ request }) => {
    const res = await request.put('/api/settings', { data: {} });
    expect(res.status()).toBe(403);
    expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
  });

  test('PUT /api/settings returns 401 without session after CSRF check', async ({ request }) => {
    const res = await request.put('/api/settings', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      data: {},
    });
    expect(res.status()).toBe(401);
    expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
  });
});
