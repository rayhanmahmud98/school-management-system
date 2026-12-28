import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  createMaintenanceSchema,
  createRouteSchema,
  createStopSchema,
  createTransportAssignmentSchema,
  createVehicleSchema,
} from '../../shared/schemas/transport.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

export const transportRouter = Router();

transportRouter.use(requireAuth);

function getMeta(req: Request) {
  return {
    actorUserId: req.auth!.user.id,
    ipAddress: typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null,
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].trim().slice(0, 512)
        : null,
  };
}

function buildOwnershipClause(role: string, paramIdx: number): string | null {
  if (role === 'student') {
    return `EXISTS (SELECT 1 FROM students st WHERE st.id = a.student_id AND st.user_id = $${paramIdx})`;
  }
  if (role === 'parent') {
    return `EXISTS (
      SELECT 1 FROM student_guardians sg
      INNER JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = a.student_id AND g.user_id = $${paramIdx}
    )`;
  }
  return null;
}

// Vehicles
transportRouter.get('/vehicles', requirePermission('transport.read'), async (_req, res) => {
  const rows = await query(
    `SELECT v.id, v.vehicle_code, v.registration_number, v.vehicle_type, v.seating_capacity,
            v.make_model, v.driver_name, v.driver_phone, v.helper_name, v.status,
            sf.full_name AS driver_staff_name
     FROM transport_vehicles v
     LEFT JOIN staff_members sf ON sf.id = v.driver_staff_id
     ORDER BY LOWER(v.vehicle_code) ASC`,
  );
  res.status(200).json({ items: rows.rows });
});

transportRouter.post('/vehicles', requirePermission('transport.vehicles.manage'), validate({ body: createVehicleSchema }), async (req, res) => {
  const meta = getMeta(req);
  const id = await withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO transport_vehicles (
         vehicle_code, registration_number, vehicle_type, seating_capacity, make_model,
         driver_staff_id, driver_name, driver_phone, helper_name, helper_phone, status, notes, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [
        req.body.vehicleCode,
        req.body.registrationNumber,
        req.body.vehicleType,
        req.body.seatingCapacity,
        req.body.makeModel,
        req.body.driverStaffId,
        req.body.driverName,
        req.body.driverPhone,
        req.body.helperName,
        req.body.helperPhone,
        req.body.status,
        req.body.notes,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'transport_vehicle_created',
      targetType: 'transport_vehicle',
      targetId: ins.rows[0]!.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { vehicleCode: req.body.vehicleCode, capacity: req.body.seatingCapacity },
    });
    return ins.rows[0]!.id;
  });
  res.status(201).json({ id });
});

// Routes & Stops
transportRouter.get('/routes', requirePermission('transport.read'), async (_req, res) => {
  const routesRes = await query(
    `SELECT r.id, r.route_code, r.name, r.start_point, r.end_point, r.distance_km,
            r.morning_departure::text, r.afternoon_departure::text, r.monthly_fee, r.status,
            v.id AS vehicle_id, v.vehicle_code, v.seating_capacity,
            (SELECT COUNT(*)::int FROM transport_assignments a WHERE a.route_id = r.id AND a.status = 'active') AS assigned_count
     FROM transport_routes r
     LEFT JOIN transport_vehicles v ON v.id = r.vehicle_id
     WHERE r.status = 'active'
     ORDER BY LOWER(r.route_code) ASC`,
  );
  const stopsRes = await query(
    `SELECT id, route_id, stop_name, stop_order, pickup_time::text, drop_time::text, fee_override, landmark
     FROM transport_route_stops ORDER BY stop_order ASC`,
  );
  const stopMap = new Map<string, typeof stopsRes.rows>();
  for (const s of stopsRes.rows) {
    const arr = stopMap.get(s.route_id as string) ?? [];
    arr.push(s);
    stopMap.set(s.route_id as string, arr);
  }
  res.status(200).json({
    items: routesRes.rows.map((r) => ({ ...r, stops: stopMap.get(r.id as string) ?? [] })),
  });
});

