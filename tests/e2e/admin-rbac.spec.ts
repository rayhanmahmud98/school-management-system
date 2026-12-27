import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 1: Users, RBAC & Audit Logs', () => {
  test('unauthenticated requests to all admin read endpoints return 401', async ({ request }) => {
    const readEndpoints = [
      '/api/admin/users',
      `/api/admin/users/${SAMPLE_UUID}`,
      `/api/admin/users/${SAMPLE_UUID}/sessions`,
      '/api/admin/roles',
      '/api/admin/permissions',
      '/api/admin/audit-logs',
      '/api/admin/audit-logs/event-types',
    ];

    for (const endpoint of readEndpoints) {
      const response = await request.get(endpoint);
      expect(response.status(), `Expected 401 for GET ${endpoint}`).toBe(401);
      const body = await response.json();
      expect(body.error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing admin and password endpoints enforce CSRF checks before auth', async ({
    request,
  }) => {
    const postUsers = await request.post('/api/admin/users', { data: {} });
    expect(postUsers.status()).toBe(403);
    expect((await postUsers.json()).error?.code).toBe('CSRF_CHECK_FAILED');

    const patchUser = await request.patch(`/api/admin/users/${SAMPLE_UUID}`, { data: {} });
    expect(patchUser.status()).toBe(403);
    expect((await patchUser.json()).error?.code).toBe('CSRF_CHECK_FAILED');

    const patchStatus = await request.patch(`/api/admin/users/${SAMPLE_UUID}/status`, {
      data: { isActive: false },
    });
    expect(patchStatus.status()).toBe(403);
    expect((await patchStatus.json()).error?.code).toBe('CSRF_CHECK_FAILED');

    const resetPw = await request.post(`/api/admin/users/${SAMPLE_UUID}/reset-password`, {
      data: {},
    });
    expect(resetPw.status()).toBe(403);
    expect((await resetPw.json()).error?.code).toBe('CSRF_CHECK_FAILED');

    const putRolePerms = await request.put('/api/admin/roles/teacher/permissions', {
      data: { permissionCodes: [] },
    });
    expect(putRolePerms.status()).toBe(403);
    expect((await putRolePerms.json()).error?.code).toBe('CSRF_CHECK_FAILED');

    const changePw = await request.post('/api/auth/change-password', { data: {} });
    expect(changePw.status()).toBe(403);
    expect((await changePw.json()).error?.code).toBe('CSRF_CHECK_FAILED');
  });

  test('state-changing admin and password endpoints return 401 when CSRF passes without session', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };

    const postUsers = await request.post('/api/admin/users', { headers, data: {} });
    expect(postUsers.status()).toBe(401);

    const putRolePerms = await request.put('/api/admin/roles/teacher/permissions', {
      headers,
      data: { permissionCodes: [] },
    });
    expect(putRolePerms.status()).toBe(401);

    const changePw = await request.post('/api/auth/change-password', { headers, data: {} });
    expect(changePw.status()).toBe(401);
  });

  /**
   * Full authenticated CRUD, RBAC escalation, last-admin protection, session revocation,
   * and audit log persistence workflows require a live PostgreSQL database with
   * migrations 001 and 002 applied and PLAYWRIGHT_ADMIN_EMAIL / PLAYWRIGHT_ADMIN_PASSWORD set.
   */
  test('authenticated admin user lifecycle workflow (requires live PostgreSQL)', async ({
    page,
    request,
  }) => {
    test.skip(
      !process.env.PLAYWRIGHT_ADMIN_EMAIL || !process.env.PLAYWRIGHT_ADMIN_PASSWORD,
      'Skipped: live PostgreSQL and seeded admin credentials are not configured in this environment.',
    );

    const readyRes = await request.get('/api/health/ready');
    expect(readyRes.status()).toBe(200);

    await page.goto('/');
    await page.getByLabel('Email address').fill(process.env.PLAYWRIGHT_ADMIN_EMAIL!);
    await page.getByLabel('Password').fill(process.env.PLAYWRIGHT_ADMIN_PASSWORD!);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByRole('button', { name: 'Users' })).toBeVisible();
    await page.getByRole('button', { name: 'Users' }).click();
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();

    await page.getByRole('button', { name: 'Roles & permissions' }).click();
    await expect(page.getByRole('heading', { name: 'Roles & permissions' })).toBeVisible();

    await page.getByRole('button', { name: 'Audit logs' }).click();
    await expect(page.getByRole('heading', { name: 'Audit logs' })).toBeVisible();
  });
});
