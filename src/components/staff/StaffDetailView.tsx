import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { ArrowLeft, Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  employmentStatuses,
  employmentTypes,
  qualificationTypes,
  staffAssignmentEventTypes,
  staffDocumentTypes,
  type EmploymentStatus,
  type EmploymentType,
  type QualificationType,
  type StaffDetailProfile,
  type StaffDocumentType,
} from '../../../shared/schemas/staff.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';
import { StaffFormModal } from './StaffFormModal.tsx';

interface StaffDetailViewProps {
  staffId: string;
  currentUser: AuthenticatedUser;
  onBack: () => void;
}

type DetailTab = 'overview' | 'history' | 'qualifications' | 'documents' | 'audit';

function labelize(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export function StaffDetailView({ staffId, currentUser, onBack }: StaffDetailViewProps) {
  const [profile, setProfile] = useState<StaffDetailProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>('overview');
  const [photoVersion, setPhotoVersion] = useState(0);

  const [editOpen, setEditOpen] = useState(false);

  // Assignment change form
  const [assignEventType, setAssignEventType] =
    useState<(typeof staffAssignmentEventTypes)[number]>('promotion');
  const [assignDept, setAssignDept] = useState('');
  const [assignDesignation, setAssignDesignation] = useState('');
  const [assignType, setAssignType] = useState<EmploymentType>('full_time');
  const [assignDate, setAssignDate] = useState(new Date().toISOString().slice(0, 10));
  const [assignReason, setAssignReason] = useState('');
  const [assignSubmitting, setAssignSubmitting] = useState(false);

  // Status change form
  const [nextStatus, setNextStatus] = useState<EmploymentStatus>('on_leave');
  const [statusDate, setStatusDate] = useState(new Date().toISOString().slice(0, 10));
  const [statusReason, setStatusReason] = useState('');
  const [statusSubmitting, setStatusSubmitting] = useState(false);

  // Qualification form
  const [qualType, setQualType] = useState<QualificationType>('degree');
  const [qualTitle, setQualTitle] = useState('');
  const [qualInstitution, setQualInstitution] = useState('');
  const [qualField, setQualField] = useState('');
  const [qualYear, setQualYear] = useState('');
  const [qualGrade, setQualGrade] = useState('');
  const [qualSubmitting, setQualSubmitting] = useState(false);

  // Document upload form
  const [docType, setDocType] = useState<StaffDocumentType>('cv_resume');
  const [docTitle, setDocTitle] = useState('');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docSubmitting, setDocSubmitting] = useState(false);

  const canUpdate = can(currentUser, 'staff.update');
  const canArchive = can(currentUser, 'staff.archive');
  const canManageAssignments = can(currentUser, 'staff.assignments.manage');
  const canReadDocs = can(currentUser, 'staff.documents.read');
  const canManageDocs = can(currentUser, 'staff.documents.manage');

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<StaffDetailProfile>(`/api/staff/${staffId}`);
      setProfile(data);
      setAssignDept(data.staff.department);
      setAssignDesignation(data.staff.designation);
      setAssignType(data.staff.employmentType);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load staff profile.');
    } finally {
      setLoading(false);
    }
  }, [staffId]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  async function handlePhotoUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Upload a JPEG, PNG, or WebP photograph.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Staff photo must be 2 MB or smaller.');
      return;
    }
    try {
      const contentBase64 = await fileToBase64(file);
      await apiRequest(`/api/staff/${staffId}/photo`, {
        method: 'PUT',
        body: JSON.stringify({ mimeType: file.type, contentBase64 }),
      });
      setPhotoVersion((v) => v + 1);
      setNotice('Photograph updated.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to upload photograph.');
    }
  }

  async function handleAssignmentSubmit(event: FormEvent) {
    event.preventDefault();
    setAssignSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/staff/${staffId}/assignments`, {
        method: 'POST',
        body: JSON.stringify({
          eventType: assignEventType,
          department: assignDept.trim(),
          designation: assignDesignation.trim(),
          employmentType: assignType,
          effectiveDate: assignDate,
          reason: assignReason.trim(),
        }),
      });
      setAssignReason('');
      setNotice('Assignment transition recorded. Previous history preserved.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to record transition.');
    } finally {
      setAssignSubmitting(false);
    }
  }

  async function handleStatusSubmit(event: FormEvent) {
    event.preventDefault();
    setStatusSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/staff/${staffId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          effectiveDate: statusDate,
          reason: statusReason.trim(),
        }),
      });
      setStatusReason('');
      setNotice('Employment status updated and logged to history.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update status.');
    } finally {
      setStatusSubmitting(false);
    }
  }

  async function handleAddQualification(event: FormEvent) {
    event.preventDefault();
    setQualSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/staff/${staffId}/qualifications`, {
        method: 'POST',
        body: JSON.stringify({
          qualificationType: qualType,
          title: qualTitle.trim(),
          institution: qualInstitution.trim(),
          fieldOfStudy: qualField.trim() || null,
          yearCompleted: qualYear ? Number(qualYear) : null,
          gradeOrScore: qualGrade.trim() || null,
        }),
      });
      setQualTitle('');
      setQualInstitution('');
      setQualField('');
      setQualYear('');
      setQualGrade('');
      setNotice('Qualification added.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to add qualification.');
    } finally {
      setQualSubmitting(false);
    }
  }

  async function handleArchiveQualification(qualId: string) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/staff/${staffId}/qualifications/${qualId}`, { method: 'DELETE' });
      setNotice('Qualification archived.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive qualification.');
    }
  }

  async function handleUploadDocument(event: FormEvent) {
    event.preventDefault();
    if (!docFile) {
      setError('Select a PDF or image file to upload.');
      return;
    }
    if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(docFile.type)) {
      setError('Only PDF, JPEG, PNG, and WebP files are allowed.');
      return;
    }
    if (docFile.size > 5 * 1024 * 1024) {
      setError('Documents must be 5 MB or smaller.');
      return;
    }
    setDocSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const contentBase64 = await fileToBase64(docFile);
      await apiRequest(`/api/staff/${staffId}/documents`, {
        method: 'POST',
        body: JSON.stringify({
          documentType: docType,
          title: docTitle.trim(),
          originalFilename: docFile.name,
          mimeType: docFile.type,
          contentBase64,
        }),
      });
      setDocTitle('');
      setDocFile(null);
      setNotice('Document uploaded securely.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to upload document.');
    } finally {
      setDocSubmitting(false);
    }
  }

  async function handleArchiveDocument(documentId: string) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/staff/${staffId}/documents/${documentId}`, { method: 'DELETE' });
      setNotice('Document archived.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to archive document.');
    }
  }

  if (loading) {
    return <p className="text-sm text-slate-500">Loading staff profile...</p>;
  }

  if (!profile) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to directory
        </button>
        <div className="p-4 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error ?? 'Staff record could not be loaded.'}
        </div>
      </div>
    );
  }

  const { staff } = profile;

  const tabs: Array<{ key: DetailTab; label: string }> = [
    { key: 'overview', label: 'Profile & upcoming' },
    { key: 'history', label: `Employment history (${profile.employmentHistory.length})` },
    { key: 'qualifications', label: `Qualifications (${profile.qualifications.length})` },
    ...(canReadDocs
      ? [{ key: 'documents' as const, label: `Documents (${profile.documents.length})` }]
      : []),
    { key: 'audit', label: `Audit activity (${profile.auditActivity.length})` },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to staff directory
        </button>
        {canUpdate && (
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
          >
            <Pencil className="h-4 w-4" aria-hidden="true" />
            Edit profile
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

      {/* Profile Header */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col sm:flex-row sm:items-center gap-5">
        <div className="shrink-0 space-y-2">
          {staff.hasPhoto ? (
            <img
              src={`/api/staff/${staff.id}/photo?v=${photoVersion}`}
              alt={`${staff.fullName} portrait`}
              className="h-20 w-20 rounded-md object-cover border border-slate-200"
            />
          ) : (
            <div className="h-20 w-20 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center text-lg font-semibold text-slate-500">
              {staff.fullName.slice(0, 2).toUpperCase()}
            </div>
          )}
          {canUpdate && (
            <label className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer">
              <Upload className="h-3 w-3" aria-hidden="true" />
              <span>{staff.hasPhoto ? 'Change photo' : 'Upload photo'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handlePhotoUpload(e)}
                className="sr-only"
              />
            </label>
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{staff.fullName}</h1>
          <p className="text-sm text-slate-600">
            <span className="font-mono text-xs tabular-nums text-slate-700">
              {staff.employeeCode}
            </span>
            <span aria-hidden="true" className="mx-2 text-slate-300">
              ·
            </span>
            <span>{labelize(staff.staffType)}</span>
            <span aria-hidden="true" className="mx-2 text-slate-300">
              ·
            </span>
            <span>{staff.designation}</span>
            <span aria-hidden="true" className="mx-2 text-slate-300">
              ·
            </span>
            <span>{staff.department}</span>
          </p>
          <p className="text-xs text-slate-500">
            Status: <span className="font-medium text-slate-800">{labelize(staff.employmentStatus)}</span>
            <span aria-hidden="true" className="mx-2 text-slate-300">
              ·
            </span>
            {labelize(staff.employmentType)}
            <span aria-hidden="true" className="mx-2 text-slate-300">
              ·
            </span>
            Joined <span className="font-mono tabular-nums">{staff.joiningDate}</span>
          </p>
        </div>
      </section>

      {/* Tabs */}
      <div className="border-b border-slate-200 flex overflow-x-auto gap-6">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap shrink-0 transition-colors ${
              tab === item.key
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Personal & employment record</h2>
            </div>
            <dl className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-x-8 px-6 py-4 text-sm">
              {[
                ['Phone', staff.phone],
                ['Email', staff.email ?? '—'],
                ['Primary subject', staff.primarySubject ?? '—'],
                ['Salary grade', staff.salaryGrade ?? '—'],
                ['Date of birth', staff.dateOfBirth ?? '—'],
                ['Gender', labelize(staff.gender)],
                ['Blood group', staff.bloodGroup ?? '—'],
                ['Nationality', staff.nationality ?? '—'],
                ['Present address', staff.presentAddress],
                ['Permanent address', staff.permanentAddress],
                [
                  'Emergency contact',
                  staff.emergencyContactName
                    ? `${staff.emergencyContactName}${staff.emergencyContactRelation ? ` (${staff.emergencyContactRelation})` : ''} · ${staff.emergencyContactPhone ?? 'No phone'}`
                    : '—',
                ],
                [
                  'Linked login account',
                  staff.linkedUserEmail
                    ? `${staff.linkedUserName ?? ''} (${staff.linkedUserEmail})`
                    : 'Not linked',
                ],
              ].map(([label, value]) => (
                <div key={label} className="py-2.5 flex flex-col gap-0.5 border-b border-slate-100">
                  <dt className="text-xs font-medium text-slate-500">{label}</dt>
                  <dd className="text-slate-900">{value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Integrated ERP sections</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Sections awaiting upcoming modules. No placeholder records are shown.
              </p>
            </div>
            <div className="divide-y divide-slate-200">
              {Object.values(profile.upcomingModules).map((mod) => (
                <div
                  key={mod.moduleName}
                  className="px-6 py-3.5 grid grid-cols-1 md:grid-cols-12 gap-1 md:gap-6 text-sm"
                >
                  <span className="md:col-span-4 font-medium text-slate-900">{mod.moduleName}</span>
                  <span className="md:col-span-8 text-slate-500">{mod.reason}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {tab === 'history' && (
        <div className="space-y-6">
          {(canManageAssignments || canArchive) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {canManageAssignments && (
                <form
                  onSubmit={(e) => void handleAssignmentSubmit(e)}
                  className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
                >
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Record promotion / transfer / role change
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Closes the active assignment record and appends a new row. Prior history is never overwritten.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Transition type</span>
                      <select
                        value={assignEventType}
                        onChange={(e) =>
                          setAssignEventType(
                            e.target.value as (typeof staffAssignmentEventTypes)[number],
                          )
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {staffAssignmentEventTypes.map((et) => (
                          <option key={et} value={et}>
                            {labelize(et)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Effective date</span>
                      <input
                        type="date"
                        required
                        value={assignDate}
                        onChange={(e) => setAssignDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      />
                    </label>
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Department</span>
                      <input
                        type="text"
                        required
                        value={assignDept}
                        onChange={(e) => setAssignDept(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      />
                    </label>
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Designation</span>
                      <input
                        type="text"
                        required
                        value={assignDesignation}
                        onChange={(e) => setAssignDesignation(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      />
                    </label>
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Employment type</span>
                      <select
                        value={assignType}
                        onChange={(e) => setAssignType(e.target.value as EmploymentType)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {employmentTypes.map((et) => (
                          <option key={et} value={et}>
                            {labelize(et)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Reason *</span>
                      <input
                        type="text"
                        required
                        value={assignReason}
                        onChange={(e) => setAssignReason(e.target.value)}
                        placeholder="e.g. Annual review"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      />
                    </label>
                  </div>
                  <button
                    type="submit"
                    disabled={assignSubmitting}
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                  >
                    {assignSubmitting ? 'Recording...' : 'Record transition'}
                  </button>
                </form>
              )}

              {canArchive && (
                <form
                  onSubmit={(e) => void handleStatusSubmit(e)}
                  className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
                >
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Update employment status
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Record leave, suspension, resignation, retirement, termination, or reinstatement.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>New status</span>
                      <select
                        value={nextStatus}
                        onChange={(e) => setNextStatus(e.target.value as EmploymentStatus)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        {employmentStatuses.map((s) => (
                          <option key={s} value={s}>
                            {labelize(s)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Effective date</span>
                      <input
                        type="date"
                        required
                        value={statusDate}
                        onChange={(e) => setStatusDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      />
                    </label>
                    <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                      <span>Reason *</span>
                      <input
                        type="text"
                        required
                        value={statusReason}
                        onChange={(e) => setStatusReason(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      />
                    </label>
                  </div>
                  <button
                    type="submit"
                    disabled={statusSubmitting}
                    className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md"
                  >
                    {statusSubmitting ? 'Updating...' : 'Update status'}
                  </button>
                </form>
              )}
            </div>
          )}

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Employment ledger</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-6 py-3">Event</th>
                    <th className="px-6 py-3">Department & designation</th>
                    <th className="px-6 py-3">Period</th>
                    <th className="px-6 py-3">Reason & recorded by</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {profile.employmentHistory.map((item) => (
                    <tr key={item.id}>
                      <td className="px-6 py-3.5 font-medium text-slate-900">
                        {labelize(item.eventType)}
                        {item.isCurrent ? ' · Current' : ''}
                      </td>
                      <td className="px-6 py-3.5 text-slate-700">
                        {item.designation} · {item.department}
                        <div className="text-xs text-slate-500">{labelize(item.employmentType)}</div>
                      </td>
                      <td className="px-6 py-3.5 font-mono text-xs tabular-nums text-slate-600">
                        {item.effectiveDate} → {item.endedDate ?? 'Present'}
                      </td>
                      <td className="px-6 py-3.5 text-slate-600">
                        {item.reason ?? '—'}
                        {item.recordedByName && (
                          <div className="text-xs text-slate-400">{item.recordedByName}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === 'qualifications' && (
        <div className="space-y-6">
          {canUpdate && (
            <form
              onSubmit={(e) => void handleAddQualification(e)}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-slate-900">Add qualification or certification</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Type</span>
                  <select
                    value={qualType}
                    onChange={(e) => setQualType(e.target.value as QualificationType)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    {qualificationTypes.map((qt) => (
                      <option key={qt} value={qt}>
                        {labelize(qt)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                  <span>Title *</span>
                  <input
                    type="text"
                    required
                    value={qualTitle}
                    onChange={(e) => setQualTitle(e.target.value)}
                    placeholder="e.g. M.Sc. in Mathematics"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                  <span>Institution *</span>
                  <input
                    type="text"
                    required
                    value={qualInstitution}
                    onChange={(e) => setQualInstitution(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Year completed</span>
                  <input
                    type="number"
                    min={1950}
                    max={2100}
                    value={qualYear}
                    onChange={(e) => setQualYear(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                  <span>Field of study</span>
                  <input
                    type="text"
                    value={qualField}
                    onChange={(e) => setQualField(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Grade / score</span>
                  <input
                    type="text"
                    value={qualGrade}
                    onChange={(e) => setQualGrade(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={qualSubmitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {qualSubmitting ? 'Adding...' : 'Add qualification'}
              </button>
            </form>
          )}

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {profile.qualifications.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No qualifications recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-200">
                {profile.qualifications.map((q) => (
                  <li key={q.id} className="px-6 py-4 flex items-start justify-between gap-4">
                    <div className="space-y-0.5 text-sm">
                      <p className="font-medium text-slate-900">
                        {q.title} · <span className="font-normal text-slate-600">{labelize(q.qualificationType)}</span>
                      </p>
                      <p className="text-slate-600">
                        {q.institution}
                        {q.fieldOfStudy ? ` · ${q.fieldOfStudy}` : ''}
                      </p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {q.yearCompleted ?? 'Year unspecified'}
                        {q.gradeOrScore ? ` · ${q.gradeOrScore}` : ''}
                      </p>
                    </div>
                    {canUpdate && (
                      <button
                        type="button"
                        onClick={() => void handleArchiveQualification(q.id)}
                        aria-label={`Archive ${q.title}`}
                        className="p-1.5 text-slate-400 hover:text-rose-700 rounded-md"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === 'documents' && canReadDocs && (
        <div className="space-y-6">
          {canManageDocs && (
            <form
              onSubmit={(e) => void handleUploadDocument(e)}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Upload protected document</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  PDF, JPEG, PNG, or WebP up to 5 MB. Stored securely in PostgreSQL BYTEA.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Document type</span>
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value as StaffDocumentType)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    {staffDocumentTypes.map((dt) => (
                      <option key={dt} value={dt}>
                        {labelize(dt)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                  <span>Document title *</span>
                  <input
                    type="text"
                    required
                    value={docTitle}
                    onChange={(e) => setDocTitle(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-3">
                  <span>File *</span>
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/webp"
                    onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
                    className="w-full text-sm text-slate-600"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={docSubmitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                {docSubmitting ? 'Uploading...' : 'Upload document'}
              </button>
            </form>
          )}

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {profile.documents.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No documents uploaded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-200">
                {profile.documents.map((doc) => (
                  <li key={doc.id} className="px-6 py-4 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5 text-sm">
                      <p className="font-medium text-slate-900 truncate">{doc.title}</p>
                      <p className="text-xs text-slate-500">
                        {labelize(doc.documentType)} · {doc.originalFilename} ·{' '}
                        <span className="font-mono tabular-nums">
                          {formatBytes(doc.fileSizeBytes)}
                        </span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={`/api/staff/${staff.id}/documents/${doc.id}/download`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Download
                      </a>
                      {canManageDocs && (
                        <button
                          type="button"
                          onClick={() => void handleArchiveDocument(doc.id)}
                          aria-label={`Archive ${doc.title}`}
                          className="p-1.5 text-slate-400 hover:text-rose-700 rounded-md"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === 'audit' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {profile.auditActivity.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No audit events recorded for this profile.</p>
          ) : (
            <ul className="divide-y divide-slate-200">
              {profile.auditActivity.map((log) => (
                <li key={log.id} className="px-6 py-3.5 text-sm space-y-0.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium text-slate-900">{log.eventType}</span>
                    <span className="font-mono text-xs tabular-nums text-slate-500">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    {log.actorName ?? 'System'}
                    {log.actorEmail ? ` (${log.actorEmail})` : ''} · Severity: {log.severity}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {editOpen && (
        <StaffFormModal
          mode="edit"
          initialStaff={staff}
          canLinkUser={canUpdate}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            setEditOpen(false);
            setNotice('Profile updated.');
            void loadProfile();
          }}
        />
      )}
    </div>
  );
}
