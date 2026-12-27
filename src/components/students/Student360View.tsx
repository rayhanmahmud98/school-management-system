import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Download,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  DOCUMENT_TYPES,
  GUARDIAN_RELATIONSHIPS,
  type GuardianRecord,
  type GuardianRelationship,
  type Student360Profile,
  type StudentDocumentType,
  type StudentGuardianLinkRecord,
} from '../../../shared/schemas/students.ts';
import type { PaginatedResponse } from '../../../shared/schemas/admin.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';
import { StudentFormModal } from './StudentFormModal.tsx';

interface Student360ViewProps {
  studentId: string;
  currentUser: AuthenticatedUser;
  onBack: () => void;
}

type ProfileTab =
  | 'overview'
  | 'guardians'
  | 'placements'
  | 'lifecycle'
  | 'documents'
  | 'modules'
  | 'audit';

type PlacementModalKind = 'assign' | 'promote' | 'transfer' | 'year-transition' | 'readmit';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function humanize(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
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

export function Student360View({ studentId, currentUser, onBack }: Student360ViewProps) {
  const canUpdate = can(currentUser, 'students.update');
  const canArchive = can(currentUser, 'students.archive');
  const canManageGuardians = can(currentUser, 'students.manage_guardians');
  const canPromote = can(currentUser, 'students.promote');
  const canTransfer = can(currentUser, 'students.transfer');
  const canWithdraw = can(currentUser, 'students.withdraw');
  const canReadDocs = can(currentUser, 'students.documents.read');
  const canManageDocs = can(currentUser, 'students.documents.manage');

  const [profile, setProfile] = useState<Student360Profile | null>(null);
  const [tab, setTab] = useState<ProfileTab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [placementModal, setPlacementModal] = useState<PlacementModalKind | null>(null);
  const [exitModal, setExitModal] = useState<'withdraw' | 'graduate' | null>(null);
  const [guardianModalOpen, setGuardianModalOpen] = useState(false);
  const [uploadDocOpen, setUploadDocOpen] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<Student360Profile>(`/api/students/${studentId}`);
      setProfile(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load student profile.');
    } finally {
      setLoading(false);
    }
  }, [studentId]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  async function handlePhotoUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const contentBase64 = await fileToBase64(file);
      await apiRequest(`/api/students/${studentId}/photo`, {
        method: 'PUT',
        body: JSON.stringify({ mimeType: file.type, contentBase64 }),
      });
      setNotice('Student photograph updated.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload photograph.');
    } finally {
      event.target.value = '';
    }
  }

  async function handleStatusChange(nextStatus: 'active' | 'inactive' | 'archived') {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/students/${studentId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(`Student status updated to ${nextStatus}.`);
      await loadProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update status.');
    }
  }

  async function handleToggleGuardianFlag(
    link: StudentGuardianLinkRecord,
    patch: Partial<{ isPrimary: boolean; isEmergencyContact: boolean; authorizedPickup: boolean }>,
  ) {
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}/guardians/${link.linkId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update guardian relationship.');
    }
  }

  async function handleUnlinkGuardian(linkId: string) {
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}/guardians/${linkId}`, { method: 'DELETE' });
      setNotice('Guardian unlinked from student.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to unlink guardian.');
    }
  }

  async function handleArchiveDocument(documentId: string) {
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}/documents/${documentId}`, { method: 'DELETE' });
      setNotice('Document archived.');
      await loadProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to archive document.');
    }
  }

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
        Loading student profile...
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to students
        </button>
        <div className="border border-red-200 bg-red-50 px-4 py-3 rounded-md text-sm text-red-800">
          {error ?? 'Student record not found.'}
        </div>
      </div>
    );
  }

  const { student } = profile;
  const photoSrc = student.hasUploadedPhoto
    ? `/api/students/${student.id}/photo?t=${encodeURIComponent(student.updatedAt)}`
    : student.photoUrl;

  const tabs: Array<{ key: ProfileTab; label: string }> = [
    { key: 'overview', label: 'Personal & placement' },
    { key: 'guardians', label: `Guardians (${profile.guardians.length})` },
    { key: 'placements', label: 'Promotion & academic history' },
    { key: 'lifecycle', label: 'Transfer & lifecycle' },
    { key: 'documents', label: `Documents (${profile.documents.length})` },
    { key: 'modules', label: 'Attendance, exams & fees' },
    { key: 'audit', label: 'Audit activity' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to students
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {canUpdate && (
            <button
              type="button"
              onClick={() => setEditOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Edit profile
            </button>
          )}
          {canTransfer && student.status === 'active' && (
            <button
              type="button"
              onClick={() => setPlacementModal('transfer')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              Transfer
            </button>
          )}
          {canPromote && student.status === 'active' && (
            <button
              type="button"
              onClick={() => setPlacementModal('promote')}
              className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
            >
              Promote
            </button>
          )}
          {canWithdraw && ['withdrawn', 'inactive', 'archived'].includes(student.status) && (
            <button
              type="button"
              onClick={() => setPlacementModal('readmit')}
              className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
            >
              Re-admit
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
          className="flex items-start gap-2 border border-red-200 bg-red-50 px-4 py-3 rounded-md text-sm text-red-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Header Summary */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col sm:flex-row sm:items-center gap-5">
        <div className="relative h-20 w-20 rounded-lg bg-slate-100 border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center">
          {photoSrc ? (
            <img
              src={photoSrc}
              alt={student.fullName}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="text-xl font-semibold text-slate-500">
              {student.fullName.slice(0, 2).toUpperCase()}
            </span>
          )}
          {canUpdate && (
            <label
              title="Upload photograph"
              className="absolute bottom-1 right-1 p-1 bg-white/90 border border-slate-300 rounded cursor-pointer hover:bg-white"
            >
              <Camera className="h-3.5 w-3.5 text-slate-700" aria-hidden="true" />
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
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            {student.fullName}
          </h1>
          <p className="text-xs text-slate-600 font-mono tabular-nums">
            {student.studentCode}
            <span aria-hidden="true" className="mx-2 text-slate-300">
              ·
            </span>
            Admission {student.admissionNumber}
            <span aria-hidden="true" className="mx-2 text-slate-300">
              ·
            </span>
            <span className="font-sans font-medium capitalize text-slate-800">
              {student.status}
            </span>
          </p>
          <p className="text-sm text-slate-600">
            {student.currentPlacement
              ? `${student.currentPlacement.academicYear} · ${student.currentPlacement.className} - Section ${student.currentPlacement.sectionName}${student.currentPlacement.rollNumber ? ` · Roll ${student.currentPlacement.rollNumber}` : ''}`
              : 'No active class placement'}
          </p>
        </div>
      </section>

      {/* Tabs */}
      <div className="border-b border-slate-200 overflow-x-auto">
        <div className="flex items-center gap-6 min-w-max">
          {tabs.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                tab === item.key
                  ? 'border-blue-700 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-8 bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
            <div className="px-6 py-4">
              <h2 className="text-sm font-semibold text-slate-900">Personal information</h2>
            </div>
            <div className="px-6 py-4 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <Field label="Date of birth" value={student.dateOfBirth} mono />
              <Field label="Gender" value={humanize(student.gender)} />
              <Field label="Blood group" value={student.bloodGroup ?? 'Not specified'} />
              <Field label="Nationality" value={student.nationality} />
              <Field label="Admission date" value={student.admissionDate} mono />
              <Field label="Previous school" value={student.previousSchool ?? '—'} />
              <div className="sm:col-span-2">
                <Field label="Present address" value={student.presentAddress} />
              </div>
              <div className="sm:col-span-2">
                <Field label="Permanent address" value={student.permanentAddress} />
              </div>
              {student.statusReason && (
                <div className="sm:col-span-2">
                  <Field label="Status note" value={student.statusReason} />
                </div>
              )}
            </div>
          </section>

          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Lifecycle actions</h2>
            <div className="space-y-2">
              {canTransfer && student.status === 'active' && (
                <button
                  type="button"
                  onClick={() => setPlacementModal('assign')}
                  className="w-full px-3 py-2 text-xs font-medium text-left text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  Assign class / section / roll
                </button>
              )}
              {canPromote && student.status === 'active' && (
                <button
                  type="button"
                  onClick={() => setPlacementModal('year-transition')}
                  className="w-full px-3 py-2 text-xs font-medium text-left text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  Academic year transition
                </button>
              )}
              {canWithdraw && student.status === 'active' && (
                <>
                  <button
                    type="button"
                    onClick={() => setExitModal('graduate')}
                    className="w-full px-3 py-2 text-xs font-medium text-left text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                  >
                    Mark as graduated
                  </button>
                  <button
                    type="button"
                    onClick={() => setExitModal('withdraw')}
                    className="w-full px-3 py-2 text-xs font-medium text-left text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md"
                  >
                    Withdraw student
                  </button>
                </>
              )}
              {canArchive && student.status === 'active' && (
                <button
                  type="button"
                  onClick={() => void handleStatusChange('inactive')}
                  className="w-full px-3 py-2 text-xs font-medium text-left text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  Deactivate record
                </button>
              )}
              {canArchive && student.status === 'inactive' && (
                <button
                  type="button"
                  onClick={() => void handleStatusChange('active')}
                  className="w-full px-3 py-2 text-xs font-medium text-left text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md"
                >
                  Activate record
                </button>
              )}
              {canArchive && student.status !== 'archived' && (
                <button
                  type="button"
                  onClick={() => void handleStatusChange('archived')}
                  className="w-full px-3 py-2 text-xs font-medium text-left text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                >
                  Archive record
                </button>
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'guardians' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-900">Linked guardians</h2>
            {canManageGuardians && (
              <button
                type="button"
                onClick={() => setGuardianModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add / link guardian
              </button>
            )}
          </div>
          {profile.guardians.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No guardians linked to this student yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {profile.guardians.map((g) => (
                <div key={g.linkId} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="space-y-1 text-sm">
                    <div className="font-medium text-slate-900">
                      {g.fullName}
                      <span className="ml-2 text-xs font-normal text-slate-500">
                        {humanize(g.relationship)}
                        {g.isPrimary ? ' · Primary guardian' : ''}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {g.phone}
                      {g.email ? ` · ${g.email}` : ''}
                      {g.occupation ? ` · ${g.occupation}` : ''}
                    </p>
                    <p className="text-xs text-slate-500">{g.address}</p>
                    <div className="pt-1 flex flex-wrap items-center gap-4 text-xs text-slate-700">
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={!canManageGuardians}
                          checked={g.isPrimary}
                          onChange={(e) =>
                            void handleToggleGuardianFlag(g, { isPrimary: e.target.checked })
                          }
                        />
                        Primary
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={!canManageGuardians}
                          checked={g.isEmergencyContact}
                          onChange={(e) =>
                            void handleToggleGuardianFlag(g, {
                              isEmergencyContact: e.target.checked,
                            })
                          }
                        />
                        Emergency contact
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={!canManageGuardians}
                          checked={g.authorizedPickup}
                          onChange={(e) =>
                            void handleToggleGuardianFlag(g, {
                              authorizedPickup: e.target.checked,
                            })
                          }
                        />
                        Authorized pickup
                      </label>
                    </div>
                  </div>
                  {canManageGuardians && (
                    <button
                      type="button"
                      onClick={() => void handleUnlinkGuardian(g.linkId)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Unlink
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'placements' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[680px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Academic year</th>
                <th className="py-3 px-4">Class & section</th>
                <th className="py-3 px-4">Roll</th>
                <th className="py-3 px-4">Event</th>
                <th className="py-3 px-4">Period</th>
                <th className="py-3 px-5">Recorded by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {profile.enrollmentHistory.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-5 text-center text-slate-500">
                    No enrollment records found.
                  </td>
                </tr>
              ) : (
                profile.enrollmentHistory.map((row) => (
                  <tr key={row.id}>
                    <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-900">
                      {row.academicYear}
                      {row.isCurrent ? ' · Current' : ''}
                    </td>
                    <td className="py-3 px-4">
                      {row.className} - {row.sectionName}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">
                      {row.rollNumber ?? '—'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{humanize(row.eventType)}</td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600">
                      {row.effectiveDate} → {row.endedDate ?? 'Present'}
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-600">
                      {row.recordedByName ?? '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      )}

      {tab === 'lifecycle' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[700px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Date</th>
                <th className="py-3 px-4">Event</th>
                <th className="py-3 px-4">From</th>
                <th className="py-3 px-4">To</th>
                <th className="py-3 px-5">Reason / notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {profile.lifecycleHistory.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-5 text-center text-slate-500">
                    No lifecycle events recorded.
                  </td>
                </tr>
              ) : (
                profile.lifecycleHistory.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-600">
                      {ev.effectiveDate}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900">
                      {humanize(ev.eventType)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {ev.fromClass
                        ? `${ev.fromAcademicYear} · ${ev.fromClass}-${ev.fromSection}`
                        : '—'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {ev.toClass ? `${ev.toAcademicYear} · ${ev.toClass}-${ev.toSection}` : '—'}
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-600">
                      {ev.reason ?? ev.notes ?? '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      )}

      {tab === 'documents' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-900">Protected student documents</h2>
            {canManageDocs && (
              <button
                type="button"
                onClick={() => setUploadDocOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                Upload document
              </button>
            )}
          </div>
          {profile.documents.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No documents uploaded for this student.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {profile.documents.map((doc) => (
                <div key={doc.id} className="px-6 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 truncate">{doc.title}</div>
                    <div className="text-xs text-slate-500">
                      {humanize(doc.documentType)} · {doc.originalFilename} ·{' '}
                      <span className="font-mono tabular-nums">{formatBytes(doc.fileSizeBytes)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {canReadDocs && (
                      <a
                        href={`/api/students/${student.id}/documents/${doc.id}/download`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 rounded-md"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Download
                      </a>
                    )}
                    {canManageDocs && (
                      <button
                        type="button"
                        onClick={() => void handleArchiveDocument(doc.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Archive
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'modules' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[
            { title: 'Attendance history', note: 'Available once Module 5 (Attendance) is implemented.' },
            { title: 'Examination results', note: 'Available once Module 6 (Examinations & Grading) is implemented.' },
            { title: 'Fee records', note: 'Available once Module 7 (Fees & Finance) is implemented.' },
            { title: 'Outstanding balances', note: 'Available once Module 7 (Fees & Finance) is implemented.' },
          ].map((item) => (
            <div key={item.title} className="bg-white border border-slate-200 rounded-lg p-6 space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">{item.title}</h3>
              <p className="text-xs text-slate-500">{item.note} No placeholder data is shown.</p>
            </div>
          ))}
        </div>
      )}

      {tab === 'audit' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[600px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Timestamp</th>
                <th className="py-3 px-4">Event</th>
                <th className="py-3 px-4">Actor</th>
                <th className="py-3 px-5">Severity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {profile.auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 px-5 text-center text-slate-500 text-sm">
                    No audit activity recorded for this student yet.
                  </td>
                </tr>
              ) : (
                profile.auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-3 px-5 font-mono tabular-nums text-slate-600">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-900">{log.eventType}</td>
                    <td className="py-3 px-4 text-slate-700">{log.actorName ?? 'System'}</td>
                    <td className="py-3 px-5 capitalize text-slate-600">{log.severity}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      )}

      {editOpen && (
        <StudentFormModal
          mode="edit"
          initial={student}
          onClose={() => setEditOpen(false)}
          onSuccess={() => {
            setEditOpen(false);
            setNotice('Student profile updated.');
            void loadProfile();
          }}
        />
      )}

      {placementModal && (
        <PlacementTransitionModal
          studentId={student.id}
          kind={placementModal}
          currentYear={student.currentPlacement?.academicYear ?? `${new Date().getFullYear()}`}
          currentClass={student.currentPlacement?.className ?? ''}
          currentSection={student.currentPlacement?.sectionName ?? ''}
          onClose={() => setPlacementModal(null)}
          onSuccess={() => {
            setPlacementModal(null);
            setNotice('Academic placement recorded.');
            void loadProfile();
          }}
        />
      )}

      {exitModal && (
        <ExitStudentModal
          studentId={student.id}
          kind={exitModal}
          onClose={() => setExitModal(null)}
          onSuccess={() => {
            setExitModal(null);
            setNotice(exitModal === 'withdraw' ? 'Student withdrawn.' : 'Student graduated.');
            void loadProfile();
          }}
        />
      )}

      {guardianModalOpen && (
        <LinkGuardianModal
          studentId={student.id}
          onClose={() => setGuardianModalOpen(false)}
          onSuccess={() => {
            setGuardianModalOpen(false);
            setNotice('Guardian linked.');
            void loadProfile();
          }}
        />
      )}

      {uploadDocOpen && (
        <UploadDocumentModal
          studentId={student.id}
          onClose={() => setUploadDocOpen(false)}
          onSuccess={() => {
            setUploadDocOpen(false);
            setNotice('Document uploaded.');
            void loadProfile();
          }}
        />
      )}
    </div>
  );
}

function Field({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="space-y-0.5">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`text-sm text-slate-900 ${mono ? 'font-mono tabular-nums' : ''}`}>{value}</div>
    </div>
  );
}

function PlacementTransitionModal({
  studentId,
  kind,
  currentYear,
  currentClass,
  currentSection,
  onClose,
  onSuccess,
}: {
  studentId: string;
  kind: PlacementModalKind;
  currentYear: string;
  currentClass: string;
  currentSection: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [academicYear, setAcademicYear] = useState(currentYear);
  const [className, setClassName] = useState(currentClass);
  const [sectionName, setSectionName] = useState(currentSection);
  const [rollNumber, setRollNumber] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}/${kind}`, {
        method: 'POST',
        body: JSON.stringify({
          academicYear,
          className,
          sectionName,
          rollNumber: rollNumber || null,
          effectiveDate,
          notes: notes || null,
        }),
      });
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save placement.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">{humanize(kind)}</h2>
          <button type="button" onClick={onClose} aria-label="Close"><X className="h-4 w-4 text-slate-500" /></button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4">
          {error && <div className="border border-red-200 bg-red-50 px-3 py-2 rounded text-sm text-red-800">{error}</div>}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Academic year</label>
              <input value={academicYear} onChange={(e) => setAcademicYear(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Effective date</label>
              <input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Class</label>
              <input value={className} onChange={(e) => setClassName(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Section</label>
              <input value={sectionName} onChange={(e) => setSectionName(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Roll number (optional)</label>
            <input value={rollNumber} onChange={(e) => setRollNumber(e.target.value)} className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Notes (optional)</label>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full p-2.5 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-slate-300 rounded-md">Cancel</button>
            <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md disabled:opacity-60">
              {submitting ? 'Saving' : 'Confirm'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ExitStudentModal({
  studentId,
  kind,
  onClose,
  onSuccess,
}: {
  studentId: string;
  kind: 'withdraw' | 'graduate';
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}/${kind}`, {
        method: 'POST',
        body: JSON.stringify({ effectiveDate, reason, notes: notes || null }),
      });
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            {kind === 'withdraw' ? 'Withdraw student' : 'Graduate student'}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close"><X className="h-4 w-4 text-slate-500" /></button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4">
          {error && <div className="border border-red-200 bg-red-50 px-3 py-2 rounded text-sm text-red-800">{error}</div>}
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Effective date</label>
            <input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Reason</label>
            <input value={reason} onChange={(e) => setReason(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Notes (optional)</label>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full p-2.5 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-slate-300 rounded-md">Cancel</button>
            <button type="submit" disabled={submitting} className={`px-4 py-2 text-sm font-medium text-white rounded-md disabled:opacity-60 ${kind === 'withdraw' ? 'bg-red-700 hover:bg-red-800' : 'bg-blue-700 hover:bg-blue-800'}`}>
              {submitting ? 'Saving' : kind === 'withdraw' ? 'Confirm withdrawal' : 'Confirm graduation'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function LinkGuardianModal({
  studentId,
  onClose,
  onSuccess,
}: {
  studentId: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [existingSearch, setExistingSearch] = useState('');
  const [existingOptions, setExistingOptions] = useState<GuardianRecord[]>([]);
  const [selectedGuardianId, setSelectedGuardianId] = useState('');

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [occupation, setOccupation] = useState('');
  const [address, setAddress] = useState('');

  const [relationship, setRelationship] = useState<GuardianRelationship>('father');
  const [isPrimary, setIsPrimary] = useState(false);
  const [isEmergencyContact, setIsEmergencyContact] = useState(true);
  const [authorizedPickup, setAuthorizedPickup] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function searchGuardians() {
    const res = await apiRequest<PaginatedResponse<GuardianRecord>>(
      `/api/guardians?search=${encodeURIComponent(existingSearch)}&pageSize=20`,
    );
    setExistingOptions(res.items);
  }

  useEffect(() => {
    if (mode === 'existing') {
      void searchGuardians();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const payload =
        mode === 'existing'
          ? {
              guardianId: selectedGuardianId,
              relationship,
              isPrimary,
              isEmergencyContact,
              authorizedPickup,
            }
          : {
              guardian: { fullName, phone, email: email || null, occupation: occupation || null, address },
              relationship,
              isPrimary,
              isEmergencyContact,
              authorizedPickup,
            };

      await apiRequest(`/api/students/${studentId}/guardians`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to link guardian.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-lg overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Link guardian</h2>
          <button type="button" onClick={onClose} aria-label="Close"><X className="h-4 w-4 text-slate-500" /></button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 overflow-y-auto space-y-4">
          <div className="inline-flex p-1 bg-slate-100 rounded-md text-xs font-medium">
            <button type="button" onClick={() => setMode('new')} className={`px-3 py-1 rounded ${mode === 'new' ? 'bg-white border border-slate-200 text-slate-900' : 'text-slate-600'}`}>
              New guardian
            </button>
            <button type="button" onClick={() => setMode('existing')} className={`px-3 py-1 rounded ${mode === 'existing' ? 'bg-white border border-slate-200 text-slate-900' : 'text-slate-600'}`}>
              Link existing
            </button>
          </div>

          {error && <div className="border border-red-200 bg-red-50 px-3 py-2 rounded text-sm text-red-800">{error}</div>}

          {mode === 'existing' ? (
            <div className="space-y-3">
              <div className="flex gap-2">
                <input value={existingSearch} onChange={(e) => setExistingSearch(e.target.value)} placeholder="Search name, phone, email..." className="flex-1 h-9 px-3 text-sm border border-slate-300 rounded-md" />
                <button type="button" onClick={() => void searchGuardians()} className="px-3 h-9 text-xs font-medium border border-slate-300 rounded-md">Search</button>
              </div>
              <select value={selectedGuardianId} onChange={(e) => setSelectedGuardianId(e.target.value)} required className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white">
                <option value="">Select guardian...</option>
                {existingOptions.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.fullName} · {g.phone} ({g.linkedStudentCount} linked)
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2 space-y-1">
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
              <div className="sm:col-span-2 space-y-1">
                <label className="text-xs font-medium text-slate-700">Occupation (optional)</label>
                <input value={occupation} onChange={(e) => setOccupation(e.target.value)} className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
              </div>
              <div className="sm:col-span-2 space-y-1">
                <label className="text-xs font-medium text-slate-700">Address</label>
                <textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} required className="w-full p-2.5 text-sm border border-slate-300 rounded-md" />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Relationship</label>
            <select value={relationship} onChange={(e) => setRelationship(e.target.value as GuardianRelationship)} className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md bg-white">
              {GUARDIAN_RELATIONSHIPS.map((rel) => (
                <option key={rel} value={rel}>{humanize(rel)}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-slate-700">
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} />
              Primary guardian
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={isEmergencyContact} onChange={(e) => setIsEmergencyContact(e.target.checked)} />
              Emergency contact
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={authorizedPickup} onChange={(e) => setAuthorizedPickup(e.target.checked)} />
              Authorized pickup
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-slate-300 rounded-md">Cancel</button>
            <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md disabled:opacity-60">
              {submitting ? 'Linking' : 'Save guardian'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function UploadDocumentModal({
  studentId,
  onClose,
  onSuccess,
}: {
  studentId: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [documentType, setDocumentType] = useState<StudentDocumentType>('birth_certificate');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!file) {
      setError('Choose a PDF, PNG, JPEG, or WebP file.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const contentBase64 = await fileToBase64(file);
      await apiRequest(`/api/students/${studentId}/documents`, {
        method: 'POST',
        body: JSON.stringify({
          documentType,
          title,
          originalFilename: file.name,
          mimeType: file.type,
          contentBase64,
          notes: notes || null,
        }),
      });
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload document.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Upload student document</h2>
          <button type="button" onClick={onClose} aria-label="Close"><X className="h-4 w-4 text-slate-500" /></button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4">
          {error && <div className="border border-red-200 bg-red-50 px-3 py-2 rounded text-sm text-red-800">{error}</div>}
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Document type</label>
            <select value={documentType} onChange={(e) => setDocumentType(e.target.value as StudentDocumentType)} className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md bg-white">
              {DOCUMENT_TYPES.map((dt) => (
                <option key={dt} value={dt}>{humanize(dt)}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Title</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} required className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">File (PDF, PNG, JPEG, WebP · max 5 MB)</label>
            <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required className="w-full text-xs" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Notes (optional)</label>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full p-2.5 text-sm border border-slate-300 rounded-md" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm border border-slate-300 rounded-md">Cancel</button>
            <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md disabled:opacity-60">
              {submitting ? 'Uploading' : 'Upload'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
