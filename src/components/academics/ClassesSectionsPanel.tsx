import { useState, type FormEvent } from 'react';
import { Archive, Plus, Users } from 'lucide-react';
import type {
  AcademicYearRecord,
  ClassRecord,
  EligibleTeacherOption,
  SectionRecord,
} from '../../../shared/schemas/academics.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';

interface ClassesPanelProps {
  classes: ClassRecord[];
  canManage: boolean;
  onRefresh: () => Promise<void>;
}

export function ClassesPanel({ classes, canManage, onRefresh }: ClassesPanelProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [displayOrder, setDisplayOrder] = useState('0');
  const [capacity, setCapacity] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/academics/classes', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          code: code.trim(),
          displayOrder: Number(displayOrder) || 0,
          capacity: capacity ? Number(capacity) : null,
          description: description.trim() || null,
        }),
      });
      setName('');
      setCode('');
      setDisplayOrder('0');
      setCapacity('');
      setDescription('');
      setFormOpen(false);
      setNotice('Class created.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create class.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchive(id: string) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/classes/${id}/archive`, { method: 'POST' });
      setNotice('Class archived.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive class.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Classes</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Define school grade levels, display ordering, and optional default capacity.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setFormOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New class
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

      {formOpen && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Class name *</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Grade 6"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Class code *</span>
              <input
                type="text"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="e.g. G6"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Display order</span>
              <input
                type="number"
                min={0}
                value={displayOrder}
                onChange={(e) => setDisplayOrder(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Capacity (optional)</span>
              <input
                type="number"
                min={1}
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2 lg:col-span-4">
              <span>Description</span>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              {submitting ? 'Saving...' : 'Create class'}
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

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-6 py-3">Order / Class</th>
                <th className="px-6 py-3">Sections</th>
                <th className="px-6 py-3">Students</th>
                <th className="px-6 py-3">Status</th>
                {canManage && <th className="px-6 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {classes.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 5 : 4} className="px-6 py-8 text-center text-slate-500">
                    No classes configured yet.
                  </td>
                </tr>
              ) : (
                classes.map((c) => (
                  <tr key={c.id}>
                    <td className="px-6 py-3.5">
                      <p className="font-medium text-slate-900">
                        <span className="font-mono text-xs text-slate-400 mr-2">
                          #{c.displayOrder}
                        </span>
                        {c.name}
                      </p>
                      <p className="text-xs font-mono text-slate-500">
                        {c.code}
                        {c.capacity ? ` · Cap ${c.capacity}` : ''}
                      </p>
                    </td>
                    <td className="px-6 py-3.5 text-xs text-slate-600">
                      {c.sections.length === 0
                        ? 'No active sections'
                        : c.sections
                            .map((s) => `${s.name} (${s.studentCount}/${s.capacity})`)
                            .join(' · ')}
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-700">
                      {c.studentCount}
                    </td>
                    <td className="px-6 py-3.5 text-xs capitalize text-slate-700">{c.status}</td>
                    {canManage && (
                      <td className="px-6 py-3.5 text-right">
                        {c.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => void handleArchive(c.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                          >
                            <Archive className="h-3 w-3" aria-hidden="true" />
                            Archive
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

interface SectionsPanelProps {
  years: AcademicYearRecord[];
  classes: ClassRecord[];
  sections: SectionRecord[];
  teachers: EligibleTeacherOption[];
  canManage: boolean;
  onRefresh: () => Promise<void>;
}

export function SectionsPanel({
  years,
  classes,
  sections,
  teachers,
  canManage,
  onRefresh,
}: SectionsPanelProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [academicYearId, setAcademicYearId] = useState('');
  const [classId, setClassId] = useState('');
  const [name, setName] = useState('');
  const [roomLabel, setRoomLabel] = useState('');
  const [capacity, setCapacity] = useState('40');
  const [classTeacherStaffId, setClassTeacherStaffId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [rosterSection, setRosterSection] = useState<SectionRecord | null>(null);
  const [rosterStudents, setRosterStudents] = useState<
    Array<{ studentId: string; studentCode: string; fullName: string; rollNumber: string | null }>
  >([]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/academics/sections', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId,
          classId,
          name: name.trim(),
          roomLabel: roomLabel.trim() || null,
          capacity: Number(capacity),
          classTeacherStaffId: classTeacherStaffId || null,
        }),
      });
      setName('');
      setRoomLabel('');
      setClassTeacherStaffId('');
      setFormOpen(false);
      setNotice('Section created.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create section.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleViewRoster(sec: SectionRecord) {
    setRosterSection(sec);
    setError(null);
    try {
      const res = await apiRequest<{
        items: Array<{
          studentId: string;
          studentCode: string;
          fullName: string;
          rollNumber: string | null;
        }>;
      }>(`/api/academics/sections/${sec.id}/students`);
      setRosterStudents(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load enrolled students.');
    }
  }

  async function handleArchive(id: string) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/sections/${id}/archive`, { method: 'POST' });
      setNotice('Section archived.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive section.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Sections</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Assign sections to academic years and classes with strict enrollment capacity and class teachers.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setFormOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New section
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

      {formOpen && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Academic year *</span>
              <select
                required
                value={academicYearId}
                onChange={(e) => setAcademicYearId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select year</option>
                {years
                  .filter((y) => y.status !== 'archived')
                  .map((y) => (
                    <option key={y.id} value={y.id}>
                      {y.name} {y.isActive ? '(Active)' : ''}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Class *</span>
              <select
                required
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select class</option>
                {classes
                  .filter((c) => c.status === 'active')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Section name *</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. A"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Capacity *</span>
              <input
                type="number"
                min={1}
                required
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Default room</span>
              <input
                type="text"
                value={roomLabel}
                onChange={(e) => setRoomLabel(e.target.value)}
                placeholder="e.g. Room 201"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Class teacher</span>
              <select
                value={classTeacherStaffId}
                onChange={(e) => setClassTeacherStaffId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">None assigned</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.fullName} ({t.employeeCode})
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
              {submitting ? 'Saving...' : 'Create section'}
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

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-6 py-3">Class & section</th>
                <th className="px-6 py-3">Academic year</th>
                <th className="px-6 py-3">Class teacher & room</th>
                <th className="px-6 py-3">Capacity</th>
                <th className="px-6 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {sections.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-slate-500">
                    No sections configured yet.
                  </td>
                </tr>
              ) : (
                sections.map((s) => (
                  <tr key={s.id}>
                    <td className="px-6 py-3.5 font-medium text-slate-900">
                      {s.className} — {s.name}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600">{s.academicYearName}</td>
                    <td className="px-6 py-3.5 text-slate-600">
                      {s.classTeacherName ?? 'Unassigned'}
                      {s.roomLabel ? ` · ${s.roomLabel}` : ''}
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-700">
                      {s.enrolledCount} / {s.capacity}
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleViewRoster(s)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                        >
                          <Users className="h-3 w-3" aria-hidden="true" />
                          Roster
                        </button>
                        {canManage && s.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => void handleArchive(s.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                          >
                            <Archive className="h-3 w-3" aria-hidden="true" />
                            Archive
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {rosterSection && (
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Enrolled students · {rosterSection.className} — {rosterSection.name}
            </h3>
            <button
              type="button"
              onClick={() => setRosterSection(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Close
            </button>
          </div>
          {rosterStudents.length === 0 ? (
            <p className="text-sm text-slate-500">No students currently placed in this section.</p>
          ) : (
            <ul className="divide-y divide-slate-200 text-sm">
              {rosterStudents.map((st) => (
                <li key={st.studentId} className="py-2 flex items-center justify-between">
                  <span className="font-medium text-slate-900">{st.fullName}</span>
                  <span className="font-mono text-xs tabular-nums text-slate-500">
                    {st.studentCode}
                    {st.rollNumber ? ` · Roll ${st.rollNumber}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
