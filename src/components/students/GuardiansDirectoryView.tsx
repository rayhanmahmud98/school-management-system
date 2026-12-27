import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, ChevronLeft, ChevronRight, Plus, Search, X } from 'lucide-react';
import type { PaginatedResponse } from '../../../shared/schemas/admin.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import type { GuardianRecord, GuardianRelationship } from '../../../shared/schemas/students.ts';
import { apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

interface GuardiansDirectoryViewProps {
  currentUser: AuthenticatedUser;
  onOpenStudent: (studentId: string) => void;
}

interface GuardianDetailResponse {
  guardian: GuardianRecord;
  students: Array<{
    id: string;
    studentCode: string;
    admissionNumber: string;
    fullName: string;
    status: string;
    relationship: GuardianRelationship;
    isPrimary: boolean;
  }>;
}

export function GuardiansDirectoryView({
  currentUser,
  onOpenStudent,
}: GuardiansDirectoryViewProps) {
  const canManage = can(currentUser, 'students.manage_guardians');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<GuardianRecord> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<GuardianDetailResponse | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const loadGuardians = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (search.trim()) params.set('search', search.trim());
      const res = await apiRequest<PaginatedResponse<GuardianRecord>>(
        `/api/guardians?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load guardians.');
    } finally {
      setLoading(false);
    }
  }, [page, search]);

  useEffect(() => {
    void loadGuardians();
  }, [loadGuardians]);

  async function openDetail(id: string) {
    setError(null);
    try {
      const detail = await apiRequest<GuardianDetailResponse>(`/api/guardians/${id}`);
      setSelectedDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load guardian details.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Guardians</h1>
          <p className="text-sm text-slate-600">
            Reusable parent and guardian directory linked across one or more students.
          </p>
        </div>

        {canManage && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add guardian
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 border border-red-200 bg-red-50 px-4 py-3 rounded-md text-sm text-red-800">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(searchInput);
          }}
          className="flex items-center gap-2"
        >
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by guardian name, phone, or email..."
              className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md"
            />
          </div>
          <button type="submit" className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md">
            Search
          </button>
        </form>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[680px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="py-3 px-5">Guardian</th>
              <th className="py-3 px-4">Phone</th>
              <th className="py-3 px-4">Occupation</th>
              <th className="py-3 px-5 text-right">Linked students</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-sm">
            {loading ? (
              <tr>
                <td colSpan={4} className="py-10 px-5 text-center text-slate-500">
                  Loading guardians...
                </td>
              </tr>
            ) : !data || data.items.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-10 px-5 text-center text-slate-500">
                  No guardians found.
                </td>
              </tr>
            ) : (
              data.items.map((g) => (
                <tr
                  key={g.id}
                  onClick={() => void openDetail(g.id)}
                  className="hover:bg-slate-50 cursor-pointer transition-colors"
                >
                  <td className="py-3.5 px-5">
                    <div className="font-medium text-slate-900">{g.fullName}</div>
                    <div className="text-xs text-slate-500">{g.email ?? g.address}</div>
                  </td>
                  <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-700">
                    {g.phone}
                  </td>
                  <td className="py-3.5 px-4 text-xs text-slate-600">{g.occupation ?? '—'}</td>
                  <td className="py-3.5 px-5 text-right font-mono text-xs tabular-nums text-slate-800">
                    {g.linkedStudentCount}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        {data && data.pagination.totalItems > 0 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between gap-4 text-xs text-slate-600">
            <span className="tabular-nums">
              Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.totalItems} total
            </span>
            <div className="flex items-center gap-1.5">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white rounded-md disabled:opacity-40">
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Previous
              </button>
              <button type="button" disabled={page >= data.pagination.totalPages} onClick={() => setPage((p) => p + 1)} className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white rounded-md disabled:opacity-40">
                Next
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {selectedDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">{selectedDetail.guardian.fullName}</h2>
              <button type="button" onClick={() => setSelectedDetail(null)} aria-label="Close">
                <X className="h-4 w-4 text-slate-500" aria-hidden="true" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-sm">
              <div className="text-xs text-slate-600 space-y-1">
                <p>{selectedDetail.guardian.phone}{selectedDetail.guardian.email ? ` · ${selectedDetail.guardian.email}` : ''}</p>
                <p>{selectedDetail.guardian.address}</p>
              </div>
              <div className="border-t border-slate-200 pt-3 space-y-2">
                <h3 className="text-xs font-semibold text-slate-500">Linked students</h3>
                {selectedDetail.students.length === 0 ? (
                  <p className="text-xs text-slate-500">No students linked yet.</p>
                ) : (
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                    {selectedDetail.students.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setSelectedDetail(null);
                          onOpenStudent(s.id);
                        }}
                        className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-medium text-slate-900">{s.fullName}</div>
                          <div className="text-xs text-slate-500 font-mono">
                            {s.studentCode} · {s.relationship.replace(/_/g, ' ')}
                            {s.isPrimary ? ' · Primary' : ''}
                          </div>
                        </div>
                        <span className="text-xs text-blue-700 font-medium">Open profile</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {createOpen && (
        <CreateGuardianModal
          onClose={() => setCreateOpen(false)}
          onSuccess={() => {
            setCreateOpen(false);
            void loadGuardians();
          }}
        />
      )}
    </div>
  );
}

function CreateGuardianModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [occupation, setOccupation] = useState('');
  const [address, setAddress] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/api/guardians', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          phone,
          email: email || null,
          occupation: occupation || null,
          address,
        }),
      });
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create guardian.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Add guardian</h2>
          <button type="button" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4 text-slate-500" aria-hidden="true" />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4">
          {error && <div className="border border-red-200 bg-red-50 px-3 py-2 rounded text-sm text-red-800">{error}</div>}
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Full name</label>
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Phone</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Email (optional)</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Occupation (optional)</label>
            <input value={occupation} onChange={(e) => setOccupation(e.target.value)} className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Address</label>
            <textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} required className="w-full p-2.5 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-slate-300 rounded-md">Cancel</button>
            <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md disabled:opacity-60">
              {submitting ? 'Saving' : 'Create guardian'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
