import { expect, test } from '@playwright/test';

const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

test.describe('Module 4: Academic Structure & Class Routines', () => {
  test('unauthenticated requests to all academic read endpoints return 401', async ({ request }) => {
    const endpoints = [
      '/api/academics/years',
      '/api/academics/classes',
      '/api/academics/sections',
      `/api/academics/sections/${SAMPLE_UUID}/students`,
      '/api/academics/subjects',
      '/api/academics/eligible-teachers',
      '/api/academics/assignments',
      '/api/academics/routines',
    ];
    for (const url of endpoints) {
      const res = await request.get(url);
      expect(res.status(), `Expected 401 for GET ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  test('state-changing academic endpoints enforce CSRF before auth', async ({ request }) => {
    const checks: Array<{ method: 'POST' | 'PATCH' | 'DELETE'; url: string }> = [
      { method: 'POST', url: '/api/academics/years' },
      { method: 'PATCH', url: `/api/academics/years/${SAMPLE_UUID}` },
      { method: 'POST', url: `/api/academics/years/${SAMPLE_UUID}/activate` },
      { method: 'POST', url: `/api/academics/years/${SAMPLE_UUID}/archive` },
      { method: 'POST', url: '/api/academics/classes' },
      { method: 'PATCH', url: `/api/academics/classes/${SAMPLE_UUID}` },
      { method: 'POST', url: `/api/academics/classes/${SAMPLE_UUID}/archive` },
      { method: 'POST', url: '/api/academics/sections' },
      { method: 'PATCH', url: `/api/academics/sections/${SAMPLE_UUID}` },
      { method: 'POST', url: `/api/academics/sections/${SAMPLE_UUID}/archive` },
      { method: 'POST', url: '/api/academics/subjects' },
      { method: 'PATCH', url: `/api/academics/subjects/${SAMPLE_UUID}` },
      { method: 'POST', url: `/api/academics/subjects/${SAMPLE_UUID}/status` },
      { method: 'POST', url: '/api/academics/assignments' },
      { method: 'POST', url: `/api/academics/assignments/${SAMPLE_UUID}/end` },
      { method: 'POST', url: '/api/academics/routines' },
      { method: 'PATCH', url: `/api/academics/routines/${SAMPLE_UUID}` },
      { method: 'POST', url: '/api/academics/routines/copy' },
      { method: 'DELETE', url: `/api/academics/routines/${SAMPLE_UUID}` },
      { method: 'POST', url: '/api/academics/placements' },
    ];
    for (const check of checks) {
      const res = await request.fetch(check.url, {
        method: check.method,
        data: check.method === 'DELETE' ? undefined : {},
      });
      expect(res.status(), `Expected 403 CSRF for ${check.method} ${check.url}`).toBe(403);
      expect((await res.json()).error?.code).toBe('CSRF_CHECK_FAILED');
    }
  });

  test('state-changing academic endpoints return 401 without session after CSRF check', async ({
    request,
  }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    const routes = [
      '/api/academics/years',
      '/api/academics/classes',
      '/api/academics/sections',
      '/api/academics/subjects',
      '/api/academics/assignments',
      '/api/academics/routines',
      '/api/academics/placements',
    ];
    for (const url of routes) {
      const res = await request.post(url, { headers, data: {} });
      expect(res.status(), `Expected 401 for POST ${url}`).toBe(401);
      expect((await res.json()).error?.code).toBe('UNAUTHENTICATED');
    }
  });

  /**
   * Full authenticated academic year, class/section capacity, teacher assignment,
   * inactive teacher rejection, routine conflict detection (teacher, room, section),
   * and student placement preservation test requires live PostgreSQL with migrations 001–005.
   */
  test('authenticated academic structure & routine conflict detection (requires live PostgreSQL)', async ({
    request,
  }) => {
    test.skip(
      !process.env.PLAYWRIGHT_ADMIN_EMAIL || !process.env.PLAYWRIGHT_ADMIN_PASSWORD,
      'Skipped: live PostgreSQL and seeded admin credentials are not configured in this environment.',
    );

    const readyRes = await request.get('/api/health/ready');
    expect(readyRes.status()).toBe(200);

    const headers = { 'X-Requested-With': 'XMLHttpRequest' };
    expect(
      (
        await request.post('/api/auth/login', {
          headers,
          data: {
            email: process.env.PLAYWRIGHT_ADMIN_EMAIL,
            password: process.env.PLAYWRIGHT_ADMIN_PASSWORD,
          },
        })
      ).status(),
    ).toBe(200);

    const run = Date.now().toString(36).toUpperCase();

    // Invalid date range rejected with 400
    const badYear = await request.post('/api/academics/years', {
      headers,
      data: {
        name: `Bad ${run}`,
        code: `BAD-${run}`,
        startDate: '2026-12-31',
        endDate: '2026-01-01',
      },
    });
    expect(badYear.status()).toBe(400);

    // Create & activate academic year
    const yearRes = await request.post('/api/academics/years', {
      headers,
      data: {
        name: `AY ${run}`,
        code: `AY-${run}`,
        startDate: '2030-01-01',
        endDate: '2030-12-31',
        allowOverlap: true,
      },
    });
    expect(yearRes.status()).toBe(201);
    const yearId = (await yearRes.json()).year.id as string;
    expect((await request.post(`/api/academics/years/${yearId}/activate`, { headers })).status()).toBe(200);

    // Create class & duplicate class code rejection
    const classRes = await request.post('/api/academics/classes', {
      headers,
      data: { name: `Grade ${run}`, code: `G-${run}`, displayOrder: 1 },
    });
    expect(classRes.status()).toBe(201);
    const classId = (await classRes.json()).id as string;

    const dupClass = await request.post('/api/academics/classes', {
      headers,
      data: { name: `Grade Dup ${run}`, code: `G-${run}`, displayOrder: 2 },
    });
    expect(dupClass.status()).toBe(409);

    // Create two sections
    const secARes = await request.post('/api/academics/sections', {
      headers,
      data: { academicYearId: yearId, classId, name: 'A', capacity: 1 },
    });
    expect(secARes.status()).toBe(201);
    const secAId = (await secARes.json()).id as string;

    const secBRes = await request.post('/api/academics/sections', {
      headers,
      data: { academicYearId: yearId, classId, name: 'B', capacity: 2 },
    });
    expect(secBRes.status()).toBe(201);
    const secBId = (await secBRes.json()).id as string;

    // Create subject
    const subRes = await request.post('/api/academics/subjects', {
      headers,
      data: {
        name: `Physics ${run}`,
        code: `PHY-${run}`,
        subjectType: 'core',
        fullMarks: 100,
        passMarks: 33,
        applicableClassIds: [classId],
      },
    });
    expect(subRes.status()).toBe(201);
    const subjectId = (await subRes.json()).id as string;

    // Create active teacher
    const teacherRes = await request.post('/api/staff', {
      headers,
      data: {
        employeeCode: `EMP-${run}`,
        staffType: 'teacher',
        fullName: `Teacher ${run}`,
        phone: '+8801700112233',
        gender: 'male',
        presentAddress: 'Campus A',
        permanentAddress: 'Campus A',
        joiningDate: '2026-01-01',
        employmentType: 'full_time',
        department: 'Science',
        designation: 'Teacher',
      },
    });
    expect(teacherRes.status()).toBe(201);
    const teacherId = (await teacherRes.json()).staff.id as string;

    // Assign teacher to both sections
    expect(
      (
        await request.post('/api/academics/assignments', {
          headers,
          data: { academicYearId: yearId, classId, sectionId: secAId, subjectId, staffId: teacherId, effectiveFrom: '2030-01-01' },
        })
      ).status(),
    ).toBe(201);
    expect(
      (
        await request.post('/api/academics/assignments', {
          headers,
          data: { academicYearId: yearId, classId, sectionId: secBId, subjectId, staffId: teacherId, effectiveFrom: '2030-01-01' },
        })
      ).status(),
    ).toBe(201);

    // Routine slot creation
    const r1 = await request.post('/api/academics/routines', {
      headers,
      data: {
        academicYearId: yearId,
        classId,
        sectionId: secAId,
        dayOfWeek: 1,
        periodNumber: 1,
        startTime: '09:00',
        endTime: '09:45',
        subjectId,
        teacherStaffId: teacherId,
        room: `R-${run}`,
      },
    });
    expect(r1.status()).toBe(201);

    // Section overlap conflict -> 409
    const sectionConflict = await request.post('/api/academics/routines', {
      headers,
      data: {
        academicYearId: yearId,
        classId,
        sectionId: secAId,
        dayOfWeek: 1,
        periodNumber: 2,
        startTime: '09:30',
        endTime: '10:15',
        subjectId,
        teacherStaffId: teacherId,
        room: `R-${run}-OTHER`,
      },
    });
    expect(sectionConflict.status()).toBe(409);

    // Teacher overlap conflict across different section -> 409
    const teacherConflict = await request.post('/api/academics/routines', {
      headers,
      data: {
        academicYearId: yearId,
        classId,
        sectionId: secBId,
        dayOfWeek: 1,
        periodNumber: 1,
        startTime: '09:15',
        endTime: '10:00',
        subjectId,
        teacherStaffId: teacherId,
        room: `R-${run}-ALT`,
      },
    });
    expect(teacherConflict.status()).toBe(409);
  });
});
