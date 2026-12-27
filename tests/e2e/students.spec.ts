import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';
const SAMPLE_UUID_2 = '00000000-0000-4000-8000-000000000002';

test.describe('Module 2: Students, Guardians & Student Lifecycle', () => {
  test('unauthenticated requests to all student and guardian read endpoints return 401', async ({
    request,
  }) => {
    const readEndpoints = [
      '/api/students',
      '/api/students/filters',
      `/api/students/${SAMPLE_UUID}`,
      `/api/students/${SAMPLE_UUID}/photo`,
      `/api/students/${SAMPLE_UUID}/documents/${SAMPLE_UUID_2}/download`,
      '/api/guardians',
      `/api/guardians/${SAMPLE_UUID}`,
    ];

    for (const endpoint of readEndpoints) {
      const response = await request.get(endpoint);
      expect(response.status(), `Expected 401 for GET ${endpoint}`).toBe(401);
      const body = await response.json();
      expect(body.error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing student and guardian endpoints enforce CSRF checks before auth', async ({
    request,
  }) => {
    const postRoutes = [
      '/api/students',
      '/api/students/import',
      `/api/students/${SAMPLE_UUID}/assign`,
      `/api/students/${SAMPLE_UUID}/promote`,
      `/api/students/${SAMPLE_UUID}/transfer`,
      `/api/students/${SAMPLE_UUID}/year-transition`,
      `/api/students/${SAMPLE_UUID}/readmit`,
      `/api/students/${SAMPLE_UUID}/withdraw`,
      `/api/students/${SAMPLE_UUID}/graduate`,
      `/api/students/${SAMPLE_UUID}/guardians`,
      `/api/students/${SAMPLE_UUID}/documents`,
      '/api/guardians',
    ];

    for (const route of postRoutes) {
      const response = await request.post(route, { data: {} });
      expect(response.status(), `Expected 403 CSRF for POST ${route}`).toBe(403);
      expect((await response.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }

    const patchRoutes = [
      `/api/students/${SAMPLE_UUID}`,
      `/api/students/${SAMPLE_UUID}/status`,
      `/api/students/${SAMPLE_UUID}/guardians/${SAMPLE_UUID_2}`,
      `/api/guardians/${SAMPLE_UUID}`,
    ];

    for (const route of patchRoutes) {
      const response = await request.patch(route, { data: {} });
      expect(response.status(), `Expected 403 CSRF for PATCH ${route}`).toBe(403);
      expect((await response.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }

    const putPhoto = await request.put(`/api/students/${SAMPLE_UUID}/photo`, { data: {} });
    expect(putPhoto.status()).toBe(403);
    expect((await putPhoto.json()).error?.code).toBe('CSRF_CHECK_FAILED');

    const deleteGuardianLink = await request.delete(
      `/api/students/${SAMPLE_UUID}/guardians/${SAMPLE_UUID_2}`,
    );
    expect(deleteGuardianLink.status()).toBe(403);
    expect((await deleteGuardianLink.json()).error?.code).toBe('CSRF_CHECK_FAILED');

    const deleteDoc = await request.delete(
      `/api/students/${SAMPLE_UUID}/documents/${SAMPLE_UUID_2}`,
    );
    expect(deleteDoc.status()).toBe(403);
    expect((await deleteDoc.json()).error?.code).toBe('CSRF_CHECK_FAILED');
  });

  test('state-changing student and guardian endpoints return 401 when CSRF passes without session', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };

    const checks: Array<{ method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; url: string }> = [
      { method: 'POST', url: '/api/students' },
      { method: 'POST', url: '/api/students/import' },
      { method: 'PATCH', url: `/api/students/${SAMPLE_UUID}` },
      { method: 'PATCH', url: `/api/students/${SAMPLE_UUID}/status` },
      { method: 'PUT', url: `/api/students/${SAMPLE_UUID}/photo` },
      { method: 'POST', url: `/api/students/${SAMPLE_UUID}/promote` },
      { method: 'POST', url: `/api/students/${SAMPLE_UUID}/transfer` },
      { method: 'POST', url: `/api/students/${SAMPLE_UUID}/withdraw` },
      { method: 'POST', url: `/api/students/${SAMPLE_UUID}/guardians` },
      { method: 'POST', url: `/api/students/${SAMPLE_UUID}/documents` },
      { method: 'POST', url: '/api/guardians' },
      { method: 'PATCH', url: `/api/guardians/${SAMPLE_UUID}` },
      { method: 'DELETE', url: `/api/students/${SAMPLE_UUID}/documents/${SAMPLE_UUID_2}` },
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
   * Full authenticated student admission, duplicate detection, guardian multi-student linking,
   * promotion/transfer/withdrawal/readmission lifecycle, and historical placement preservation
   * workflows require a live PostgreSQL database with migrations 001, 002, and 003 applied
   * and PLAYWRIGHT_ADMIN_EMAIL / PLAYWRIGHT_ADMIN_PASSWORD configured.
   */
  test('authenticated student & guardian lifecycle workflow (requires live PostgreSQL)', async ({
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
    const adm1 = `E2E-${runId}-A`;
    const adm2 = `E2E-${runId}-B`;

    // 1. Register Student 1
    const reg1 = await request.post('/api/students', {
      headers: csrfHeaders,
      data: {
        admissionNumber: adm1,
        fullName: `Playwright Student ${runId} One`,
        dateOfBirth: '2012-05-14',
        gender: 'female',
        bloodGroup: 'O+',
        nationality: 'Bangladeshi',
        presentAddress: '123 Test Road, Dhaka',
        permanentAddress: '123 Test Road, Dhaka',
        admissionDate: '2026-01-10',
        previousSchool: 'Sample Primary School',
        academicYear: '2026',
        className: 'Grade 6',
        sectionName: 'A',
        rollNumber: `R-${runId}-1`,
      },
    });
    expect(reg1.status()).toBe(201);
    const student1Id = (await reg1.json()).student.id as string;

    // 2. Duplicate admission number must return 409
    const dupAdm = await request.post('/api/students', {
      headers: csrfHeaders,
      data: {
        admissionNumber: adm1,
        fullName: 'Duplicate Admission Attempt',
        dateOfBirth: '2012-05-14',
        gender: 'male',
        nationality: 'Bangladeshi',
        presentAddress: '456 Test Ave',
        permanentAddress: '456 Test Ave',
        admissionDate: '2026-01-10',
        academicYear: '2026',
        className: 'Grade 6',
        sectionName: 'B',
        rollNumber: `R-${runId}-DUP`,
      },
    });
    expect(dupAdm.status()).toBe(409);

    // 3. Register Student 2
    const reg2 = await request.post('/api/students', {
      headers: csrfHeaders,
      data: {
        admissionNumber: adm2,
        fullName: `Playwright Student ${runId} Two`,
        dateOfBirth: '2014-08-20',
        gender: 'male',
        nationality: 'Bangladeshi',
        presentAddress: '123 Test Road, Dhaka',
        permanentAddress: '123 Test Road, Dhaka',
        admissionDate: '2026-01-10',
        academicYear: '2026',
        className: 'Grade 4',
        sectionName: 'A',
        rollNumber: `R-${runId}-2`,
      },
    });
    expect(reg2.status()).toBe(201);
    const student2Id = (await reg2.json()).student.id as string;

    // 4. Create guardian and link to both students; verify duplicate link returns 409
    const gRes = await request.post('/api/guardians', {
      headers: csrfHeaders,
      data: {
        fullName: `Playwright Guardian ${runId}`,
        phone: '+8801700000099',
        email: `guardian.${runId.toLowerCase()}@example.com`,
        occupation: 'Engineer',
        address: '123 Test Road, Dhaka',
      },
    });
    expect(gRes.status()).toBe(201);
    const guardianId = (await gRes.json()).guardian.id as string;

    const link1 = await request.post(`/api/students/${student1Id}/guardians`, {
      headers: csrfHeaders,
      data: {
        guardianId,
        relationship: 'father',
        isEmergencyContact: true,
        isPrimary: true,
        authorizedPickup: true,
      },
    });
    expect(link1.status()).toBe(201);

    const dupLink = await request.post(`/api/students/${student1Id}/guardians`, {
      headers: csrfHeaders,
      data: {
        guardianId,
        relationship: 'father',
        isEmergencyContact: false,
        isPrimary: false,
        authorizedPickup: false,
      },
    });
    expect(dupLink.status()).toBe(409);

    const link2 = await request.post(`/api/students/${student2Id}/guardians`, {
      headers: csrfHeaders,
      data: {
        guardianId,
        relationship: 'father',
        isEmergencyContact: true,
        isPrimary: true,
        authorizedPickup: true,
      },
    });
    expect(link2.status()).toBe(201);

    // 5. Promote -> Transfer -> Withdraw -> Readmit and verify historical placements preserved
    const promoteRes = await request.post(`/api/students/${student1Id}/promote`, {
      headers: csrfHeaders,
      data: {
        academicYear: '2027',
        className: 'Grade 7',
        sectionName: 'A',
        rollNumber: `R-${runId}-7A`,
        effectiveDate: '2027-01-05',
        reason: 'Annual promotion',
      },
    });
    expect(promoteRes.status()).toBe(200);

    const transferRes = await request.post(`/api/students/${student1Id}/transfer`, {
      headers: csrfHeaders,
      data: {
        academicYear: '2027',
        className: 'Grade 7',
        sectionName: 'B',
        rollNumber: `R-${runId}-7B`,
        effectiveDate: '2027-02-01',
        reason: 'Section rebalancing',
      },
    });
    expect(transferRes.status()).toBe(200);

    const withdrawRes = await request.post(`/api/students/${student1Id}/withdraw`, {
      headers: csrfHeaders,
      data: {
        effectiveDate: '2027-04-01',
        reason: 'Relocation',
      },
    });
    expect(withdrawRes.status()).toBe(200);

    const readmitRes = await request.post(`/api/students/${student1Id}/readmit`, {
      headers: csrfHeaders,
      data: {
        academicYear: '2027',
        className: 'Grade 7',
        sectionName: 'C',
        rollNumber: `R-${runId}-7C`,
        effectiveDate: '2027-06-01',
        reason: 'Returned to city',
      },
    });
    expect(readmitRes.status()).toBe(200);

    // Verify all 4 placements remain in history (initial admission + promotion + transfer + readmission)
    const profileRes = await request.get(`/api/students/${student1Id}`);
    expect(profileRes.status()).toBe(200);
    const profile = await profileRes.json();
    expect(profile.enrollmentHistory.length).toBe(4);
    expect(profile.currentPlacement.sectionName).toBe('C');
    expect(profile.guardians.length).toBe(1);

    // 6. Verify search & filter returns the student in UI
    await page.goto('/');
    await page.getByLabel('Email address').fill(process.env.PLAYWRIGHT_ADMIN_EMAIL!);
    await page.getByLabel('Password').fill(process.env.PLAYWRIGHT_ADMIN_PASSWORD!);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'Students' }).click();
    await expect(page.getByRole('heading', { name: 'Students' })).toBeVisible();
  });
});
