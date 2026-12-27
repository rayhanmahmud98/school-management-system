import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import {
  employmentTypes,
  staffBloodGroups,
  staffGenders,
  staffTypes,
  type EmploymentType,
  type StaffBloodGroup,
  type StaffDetail,
  type StaffGender,
  type StaffLinkableUser,
  type StaffType,
} from '../../../shared/schemas/staff.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';

interface StaffFormModalProps {
  mode: 'create' | 'edit';
  initialStaff?: StaffDetail;
  canLinkUser: boolean;
  onClose: () => void;
  onSaved: (staff: StaffDetail) => void;
}

function labelize(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function StaffFormModal({
  mode,
  initialStaff,
  canLinkUser,
  onClose,
  onSaved,
}: StaffFormModalProps) {
  const [employeeCode, setEmployeeCode] = useState(initialStaff?.employeeCode ?? '');
  const [userId, setUserId] = useState(initialStaff?.userId ?? '');
  const [staffType, setStaffType] = useState<StaffType>(initialStaff?.staffType ?? 'teacher');
  const [fullName, setFullName] = useState(initialStaff?.fullName ?? '');
  const [email, setEmail] = useState(initialStaff?.email ?? '');
  const [phone, setPhone] = useState(initialStaff?.phone ?? '');
  const [dateOfBirth, setDateOfBirth] = useState(initialStaff?.dateOfBirth ?? '');
  const [gender, setGender] = useState<StaffGender>(initialStaff?.gender ?? 'unspecified');
  const [bloodGroup, setBloodGroup] = useState<StaffBloodGroup | ''>(
    initialStaff?.bloodGroup ?? '',
  );
  const [nationality, setNationality] = useState(initialStaff?.nationality ?? '');
  const [presentAddress, setPresentAddress] = useState(initialStaff?.presentAddress ?? '');
  const [permanentAddress, setPermanentAddress] = useState(initialStaff?.permanentAddress ?? '');
  const [emergencyContactName, setEmergencyContactName] = useState(
    initialStaff?.emergencyContactName ?? '',
  );
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(
    initialStaff?.emergencyContactPhone ?? '',
  );
  const [emergencyContactRelation, setEmergencyContactRelation] = useState(
    initialStaff?.emergencyContactRelation ?? '',
  );
  const [joiningDate, setJoiningDate] = useState(
    initialStaff?.joiningDate ?? new Date().toISOString().slice(0, 10),
  );
  const [employmentType, setEmploymentType] = useState<EmploymentType>(
    initialStaff?.employmentType ?? 'full_time',
  );
  const [department, setDepartment] = useState(initialStaff?.department ?? '');
  const [designation, setDesignation] = useState(initialStaff?.designation ?? '');
  const [primarySubject, setPrimarySubject] = useState(initialStaff?.primarySubject ?? '');
  const [salaryGrade, setSalaryGrade] = useState(initialStaff?.salaryGrade ?? '');
  const [notes, setNotes] = useState('');

  const [linkableUsers, setLinkableUsers] = useState<StaffLinkableUser[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canLinkUser) return;
    const qs = initialStaff?.userId
      ? `?currentUserId=${encodeURIComponent(initialStaff.userId)}`
      : '';
    void apiRequest<{ users: StaffLinkableUser[] }>(`/api/staff/linkable-users${qs}`)
      .then((res) => setLinkableUsers(res.users))
      .catch(() => {
        // Non-blocking optional link list
      });
  }, [canLinkUser, initialStaff?.userId]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      if (mode === 'create') {
        const res = await apiRequest<{ staff: StaffDetail }>('/api/staff', {
          method: 'POST',
          body: JSON.stringify({
            employeeCode: employeeCode.trim() || null,
            userId: userId || null,
            staffType,
            fullName: fullName.trim(),
            email: email.trim() || null,
            phone: phone.trim(),
            dateOfBirth: dateOfBirth || null,
            gender,
            bloodGroup: bloodGroup || null,
            nationality: nationality.trim() || null,
            presentAddress: presentAddress.trim(),
            permanentAddress: permanentAddress.trim(),
            emergencyContactName: emergencyContactName.trim() || null,
            emergencyContactPhone: emergencyContactPhone.trim() || null,
            emergencyContactRelation: emergencyContactRelation.trim() || null,
            joiningDate,
            employmentType,
            department: department.trim(),
            designation: designation.trim(),
            primarySubject: primarySubject.trim() || null,
            salaryGrade: salaryGrade.trim() || null,
            notes: notes.trim() || null,
          }),
        });
        onSaved(res.staff);
      } else if (initialStaff) {
        const res = await apiRequest<{ staff: StaffDetail }>(`/api/staff/${initialStaff.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            userId: canLinkUser ? userId || null : undefined,
            staffType,
            fullName: fullName.trim(),
            email: email.trim() || null,
            phone: phone.trim(),
            dateOfBirth: dateOfBirth || null,
            gender,
            bloodGroup: bloodGroup || null,
            nationality: nationality.trim() || null,
            presentAddress: presentAddress.trim(),
            permanentAddress: permanentAddress.trim(),
            emergencyContactName: emergencyContactName.trim() || null,
            emergencyContactPhone: emergencyContactPhone.trim() || null,
            emergencyContactRelation: emergencyContactRelation.trim() || null,
            primarySubject: primarySubject.trim() || null,
            salaryGrade: salaryGrade.trim() || null,
          }),
        });
        onSaved(res.staff);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        const detailMsg = err.details?.map((d) => `${d.field}: ${d.message}`).join(' · ');
        setError(detailMsg ? `${err.message} (${detailMsg})` : err.message);
      } else {
        setError('Unable to save staff record.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-form-title"
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-white border border-slate-200 rounded-lg"
      >
        <div className="sticky top-0 bg-white px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 id="staff-form-title" className="text-base font-semibold text-slate-900">
              {mode === 'create' ? 'Register teacher or staff' : 'Edit staff profile'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {mode === 'create'
                ? 'Employee code is auto-generated if left blank.'
                : `Updating ${initialStaff?.employeeCode}. Department and designation changes use Employment history.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-6">
          {error && (
            <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
              {error}
            </div>
          )}

          <div className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Identity & contact
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {mode === 'create' && (
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Employee code (optional)</span>
                  <input
                    type="text"
                    value={employeeCode}
                    onChange={(e) => setEmployeeCode(e.target.value)}
                    placeholder="Auto-generated e.g. EMP-2026-0001"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </label>
              )}

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Staff category *</span>
                <select
                  value={staffType}
                  onChange={(e) => setStaffType(e.target.value as StaffType)}
                  required
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                >
                  {staffTypes.map((type) => (
                    <option key={type} value={type}>
                      {labelize(type)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                <span>Full name *</span>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Phone *</span>
                <input
                  type="text"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Work email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Date of birth</span>
                <input
                  type="date"
                  value={dateOfBirth}
                  onChange={(e) => setDateOfBirth(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Gender</span>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value as StaffGender)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                >
                  {staffGenders.map((g) => (
                    <option key={g} value={g}>
                      {labelize(g)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Blood group</span>
                <select
                  value={bloodGroup}
                  onChange={(e) => setBloodGroup(e.target.value as StaffBloodGroup | '')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                >
                  <option value="">Not specified</option>
                  {staffBloodGroups.map((bg) => (
                    <option key={bg} value={bg}>
                      {bg}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Nationality</span>
                <input
                  type="text"
                  value={nationality}
                  onChange={(e) => setNationality(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                <span>Present address *</span>
                <input
                  type="text"
                  required
                  value={presentAddress}
                  onChange={(e) => setPresentAddress(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                <span>Permanent address *</span>
                <input
                  type="text"
                  required
                  value={permanentAddress}
                  onChange={(e) => setPermanentAddress(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>
            </div>
          </div>

          <div className="space-y-4 pt-4 border-t border-slate-200">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Employment details
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {mode === 'create' && (
                <>
                  <label className="block space-y-1 text-xs font-medium text-slate-700">
                    <span>Joining date *</span>
                    <input
                      type="date"
                      required
                      value={joiningDate}
                      onChange={(e) => setJoiningDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                    />
                  </label>

                  <label className="block space-y-1 text-xs font-medium text-slate-700">
                    <span>Employment type *</span>
                    <select
                      value={employmentType}
                      onChange={(e) => setEmploymentType(e.target.value as EmploymentType)}
                      required
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                    >
                      {employmentTypes.map((et) => (
                        <option key={et} value={et}>
                          {labelize(et)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1 text-xs font-medium text-slate-700">
                    <span>Department *</span>
                    <input
                      type="text"
                      required
                      value={department}
                      onChange={(e) => setDepartment(e.target.value)}
                      placeholder="e.g. Science, Mathematics, Administration"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                    />
                  </label>

                  <label className="block space-y-1 text-xs font-medium text-slate-700">
                    <span>Designation *</span>
                    <input
                      type="text"
                      required
                      value={designation}
                      onChange={(e) => setDesignation(e.target.value)}
                      placeholder="e.g. Senior Teacher, Accountant"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                    />
                  </label>
                </>
              )}

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Primary subject / specialization</span>
                <input
                  type="text"
                  value={primarySubject}
                  onChange={(e) => setPrimarySubject(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Salary grade</span>
                <input
                  type="text"
                  value={salaryGrade}
                  onChange={(e) => setSalaryGrade(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>

              {canLinkUser && (
                <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                  <span>Linked login account (optional)</span>
                  <select
                    value={userId}
                    onChange={(e) => setUserId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  >
                    <option value="">No linked user account</option>
                    {linkableUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName} ({u.email} · {labelize(u.role)})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {mode === 'create' && (
                <label className="block space-y-1 text-xs font-medium text-slate-700 sm:col-span-2">
                  <span>Onboarding notes</span>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </label>
              )}
            </div>
          </div>

          <div className="space-y-4 pt-4 border-t border-slate-200">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Emergency contact
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Contact name</span>
                <input
                  type="text"
                  value={emergencyContactName}
                  onChange={(e) => setEmergencyContactName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>
              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Contact phone</span>
                <input
                  type="text"
                  value={emergencyContactPhone}
                  onChange={(e) => setEmergencyContactPhone(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>
              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Relationship</span>
                <input
                  type="text"
                  value={emergencyContactRelation}
                  onChange={(e) => setEmergencyContactRelation(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              {submitting
                ? 'Saving...'
                : mode === 'create'
                  ? 'Register staff'
                  : 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
