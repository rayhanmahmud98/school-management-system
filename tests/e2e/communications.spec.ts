import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 10: Communication, Announcements & Calendar', () => {
  test('unauthenticated requests to communications read endpoints return 401', async ({ request }) => {
    const endpoints = [
      '/api/communications/providers/status',
      '/api/communications/announcements',
      `/api/communications/announcements/${SAMPLE_UUID}/history`,
      '/api/communications/calendar',
      '/api/communications/notifications',
      '/api/communications/delivery-logs',
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing communications endpoints enforce CSRF before auth', async ({ request }) => {
    const postRoutes = [
      '/api/communications/announcements',
      `/api/communications/announcements/${SAMPLE_UUID}/publish`,
      `/api/communications/announcements/${SAMPLE_UUID}/schedule`,
      `/api/communications/announcements/${SAMPLE_UUID}/cancel-schedule`,
      `/api/communications/announcements/${SAMPLE_UUID}/duplicate`,
      `/api/communications/announcements/${SAMPLE_UUID}/archive`,
      `/api/communications/announcements/${SAMPLE_UUID}/dispatch`,
      '/api/communications/calendar',
      `/api/communications/notifications/${SAMPLE_UUID}/read`,
      '/api/communications/notifications/read-all',
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for POST ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
  });

  test('state-changing communications endpoints return 401 without session after CSRF check', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    for (const url of [
      '/api/communications/announcements',
      `/api/communications/announcements/${SAMPLE_UUID}/publish`,
      '/api/communications/calendar',
    ]) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });
});
