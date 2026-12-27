import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, Plus, Trash2 } from 'lucide-react';
import {
  DAY_LABELS,
  DAYS_OF_WEEK,
  type AcademicYearRecord,
  type EligibleTeacherOption,
  type RoutinePeriodRecord,
  type SectionRecord,
  type SubjectRecord,
} from '../../../shared/schemas/academics.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';

interface ClassRoutinePanelProps {
  years: AcademicYearRecord[];
  sections: SectionRecord[];
  subjects: SubjectRecord[];
  teachers: EligibleTeacherOption[];
  canManage: boolean;
}

export function ClassRoutinePanel({
  years,
  sections,
  subjects,
  teachers,
  canManage,
}: ClassRoutinePanelProps) {
  const [filterYearId, setFilterYearId] = useState('');
  const [filterSectionId, setFilterSectionId] = useState('');
  const [filterTeacherId, setFilterTeacherId] = useState('');
  const [filterRoom, setFilterRoom] = useState('');

  const [periods, setPeriods] = useState<RoutinePeriodRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);

  // Period create form
  const [sectionId, setSectionId] = useState('');
  const [dayOfWeek, setDayOfWeek] = useState('0');
  const [periodNumber, setPeriodNumber] = useState('1');
  const [startTime, setStartTime] = useState('08:30');
  const [endTime, setEndTime] = useState('09:15');
  const [subjectId, setSubjectId] = useState('');
  const [teacherStaffId, setTeacherStaffId] = useState('');
  const [room, setRoom] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Copy form
  const [srcSectionId, setSrcSectionId] = useState('');
  const [srcDay, setSrcDay] = useState('0');
  const [dstSectionId, setDstSectionId] = useState('');
  const [dstDay, setDstDay] = useState('1');

  const loadRoutines = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (filterYearId) params.set('academicYearId', filterYearId);
    if (filterSectionId) params.set('sectionId', filterSectionId);
    if (filterTeacherId) params.set('teacherStaffId', filterTeacherId);
    if (filterRoom.trim()) params.set('room', filterRoom.trim());

    try {
      const res = await apiRequest<{ items: RoutinePeriodRecord[] }>(
        `/api/academics/routines?${params.toString()}`,
      );
      setPeriods(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load class routine.');
    } finally {
      setLoading(false);
    }
  }, [filterYearId, filterSectionId, filterTeacherId, filterRoom]);

  useEffect(() => {
    void loadRoutines();
  }, [loadRoutines]);

  async function handleCreatePeriod(e: FormEvent) {
    e.preventDefault();
    const sec = sections.find((s) => s.id === sectionId);
    if (!sec) {
      setError('Select a valid section.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/academics/routines', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId: sec.academicYearId,
          classId: sec.classId,
          sectionId: sec.id,
          dayOfWeek: Number(dayOfWeek),
          periodNumber: Number(periodNumber),
          startTime,
          endTime,
          subjectId,
          teacherStaffId,
          room: room.trim(),
        }),
      });
      setNotice('Routine period added with zero conflicts.');
      setFormOpen(false);
      await loadRoutines();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to schedule period.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopyRoutine(e: FormEvent) {
    e.preventDefault();
    const src = sections.find((s) => s.id === srcSectionId);
    if (!src) {
      setError('Select a valid source section.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ copiedCount: number }>('/api/academics/routines/copy', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId: src.academicYearId,
          sourceSectionId: srcSectionId,
          sourceDayOfWeek: Number(srcDay),
          targetSectionId: dstSectionId,
          targetDayOfWeek: Number(dstDay),
        }),
      });
      setNotice(`Copied ${res.copiedCount} period(s) after passing conflict validation.`);
      setCopyOpen(false);
      await loadRoutines();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to copy routine.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchivePeriod(id: string) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/routines/${id}`, { method: 'DELETE' });
      setNotice('Period archived.');
      await loadRoutines();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive period.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Class routine</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Backend-enforced conflict detection prevents overlapping teachers, rooms, and sections.
          </p>
        </div>
        {canManage && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setCopyOpen((v) => !v);
                setFormOpen(false);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
              Copy day
            </button>
            <button
              type="button"
              onClick={() => {
                setFormOpen((v) => !v);
                setCopyOpen(false);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add period
            </button>
          </div>
        )}
      </div>

      {/* Filters */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <select
          aria-label="Filter routine by academic year"
          value={filterYearId}
          onChange={(e) => setFilterYearId(e.target.value)}
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
        >
          <option value="">All academic years</option>
          {years.map((y) => (
            <option key={y.id} value={y.id}>
              {y.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter routine by section"
          value={filterSectionId}
          onChange={(e) => setFilterSectionId(e.target.value)}
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
        >
          <option value="">All sections</option>
          {sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.className} — {s.name} ({s.academicYearName})
            </option>
          ))}
        </select>
        <select
          aria-label="Filter routine by teacher"
          value={filterTeacherId}
          onChange={(e) => setFilterTeacherId(e.target.value)}
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
        >
          <option value="">All teachers</option>
          {teachers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.fullName}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={filterRoom}
          onChange={(e) => setFilterRoom(e.target.value)}
          placeholder="Filter by room..."
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
        />
      </section>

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

      {formOpen && (
        <form
          onSubmit={(e) => void handleCreatePeriod(e)}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">Schedule routine period</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Section *</span>
              <select
                required
                value={sectionId}
                onChange={(e) => setSectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select section</option>
                {sections
                  .filter((s) => s.status === 'active')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.className} — {s.name} ({s.academicYearName})
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Day *</span>
              <select
                value={dayOfWeek}
                onChange={(e) => setDayOfWeek(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {DAYS_OF_WEEK.map((d) => (
                  <option key={d} value={d}>
                    {DAY_LABELS[d]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Period # *</span>
              <input
                type="number"
                min={1}
                max={20}
                required
                value={periodNumber}
                onChange={(e) => setPeriodNumber(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Room *</span>
              <input
                type="text"
                required
                value={room}
                onChange={(e) => setRoom(e.target.value)}
                placeholder="e.g. Room 204"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Start time *</span>
              <input
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>End time *</span>
              <input
                type="time"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Subject *</span>
              <select
                required
                value={subjectId}
                onChange={(e) => setSubjectId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select subject</option>
                {subjects
                  .filter((sub) => sub.status === 'active')
                  .map((sub) => (
                    <option key={sub.id} value={sub.id}>
                      {sub.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Teacher *</span>
              <select
                required
                value={teacherStaffId}
                onChange={(e) => setTeacherStaffId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select teacher</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.fullName}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              {submitting ? 'Scheduling...' : 'Save period'}
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {copyOpen && (
        <form
          onSubmit={(e) => void handleCopyRoutine(e)}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">Copy day routine</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Source section *</span>
              <select
                required
                value={srcSectionId}
                onChange={(e) => setSrcSectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select source</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.className} — {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Source day</span>
              <select
                value={srcDay}
                onChange={(e) => setSrcDay(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {DAYS_OF_WEEK.map((d) => (
                  <option key={d} value={d}>
                    {DAY_LABELS[d]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Target section *</span>
              <select
                required
                value={dstSectionId}
                onChange={(e) => setDstSectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select target</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.className} — {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Target day</span>
              <select
                value={dstDay}
                onChange={(e) => setDstDay(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {DAYS_OF_WEEK.map((d) => (
                  <option key={d} value={d}>
                    {DAY_LABELS[d]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              {submitting ? 'Copying...' : 'Copy routine'}
            </button>
            <button
              type="button"
              onClick={() => setCopyOpen(false)}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Weekly Timetable */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading class routine...</p>
        ) : periods.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No active routine periods match the filters.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-6 py-3">Day & Period</th>
                  <th className="px-6 py-3">Time</th>
                  <th className="px-6 py-3">Class & Section</th>
                  <th className="px-6 py-3">Subject & Teacher</th>
                  <th className="px-6 py-3">Room</th>
                  {canManage && <th className="px-6 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {periods.map((p) => (
                  <tr key={p.id}>
                    <td className="px-6 py-3.5 font-medium text-slate-900">
                      {DAY_LABELS[p.dayOfWeek]} · P{p.periodNumber}
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-600">
                      {p.startTime}–{p.endTime}
                    </td>
                    <td className="px-6 py-3.5 text-slate-700">
                      {p.className} — {p.sectionName}
                    </td>
                    <td className="px-6 py-3.5 text-slate-700">
                      {p.subjectName} · <span className="text-slate-500">{p.teacherName}</span>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs text-slate-600">{p.room}</td>
                    {canManage && (
                      <td className="px-6 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleArchivePeriod(p.id)}
                          aria-label={`Archive period ${p.periodNumber}`}
                          className="p-1.5 text-slate-400 hover:text-rose-700 rounded-md"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
