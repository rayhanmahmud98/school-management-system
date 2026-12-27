import { z } from 'zod';

export const VEHICLE_TYPES = ['bus', 'van', 'minibus', 'car', 'other'] as const;
export const VEHICLE_STATUSES = ['active', 'maintenance', 'inactive'] as const;
export const MAINTENANCE_TYPES = ['service', 'repair', 'inspection', 'fuel', 'insurance', 'other'] as const;

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

const optionalTime = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => (v && v.length > 0 ? v.slice(0, 5) : null));

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalUuid = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => (v && v.length > 0 ? v : null));

export const createVehicleSchema = z.object({
  vehicleCode: z.string().trim().min(2).max(30),
  registrationNumber: z.string().trim().min(2).max(40),
  vehicleType: z.enum(VEHICLE_TYPES).default('bus'),
  seatingCapacity: z.coerce.number().int().min(1).max(120),
  makeModel: optionalTrimmed(80),
  driverStaffId: optionalUuid,
  driverName: optionalTrimmed(120),
  driverPhone: optionalTrimmed(40),
  helperName: optionalTrimmed(120),
  helperPhone: optionalTrimmed(40),
  status: z.enum(VEHICLE_STATUSES).default('active'),
  notes: optionalTrimmed(300),
});

export const createRouteSchema = z.object({
  routeCode: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(100),
  startPoint: z.string().trim().min(2).max(120),
  endPoint: z.string().trim().min(2).max(120),
  distanceKm: z.coerce.number().min(0).max(500).optional().nullable(),
  vehicleId: optionalUuid,
  morningDeparture: optionalTime,
  afternoonDeparture: optionalTime,
  monthlyFee: z.coerce.number().min(0).max(100000).default(0),
  notes: optionalTrimmed(300),
});

export const createStopSchema = z.object({
  routeId: z.string().uuid(),
  stopName: z.string().trim().min(2).max(120),
  stopOrder: z.coerce.number().int().min(1).max(100),
  pickupTime: optionalTime,
  dropTime: optionalTime,
  feeOverride: z.coerce.number().min(0).max(100000).optional().nullable(),
  landmark: optionalTrimmed(120),
});

export const createTransportAssignmentSchema = z
  .object({
    passengerType: z.enum(['student', 'staff']),
    studentId: optionalUuid,
    staffId: optionalUuid,
    routeId: z.string().uuid(),
    stopId: optionalUuid,
    academicYearId: optionalUuid,
    effectiveFrom: isoDateSchema,
    notes: optionalTrimmed(300),
  })
  .refine(
    (d) =>
      (d.passengerType === 'student' && Boolean(d.studentId) && !d.staffId) ||
      (d.passengerType === 'staff' && Boolean(d.staffId) && !d.studentId),
    { message: 'Select exactly one student or staff passenger.' },
  );

export const createMaintenanceSchema = z.object({
  vehicleId: z.string().uuid(),
  maintenanceDate: isoDateSchema,
  maintenanceType: z.enum(MAINTENANCE_TYPES),
  odometerKm: z.coerce.number().int().min(0).max(5000000).optional().nullable(),
  cost: z.coerce.number().min(0).max(10000000).default(0),
  vendor: optionalTrimmed(120),
  notes: optionalTrimmed(400),
});
