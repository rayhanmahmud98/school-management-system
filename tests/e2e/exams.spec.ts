import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 6: Examinations, Grading & Report Cards', () => {
  test('unauthenticated requests to exam read endpoints return 401', async ({ request }) => {
    const endpoints = [
      '/api/exams',
      '/api/exams/my-results',
      '/api/exams/grading-scales',
      '/api/exams/types',
      `/api/exams/${SAMPLE_UUID}/sections`,
      `/api/exams/${SAMPLE_UUID}/schedules`,
      `/api/exams/${SAMPLE_UUID}/components`,
      `/api/exams/${SAMPLE_UUID}/results`,
      `/api/exams/${SAMPLE_UUID}/report-cards`,
      `/api/exams/${SAMPLE_UUID}/history`,
      `/api/exams/${SAMPLE_UUID}/corrections`,
      `/api/exams/marks/sheet?examinationId=${SAMPLE_UUID}&sectionId=${SAMPLE_UUID}&subjectId=${SAMPLE_UUID}`,
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing exam endpoints enforce CSRF before auth', async ({ request }) => {
    const postRoutes = [
      '/api/exams',
      '/api/exams/types',
      '/api/exams/grading-scales',
      '/api/exams/schedules',
      '/api/exams/components',
      '/api/exams/marks/batch',
      `/api/exams/${SAMPLE_UUID}/calculate`,
      `/api/exams/${SAMPLE_UUID}/review`,
      `/api/exams/${SAMPLE_UUID}/publish`,
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for POST ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }

    const patchRoutes = [`/api/exams/${SAMPLE_UUID}`, `/api/exams/marks/${SAMPLE_UUID}/correct`];
    for (const url of patchRoutes) {
      const res = await request.patch(url, { data: {} });
      expect(res.status(), `Expected 403 CSRF for PATCH ${url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
  });

  test('state-changing exam endpoints return 401 without session after CSRF check', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    const postRoutes = [
      '/api/exams',
      '/api/exams/grading-scales',
      '/api/exams/schedules',
      '/api/exams/marks/batch',
      `/api/exams/${SAMPLE_UUID}/publish`,
    ];
    for (const url of postRoutes) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });
});
