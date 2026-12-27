import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import type { PaginatedResponse } from '../../../shared/schemas/admin.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  employmentStatuses,
  employmentTypes,
  staffTypes,
  type StaffFilterOptions,
  type StaffListItem,
} from '../../../shared/schemas/staff.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';
import { StaffDetailView } from './StaffDetailView.tsx';
import { StaffFormModal } from './StaffFormModal.tsx';

interface StaffViewProps {
  currentUser: AuthenticatedUser;
}

function labelize(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function StaffView({ currentUser }: StaffViewProps) {
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const [data, setData] = useState<PaginatedResponse<StaffListItem> | null>(null);
  const [departments, setDepartments] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [staffType, setStaffType] = useState('');
  const [department, setDepartment] = useState('');
  const [employmentType, setEmploymentType] = useState('');
  const [status, setStatus] = useState('');
  const [sortBy, setSortBy] = useState<'fullName' | 'employeeCode' | 'joiningDate' | 'department'>(
    'fullName',
  );
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  const canCreate = can(currentUser, 'staff.create');

  const loadFilters = useCallback(async () => {
    try {
      const options = await apiRequest<StaffFilterOptions>('/api/staff/filters');
      setDepartments(options.departments);
    } catch {
      // Directory error handler surfaces DB issues
    }
  }, []);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      sortBy,
      sortDir,
      page: String(page),
      pageSize: '20',
    });
    if (search.trim()) params.set('search', search.trim());
    if (staffType) params.set('staffType', staffType);
    if (department) params.set('department', department);
    if (employmentType) params.set('employmentType', employmentType);
    if (status) params.set('status', status);

    try {
      const result = await apiRequest<PaginatedResponse<StaffListItem>>(
        `/api/staff?${params.toString()}`,
      );
      setData(result);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load staff directory.');
    } finally {
      setLoading(false);
    }
  }, [search, staffType, department, employmentType, status, sortBy, sortDir, page]);

  useEffect(() => {
    void loadFilters();
  }, [loadFilters]);

  useEffect(() => {
    if (!selectedStaffId) {
      void loadStaff();
    }
  }, [loadStaff, selectedStaffId]);

  if (selectedStaffId) {
    return (
      <StaffDetailView
        staffId={selectedStaffId}
        currentUser={currentUser}
        onBack={() => {
          setSelectedStaffId(null);
          void loadFilters();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Teachers & staff</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Faculty and non-teaching personnel directory, qualifications, and employment history.
          </p>
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Register staff
          </button>
        )}
      </div>

      {/* Filters */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="relative lg:col-span-2">
          <Search
            className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search name, code, phone, subject..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
          />
        </div>

        <select
          aria-label="Filter by staff category"
          value={staffType}
          onChange={(e) => {
            setStaffType(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900"
        >
          <option value="">All categories</option>
          {staffTypes.map((t) => (
            <option key={t} value={t}>
              {labelize(t)}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by department"
          value={department}
          onChange={(e) => {
            setDepartment(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900"
        >
          <option value="">All departments</option>
          {departments.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by employment type"
          value={employmentType}
          onChange={(e) => {
            setEmploymentType(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900"
        >
          <option value="">All types</option>
          {employmentTypes.map((t) => (
            <option key={t} value={t}>
              {labelize(t)}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900"
        >
          <option value="">All statuses</option>
          {employmentStatuses.map((s) => (
            <option key={s} value={s}>
              {labelize(s)}
            </option>
          ))}
        </select>
      </section>

      {error && (
        <div className="p-4 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}

      {/* Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
          <span className="font-mono tabular-nums">
            {data ? `${data.pagination.totalItems} record(s)` : '—'}
          </span>
          <div className="flex items-center gap-2">
            <label htmlFor="staff-sort" className="text-slate-500">
              Sort
            </label>
            <select
              id="staff-sort"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [by, dir] = e.target.value.split(':') as [
                  'fullName' | 'employeeCode' | 'joiningDate' | 'department',
                  'asc' | 'desc',
                ];
                setSortBy(by);
                setSortDir(dir);
                setPage(1);
              }}
              className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
            >
              <option value="fullName:asc">Name (A–Z)</option>
              <option value="fullName:desc">Name (Z–A)</option>
              <option value="employeeCode:asc">Employee code</option>
              <option value="department:asc">Department</option>
              <option value="joiningDate:desc">Newest joined</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-6 py-3">Staff member</th>
                <th className="px-6 py-3">Role & department</th>
                <th className="px-6 py-3">Contact</th>
                <th className="px-6 py-3">Joined</th>
                <th className="px-6 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-slate-500">
                    Loading staff directory...
                  </td>
                </tr>
              ) : !data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-slate-500">
                    No teachers or staff match the current filters.
                  </td>
                </tr>
              ) : (
                data.items.map((item) => (
                  <tr
                    key={item.id}
                    onClick={() => setSelectedStaffId(item.id)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="px-6 py-3.5">
                      <p className="font-medium text-slate-900">{item.fullName}</p>
                      <p className="text-xs font-mono tabular-nums text-slate-500">
                        {item.employeeCode} · {labelize(item.staffType)}
                      </p>
                    </td>
                    <td className="px-6 py-3.5 text-slate-700">
                      <p>{item.designation}</p>
                      <p className="text-xs text-slate-500">
                        {item.department}
                        {item.primarySubject ? ` · ${item.primarySubject}` : ''}
                      </p>
                    </td>
                    <td className="px-6 py-3.5 text-slate-700">
                      <p className="font-mono text-xs tabular-nums">{item.phone}</p>
                      <p className="text-xs text-slate-500">{item.email ?? '—'}</p>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-600">
                      {item.joiningDate}
                    </td>
                    <td className="px-6 py-3.5 text-xs font-medium text-slate-700">
                      {labelize(item.employmentStatus)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {data && data.pagination.totalPages > 1 && (
          <div className="px-6 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Page {data.pagination.page} of {data.pagination.totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Previous
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </section>

      {createOpen && (
        <StaffFormModal
          mode="create"
          canLinkUser={can(currentUser, 'staff.update')}
          onClose={() => setCreateOpen(false)}
          onSaved={(created) => {
            setCreateOpen(false);
            setSelectedStaffId(created.id);
          }}
        />
      )}
    </div>
  );
}
