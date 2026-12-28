import { useCallback, useEffect, useState } from 'react';
import { Bus, MapPin, Wrench } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { MAINTENANCE_TYPES, VEHICLE_TYPES } from '../../../shared/schemas/transport.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

type TransportTab = 'routes' | 'vehicles' | 'assignments' | 'maintenance' | 'reports';

interface TransportViewProps {
  currentUser: AuthenticatedUser;
}

interface VehicleItem {
  id: string;
  vehicle_code: string;
  registration_number: string;
  vehicle_type: string;
  seating_capacity: number;
  make_model: string | null;
  driver_name: string | null;
  driver_phone: string | null;
  driver_staff_name: string | null;
  status: string;
}

interface RouteItem {
  id: string;
  route_code: string;
  name: string;
  start_point: string;
  end_point: string;
  monthly_fee: string;
  vehicle_code: string | null;
  seating_capacity: number | null;
  assigned_count: number;
  stops: Array<{
    id: string;
    stop_name: string;
    stop_order: number;
    pickup_time: string | null;
    drop_time: string | null;
    fee_override: string | null;
  }>;
}

interface AssignmentItem {
  id: string;
  passenger_type: string;
  student_name: string | null;
  staff_name: string | null;
  route_code: string;
  route_name: string;
  stop_name: string | null;
  monthly_fee_snapshot: string;
  effective_from: string;
}

interface MaintenanceItem {
  id: string;
  vehicle_code: string;
  registration_number: string;
  maintenance_date: string;
  maintenance_type: string;
  odometer_km: number | null;
  cost: string;
  vendor: string | null;
  notes: string | null;
}

