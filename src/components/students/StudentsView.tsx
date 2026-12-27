import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Plus,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  STUDENT_GENDERS,
  STUDENT_STATUSES,
  type StudentFilterOptions,
  type StudentListRecord,
} from '../../../shared/schemas/students.ts';
import type { PaginatedResponse } from '../../../shared/schemas/admin.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';
import { Student360View } from './Student360View.tsx';
import { StudentBulkImportModal } from './StudentBulkImportModal.tsx';
import { StudentFormModal } from './StudentFormModal.tsx';

interface StudentsViewProps {
  currentUser: AuthenticatedUser;
  initialStudentId?: string | null;
  onClearInitialStudent?: () => void;
}

export function StudentsView({
  currentUser,
  initialStudentId = null,
  onClearInitialStudent,
}: StudentsViewProps) {
  const canCreate = can(currentUser, 'students.create');
  const canImport = can(currentUser, 'students.import');

  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(initialStudentId);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [yearFilter, setYearFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [genderFilter, setGenderFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'createdAt' | 'fullName' | 'admissionNumber' | 'admissionDate'>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const [filters, setFilters] = useState<StudentFilterOptions>({
    academicYears: [],
    classes: [],
    sections: [],
  });
  const [data, setData] = useState<PaginatedResponse<StudentListRecord> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [registerOpen, setRegisterOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    if (initialStudentId) {
      setSelectedStudentId(initialStudentId);
    }
  }, [initialStudentId]);

  useEffect(() => {
    void apiRequest<StudentFilterOptions>('/api/students/filters')
      .then(setFilters)
      .catch(() => {});
  }, []);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '20',
        status: statusFilter,
        gender: genderFilter,
        sortBy,
        sortDir,
      });
      if (search.trim()) params.set('search', search.trim());
      if (yearFilter) params.set('academicYear', yearFilter);
      if (classFilter) params.set('className', classFilter);
      if (sectionFilter) params.set('sectionName', sectionFilter);

      const res = await apiRequest<PaginatedResponse<StudentListRecord>>(
        `/api/students?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load students.');
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, genderFilter, yearFilter, classFilter, sectionFilter, sortBy, sortDir, search]);

  useEffect(() => {
    if (!selectedStudentId) {
      void loadStudents();
    }
  }, [loadStudents, selectedStudentId]);

  if (selectedStudentId) {
    return (
      <Student360View
        studentId={selectedStudentId}
        currentUser={currentUser}
        onBack={() => {
          setSelectedStudentId(null);
          onClearInitialStudent?.();
          void loadStudents();
        }}
      />
    );
  }

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setSearch(searchInput);
  }

  function toggleSort(column: 'fullName' | 'admissionNumber' | 'admissionDate') {
    if (sortBy === column) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortDir('asc');
    }
    setPage(1);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Students</h1>
          <p className="text-sm text-slate-600">
            Student admissions, profiles, guardians, documents, and historical placements.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canImport && (
            <button
              type="button"
              onClick={() => {
                setNotice(null);
                setImportOpen(true);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              Bulk import
            </button>
          )}
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                setNotice(null);
                setRegisterOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Register student
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-2 border border-emerald-200 bg-emerald-50 px-4 py-2.5 rounded-md text-sm text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 border border-red-200 bg-red-50 px-4 py-3 rounded-md text-sm text-red-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by student name, admission number, or ID..."
              className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md"
            />
          </div>
          <button type="submit" className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md">
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Filter by status" value={statusFilter} onChange={(e) => { setPage(1); setStatusFilter(e.target.value); }} className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md">
            <option value="all">All statuses</option>
            {STUDENT_STATUSES.map((s) => (
              <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>
            ))}
          </select>
          <select aria-label="Filter by academic year" value={yearFilter} onChange={(e) => { setPage(1); setYearFilter(e.target.value); }} className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md">
            <option value="">All years</option>
            {filters.academicYears.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <select aria-label="Filter by class" value={classFilter} onChange={(e) => { setPage(1); setClassFilter(e.target.value); }} className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md">
            <option value="">All classes</option>
            {filters.classes.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select aria-label="Filter by section" value={sectionFilter} onChange={(e) => { setPage(1); setSectionFilter(e.target.value); }} className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md">
            <option value="">All sections</option>
            {filters.sections.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select aria-label="Filter by gender" value={genderFilter} onChange={(e) => { setPage(1); setGenderFilter(e.target.value); }} className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md">
            <option value="all">All genders</option>
            {STUDENT_GENDERS.map((g) => (
              <option key={g} value={g}>{g.charAt(0).toUpperCase() + g.slice(1)}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[820px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="py-3 px-5">
                <button type="button" onClick={() => toggleSort('fullName')} className="hover:text-slate-900">
                  Student
                </button>
              </th>
              <th className="py-3 px-4">
                <button type="button" onClick={() => toggleSort('admissionNumber')} className="hover:text-slate-900">
                  Admission no.
                </button>
              </th>
              <th className="py-3 px-4">Placement</th>
              <th className="py-3 px-4">Primary guardian</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-5 text-right">
                <button type="button" onClick={() => toggleSort('admissionDate')} className="hover:text-slate-900">
                  Admitted
                </button>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-sm">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-10 px-5 text-center text-slate-500">
                  Loading students...
                </td>
              </tr>
            ) : !data || data.items.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 px-5 text-center text-slate-500">
                  No students match the current filters.
                </td>
              </tr>
            ) : (
              data.items.map((student) => (
                <tr
                  key={student.id}
                  onClick={() => setSelectedStudentId(student.id)}
                  className="hover:bg-slate-50 cursor-pointer transition-colors"
                >
                  <td className="py-3.5 px-5">
                    <div className="font-medium text-slate-900">{student.fullName}</div>
                    <div className="font-mono text-xs text-slate-500">{student.studentCode}</div>
                  </td>
                  <td className="py-3.5 px-4 font-mono text-xs text-slate-700">
                    {student.admissionNumber}
                  </td>
                  <td className="py-3.5 px-4 text-xs text-slate-700">
                    {student.className
                      ? `${student.className} - ${student.sectionName}${student.rollNumber ? ` · Roll ${student.rollNumber}` : ''}`
                      : '—'}
                  </td>
                  <td className="py-3.5 px-4 text-xs text-slate-600">
                    {student.primaryGuardianName
                      ? `${student.primaryGuardianName} · ${student.primaryGuardianPhone ?? ''}`
                      : '—'}
                  </td>
                  <td className="py-3.5 px-4 text-xs font-medium capitalize">
                    <span
                      className={
                        student.status === 'active'
                          ? 'text-emerald-700'
                          : student.status === 'withdrawn'
                            ? 'text-red-700'
                            : 'text-slate-600'
                      }
                    >
                      {student.status}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-right font-mono text-xs tabular-nums text-slate-600">
                    {student.admissionDate}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        {data && data.pagination.totalItems > 0 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between gap-4 text-xs text-slate-600">
            <span className="tabular-nums">
              Page {data.pagination.page} of {data.pagination.totalPages} ·{' '}
              {data.pagination.totalItems} total
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 rounded-md"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Previous
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 rounded-md"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {registerOpen && (
        <StudentFormModal
          mode="create"
          onClose={() => setRegisterOpen(false)}
          onSuccess={(student) => {
            setRegisterOpen(false);
            setNotice(`Registered ${student.fullName} (${student.studentCode}).`);
            setSelectedStudentId(student.id);
          }}
        />
      )}

      {importOpen && (
        <StudentBulkImportModal
          onClose={() => setImportOpen(false)}
          onImported={(count) => {
            setImportOpen(false);
            setNotice(`Imported ${count} student records.`);
            void loadStudents();
          }}
        />
      )}
    </div>
  );
}
