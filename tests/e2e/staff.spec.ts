import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';
const SAMPLE_UUID_2 = '00000000-0000-4000-8000-000000000002';

test.describe('Module 3: Teachers and Staff Management', () => {
  test('unauthenticated requests to all staff read endpoints return 401', async ({ request }) => {
    const readEndpoints = [
      '/api/staff',
      '/api/staff/filters',
      '/api/staff/linkable-users',
      `/api/staff/${SAMPLE_UUID}`,
      `/api/staff/${SAMPLE_UUID}/photo`,
      `/api/staff/${SAMPLE_UUID}/documents/${SAMPLE_UUID_2}/download`,
    ];

    for (const endpoint of readEndpoints) {
      const response = await request.get(endpoint);
      expect(response.status(), `Expected 401 for GET ${endpoint}`).toBe(401);
      expect((await response.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing staff endpoints enforce CSRF checks before auth', async ({ request }) => {
    const checks: Array<{ method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; url: string }> = [
      { method: 'POST', url: '/api/staff' },
      { method: 'PATCH', url: `/api/staff/${SAMPLE_UUID}` },
      { method: 'POST', url: `/api/staff/${SAMPLE_UUID}/assignments` },
      { method: 'PATCH', url: `/api/staff/${SAMPLE_UUID}/status` },
      { method: 'POST', url: `/api/staff/${SAMPLE_UUID}/qualifications` },
      { method: 'DELETE', url: `/api/staff/${SAMPLE_UUID}/qualifications/${SAMPLE_UUID_2}` },
      { method: 'PUT', url: `/api/staff/${SAMPLE_UUID}/photo` },
      { method: 'POST', url: `/api/staff/${SAMPLE_UUID}/documents` },
      { method: 'DELETE', url: `/api/staff/${SAMPLE_UUID}/documents/${SAMPLE_UUID_2}` },
    ];

    for (const check of checks) {
      const response = await request.fetch(check.url, {
        method: check.method,
        data: check.method === 'DELETE' ? undefined : {},
      });
      expect(response.status(), `Expected 403 CSRF for ${check.method} ${check.url}`).toBe(403);
      expect((await response.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
  });

  test('state-changing staff endpoints return 401 when CSRF passes without session', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    const checks: Array<{ method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; url: string }> = [
      { method: 'POST', url: '/api/staff' },
      { method: 'PATCH', url: `/api/staff/${SAMPLE_UUID}` },
      { method: 'POST', url: `/api/staff/${SAMPLE_UUID}/assignments` },
      { method: 'PATCH', url: `/api/staff/${SAMPLE_UUID}/status` },
      { method: 'POST', url: `/api/staff/${SAMPLE_UUID}/qualifications` },
      { method: 'PUT', url: `/api/staff/${SAMPLE_UUID}/photo` },
      { method: 'POST', url: `/api/staff/${SAMPLE_UUID}/documents` },
      { method: 'DELETE', url: `/api/staff/${SAMPLE_UUID}/documents/${SAMPLE_UUID_2}` },
    ];

    for (const check of checks) {
      const response = await request.fetch(check.url, {
        method: check.method,
        headers,
        data: check.method === 'DELETE' ? undefined : {},
      });
      expect(response.status(), `Expected 401 for ${check.method} ${check.url}`).toBe(401);
      expect((await response.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  /**
   * Full authenticated teacher/staff registration, duplicate employee code/email protection,
   * promotion/transfer history preservation, qualification CRUD, and status transition workflows
   * require a live PostgreSQL database with migrations 001–004 applied and
   * PLAYWRIGHT_ADMIN_EMAIL / PLAYWRIGHT_ADMIN_PASSWORD configured.
   */
  test('authenticated staff lifecycle workflow (requires live PostgreSQL)', async ({
    page,
    request,
  }) => {
    test.skip(
      !process.env.PLAYWRIGHT_ADMIN_EMAIL || !process.env.PLAYWRIGHT_ADMIN_PASSWORD,
      'Skipped: live PostgreSQL and seeded admin credentials are not configured in this environment.',
    );

    const readyRes = await request.get('/api/health/ready');
    expect(readyRes.status()).toBe(200);

    const csrfHeaders = { 'X-Requested-With': 'XMLHttpRequest' };
    const loginRes = await request.post('/api/auth/login', {
      headers: csrfHeaders,
      data: {
        email: process.env.PLAYWRIGHT_ADMIN_EMAIL,
        password: process.env.PLAYWRIGHT_ADMIN_PASSWORD,
      },
    });
    expect(loginRes.status()).toBe(200);

    const runId = Date.now().toString(36).toUpperCase();
    const empCode = `E2E-EMP-${runId}`;

    // 1. Register teacher
    const createRes = await request.post('/api/staff', {
      headers: csrfHeaders,
      data: {
        employeeCode: empCode,
        staffType: 'teacher',
        fullName: `Playwright Teacher ${runId}`,
        email: `teacher.${runId.toLowerCase()}@example.com`,
        phone: '+8801711000001',
        gender: 'female',
        presentAddress: '10 Faculty Road, Dhaka',
        permanentAddress: '10 Faculty Road, Dhaka',
        joiningDate: '2026-01-15',
        employmentType: 'full_time',
        department: 'Mathematics',
        designation: 'Lecturer',
        primarySubject: 'Algebra',
      },
    });
    expect(createRes.status()).toBe(201);
    const staffId = (await createRes.json()).staff.id as string;

    // 2. Duplicate employee code returns 409
    const dupRes = await request.post('/api/staff', {
      headers: csrfHeaders,
      data: {
        employeeCode: empCode,
        staffType: 'teacher',
        fullName: 'Duplicate Employee Code',
        phone: '+8801711000002',
        presentAddress: '11 Faculty Road',
        permanentAddress: '11 Faculty Road',
        joiningDate: '2026-01-15',
        employmentType: 'full_time',
        department: 'Science',
        designation: 'Lecturer',
      },
    });
    expect(dupRes.status()).toBe(409);

    // 3. Promotion preserves history
    const promoteRes = await request.post(`/api/staff/${staffId}/assignments`, {
      headers: csrfHeaders,
      data: {
        eventType: 'promotion',
        department: 'Mathematics',
        designation: 'Senior Lecturer',
        employmentType: 'full_time',
        effectiveDate: '2026-06-01',
        reason: 'Annual performance review',
      },
    });
    expect(promoteRes.status()).toBe(200);

    // 4. Add qualification
    const qualRes = await request.post(`/api/staff/${staffId}/qualifications`, {
      headers: csrfHeaders,
      data: {
        qualificationType: 'degree',
        title: 'M.Sc. in Mathematics',
        institution: 'Dhaka University',
        yearCompleted: 2020,
      },
    });
    expect(qualRes.status()).toBe(201);

    // 5. Transition status to on_leave and reinstate
    const leaveRes = await request.patch(`/api/staff/${staffId}/status`, {
      headers: csrfHeaders,
      data: {
        status: 'on_leave',
        effectiveDate: '2026-07-01',
        reason: 'Medical leave',
      },
    });
    expect(leaveRes.status()).toBe(200);

    const reinstateRes = await request.patch(`/api/staff/${staffId}/status`, {
      headers: csrfHeaders,
      data: {
        status: 'active',
        effectiveDate: '2026-07-20',
        reason: 'Returned from leave',
      },
    });
    expect(reinstateRes.status()).toBe(200);

    const detailRes = await request.get(`/api/staff/${staffId}`);
    expect(detailRes.status()).toBe(200);
    const detail = await detailRes.json();
    expect(detail.employmentHistory.length).toBe(4);
    expect(detail.qualifications.length).toBe(1);
    expect(detail.staff.employmentStatus).toBe('active');

    await page.goto('/');
    await page.getByLabel('Email address').fill(process.env.PLAYWRIGHT_ADMIN_EMAIL!);
    await page.getByLabel('Password').fill(process.env.PLAYWRIGHT_ADMIN_PASSWORD!);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Teachers & staff' }).click();
    await expect(page.getByRole('heading', { name: 'Teachers & staff' })).toBeVisible();
  });
});
