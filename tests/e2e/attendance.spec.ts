import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 5: Student and Staff Attendance', () => {
  test('unauthenticated requests to all attendance read endpoints return 401', async ({
    request,
  }) => {
    const endpoints = [
      `/api/attendance/students/sheet?sectionId=${SAMPLE_UUID}&date=2026-01-15`,
      `/api/attendance/students/summary?sectionId=${SAMPLE_UUID}&fromDate=2026-01-01&toDate=2026-01-31`,
      '/api/attendance/staff/sheet?date=2026-01-15',
      '/api/attendance/staff/summary?fromDate=2026-01-01&toDate=2026-01-31',
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing attendance endpoints enforce CSRF before auth', async ({ request }) => {
    const routes = [
      '/api/attendance/students/sheet',
      `/api/attendance/students/sheet/${SAMPLE_UUID}/lock`,
      '/api/attendance/staff/sheet',
    ];
    for (const url of routes) {
      const res = await request.post(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for POST ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
  });

  test('state-changing attendance endpoints return 401 without session after CSRF check', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    const routes = [
      '/api/attendance/students/sheet',
      `/api/attendance/students/sheet/${SAMPLE_UUID}/lock`,
      '/api/attendance/staff/sheet',
    ];
    for (const url of routes) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });
});
