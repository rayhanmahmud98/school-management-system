import { useCallback, useEffect, useState } from 'react';
import { Lock, Save } from 'lucide-react';
import type { SectionRecord } from '../../../shared/schemas/academics.ts';
import {
  STAFF_ATTENDANCE_STATUSES,
  STUDENT_ATTENDANCE_STATUSES,
  type StaffAttendanceStatus,
  type StaffAttendanceSummaryRow,
  type StaffSheetRow,
  type StudentAttendanceSheetResponse,
  type StudentAttendanceStatus,
  type StudentAttendanceSummaryRow,
} from '../../../shared/schemas/attendance.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

type AttendanceTab = 'students' | 'staff' | 'summaries';

interface AttendanceViewProps {
  currentUser: AuthenticatedUser;
}

function labelize(v: string): string {
  return v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function AttendanceView({ currentUser }: AttendanceViewProps) {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 8)}01`;

  const [tab, setTab] = useState<AttendanceTab>('students');
  const [sections, setSections] = useState<SectionRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Student roll call
  const [sectionId, setSectionId] = useState('');
  const [studentDate, setStudentDate] = useState(today);
  const [sheet, setSheet] = useState<StudentAttendanceSheetResponse | null>(null);
  const [sheetNotes, setSheetNotes] = useState('');
  const [savingStudents, setSavingStudents] = useState(false);

  // Staff attendance
  const [staffDate, setStaffDate] = useState(today);
  const [staffRows, setStaffRows] = useState<StaffSheetRow[]>([]);
  const [savingStaff, setSavingStaff] = useState(false);

  // Summaries
  const [sumFrom, setSumFrom] = useState(monthStart);
  const [sumTo, setSumTo] = useState(today);
  const [sumSectionId, setSumSectionId] = useState('');
  const [studentSummary, setStudentSummary] = useState<StudentAttendanceSummaryRow[]>([]);
  const [staffSummary, setStaffSummary] = useState<StaffAttendanceSummaryRow[]>([]);

  const canManageStudents = can(currentUser, 'attendance.students.manage');
  const canManageStaff = can(currentUser, 'attendance.staff.manage');
  const canLock = can(currentUser, 'attendance.lock');
  const canReports = can(currentUser, 'attendance.reports.read');

  useEffect(() => {
    void apiRequest<{ items: SectionRecord[] }>('/api/academics/sections')
      .then((res) => setSections(res.items))
      .catch(() => {
        // Non-blocking until user picks section
      });
  }, []);

  const loadStudentSheet = useCallback(async () => {
    if (!sectionId) {
      setSheet(null);
      return;
    }
    setError(null);
    try {
      const res = await apiRequest<StudentAttendanceSheetResponse>(
        `/api/attendance/students/sheet?sectionId=${encodeURIComponent(sectionId)}&date=${encodeURIComponent(studentDate)}`,
      );
      setSheet(res);
      setSheetNotes(res.notes ?? '');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load attendance sheet.');
    }
  }, [sectionId, studentDate]);

  useEffect(() => {
    if (tab === 'students') void loadStudentSheet();
  }, [tab, loadStudentSheet]);

  const loadStaffSheet = useCallback(async () => {
    setError(null);
    try {
      const res = await apiRequest<{ items: StaffSheetRow[] }>(
        `/api/attendance/staff/sheet?date=${encodeURIComponent(staffDate)}`,
      );
      setStaffRows(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load staff attendance.');
    }
  }, [staffDate]);

  useEffect(() => {
    if (tab === 'staff') void loadStaffSheet();
  }, [tab, loadStaffSheet]);

  async function handleSaveStudentSheet() {
    if (!sheet || sheet.rows.length === 0) return;
    setSavingStudents(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ savedCount: number }>('/api/attendance/students/sheet', {
        method: 'POST',
        body: JSON.stringify({
          sectionId: sheet.sectionId,
          attendanceDate: sheet.attendanceDate,
          notes: sheetNotes.trim() || null,
          entries: sheet.rows.map((r) => ({
            studentId: r.studentId,
            status: r.status,
            remarks: r.remarks?.trim() || null,
          })),
        }),
      });
      setNotice(`Saved attendance for ${res.savedCount} student(s).`);
      await loadStudentSheet();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save attendance.');
    } finally {
      setSavingStudents(false);
    }
  }

  async function handleLockSheet() {
    if (!sheet?.sessionId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/attendance/students/sheet/${sheet.sessionId}/lock`, {
        method: 'POST',
      });
      setNotice('Attendance sheet locked.');
      await loadStudentSheet();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to lock sheet.');
    }
  }

  async function handleSaveStaffSheet() {
    if (staffRows.length === 0) return;
    setSavingStaff(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ savedCount: number }>('/api/attendance/staff/sheet', {
        method: 'POST',
        body: JSON.stringify({
          attendanceDate: staffDate,
          entries: staffRows.map((r) => ({
            staffId: r.staffId,
            status: r.status,
            checkInTime: r.checkInTime || null,
            checkOutTime: r.checkOutTime || null,
            remarks: r.remarks?.trim() || null,
          })),
        }),
      });
      setNotice(`Saved attendance for ${res.savedCount} staff member(s).`);
      await loadStaffSheet();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save staff attendance.');
    } finally {
      setSavingStaff(false);
    }
  }

  async function handleLoadSummaries() {
    setError(null);
    try {
      const [staffRes, stuRes] = await Promise.all([
        apiRequest<{ items: StaffAttendanceSummaryRow[] }>(
          `/api/attendance/staff/summary?fromDate=${encodeURIComponent(sumFrom)}&toDate=${encodeURIComponent(sumTo)}`,
        ),
        sumSectionId
          ? apiRequest<{ items: StudentAttendanceSummaryRow[] }>(
              `/api/attendance/students/summary?sectionId=${encodeURIComponent(sumSectionId)}&fromDate=${encodeURIComponent(sumFrom)}&toDate=${encodeURIComponent(sumTo)}`,
            )
          : Promise.resolve({ items: [] as StudentAttendanceSummaryRow[] }),
      ]);
      setStaffSummary(staffRes.items);
      setStudentSummary(stuRes.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load attendance summary.');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Attendance</h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Daily student roll call, staff check-in/out logs, sheet locking, and aggregated summaries.
        </p>
      </div>

      <div className="border-b border-slate-200 flex overflow-x-auto gap-6">
        <button
          type="button"
          onClick={() => setTab('students')}
          className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
            tab === 'students'
              ? 'border-blue-700 text-blue-700'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Student roll call
        </button>
        <button
          type="button"
          onClick={() => setTab('staff')}
          className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
            tab === 'staff'
              ? 'border-blue-700 text-blue-700'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Staff attendance
        </button>
        {canReports && (
          <button
            type="button"
            onClick={() => setTab('summaries')}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === 'summaries'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Summaries
          </button>
        )}
      </div>

      {error && (
        <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      {tab === 'students' && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Section</span>
              <select
                value={sectionId}
                onChange={(e) => setSectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select class & section</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.className} — {s.name} ({s.academicYearName})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Date</span>
              <input
                type="date"
                value={studentDate}
                onChange={(e) => setStudentDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <div className="flex items-center justify-end gap-2">
              {canLock && sheet?.sessionId && sheet.sessionStatus !== 'locked' && (
                <button
                  type="button"
                  onClick={() => void handleLockSheet()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  Lock sheet
                </button>
              )}
              {canManageStudents && sheet && sheet.sessionStatus !== 'locked' && sheet.rows.length > 0 && (
                <button
                  type="button"
                  disabled={savingStudents}
                  onClick={() => void handleSaveStudentSheet()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  {savingStudents ? 'Saving...' : 'Save roll call'}
                </button>
              )}
            </div>
          </section>

          {!sectionId ? (
            <p className="text-sm text-slate-500">Select a class section to load the attendance roster.</p>
          ) : !sheet || sheet.rows.length === 0 ? (
            <p className="text-sm text-slate-500">No active students are currently placed in this section.</p>
          ) : (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  Sheet status:{' '}
                  <strong className="text-slate-800 capitalize">{sheet.sessionStatus}</strong>
                </span>
                <input
                  type="text"
                  value={sheetNotes}
                  disabled={sheet.sessionStatus === 'locked' || !canManageStudents}
                  onChange={(e) => setSheetNotes(e.target.value)}
                  placeholder="Optional sheet notes..."
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white w-64"
                />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-6 py-3">Roll / Student</th>
                      <th className="px-6 py-3">Status</th>
                      <th className="px-6 py-3">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {sheet.rows.map((row, idx) => (
                      <tr key={row.studentId}>
                        <td className="px-6 py-3">
                          <p className="font-medium text-slate-900">{row.fullName}</p>
                          <p className="text-xs font-mono text-slate-500">
                            {row.studentCode}
                            {row.rollNumber ? ` · Roll ${row.rollNumber}` : ''}
                          </p>
                        </td>
                        <td className="px-6 py-3">
                          <select
                            disabled={sheet.sessionStatus === 'locked' || !canManageStudents}
                            value={row.status}
                            onChange={(e) => {
                              const nextStatus = e.target.value as StudentAttendanceStatus;
                              setSheet((prev) => {
                                if (!prev) return prev;
                                const copy = [...prev.rows];
                                copy[idx] = { ...copy[idx]!, status: nextStatus };
                                return { ...prev, rows: copy };
                              });
                            }}
                            className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                          >
                            {STUDENT_ATTENDANCE_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {labelize(st)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-6 py-3">
                          <input
                            type="text"
                            disabled={sheet.sessionStatus === 'locked' || !canManageStudents}
                            value={row.remarks ?? ''}
                            onChange={(e) => {
                              const nextRemarks = e.target.value;
                              setSheet((prev) => {
                                if (!prev) return prev;
                                const copy = [...prev.rows];
                                copy[idx] = { ...copy[idx]!, remarks: nextRemarks };
                                return { ...prev, rows: copy };
                              });
                            }}
                            placeholder="Optional remark"
                            className="w-full max-w-xs px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {tab === 'staff' && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end justify-between gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Date</span>
              <input
                type="date"
                value={staffDate}
                onChange={(e) => setStaffDate(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            {canManageStaff && staffRows.length > 0 && (
              <button
                type="button"
                disabled={savingStaff}
                onClick={() => void handleSaveStaffSheet()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                {savingStaff ? 'Saving...' : 'Save staff attendance'}
              </button>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {staffRows.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No active staff records found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-6 py-3">Staff member</th>
                      <th className="px-6 py-3">Status</th>
                      <th className="px-6 py-3">Check-in</th>
                      <th className="px-6 py-3">Check-out</th>
                      <th className="px-6 py-3">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {staffRows.map((row, idx) => (
                      <tr key={row.staffId}>
                        <td className="px-6 py-3">
                          <p className="font-medium text-slate-900">{row.fullName}</p>
                          <p className="text-xs text-slate-500">
                            {row.employeeCode} · {row.department}
                          </p>
                        </td>
                        <td className="px-6 py-3">
                          <select
                            disabled={!canManageStaff}
                            value={row.status}
                            onChange={(e) => {
                              const next = e.target.value as StaffAttendanceStatus;
                              setStaffRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, status: next } : r)),
                              );
                            }}
                            className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                          >
                            {STAFF_ATTENDANCE_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {labelize(st)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-6 py-3">
                          <input
                            type="time"
                            disabled={!canManageStaff}
                            value={row.checkInTime ?? ''}
                            onChange={(e) => {
                              const val = e.target.value || null;
                              setStaffRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, checkInTime: val } : r)),
                              );
                            }}
                            className="px-2 py-1 text-sm border border-slate-300 rounded-md bg-white"
                          />
                        </td>
                        <td className="px-6 py-3">
                          <input
                            type="time"
                            disabled={!canManageStaff}
                            value={row.checkOutTime ?? ''}
                            onChange={(e) => {
                              const val = e.target.value || null;
                              setStaffRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, checkOutTime: val } : r)),
                              );
                            }}
                            className="px-2 py-1 text-sm border border-slate-300 rounded-md bg-white"
                          />
                        </td>
                        <td className="px-6 py-3">
                          <input
                            type="text"
                            disabled={!canManageStaff}
                            value={row.remarks ?? ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setStaffRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, remarks: val } : r)),
                              );
                            }}
                            className="w-full max-w-xs px-2.5 py-1 text-sm border border-slate-300 rounded-md bg-white"
                          />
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

      {tab === 'summaries' && canReports && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>From date</span>
              <input
                type="date"
                value={sumFrom}
                onChange={(e) => setSumFrom(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>To date</span>
              <input
                type="date"
                value={sumTo}
                onChange={(e) => setSumTo(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Student section (optional)</span>
              <select
                value={sumSectionId}
                onChange={(e) => setSumSectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Staff summary only</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.className} — {s.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void handleLoadSummaries()}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
            >
              Generate summary
            </button>
          </section>

          {studentSummary.length > 0 && (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                Student attendance summary
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-6 py-3">Student</th>
                      <th className="px-6 py-3">Present / Late / Absent / Excused</th>
                      <th className="px-6 py-3">Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {studentSummary.map((r) => (
                      <tr key={r.studentId}>
                        <td className="px-6 py-3 font-medium text-slate-900">
                          {r.fullName} <span className="font-mono text-xs text-slate-500">{r.studentCode}</span>
                        </td>
                        <td className="px-6 py-3 font-mono text-xs tabular-nums text-slate-700">
                          {r.presentDays} / {r.lateDays} / {r.absentDays} / {r.excusedDays} ({r.totalDays} days)
                        </td>
                        <td className="px-6 py-3 font-mono text-xs tabular-nums text-slate-900">
                          {r.attendanceRate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {staffSummary.length > 0 && (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                Staff attendance summary
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-6 py-3">Staff</th>
                      <th className="px-6 py-3">Present / Late / Half / Leave / Absent</th>
                      <th className="px-6 py-3">Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {staffSummary.map((r) => (
                      <tr key={r.staffId}>
                        <td className="px-6 py-3 font-medium text-slate-900">
                          {r.fullName} <span className="text-xs text-slate-500">· {r.department}</span>
                        </td>
                        <td className="px-6 py-3 font-mono text-xs tabular-nums text-slate-700">
                          {r.presentDays} / {r.lateDays} / {r.halfDays} / {r.leaveDays} / {r.absentDays}
                        </td>
                        <td className="px-6 py-3 font-mono text-xs tabular-nums text-slate-900">
                          {r.attendanceRate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
