import { expect, test } from '@playwright/test';

test.describe('Phase 0 Foundation', () => {
  test('liveness endpoint responds ok', async ({ request }) => {
    const response = await request.get('/api/health/live');
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(typeof body.timestamp).toBe('string');
  });

  test('readiness endpoint honestly reports PostgreSQL status', async ({ request }) => {
    const response = await request.get('/api/health/ready');
    expect([200, 503]).toContain(response.status());
    const body = await response.json();
    expect(typeof body.database?.configured).toBe('boolean');
    expect(typeof body.database?.connected).toBe('boolean');
    expect(typeof body.database?.schemaReady).toBe('boolean');
  });

  test('unknown API routes return structured JSON 404', async ({ request }) => {
    const response = await request.get('/api/does-not-exist');
    expect(response.status()).toBe(404);
    const body = await response.json();
    expect(body.error?.code).toBe('NOT_FOUND');
    expect(typeof body.error?.requestId).toBe('string');
  });

  test('CSRF middleware blocks state-changing requests missing Origin and X-Requested-With', async ({
    request,
  }) => {
    const response = await request.post('/api/auth/login', {
      data: { email: 'admin@example.com', password: 'password1234' },
    });
    expect(response.status()).toBe(403);
    const body = await response.json();
    expect(body.error?.code).toBe('CSRF_CHECK_FAILED');
  });

  test('frontend shell renders and reports auth/database state without mock bypass', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByText('School Management System')).toBeVisible();
    await expect(page.getByText(/PostgreSQL configuration required|Sign in|Create administrator account/)).toBeVisible();
  });
});
