import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import {
  BLOOD_GROUPS,
  STUDENT_GENDERS,
  studentRegistrationSchema,
  updateStudentSchema,
  type BloodGroup,
  type StudentDetailRecord,
  type StudentGender,
} from '../../../shared/schemas/students.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';

interface StudentFormModalProps {
  mode: 'create' | 'edit';
  initial?: StudentDetailRecord;
  onClose: () => void;
  onSuccess: (student: StudentDetailRecord) => void;
}

export function StudentFormModal({ mode, initial, onClose, onSuccess }: StudentFormModalProps) {
  const [studentCode, setStudentCode] = useState(initial?.studentCode ?? '');
  const [admissionNumber, setAdmissionNumber] = useState(initial?.admissionNumber ?? '');
  const [fullName, setFullName] = useState(initial?.fullName ?? '');
  const [photoUrl, setPhotoUrl] = useState(initial?.photoUrl ?? '');
  const [dateOfBirth, setDateOfBirth] = useState(initial?.dateOfBirth ?? '');
  const [gender, setGender] = useState<StudentGender>(initial?.gender ?? 'unspecified');
  const [bloodGroup, setBloodGroup] = useState<BloodGroup | ''>(initial?.bloodGroup ?? '');
  const [nationality, setNationality] = useState(initial?.nationality ?? '');
  const [presentAddress, setPresentAddress] = useState(initial?.presentAddress ?? '');
  const [permanentAddress, setPermanentAddress] = useState(initial?.permanentAddress ?? '');
  const [admissionDate, setAdmissionDate] = useState(
    initial?.admissionDate ?? new Date().toISOString().slice(0, 10),
  );
  const [previousSchool, setPreviousSchool] = useState(initial?.previousSchool ?? '');
  const [academicYear, setAcademicYear] = useState(
    initial?.currentPlacement?.academicYear ?? `${new Date().getFullYear()}`,
  );
  const [className, setClassName] = useState(initial?.currentPlacement?.className ?? '');
  const [sectionName, setSectionName] = useState(initial?.currentPlacement?.sectionName ?? '');
  const [rollNumber, setRollNumber] = useState(initial?.currentPlacement?.rollNumber ?? '');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});

    if (mode === 'create') {
      const parsed = studentRegistrationSchema.safeParse({
        studentCode: studentCode || null,
        admissionNumber,
        fullName,
        photoUrl: photoUrl || null,
        dateOfBirth,
        gender,
        bloodGroup: bloodGroup || null,
        nationality,
        presentAddress,
        permanentAddress,
        admissionDate,
        previousSchool: previousSchool || null,
        academicYear,
        className,
        sectionName,
        rollNumber: rollNumber || null,
      });

      if (!parsed.success) {
        const next: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path[0];
          if (typeof key === 'string' && !next[key]) next[key] = issue.message;
        }
        setFieldErrors(next);
        return;
      }

      setSubmitting(true);
      try {
        const result = await apiRequest<{ student: StudentDetailRecord }>('/api/students', {
          method: 'POST',
          body: JSON.stringify(parsed.data),
        });
        onSuccess(result.student);
      } catch (err) {
        if (err instanceof ApiClientError && err.details) {
          const next: Record<string, string> = {};
          for (const d of err.details) next[d.field] = d.message;
          setFieldErrors(next);
        }
        setError(err instanceof Error ? err.message : 'Unable to register student.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!initial) return;
    const parsed = updateStudentSchema.safeParse({
      admissionNumber,
      fullName,
      photoUrl: photoUrl || null,
      dateOfBirth,
      gender,
      bloodGroup: bloodGroup || null,
      nationality,
      presentAddress,
      permanentAddress,
      admissionDate,
      previousSchool: previousSchool || null,
    });

    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === 'string' && !next[key]) next[key] = issue.message;
      }
      setFieldErrors(next);
      return;
    }

    setSubmitting(true);
    try {
      const result = await apiRequest<{ student: StudentDetailRecord }>(
        `/api/students/${initial.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify(parsed.data),
        },
      );
      onSuccess(result.student);
    } catch (err) {
      if (err instanceof ApiClientError && err.details) {
        const next: Record<string, string> = {};
        for (const d of err.details) next[d.field] = d.message;
        setFieldErrors(next);
      }
      setError(err instanceof Error ? err.message : 'Unable to update student.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <h2 className="text-base font-semibold text-slate-900">
            {mode === 'create' ? 'Register student' : 'Edit student profile'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="p-6 overflow-y-auto space-y-5">
          {error && (
            <div
              role="alert"
              className="border border-red-200 bg-red-50 px-3.5 py-2.5 rounded-md text-sm text-red-800"
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {mode === 'create' && (
              <div className="space-y-1">
                <label className="block text-sm font-medium text-slate-800">
                  Student ID (optional)
                </label>
                <input
                  type="text"
                  value={studentCode}
                  onChange={(e) => setStudentCode(e.target.value)}
                  placeholder="Auto-generated if blank"
                  className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
                />
                {fieldErrors.studentCode && (
                  <p className="text-xs text-red-700">{fieldErrors.studentCode}</p>
                )}
              </div>
            )}
            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-800">Admission number</label>
              <input
                type="text"
                value={admissionNumber}
                onChange={(e) => setAdmissionNumber(e.target.value)}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.admissionNumber && (
                <p className="text-xs text-red-700">{fieldErrors.admissionNumber}</p>
              )}
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="block text-sm font-medium text-slate-800">Full name</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.fullName && (
                <p className="text-xs text-red-700">{fieldErrors.fullName}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-800">Date of birth</label>
              <input
                type="date"
                value={dateOfBirth}
                onChange={(e) => setDateOfBirth(e.target.value)}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.dateOfBirth && (
                <p className="text-xs text-red-700">{fieldErrors.dateOfBirth}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-800">Gender</label>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value as StudentGender)}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
              >
                {STUDENT_GENDERS.map((g) => (
                  <option key={g} value={g}>
                    {g.charAt(0).toUpperCase() + g.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-800">Blood group</label>
              <select
                value={bloodGroup}
                onChange={(e) => setBloodGroup(e.target.value as BloodGroup | '')}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Not specified</option>
                {BLOOD_GROUPS.map((bg) => (
                  <option key={bg} value={bg}>
                    {bg}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-800">Nationality</label>
              <input
                type="text"
                value={nationality}
                onChange={(e) => setNationality(e.target.value)}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.nationality && (
                <p className="text-xs text-red-700">{fieldErrors.nationality}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-800">Admission date</label>
              <input
                type="date"
                value={admissionDate}
                onChange={(e) => setAdmissionDate(e.target.value)}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.admissionDate && (
                <p className="text-xs text-red-700">{fieldErrors.admissionDate}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-800">
                Previous school (optional)
              </label>
              <input
                type="text"
                value={previousSchool}
                onChange={(e) => setPreviousSchool(e.target.value)}
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="block text-sm font-medium text-slate-800">
                Photograph URL (optional)
              </label>
              <input
                type="url"
                value={photoUrl}
                onChange={(e) => setPhotoUrl(e.target.value)}
                placeholder="https://... (or upload image file from the profile)"
                className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.photoUrl && (
                <p className="text-xs text-red-700">{fieldErrors.photoUrl}</p>
              )}
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="block text-sm font-medium text-slate-800">Present address</label>
              <textarea
                rows={2}
                value={presentAddress}
                onChange={(e) => setPresentAddress(e.target.value)}
                className="w-full p-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.presentAddress && (
                <p className="text-xs text-red-700">{fieldErrors.presentAddress}</p>
              )}
            </div>
            <div className="space-y-1 sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-sm font-medium text-slate-800">
                  Permanent address
                </label>
                <button
                  type="button"
                  onClick={() => setPermanentAddress(presentAddress)}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  Same as present
                </button>
              </div>
              <textarea
                rows={2}
                value={permanentAddress}
                onChange={(e) => setPermanentAddress(e.target.value)}
                className="w-full p-3 text-sm border border-slate-300 rounded-md"
              />
              {fieldErrors.permanentAddress && (
                <p className="text-xs text-red-700">{fieldErrors.permanentAddress}</p>
              )}
            </div>
          </div>

          {mode === 'create' && (
            <div className="pt-4 border-t border-slate-200 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">Initial academic placement</h3>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Academic year</label>
                  <input
                    type="text"
                    value={academicYear}
                    onChange={(e) => setAcademicYear(e.target.value)}
                    placeholder="2026"
                    className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  {fieldErrors.academicYear && (
                    <p className="text-xs text-red-700">{fieldErrors.academicYear}</p>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Class</label>
                  <input
                    type="text"
                    value={className}
                    onChange={(e) => setClassName(e.target.value)}
                    placeholder="Grade 6"
                    className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  {fieldErrors.className && (
                    <p className="text-xs text-red-700">{fieldErrors.className}</p>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Section</label>
                  <input
                    type="text"
                    value={sectionName}
                    onChange={(e) => setSectionName(e.target.value)}
                    placeholder="A"
                    className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md"
                  />
                  {fieldErrors.sectionName && (
                    <p className="text-xs text-red-700">{fieldErrors.sectionName}</p>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Roll (optional)</label>
                  <input
                    type="text"
                    value={rollNumber}
                    onChange={(e) => setRollNumber(e.target.value)}
                    placeholder="01"
                    className="w-full h-9 px-3 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md"
            >
              {submitting
                ? 'Saving'
                : mode === 'create'
                  ? 'Register student'
                  : 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
