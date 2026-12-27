import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 8: Library Management', () => {
  test('unauthenticated requests to library read endpoints return 401', async ({ request }) => {
    const endpoints = [
      '/api/library/settings',
      '/api/library/refs',
      '/api/library/books',
      `/api/library/books/${SAMPLE_UUID}`,
      '/api/library/copies',
      '/api/library/loans',
      '/api/library/reservations',
      '/api/library/fines',
      '/api/library/reports/summary',
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing library endpoints enforce CSRF before auth', async ({ request }) => {
    const postRoutes = [
      '/api/library/books',
      '/api/library/books/bulk',
      '/api/library/copies',
      `/api/library/copies/${SAMPLE_UUID}/adjust`,
      '/api/library/loans/issue',
      `/api/library/loans/${SAMPLE_UUID}/return`,
      `/api/library/loans/${SAMPLE_UUID}/renew`,
      '/api/library/reservations',
      `/api/library/fines/${SAMPLE_UUID}/waive`,
      `/api/library/fines/${SAMPLE_UUID}/invoice`,
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for POST ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
    const putRes = await request.put('/api/library/settings', { data: {} });
    expect(putRes.status()).toBe(403);
    expect((await putRes.json()).error?.code).toBe('CSRF_CHECK_FAILED');
  });

  test('state-changing library endpoints return 401 without session after CSRF check', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    for (const url of ['/api/library/books', '/api/library/loans/issue', `/api/library/fines/${SAMPLE_UUID}/invoice`]) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });
});
