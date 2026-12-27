import { useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import {
  SUBJECT_TYPES,
  type AcademicYearRecord,
  type ClassRecord,
  type EligibleTeacherOption,
  type SectionRecord,
  type SubjectRecord,
  type SubjectType,
  type TeacherAssignmentRecord,
} from '../../../shared/schemas/academics.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';

interface SubjectsPanelProps {
  subjects: SubjectRecord[];
  classes: ClassRecord[];
  canManage: boolean;
  onRefresh: () => Promise<void>;
}

export function SubjectsPanel({ subjects, classes, canManage, onRefresh }: SubjectsPanelProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [subjectType, setSubjectType] = useState<SubjectType>('core');
  const [fullMarks, setFullMarks] = useState('100');
  const [passMarks, setPassMarks] = useState('33');
  const [isOptional, setIsOptional] = useState(false);
  const [selectedClassIds, setSelectedClassIds] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function toggleClass(id: string) {
    setSelectedClassIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/academics/subjects', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          code: code.trim(),
          subjectType,
          fullMarks: Number(fullMarks),
          passMarks: Number(passMarks),
          isOptional,
          applicableClassIds: selectedClassIds,
          description: description.trim() || null,
        }),
      });
      setName('');
      setCode('');
      setSelectedClassIds([]);
      setDescription('');
      setFormOpen(false);
      setNotice('Subject created.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create subject.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleStatus(sub: SubjectRecord) {
    const nextStatus = sub.status === 'active' ? 'archived' : 'active';
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/subjects/${sub.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(`Subject marked ${nextStatus}.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update subject.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Subjects</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure marks thresholds, optional flags, and applicable classes.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setFormOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New subject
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
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700 lg:col-span-2">
              <span>Subject name *</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Mathematics"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Code *</span>
              <input
                type="text"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="e.g. MATH-101"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Full marks *</span>
              <input
                type="number"
                required
                min={1}
                value={fullMarks}
                onChange={(e) => setFullMarks(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Pass marks *</span>
              <input
                type="number"
                required
                min={0}
                value={passMarks}
                onChange={(e) => setPassMarks(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Type</span>
              <select
                value={subjectType}
                onChange={(e) => setSubjectType(e.target.value as SubjectType)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {SUBJECT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700 lg:col-span-3">
              <span>Description</span>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 pt-5">
              <input
                type="checkbox"
                checked={isOptional}
                onChange={(e) => setIsOptional(e.target.checked)}
                className="rounded border-slate-300"
              />
              Optional subject
            </label>
          </div>
          {classes.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-700">Applicable classes</p>
              <div className="flex flex-wrap gap-3">
                {classes
                  .filter((c) => c.status === 'active')
                  .map((c) => (
                    <label key={c.id} className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={selectedClassIds.includes(c.id)}
                        onChange={() => toggleClass(c.id)}
                        className="rounded border-slate-300"
                      />
                      {c.name}
                    </label>
                  ))}
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              {submitting ? 'Saving...' : 'Create subject'}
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
                <th className="px-6 py-3">Subject</th>
                <th className="px-6 py-3">Marks</th>
                <th className="px-6 py-3">Applicable classes</th>
                <th className="px-6 py-3">Status</th>
                {canManage && <th className="px-6 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {subjects.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 5 : 4} className="px-6 py-8 text-center text-slate-500">
                    No subjects configured yet.
                  </td>
                </tr>
              ) : (
                subjects.map((sub) => (
                  <tr key={sub.id}>
                    <td className="px-6 py-3.5">
                      <p className="font-medium text-slate-900">{sub.name}</p>
                      <p className="text-xs font-mono text-slate-500">
                        {sub.code} · {sub.subjectType}
                        {sub.isOptional ? ' · optional' : ''}
                      </p>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-700">
                      Pass {sub.passMarks} / Full {sub.fullMarks}
                    </td>
                    <td className="px-6 py-3.5 text-xs text-slate-600">
                      {sub.applicableClasses.length === 0
                        ? 'All / unspecified'
                        : sub.applicableClasses.map((c) => c.name).join(', ')}
                    </td>
                    <td className="px-6 py-3.5 text-xs capitalize text-slate-700">{sub.status}</td>
                    {canManage && (
                      <td className="px-6 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleToggleStatus(sub)}
                          className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                        >
                          {sub.status === 'active' ? 'Archive' : 'Activate'}
                        </button>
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

interface TeacherAssignmentsPanelProps {
  years: AcademicYearRecord[];
  sections: SectionRecord[];
  subjects: SubjectRecord[];
  teachers: EligibleTeacherOption[];
  assignments: TeacherAssignmentRecord[];
  canManage: boolean;
  onRefresh: () => Promise<void>;
}

export function TeacherAssignmentsPanel({
  years,
  sections,
  subjects,
  teachers,
  assignments,
  canManage,
  onRefresh,
}: TeacherAssignmentsPanelProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [academicYearId, setAcademicYearId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(new Date().toISOString().slice(0, 10));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const filteredSections = sections.filter(
    (s) => s.status === 'active' && (!academicYearId || s.academicYearId === academicYearId),
  );

  async function handleSubmit(e: FormEvent) {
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
      await apiRequest('/api/academics/assignments', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId: sec.academicYearId,
          classId: sec.classId,
          sectionId: sec.id,
          subjectId,
          staffId,
          effectiveFrom,
        }),
      });
      setFormOpen(false);
      setNotice('Teacher assigned to subject and section.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create assignment.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEnd(id: string) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/assignments/${id}/end`, {
        method: 'POST',
        body: JSON.stringify({ effectiveTo: new Date().toISOString().slice(0, 10) }),
      });
      setNotice('Assignment ended. History preserved.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to end assignment.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Teacher assignments</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Only active teaching staff may be assigned. Required before scheduling routine periods.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setFormOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Assign teacher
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
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Academic year</span>
              <select
                value={academicYearId}
                onChange={(e) => {
                  setAcademicYearId(e.target.value);
                  setSectionId('');
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All active years</option>
                {years
                  .filter((y) => y.status !== 'archived')
                  .map((y) => (
                    <option key={y.id} value={y.id}>
                      {y.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Class & section *</span>
              <select
                required
                value={sectionId}
                onChange={(e) => setSectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select section</option>
                {filteredSections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.className} — {s.name} ({s.academicYearName})
                  </option>
                ))}
              </select>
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
                      {sub.name} ({sub.code})
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Teacher *</span>
              <select
                required
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select teacher</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.fullName} ({t.employeeCode})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Effective from *</span>
              <input
                type="date"
                required
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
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
              {submitting ? 'Saving...' : 'Save assignment'}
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
                <th className="px-6 py-3">Teacher</th>
                <th className="px-6 py-3">Subject</th>
                <th className="px-6 py-3">Class & section</th>
                <th className="px-6 py-3">Effective period</th>
                {canManage && <th className="px-6 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {assignments.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 5 : 4} className="px-6 py-8 text-center text-slate-500">
                    No active teacher assignments recorded yet.
                  </td>
                </tr>
              ) : (
                assignments.map((a) => (
                  <tr key={a.id}>
                    <td className="px-6 py-3.5">
                      <p className="font-medium text-slate-900">{a.teacherName}</p>
                      <p className="text-xs font-mono text-slate-500">{a.teacherEmployeeCode}</p>
                    </td>
                    <td className="px-6 py-3.5 text-slate-700">
                      {a.subjectName} <span className="text-xs text-slate-400">({a.subjectCode})</span>
                    </td>
                    <td className="px-6 py-3.5 text-slate-700">
                      {a.className} — {a.sectionName}
                      <div className="text-xs text-slate-500">{a.academicYearName}</div>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-600">
                      {a.effectiveFrom} → {a.effectiveTo ?? 'Active'}
                    </td>
                    {canManage && (
                      <td className="px-6 py-3.5 text-right">
                        {a.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => void handleEnd(a.id)}
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                          >
                            End assignment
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
