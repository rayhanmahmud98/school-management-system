-- Module 9: Transport Management (Vehicles, Routes, Stops, Assignments & Maintenance).
-- Additive, versioned, idempotent migration preserving all prior module data.

INSERT INTO permissions (code, module, display_name, description) VALUES
  ('transport.vehicles.manage', 'Transport', 'Manage vehicles', 'Register, update, and retire school transport vehicles and crew.'),
  ('transport.routes.manage', 'Transport', 'Manage routes & stops', 'Configure transport routes, pickup/drop stops, and fee rates.'),
  ('transport.assignments.manage', 'Transport', 'Manage passenger assignments', 'Assign students and staff to routes and stops with capacity checks.'),
  ('transport.maintenance.manage', 'Transport', 'Manage maintenance logs', 'Record vehicle inspections, servicing, and maintenance expenses.'),
  ('transport.reports.read', 'Transport', 'View transport reports', 'Access route occupancy, vehicle utilization, and maintenance cost reports.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT 'admin', code FROM permissions WHERE module = 'Transport'
ON CONFLICT (role_code, permission_code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('principal', 'transport.read'),
  ('principal', 'transport.reports.read'),
  ('staff', 'transport.read'),
  ('staff', 'transport.assignments.manage'),
  ('staff', 'transport.maintenance.manage'),
  ('staff', 'transport.reports.read'),
  ('student', 'transport.read'),
  ('parent', 'transport.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS transport_vehicles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_code TEXT NOT NULL,
  registration_number TEXT NOT NULL,
  vehicle_type TEXT NOT NULL DEFAULT 'bus' CHECK (vehicle_type IN ('bus', 'van', 'minibus', 'car', 'other')),
  seating_capacity INTEGER NOT NULL CHECK (seating_capacity BETWEEN 1 AND 120),
  make_model TEXT,
  driver_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  driver_name TEXT,
  driver_phone TEXT,
  helper_name TEXT,
  helper_phone TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'inactive')),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_transport_vehicles_code_lower ON transport_vehicles (LOWER(vehicle_code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_transport_vehicles_reg_lower ON transport_vehicles (LOWER(registration_number));

CREATE TABLE IF NOT EXISTS transport_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  route_code TEXT NOT NULL,
  name TEXT NOT NULL,
  start_point TEXT NOT NULL,
  end_point TEXT NOT NULL,
  distance_km NUMERIC(8, 2) CHECK (distance_km IS NULL OR distance_km >= 0),
  vehicle_id UUID REFERENCES transport_vehicles(id) ON DELETE SET NULL,
  morning_departure TIME,
  afternoon_departure TIME,
  monthly_fee NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (monthly_fee >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_transport_routes_code_lower ON transport_routes (LOWER(route_code));

CREATE TABLE IF NOT EXISTS transport_route_stops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id UUID NOT NULL REFERENCES transport_routes(id) ON DELETE CASCADE,
  stop_name TEXT NOT NULL,
  stop_order SMALLINT NOT NULL CHECK (stop_order >= 1),
  pickup_time TIME,
  drop_time TIME,
  fee_override NUMERIC(12, 2) CHECK (fee_override IS NULL OR fee_override >= 0),
  landmark TEXT,
  CONSTRAINT transport_stop_unique_order UNIQUE (route_id, stop_order)
);

CREATE TABLE IF NOT EXISTS transport_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  passenger_type TEXT NOT NULL CHECK (passenger_type IN ('student', 'staff')),
  student_id UUID REFERENCES students(id) ON DELETE RESTRICT,
  staff_id UUID REFERENCES staff_members(id) ON DELETE RESTRICT,
  route_id UUID NOT NULL REFERENCES transport_routes(id) ON DELETE RESTRICT,
  stop_id UUID REFERENCES transport_route_stops(id) ON DELETE SET NULL,
  academic_year_id UUID REFERENCES academic_years(id) ON DELETE RESTRICT,
  monthly_fee_snapshot NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (monthly_fee_snapshot >= 0),
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  effective_to DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT transport_assignment_passenger_xor CHECK (
    (passenger_type = 'student' AND student_id IS NOT NULL AND staff_id IS NULL) OR
    (passenger_type = 'staff' AND staff_id IS NOT NULL AND student_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_transport_active_student
  ON transport_assignments (student_id)
  WHERE status = 'active' AND student_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_transport_active_staff
  ON transport_assignments (staff_id)
  WHERE status = 'active' AND staff_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS transport_maintenance_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id UUID NOT NULL REFERENCES transport_vehicles(id) ON DELETE RESTRICT,
  maintenance_date DATE NOT NULL DEFAULT CURRENT_DATE,
  maintenance_type TEXT NOT NULL CHECK (maintenance_type IN ('service', 'repair', 'inspection', 'fuel', 'insurance', 'other')),
  odometer_km INTEGER CHECK (odometer_km IS NULL OR odometer_km >= 0),
  cost NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  vendor TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
