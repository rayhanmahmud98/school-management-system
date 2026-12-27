import { useCallback, useEffect, useState } from 'react';
import type {
  AcademicYearRecord,
  ClassRecord,
  EligibleTeacherOption,
  SectionRecord,
  SubjectRecord,
  TeacherAssignmentRecord,
} from '../../../shared/schemas/academics.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';
import { AcademicYearsPanel } from './AcademicYearsPanel.tsx';
import { ClassesPanel, SectionsPanel } from './ClassesSectionsPanel.tsx';
import { ClassRoutinePanel } from './ClassRoutinePanel.tsx';
import { SubjectsPanel, TeacherAssignmentsPanel } from './SubjectsAssignmentsPanel.tsx';

type AcademicTab = 'years' | 'classes' | 'sections' | 'subjects' | 'assignments' | 'routines';

interface AcademicsViewProps {
  currentUser: AuthenticatedUser;
}

const TABS: Array<{ key: AcademicTab; label: string }> = [
  { key: 'years', label: 'Academic years' },
  { key: 'classes', label: 'Classes' },
  { key: 'sections', label: 'Sections' },
  { key: 'subjects', label: 'Subjects' },
  { key: 'assignments', label: 'Teacher assignments' },
  { key: 'routines', label: 'Class routine' },
];

export function AcademicsView({ currentUser }: AcademicsViewProps) {
  const [tab, setTab] = useState<AcademicTab>('years');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [years, setYears] = useState<AcademicYearRecord[]>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [sections, setSections] = useState<SectionRecord[]>([]);
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [teachers, setTeachers] = useState<EligibleTeacherOption[]>([]);
  const [assignments, setAssignments] = useState<TeacherAssignmentRecord[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [yRes, cRes, sRes, subRes, tRes, aRes] = await Promise.all([
        apiRequest<{ items: AcademicYearRecord[] }>('/api/academics/years'),
        apiRequest<{ items: ClassRecord[] }>('/api/academics/classes?includeArchived=true'),
        apiRequest<{ items: SectionRecord[] }>('/api/academics/sections'),
        apiRequest<{ items: SubjectRecord[] }>('/api/academics/subjects?includeArchived=true'),
        apiRequest<{ items: EligibleTeacherOption[] }>('/api/academics/eligible-teachers'),
        apiRequest<{ items: TeacherAssignmentRecord[] }>('/api/academics/assignments'),
      ]);
      setYears(yRes.items);
      setClasses(cRes.items);
      setSections(sRes.items);
      setSubjects(subRes.items);
      setTeachers(tRes.items);
      setAssignments(aRes.items);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to load academic structure.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Academics & class routines
        </h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Academic years, classes, sections, subjects, teacher allocations, and conflict-checked timetables.
        </p>
      </div>

      <div className="border-b border-slate-200 flex overflow-x-auto gap-6">
        {TABS.map((item) => (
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

      {error && (
        <div className="p-4 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-slate-500">Loading academic configuration...</p>
      ) : (
        <>
          {tab === 'years' && (
            <AcademicYearsPanel
              years={years}
              canManage={can(currentUser, 'academics.years.manage')}
              onRefresh={loadAll}
            />
          )}
          {tab === 'classes' && (
            <ClassesPanel
              classes={classes}
              canManage={can(currentUser, 'academics.classes.manage')}
              onRefresh={loadAll}
            />
          )}
          {tab === 'sections' && (
            <SectionsPanel
              years={years}
              classes={classes}
              sections={sections}
              teachers={teachers}
              canManage={can(currentUser, 'academics.classes.manage')}
              onRefresh={loadAll}
            />
          )}
          {tab === 'subjects' && (
            <SubjectsPanel
              subjects={subjects}
              classes={classes}
              canManage={can(currentUser, 'academics.subjects.manage')}
              onRefresh={loadAll}
            />
          )}
          {tab === 'assignments' && (
            <TeacherAssignmentsPanel
              years={years}
              sections={sections}
              subjects={subjects}
              teachers={teachers}
              assignments={assignments}
              canManage={can(currentUser, 'academics.assignments.manage')}
              onRefresh={loadAll}
            />
          )}
          {tab === 'routines' && (
            <ClassRoutinePanel
              years={years}
              sections={sections}
              subjects={subjects}
              teachers={teachers}
              canManage={can(currentUser, 'academics.routines.manage')}
            />
          )}
        </>
      )}
    </div>
  );
}
