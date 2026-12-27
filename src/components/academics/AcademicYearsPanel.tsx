import { useState, type FormEvent } from 'react';
import { Archive, CheckCircle2, Pencil, Plus } from 'lucide-react';
import type { AcademicYearRecord } from '../../../shared/schemas/academics.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';

interface AcademicYearsPanelProps {
  years: AcademicYearRecord[];
  canManage: boolean;
  onRefresh: () => Promise<void>;
}

export function AcademicYearsPanel({ years, canManage, onRefresh }: AcademicYearsPanelProps) {
  const [editing, setEditing] = useState<AcademicYearRecord | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [allowOverlap, setAllowOverlap] = useState(false);
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function openCreate() {
    setEditing(null);
    setName('');
    setCode('');
    setStartDate('');
    setEndDate('');
    setAllowOverlap(false);
    setDescription('');
    setError(null);
    setFormOpen(true);
  }

  function openEdit(y: AcademicYearRecord) {
    setEditing(y);
    setName(y.name);
    setCode(y.code);
    setStartDate(y.startDate);
    setEndDate(y.endDate);
    setAllowOverlap(y.allowOverlap);
    setDescription(y.description ?? '');
    setError(null);
    setFormOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        name: name.trim(),
        code: code.trim(),
        startDate,
        endDate,
        allowOverlap,
        description: description.trim() || null,
      };
      if (editing) {
        await apiRequest(`/api/academics/years/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice('Academic year updated.');
      } else {
        await apiRequest('/api/academics/years', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice('Academic year created.');
      }
      setFormOpen(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save academic year.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleActivate(y: AcademicYearRecord) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/years/${y.id}/activate`, { method: 'POST' });
      setNotice(`"${y.name}" is now the active academic year.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to activate academic year.');
    }
  }

  async function handleArchive(y: AcademicYearRecord) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/years/${y.id}/archive`, { method: 'POST' });
      setNotice(`"${y.name}" archived and locked against edits.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive academic year.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Academic years</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Only one academic year can be active at a time. Archived years are read-only.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New academic year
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
          <h3 className="text-sm font-semibold text-slate-900">
            {editing ? `Edit ${editing.name}` : 'Create academic year'}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Name *</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. 2026–2027"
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
                placeholder="e.g. AY2026"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Start date *</span>
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>End date *</span>
              <input
                type="date"
                required
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2 lg:col-span-3">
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
                checked={allowOverlap}
                onChange={(e) => setAllowOverlap(e.target.checked)}
                className="rounded border-slate-300"
              />
              Allow date overlap
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              {submitting ? 'Saving...' : 'Save academic year'}
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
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
                <th className="px-6 py-3">Academic year</th>
                <th className="px-6 py-3">Dates</th>
                <th className="px-6 py-3">Sections / Students</th>
                <th className="px-6 py-3">Status</th>
                {canManage && <th className="px-6 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {years.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 5 : 4} className="px-6 py-8 text-center text-slate-500">
                    No academic years configured yet.
                  </td>
                </tr>
              ) : (
                years.map((y) => (
                  <tr key={y.id}>
                    <td className="px-6 py-3.5">
                      <p className="font-medium text-slate-900">{y.name}</p>
                      <p className="text-xs font-mono text-slate-500">{y.code}</p>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-600">
                      {y.startDate} → {y.endDate}
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-700">
                      {y.sectionCount} sections · {y.enrollmentCount} students
                    </td>
                    <td className="px-6 py-3.5 text-xs font-medium text-slate-800 capitalize">
                      {y.isActive ? 'Active (current)' : y.status}
                    </td>
                    {canManage && (
                      <td className="px-6 py-3.5 text-right">
                        {y.status !== 'archived' && (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openEdit(y)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                            >
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                              Edit
                            </button>
                            {!y.isActive && (
                              <button
                                type="button"
                                onClick={() => void handleActivate(y)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md"
                              >
                                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                Activate
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleArchive(y)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                            >
                              <Archive className="h-3 w-3" aria-hidden="true" />
                              Archive
                            </button>
                          </div>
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