transportRouter.post('/routes', requirePermission('transport.routes.manage'), validate({ body: createRouteSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO transport_routes (
       route_code, name, start_point, end_point, distance_km, vehicle_id,
       morning_departure, afternoon_departure, monthly_fee, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::time,$8::time,$9,$10,$11) RETURNING id`,
    [
      req.body.routeCode,
      req.body.name,
      req.body.startPoint,
      req.body.endPoint,
      req.body.distanceKm ?? null,
      req.body.vehicleId,
      req.body.morningDeparture,
      req.body.afternoonDeparture,
      req.body.monthlyFee,
      req.body.notes,
      req.auth!.user.id,
    ],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

transportRouter.post('/stops', requirePermission('transport.routes.manage'), validate({ body: createStopSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO transport_route_stops (route_id, stop_name, stop_order, pickup_time, drop_time, fee_override, landmark)
     VALUES ($1,$2,$3,$4::time,$5::time,$6,$7) RETURNING id`,
    [
      req.body.routeId,
      req.body.stopName,
      req.body.stopOrder,
      req.body.pickupTime,
      req.body.dropTime,
      req.body.feeOverride ?? null,
      req.body.landmark,
    ],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

// Passenger Assignments (capacity checked with row lock + student/parent privacy scoping)
transportRouter.get('/assignments', requirePermission('transport.read'), async (req, res) => {
  const role = req.auth!.user.role;
  const params: unknown[] = [];
  const ownership = buildOwnershipClause(role, 1);
  let whereSql = `WHERE a.status = 'active'`;
  if (ownership) {
    params.push(req.auth!.user.id);
    whereSql += ` AND ${ownership}`;
  }
  const rows = await query(
    `SELECT a.id, a.passenger_type, st.full_name AS student_name, st.student_code,
            sf.full_name AS staff_name, sf.employee_code,
            r.route_code, r.name AS route_name, s.stop_name,
            a.monthly_fee_snapshot, a.effective_from::text, a.status
     FROM transport_assignments a
     INNER JOIN transport_routes r ON r.id = a.route_id
     LEFT JOIN transport_route_stops s ON s.id = a.stop_id
     LEFT JOIN students st ON st.id = a.student_id
     LEFT JOIN staff_members sf ON sf.id = a.staff_id
     ${whereSql}
     ORDER BY LOWER(r.route_code) ASC, a.effective_from DESC`,
    params,
  );
  res.status(200).json({ items: rows.rows });
});

transportRouter.post('/assignments', requirePermission('transport.assignments.manage'), validate({ body: createTransportAssignmentSchema }), async (req, res) => {
  const meta = getMeta(req);
  const id = await withTransaction(async (client) => {
    const routeLookup = await client.query<{ id: string; vehicle_id: string | null; status: string }>(
      `SELECT id, vehicle_id, status FROM transport_routes WHERE id = $1`,
      [req.body.routeId],
    );
    const routeMeta = routeLookup.rows[0];
    if (!routeMeta || routeMeta.status !== 'active') {
      throw new AppError(404, 'ROUTE_NOT_FOUND', 'Active transport route not found.');
    }

    let veh: { seating_capacity: number; status: string } | undefined;
    if (routeMeta.vehicle_id) {
      // Lock vehicle first so concurrent assignments across routes sharing the same vehicle serialize consistently.
      const vehRes = await client.query<{ seating_capacity: number; status: string }>(
        `SELECT seating_capacity, status FROM transport_vehicles WHERE id = $1 FOR UPDATE`,
        [routeMeta.vehicle_id],
      );
      veh = vehRes.rows[0];
    }

    const routeRes = await client.query<{ id: string; vehicle_id: string | null; monthly_fee: string; status: string }>(
      `SELECT id, vehicle_id, monthly_fee, status FROM transport_routes WHERE id = $1 FOR UPDATE`,
      [req.body.routeId],
    );
    const route = routeRes.rows[0];
    if (!route || route.status !== 'active') {
      throw new AppError(404, 'ROUTE_NOT_FOUND', 'Active transport route not found.');
    }

    if (route.vehicle_id) {
      if (!veh || route.vehicle_id !== routeMeta.vehicle_id) {
        const vehRes = await client.query<{ seating_capacity: number; status: string }>(
          `SELECT seating_capacity, status FROM transport_vehicles WHERE id = $1 FOR UPDATE`,
          [route.vehicle_id],
        );
        veh = vehRes.rows[0];
      }
      if (veh && veh.status === 'active') {
        const cntRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM transport_assignments a
           INNER JOIN transport_routes r ON r.id = a.route_id
           WHERE r.vehicle_id = $1 AND r.status = 'active' AND a.status = 'active'`,
          [route.vehicle_id],
        );
        if ((cntRes.rows[0]?.cnt ?? 0) >= veh.seating_capacity) {
          throw new AppError(
            409,
            'VEHICLE_CAPACITY_EXCEEDED',
            `Route vehicle has reached its seating capacity (${veh.seating_capacity}).`,
          );
        }
      }
    }

    let feeSnapshot = Number(route.monthly_fee);
    if (req.body.stopId) {
      const stopRes = await client.query<{ fee_override: string | null; route_id: string }>(
        `SELECT fee_override, route_id FROM transport_route_stops WHERE id = $1`,
        [req.body.stopId],
      );
      if (!stopRes.rows[0] || stopRes.rows[0].route_id !== route.id) {
        throw new AppError(400, 'INVALID_STOP', 'Selected stop does not belong to this route.');
      }
      if (stopRes.rows[0].fee_override !== null) {
        feeSnapshot = Number(stopRes.rows[0].fee_override);
      }
    }

    const ins = await client.query<{ id: string }>(
      `INSERT INTO transport_assignments (
         passenger_type, student_id, staff_id, route_id, stop_id, academic_year_id,
         monthly_fee_snapshot, effective_from, notes, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10) RETURNING id`,
      [
        req.body.passengerType,
        req.body.studentId,
        req.body.staffId,
        route.id,
        req.body.stopId,
        req.body.academicYearId,
        feeSnapshot,
        req.body.effectiveFrom,
        req.body.notes,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'transport_passenger_assigned',
      targetType: 'transport_assignment',
      targetId: ins.rows[0]!.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { routeId: route.id, passengerType: req.body.passengerType },
    });
    return ins.rows[0]!.id;
  });
  res.status(201).json({ id });
});

transportRouter.post('/assignments/:id/end', requirePermission('transport.assignments.manage'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const upd = await query(
    `UPDATE transport_assignments SET status = 'ended', effective_to = CURRENT_DATE, updated_at = NOW()
     WHERE id = $1 AND status = 'active'`,
    [id],
  );
  if ((upd.rowCount ?? 0) === 0) throw new AppError(404, 'ASSIGNMENT_NOT_FOUND', 'Active assignment not found.');
  res.status(200).json({ success: true });
});

// Maintenance logs & reports
transportRouter.get('/maintenance', requirePermission('transport.read'), async (_req, res) => {
  const rows = await query(
    `SELECT m.id, v.vehicle_code, v.registration_number, m.maintenance_date::text,
            m.maintenance_type, m.odometer_km, m.cost, m.vendor, m.notes
     FROM transport_maintenance_logs m
     INNER JOIN transport_vehicles v ON v.id = m.vehicle_id
     ORDER BY m.maintenance_date DESC, m.created_at DESC
     LIMIT 100`,
  );
  res.status(200).json({ items: rows.rows });
});

transportRouter.post('/maintenance', requirePermission('transport.maintenance.manage'), validate({ body: createMaintenanceSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO transport_maintenance_logs (vehicle_id, maintenance_date, maintenance_type, odometer_km, cost, vendor, notes, recorded_by)
     VALUES ($1,$2::date,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      req.body.vehicleId,
      req.body.maintenanceDate,
      req.body.maintenanceType,
      req.body.odometerKm ?? null,
      req.body.cost,
      req.body.vendor,
      req.body.notes,
      req.auth!.user.id,
    ],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

transportRouter.get('/reports/summary', requirePermission('transport.reports.read'), async (_req, res) => {
  const stats = await query<{
    vehicle_count: number;
    route_count: number;
    active_passengers: number;
    total_maintenance_cost: string;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM transport_vehicles WHERE status = 'active') AS vehicle_count,
       (SELECT COUNT(*)::int FROM transport_routes WHERE status = 'active') AS route_count,
       (SELECT COUNT(*)::int FROM transport_assignments WHERE status = 'active') AS active_passengers,
       (SELECT COALESCE(SUM(cost), 0)::text FROM transport_maintenance_logs) AS total_maintenance_cost`,
  );
  const s = stats.rows[0]!;
  res.status(200).json({
    vehicleCount: s.vehicle_count,
    routeCount: s.route_count,
    activePassengers: s.active_passengers,
    totalMaintenanceCost: Number(s.total_maintenance_cost),
  });
});
