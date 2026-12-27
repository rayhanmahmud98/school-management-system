import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 9: Transport Management', () => {
  test('unauthenticated requests to transport read endpoints return 401', async ({ request }) => {
    const endpoints = [
      '/api/transport/vehicles',
      '/api/transport/routes',
      '/api/transport/assignments',
      '/api/transport/maintenance',
      '/api/transport/reports/summary',
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing transport endpoints enforce CSRF before auth', async ({ request }) => {
    const postRoutes = [
      '/api/transport/vehicles',
      '/api/transport/routes',
      '/api/transport/stops',
      '/api/transport/assignments',
      `/api/transport/assignments/${SAMPLE_UUID}/end`,
      '/api/transport/maintenance',
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for POST ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
  });

  test('state-changing transport endpoints return 401 without session after CSRF check', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    for (const url of ['/api/transport/vehicles', '/api/transport/routes', '/api/transport/assignments']) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });
});