function labelize(v: string): string {
  return v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function TransportView({ currentUser }: TransportViewProps) {
  const today = new Date().toISOString().slice(0, 10);
  const isStudentOrParent = currentUser.role === 'student' || currentUser.role === 'parent';

  const [tab, setTab] = useState<TransportTab>(isStudentOrParent ? 'assignments' : 'routes');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [vehicles, setVehicles] = useState<VehicleItem[]>([]);
  const [routes, setRoutes] = useState<RouteItem[]>([]);
  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceItem[]>([]);
  const [report, setReport] = useState<{
    vehicleCount: number;
    routeCount: number;
    activePassengers: number;
    totalMaintenanceCost: number;
  } | null>(null);

  const [students, setStudents] = useState<Array<{ id: string; fullName: string; studentCode: string }>>([]);
  const [staff, setStaff] = useState<Array<{ id: string; fullName: string; employeeCode: string }>>([]);
  const [confirmEndId, setConfirmEndId] = useState<string | null>(null);

  // Vehicle form
  const [vCode, setVCode] = useState('');
  const [vReg, setVReg] = useState('');
  const [vType, setVType] = useState<(typeof VEHICLE_TYPES)[number]>('bus');
  const [vCap, setVCap] = useState(40);
  const [vDriver, setVDriver] = useState('');
  const [vPhone, setVPhone] = useState('');

  // Route form
  const [rCode, setRCode] = useState('');
  const [rName, setRName] = useState('');
  const [rStart, setRStart] = useState('');
  const [rEnd, setREnd] = useState('');
  const [rVehId, setRVehId] = useState('');
  const [rFee, setRFee] = useState('0');

  // Stop form
  const [stRouteId, setStRouteId] = useState('');
  const [stName, setStName] = useState('');
  const [stOrder, setStOrder] = useState(1);

  // Assignment form
  const [asType, setAsType] = useState<'student' | 'staff'>('student');
  const [asStudentId, setAsStudentId] = useState('');
  const [asStaffId, setAsStaffId] = useState('');
  const [asRouteId, setAsRouteId] = useState('');
  const [asStopId, setAsStopId] = useState('');

  // Maintenance form
  const [mVehId, setMVehId] = useState('');
  const [mDate, setMDate] = useState(today);
  const [mType, setMType] = useState<(typeof MAINTENANCE_TYPES)[number]>('service');
  const [mCost, setMCost] = useState('');
  const [mVendor, setMVendor] = useState('');

  const canVehicles = can(currentUser, 'transport.vehicles.manage');
  const canRoutes = can(currentUser, 'transport.routes.manage');
  const canAssign = can(currentUser, 'transport.assignments.manage');
  const canMaint = can(currentUser, 'transport.maintenance.manage');
  const canReports = can(currentUser, 'transport.reports.read');

  const loadAll = useCallback(async () => {
    try {
      const [vRes, rRes, aRes] = await Promise.all([
        apiRequest<{ items: VehicleItem[] }>('/api/transport/vehicles'),
        apiRequest<{ items: RouteItem[] }>('/api/transport/routes'),
        apiRequest<{ items: AssignmentItem[] }>('/api/transport/assignments'),
      ]);
      setVehicles(vRes.items);
      setRoutes(rRes.items);
      setAssignments(aRes.items);
      if (!isStudentOrParent) {
        const mRes = await apiRequest<{ items: MaintenanceItem[] }>('/api/transport/maintenance');
        setMaintenance(mRes.items);
      }
      if (canReports) {
        setReport(await apiRequest('/api/transport/reports/summary'));
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load transport data.');
    }
  }, [isStudentOrParent, canReports]);

  useEffect(() => {
    void loadAll();
    if (!isStudentOrParent) {
      if (can(currentUser, 'students.read')) {
        void apiRequest<{ items: Array<{ id: string; fullName: string; studentCode: string }> }>(
          '/api/students?pageSize=100',
        )
          .then((r) => setStudents(r.items))
          .catch(() => {});
      }
      if (can(currentUser, 'staff.read')) {
        void apiRequest<{ items: Array<{ id: string; fullName: string; employeeCode: string }> }>(
          '/api/staff?pageSize=100',
        )
          .then((r) => setStaff(r.items))
          .catch(() => {});
      }
    }
  }, [currentUser, isStudentOrParent, loadAll]);

  const selectedRoute = routes.find((r) => r.id === asRouteId);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Transport management</h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Fleet vehicles, routes, stops, capacity-checked passenger assignments, and maintenance logs.
        </p>
      </div>

      <div className="border-b border-slate-200 flex overflow-x-auto gap-6">
        {(
          [
            { key: 'routes', label: 'Routes & stops' },
            ...(!isStudentOrParent ? [{ key: 'vehicles', label: 'Vehicles' }] : []),
            { key: 'assignments', label: isStudentOrParent ? 'My transport' : 'Passengers' },
            ...(!isStudentOrParent ? [{ key: 'maintenance', label: 'Maintenance' }] : []),
            ...(canReports ? [{ key: 'reports', label: 'Reports' }] : []),
          ] as Array<{ key: TransportTab; label: string }>
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === t.key
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">{error}</div>}
      {notice && <div className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">{notice}</div>}

      {tab === 'routes' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {routes.length === 0 ? (
              <p className="text-sm text-slate-500">No transport routes configured yet.</p>
            ) : (
              routes.map((r) => (
                <article key={r.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                        <MapPin className="h-4 w-4 text-blue-700" aria-hidden="true" />
                        {r.name}
                      </p>
                      <p className="text-xs font-mono text-slate-500">
                        {r.route_code} · {r.start_point} → {r.end_point}
                      </p>
                    </div>
                    <span className="font-mono text-xs tabular-nums text-slate-700">
                      {r.assigned_count}/{r.seating_capacity ?? '∞'} seats
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    Vehicle: {r.vehicle_code ?? 'Unassigned'} · Monthly fee: {Number(r.monthly_fee).toFixed(2)}
                  </p>
                  {r.stops.length > 0 && (
                    <p className="text-xs text-slate-500 pt-1 border-t border-slate-100">
                      Stops: {r.stops.map((s) => `${s.stop_order}. ${s.stop_name}`).join(' · ')}
                    </p>
                  )}
                </article>
              ))
            )}
          </div>

          {canRoutes && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setError(null);
                  void apiRequest('/api/transport/routes', {
                    method: 'POST',
                    body: JSON.stringify({
                      routeCode: rCode,
                      name: rName,
                      startPoint: rStart,
                      endPoint: rEnd,
                      vehicleId: rVehId || null,
                      monthlyFee: Number(rFee),
                    }),
                  })
                    .then(() => {
                      setNotice('Route created.');
                      setRCode('');
                      setRName('');
                      return loadAll();
                    })
                    .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Failed to create route.'));
                }}
                className="bg-white border border-slate-200 rounded-lg p-5 space-y-2"
              >
                <p className="text-sm font-semibold text-slate-900">Create route</p>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <input required value={rCode} onChange={(e) => setRCode(e.target.value)} placeholder="RT-01" className="px-2.5 py-2 font-mono border border-slate-300 rounded-md" />
                  <input required value={rName} onChange={(e) => setRName(e.target.value)} placeholder="North Campus Loop" className="px-2.5 py-2 border border-slate-300 rounded-md" />
                  <input required value={rStart} onChange={(e) => setRStart(e.target.value)} placeholder="Start point" className="px-2.5 py-2 border border-slate-300 rounded-md" />
                  <input required value={rEnd} onChange={(e) => setREnd(e.target.value)} placeholder="End point" className="px-2.5 py-2 border border-slate-300 rounded-md" />
                  <select value={rVehId} onChange={(e) => setRVehId(e.target.value)} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                    <option value="">Assign vehicle (optional)</option>
                    {vehicles.map((v) => <option key={v.id} value={v.id}>{v.vehicle_code} ({v.seating_capacity} seats)</option>)}
                  </select>
                  <input type="number" step="0.01" min="0" value={rFee} onChange={(e) => setRFee(e.target.value)} placeholder="Monthly fee" className="px-2.5 py-2 font-mono border border-slate-300 rounded-md" />
                </div>
                <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md">Save route</button>
              </form>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setError(null);
                  void apiRequest('/api/transport/stops', {
                    method: 'POST',
                    body: JSON.stringify({ routeId: stRouteId, stopName: stName, stopOrder: stOrder }),
                  })
                    .then(() => {
                      setNotice('Route stop added.');
                      setStName('');
                      return loadAll();
                    })
                    .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Failed to add stop.'));
                }}
                className="bg-white border border-slate-200 rounded-lg p-5 space-y-2"
              >
                <p className="text-sm font-semibold text-slate-900">Add stop to route</p>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <select required value={stRouteId} onChange={(e) => setStRouteId(e.target.value)} className="col-span-2 px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                    <option value="">Select route</option>
                    {routes.map((r) => <option key={r.id} value={r.id}>{r.route_code} — {r.name}</option>)}
                  </select>
                  <input type="number" min={1} required value={stOrder} onChange={(e) => setStOrder(Number(e.target.value))} placeholder="Order" className="px-2.5 py-2 border border-slate-300 rounded-md" />
                </div>
                <input required value={stName} onChange={(e) => setStName(e.target.value)} placeholder="Stop name" className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md" />
                <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md">Add stop</button>
              </form>
            </div>
          )}
        </div>
      )}

      {tab === 'vehicles' && !isStudentOrParent && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {vehicles.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No vehicles registered yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Vehicle</th>
                      <th className="px-5 py-3">Type / Capacity</th>
                      <th className="px-5 py-3">Driver</th>
                      <th className="px-5 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {vehicles.map((v) => (
                      <tr key={v.id}>
                        <td className="px-5 py-3">
                          <p className="font-mono font-medium text-slate-900">{v.vehicle_code}</p>
                          <p className="text-slate-500">{v.registration_number}</p>
                        </td>
                        <td className="px-5 py-3 font-mono tabular-nums">{labelize(v.vehicle_type)} · {v.seating_capacity} seats</td>
                        <td className="px-5 py-3">{v.driver_staff_name ?? v.driver_name ?? '—'}{v.driver_phone ? ` · ${v.driver_phone}` : ''}</td>
                        <td className="px-5 py-3">{labelize(v.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {canVehicles && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                void apiRequest('/api/transport/vehicles', {
                  method: 'POST',
                  body: JSON.stringify({
                    vehicleCode: vCode,
                    registrationNumber: vReg,
                    vehicleType: vType,
                    seatingCapacity: vCap,
                    driverName: vDriver || null,
                    driverPhone: vPhone || null,
                  }),
                })
                  .then(() => {
                    setNotice('Vehicle registered.');
                    setVCode('');
                    setVReg('');
                    return loadAll();
                  })
                  .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Failed to register vehicle.'));
              }}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <p className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Bus className="h-4 w-4" aria-hidden="true" />
                Register vehicle
              </p>
              <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-xs">
                <input required value={vCode} onChange={(e) => setVCode(e.target.value)} placeholder="BUS-01" className="px-2.5 py-2 font-mono border border-slate-300 rounded-md" />
                <input required value={vReg} onChange={(e) => setVReg(e.target.value)} placeholder="Reg #" className="px-2.5 py-2 font-mono border border-slate-300 rounded-md" />
                <select value={vType} onChange={(e) => setVType(e.target.value as (typeof VEHICLE_TYPES)[number])} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                  {VEHICLE_TYPES.map((t) => <option key={t} value={t}>{labelize(t)}</option>)}
                </select>
                <input type="number" min={1} max={120} required value={vCap} onChange={(e) => setVCap(Number(e.target.value))} placeholder="Seats" className="px-2.5 py-2 border border-slate-300 rounded-md" />
                <input value={vDriver} onChange={(e) => setVDriver(e.target.value)} placeholder="Driver name" className="px-2.5 py-2 border border-slate-300 rounded-md" />
                <input value={vPhone} onChange={(e) => setVPhone(e.target.value)} placeholder="Driver phone" className="px-2.5 py-2 border border-slate-300 rounded-md" />
              </div>
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md">Save vehicle</button>
            </form>
          )}
        </div>
      )}

      {tab === 'assignments' && (
        <div className="space-y-6">
          {canAssign && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                void apiRequest('/api/transport/assignments', {
                  method: 'POST',
                  body: JSON.stringify({
                    passengerType: asType,
                    studentId: asType === 'student' ? asStudentId : null,
                    staffId: asType === 'staff' ? asStaffId : null,
                    routeId: asRouteId,
                    stopId: asStopId || null,
                    effectiveFrom: today,
                  }),
                })
                  .then(() => {
                    setNotice('Passenger assigned to route.');
                    return loadAll();
                  })
                  .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Unable to assign passenger.'));
              }}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <p className="text-sm font-semibold text-slate-900">Assign passenger</p>
              <div className="grid grid-cols-1 md:grid-cols-5 gap-2 text-xs">
                <select value={asType} onChange={(e) => setAsType(e.target.value as 'student' | 'staff')} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                  <option value="student">Student</option>
                  <option value="staff">Staff</option>
                </select>
                {asType === 'student' ? (
                  <select required value={asStudentId} onChange={(e) => setAsStudentId(e.target.value)} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                    <option value="">Select student</option>
                    {students.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                  </select>
                ) : (
                  <select required value={asStaffId} onChange={(e) => setAsStaffId(e.target.value)} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                    <option value="">Select staff</option>
                    {staff.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                  </select>
                )}
                <select required value={asRouteId} onChange={(e) => { setAsRouteId(e.target.value); setAsStopId(''); }} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                  <option value="">Select route</option>
                  {routes.map((r) => <option key={r.id} value={r.id}>{r.route_code} — {r.name}</option>)}
                </select>
                <select value={asStopId} onChange={(e) => setAsStopId(e.target.value)} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                  <option value="">Stop (optional)</option>
                  {(selectedRoute?.stops ?? []).map((s) => <option key={s.id} value={s.id}>{s.stop_name}</option>)}
                </select>
                <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md">Assign</button>
              </div>
            </form>
          )}

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {assignments.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No active transport assignments.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Passenger</th>
                      <th className="px-5 py-3">Route / Stop</th>
                      <th className="px-5 py-3 text-right">Monthly fee</th>
                      <th className="px-5 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {assignments.map((a) => (
                      <tr key={a.id}>
                        <td className="px-5 py-2.5 font-medium text-slate-900">
                          {a.student_name ?? a.staff_name}
                          <span className="block text-slate-500 capitalize font-normal">{a.passenger_type}</span>
                        </td>
                        <td className="px-5 py-2.5">{a.route_code} · {a.route_name}{a.stop_name ? ` (${a.stop_name})` : ''}</td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">{Number(a.monthly_fee_snapshot).toFixed(2)}</td>
                        <td className="px-5 py-2.5">
                          {canAssign && (
                            confirmEndId === a.id ? (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setError(null);
                                    void apiRequest(`/api/transport/assignments/${a.id}/end`, { method: 'POST' })
                                      .then(() => {
                                        setConfirmEndId(null);
                                        setNotice('Transport assignment ended.');
                                        return loadAll();
                                      })
                                      .catch((err: unknown) => {
                                        setError(err instanceof ApiClientError ? err.message : 'Unable to end assignment.');
                                        setConfirmEndId(null);
                                      });
                                  }}
                                  className="text-rose-700 font-semibold hover:underline"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmEndId(null)}
                                  className="text-slate-600 hover:underline"
                                >
                                  Keep
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmEndId(a.id)}
                                className="text-rose-700 hover:underline"
                              >
                                End
                              </button>
                            )
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'maintenance' && !isStudentOrParent && (
        <div className="space-y-6">
          {canMaint && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                void apiRequest('/api/transport/maintenance', {
                  method: 'POST',
                  body: JSON.stringify({
                    vehicleId: mVehId,
                    maintenanceDate: mDate,
                    maintenanceType: mType,
                    cost: Number(mCost || 0),
                    vendor: mVendor || null,
                  }),
                })
                  .then(() => {
                    setNotice('Maintenance entry recorded.');
                    setMCost('');
                    setMVendor('');
                    return loadAll();
                  })
                  .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Failed to record log.'));
              }}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <p className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Wrench className="h-4 w-4" aria-hidden="true" />
                Log vehicle maintenance
              </p>
              <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-xs">
                <select required value={mVehId} onChange={(e) => setMVehId(e.target.value)} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                  <option value="">Vehicle</option>
                  {vehicles.map((v) => <option key={v.id} value={v.id}>{v.vehicle_code}</option>)}
                </select>
                <input type="date" required value={mDate} onChange={(e) => setMDate(e.target.value)} className="px-2.5 py-2 border border-slate-300 rounded-md" />
                <select value={mType} onChange={(e) => setMType(e.target.value as (typeof MAINTENANCE_TYPES)[number])} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                  {MAINTENANCE_TYPES.map((t) => <option key={t} value={t}>{labelize(t)}</option>)}
                </select>
                <input type="number" step="0.01" min="0" value={mCost} onChange={(e) => setMCost(e.target.value)} placeholder="Cost" className="px-2.5 py-2 font-mono border border-slate-300 rounded-md" />
                <input value={mVendor} onChange={(e) => setMVendor(e.target.value)} placeholder="Vendor" className="px-2.5 py-2 border border-slate-300 rounded-md" />
                <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md">Record</button>
              </div>
            </form>
          )}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {maintenance.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No maintenance logs recorded.</p>
            ) : (
              <ul className="divide-y divide-slate-200 text-xs">
                {maintenance.map((m) => (
                  <li key={m.id} className="px-5 py-3 flex justify-between gap-4">
                    <span>
                      <strong className="font-mono">{m.vehicle_code}</strong> · {labelize(m.maintenance_type)}
                      {m.vendor ? ` (${m.vendor})` : ''} · {m.maintenance_date}
                    </span>
                    <span className="font-mono tabular-nums">{Number(m.cost).toFixed(2)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === 'reports' && canReports && report && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Active vehicles</p>
            <p className="text-lg font-mono font-semibold tabular-nums mt-1">{report.vehicleCount}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Active routes</p>
            <p className="text-lg font-mono font-semibold tabular-nums mt-1">{report.routeCount}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Assigned passengers</p>
            <p className="text-lg font-mono font-semibold tabular-nums mt-1">{report.activePassengers}</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Maintenance cost</p>
            <p className="text-lg font-mono font-semibold tabular-nums mt-1">{report.totalMaintenanceCost.toFixed(2)}</p>
          </div>
        </div>
      )}
    </div>
  );
}
