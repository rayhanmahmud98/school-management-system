import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ClipboardList, Edit3, Plus, Printer, Save, Send } from 'lucide-react';
import type {
  AcademicYearRecord,
  SectionRecord,
  SubjectRecord,
} from '../../../shared/schemas/academics.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  COMPONENT_TYPES,
  MARK_ENTRY_STATUSES,
  ROUNDING_MODES,
  type MarkEntryStatus,
  type RoundingMode,
} from '../../../shared/schemas/exams.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

type ExamTab =
  | 'my-results'
  | 'exams'
  | 'setup'
  | 'schedules'
  | 'marks'
  | 'results'
  | 'report-cards';

interface ExamsViewProps {
  currentUser: AuthenticatedUser;
}

interface GradingScaleItem {
  id: string;
  name: string;
  code: string;
  roundingMode: string;
  roundingDecimals: number;
  gpaScale: number;
  description: string | null;
  isDefault: boolean;
  bands: Array<{
    id: string;
    gradeLabel: string;
    minPercent: number;
    maxPercent: number;
    gradePoint: number;
    isPass: boolean;
  }>;
}

interface ExamTypeItem {
  id: string;
  name: string;
  code: string;
  description: string | null;
}

interface ExaminationItem {
  id: string;
  academicYearId: string;
  academicYearName: string;
  examTypeId: string;
  examTypeName: string;
  gradingScaleId: string;
  gradingScaleName: string;
  name: string;
  code: string;
  startDate: string;
  endDate: string;
  status: string;
  instructions: string | null;
  includeMeritRank: boolean;
  publicationCount: number;
  publishedAt: string | null;
  sectionCount: number;
  resultCount: number;
}

interface ExamSectionItem {
  classId: string;
  className: string;
  sectionId: string;
  sectionName: string;
}

interface ScheduleItem {
  id: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  room: string;
  class_name: string;
  section_name: string;
  subject_name: string;
  invigilator_name: string | null;
}

interface ComponentItem {
  id: string;
  subject_id: string;
  subject_name: string;
  component_name: string;
  component_type: string;
  full_marks: string;
  pass_marks: string;
  weight_percent: string;
  display_order: number;
}

interface MarksSheetResponse {
  components: Array<{
    id: string;
    componentName: string;
    componentType: string;
    fullMarks: number;
    passMarks: number;
    weightPercent: number;
  }>;
  students: Array<{
    studentId: string;
    fullName: string;
    studentCode: string;
    rollNumber: string | null;
  }>;
  entries: Array<{
    id: string;
    studentId: string;
    componentId: string;
    marksObtained: number | null;
    entryStatus: MarkEntryStatus;
    workflowStatus: string;
    remarks: string | null;
  }>;
}

interface ResultRow {
  id: string;
  student_id: string;
  student_name: string;
  student_code: string;
  class_name: string;
  section_name: string;
  total_full_marks: string;
  total_obtained_marks: string;
  percentage: string;
  gpa: string | null;
  overall_grade: string;
  is_passed: boolean;
  merit_rank: number | null;
  section_rank: number | null;
  attendance_present_days: number | null;
  attendance_total_days: number | null;
  published_at: string | null;
}

interface ReportCardPayload {
  examination: {
    id: string;
    name: string;
    code: string;
    status: string;
    start_date: string;
    end_date: string;
    published_at: string | null;
    academic_year_name: string;
    exam_type_name: string;
  };
  reportCards: Array<{
    id: string;
    student_id: string;
    student_name: string;
    student_code: string;
    admission_number: string;
    class_name: string;
    section_name: string;
    total_full_marks: string;
    total_obtained_marks: string;
    percentage: string;
    gpa: string | null;
    overall_grade: string;
    is_passed: boolean;
    merit_rank: number | null;
    section_rank: number | null;
    attendance_present_days: number | null;
    attendance_total_days: number | null;
    subjects: Array<{
      id: string;
      subject_name: string;
      subject_code: string;
      full_marks: string;
      obtained_marks: string;
      percentage: string;
      grade_label: string;
      grade_point: string;
      is_passed: boolean;
      is_optional: boolean;
      entry_summary: string;
    }>;
  }>;
}

interface MyResultRow {
  result_id: string;
  examination_id: string;
  examination_name: string;
  academic_year_name: string;
  student_id: string;
  student_name: string;
  student_code: string;
  class_name: string;
  section_name: string;
  total_full_marks: string;
  total_obtained_marks: string;
  percentage: string;
  gpa: string | null;
  overall_grade: string;
  is_passed: boolean;
  merit_rank: number | null;
  section_rank: number | null;
  published_at: string | null;
}

interface HistoryItem {
  id: string;
  versionNumber: number;
  action: string;
  notes: string | null;
  actedByName: string | null;
  actedAt: string;
}

interface CorrectionItem {
  id: string;
  studentName: string;
  studentCode: string;
  subjectName: string;
  componentName: string;
  previousMarks: number | null;
  newMarks: number | null;
  previousStatus: string;
  newStatus: string;
  reason: string;
  correctedByName: string | null;
  createdAt: string;
}

function labelize(v: string): string {
  return v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const DEFAULT_BANDS = [
  { gradeLabel: 'A+', minPercent: 80, maxPercent: 100, gradePoint: 5, isPass: true },
  { gradeLabel: 'A', minPercent: 70, maxPercent: 79.99, gradePoint: 4, isPass: true },
  { gradeLabel: 'A-', minPercent: 60, maxPercent: 69.99, gradePoint: 3.5, isPass: true },
  { gradeLabel: 'B', minPercent: 50, maxPercent: 59.99, gradePoint: 3, isPass: true },
  { gradeLabel: 'C', minPercent: 40, maxPercent: 49.99, gradePoint: 2, isPass: true },
  { gradeLabel: 'D', minPercent: 33, maxPercent: 39.99, gradePoint: 1, isPass: true },
  { gradeLabel: 'F', minPercent: 0, maxPercent: 32.99, gradePoint: 0, isPass: false },
];

export function ExamsView({ currentUser }: ExamsViewProps) {
  const isStudentOrParent = currentUser.role === 'student' || currentUser.role === 'parent';

  const [tab, setTab] = useState<ExamTab>(isStudentOrParent ? 'my-results' : 'exams');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Reference data
  const [years, setYears] = useState<AcademicYearRecord[]>([]);
  const [sections, setSections] = useState<SectionRecord[]>([]);
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [scales, setScales] = useState<GradingScaleItem[]>([]);
  const [types, setTypes] = useState<ExamTypeItem[]>([]);
  const [exams, setExams] = useState<ExaminationItem[]>([]);
  const [staffOptions, setStaffOptions] = useState<Array<{ id: string; fullName: string; employeeCode: string }>>([]);

  // Shared active examination selection
  const [selectedExamId, setSelectedExamId] = useState('');
  const [examSections, setExamSections] = useState<ExamSectionItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [components, setComponents] = useState<ComponentItem[]>([]);

  // My results (student/parent)
  const [myResults, setMyResults] = useState<MyResultRow[]>([]);

  // Exam creation state
  const [newExamName, setNewExamName] = useState('');
  const [newExamCode, setNewExamCode] = useState('');
  const [newExamYearId, setNewExamYearId] = useState('');
  const [newExamTypeId, setNewExamTypeId] = useState('');
  const [newExamScaleId, setNewExamScaleId] = useState('');
  const [newExamStart, setNewExamStart] = useState('');
  const [newExamEnd, setNewExamEnd] = useState('');
  const [newExamInstructions, setNewExamInstructions] = useState('');
  const [newExamMeritRank, setNewExamMeritRank] = useState(true);
  const [newExamSectionIds, setNewExamSectionIds] = useState<string[]>([]);

  // Exam type & grading scale forms
  const [typeName, setTypeName] = useState('');
  const [typeCode, setTypeCode] = useState('');
  const [typeDesc, setTypeDesc] = useState('');

  const [scaleName, setScaleName] = useState('');
  const [scaleCode, setScaleCode] = useState('');
  const [scaleRounding, setScaleRounding] = useState<RoundingMode>('half_up');
  const [scaleDecimals, setScaleDecimals] = useState(2);
  const [scaleGpa, setScaleGpa] = useState(5);
  const [scaleDefault, setScaleDefault] = useState(false);
  const [scaleBands, setScaleBands] = useState(DEFAULT_BANDS);

  // Schedule form
  const [schSectionId, setSchSectionId] = useState('');
  const [schSubjectId, setSchSubjectId] = useState('');
  const [schDate, setSchDate] = useState('');
  const [schStart, setSchStart] = useState('09:00');
  const [schEnd, setSchEnd] = useState('12:00');
  const [schRoom, setSchRoom] = useState('');
  const [schInvigilatorId, setSchInvigilatorId] = useState('');

  // Component form
  const [compSubjectId, setCompSubjectId] = useState('');
  const [compName, setCompName] = useState('');
  const [compType, setCompType] = useState<(typeof COMPONENT_TYPES)[number]>('written');
  const [compFull, setCompFull] = useState(100);
  const [compPass, setCompPass] = useState(33);
  const [compWeight, setCompWeight] = useState(100);

  // Marks entry
  const [marksSectionId, setMarksSectionId] = useState('');
  const [marksSubjectId, setMarksSubjectId] = useState('');
  const [marksSheet, setMarksSheet] = useState<MarksSheetResponse | null>(null);
  const [draftCells, setDraftCells] = useState<
    Record<string, { entryId?: string; status: MarkEntryStatus; marks: string; remarks: string }>
  >({});
  const [savingMarks, setSavingMarks] = useState(false);

  // Correction modal
  const [correcting, setCorrecting] = useState<{
    entryId: string;
    studentName: string;
    componentName: string;
    fullMarks: number;
    status: MarkEntryStatus;
    marks: string;
    reason: string;
  } | null>(null);

  // Results & publication
  const [results, setResults] = useState<ResultRow[]>([]);
  const [resultStatus, setResultStatus] = useState('');
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [corrections, setCorrections] = useState<CorrectionItem[]>([]);
  const [actionNotes, setActionNotes] = useState('');

  // Report cards
  const [reportData, setReportData] = useState<ReportCardPayload | null>(null);

  const canManageExams = can(currentUser, 'exams.manage');
  const canManageSchedules = can(currentUser, 'exams.schedules.manage');
  const canManageComponents = can(currentUser, 'exams.components.manage');
  const canEnterMarks = can(currentUser, 'exams.marks.enter');
  const canCorrectMarks = can(currentUser, 'exams.marks.correct');
  const canCalculate = can(currentUser, 'exams.results.calculate');
  const canReview = can(currentUser, 'exams.results.review');
  const canPublish = can(currentUser, 'exams.results.publish');
  const canReadReportCards = can(currentUser, 'exams.report_cards.read');

  const loadBaseData = useCallback(async () => {
    try {
      if (isStudentOrParent) {
        const res = await apiRequest<{ items: MyResultRow[] }>('/api/exams/my-results');
        setMyResults(res.items);
        return;
      }

      const [examsRes, scalesRes, typesRes] = await Promise.all([
        apiRequest<{ items: ExaminationItem[] }>('/api/exams'),
        apiRequest<{ items: GradingScaleItem[] }>('/api/exams/grading-scales'),
        apiRequest<{ items: ExamTypeItem[] }>('/api/exams/types'),
      ]);
      setExams(examsRes.items);
      setScales(scalesRes.items);
      setTypes(typesRes.items);
      if (!selectedExamId && examsRes.items[0]) {
        setSelectedExamId(examsRes.items[0].id);
      }

      if (can(currentUser, 'academics.read')) {
        const [yRes, sRes, subRes] = await Promise.all([
          apiRequest<{ items: AcademicYearRecord[] }>('/api/academics/years'),
          apiRequest<{ items: SectionRecord[] }>('/api/academics/sections'),
          apiRequest<{ items: SubjectRecord[] }>('/api/academics/subjects'),
        ]);
        setYears(yRes.items);
        setSections(sRes.items);
        setSubjects(subRes.items);
        const activeYear = yRes.items.find((y) => y.isActive) ?? yRes.items[0];
        if (!newExamYearId && activeYear) setNewExamYearId(activeYear.id);
      }

      if (can(currentUser, 'staff.read')) {
        const staffRes = await apiRequest<{ items: Array<{ id: string; fullName: string; employeeCode: string }> }>(
          '/api/staff?pageSize=100',
        );
        setStaffOptions(staffRes.items);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load examination data.');
    }
  }, [currentUser, isStudentOrParent, newExamYearId, selectedExamId]);

  useEffect(() => {
    void loadBaseData();
  }, [loadBaseData]);

  const loadExamDetails = useCallback(
    async (examId: string) => {
      if (!examId || isStudentOrParent) return;
      try {
        const [secRes, schRes, compRes, histRes] = await Promise.all([
          apiRequest<{ items: ExamSectionItem[] }>(`/api/exams/${examId}/sections`),
          apiRequest<{ items: ScheduleItem[] }>(`/api/exams/${examId}/schedules`),
          apiRequest<{ items: ComponentItem[] }>(`/api/exams/${examId}/components`),
          apiRequest<{ items: HistoryItem[] }>(`/api/exams/${examId}/history`),
        ]);
        setExamSections(secRes.items);
        setSchedules(schRes.items);
        setComponents(compRes.items);
        setHistory(histRes.items);

        if (canCorrectMarks) {
          const corrRes = await apiRequest<{ items: CorrectionItem[] }>(
            `/api/exams/${examId}/corrections`,
          );
          setCorrections(corrRes.items);
        }
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Unable to load exam details.');
      }
    },
    [canCorrectMarks, isStudentOrParent],
  );

  useEffect(() => {
    if (selectedExamId) void loadExamDetails(selectedExamId);
  }, [selectedExamId, loadExamDetails]);

  const loadResults = useCallback(async (examId: string) => {
    if (!examId) return;
    try {
      const res = await apiRequest<{ status: string; items: ResultRow[] }>(
        `/api/exams/${examId}/results`,
      );
      setResultStatus(res.status);
      setResults(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load results.');
    }
  }, []);

  const loadReportCards = useCallback(async (examId: string) => {
    if (!examId) return;
    try {
      const res = await apiRequest<ReportCardPayload>(`/api/exams/${examId}/report-cards`);
      setReportData(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load report cards.');
    }
  }, []);

  useEffect(() => {
    if (tab === 'results' && selectedExamId) void loadResults(selectedExamId);
    if (tab === 'report-cards' && selectedExamId && canReadReportCards) {
      void loadReportCards(selectedExamId);
    }
  }, [tab, selectedExamId, canReadReportCards, loadResults, loadReportCards]);

  const loadMarksSheet = useCallback(async () => {
    if (!selectedExamId || !marksSectionId || !marksSubjectId) {
      setMarksSheet(null);
      return;
    }
    setError(null);
    try {
      const res = await apiRequest<MarksSheetResponse>(
        `/api/exams/marks/sheet?examinationId=${encodeURIComponent(selectedExamId)}&sectionId=${encodeURIComponent(marksSectionId)}&subjectId=${encodeURIComponent(marksSubjectId)}`,
      );
      setMarksSheet(res);
      const nextCells: Record<
        string,
        { entryId?: string; status: MarkEntryStatus; marks: string; remarks: string }
      > = {};
      for (const s of res.students) {
        for (const c of res.components) {
          const existing = res.entries.find(
            (e) => e.studentId === s.studentId && e.componentId === c.id,
          );
          nextCells[`${s.studentId}:${c.id}`] = {
            entryId: existing?.id,
            status: existing?.entryStatus ?? 'present',
            marks:
              existing?.marksObtained !== null && existing?.marksObtained !== undefined
                ? String(existing.marksObtained)
                : '',
            remarks: existing?.remarks ?? '',
          };
        }
      }
      setDraftCells(nextCells);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load marks sheet.');
    }
  }, [selectedExamId, marksSectionId, marksSubjectId]);

  useEffect(() => {
    if (tab === 'marks') void loadMarksSheet();
  }, [tab, loadMarksSheet]);

  async function handleCreateExam(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ id: string }>('/api/exams', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId: newExamYearId,
          examTypeId: newExamTypeId,
          gradingScaleId: newExamScaleId,
          name: newExamName,
          code: newExamCode,
          startDate: newExamStart,
          endDate: newExamEnd,
          instructions: newExamInstructions || null,
          includeMeritRank: newExamMeritRank,
          sectionIds: newExamSectionIds,
        }),
      });
      setNotice('Examination created.');
      setNewExamName('');
      setNewExamCode('');
      setNewExamInstructions('');
      setNewExamSectionIds([]);
      setSelectedExamId(res.id);
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create examination.');
    }
  }

  async function handleCreateExamType(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/exams/types', {
        method: 'POST',
        body: JSON.stringify({ name: typeName, code: typeCode, description: typeDesc || null }),
      });
      setNotice('Examination type created.');
      setTypeName('');
      setTypeCode('');
      setTypeDesc('');
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create exam type.');
    }
  }

  async function handleCreateGradingScale(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/exams/grading-scales', {
        method: 'POST',
        body: JSON.stringify({
          name: scaleName,
          code: scaleCode,
          roundingMode: scaleRounding,
          roundingDecimals: scaleDecimals,
          gpaScale: scaleGpa,
          isDefault: scaleDefault,
          bands: scaleBands,
        }),
      });
      setNotice('Grading scale created.');
      setScaleName('');
      setScaleCode('');
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create grading scale.');
    }
  }

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedExamId) return;
    setError(null);
    setNotice(null);
    const sec = examSections.find((s) => s.sectionId === schSectionId);
    if (!sec) {
      setError('Select an applicable exam section.');
      return;
    }
    try {
      await apiRequest('/api/exams/schedules', {
        method: 'POST',
        body: JSON.stringify({
          examinationId: selectedExamId,
          classId: sec.classId,
          sectionId: sec.sectionId,
          subjectId: schSubjectId,
          examDate: schDate,
          startTime: schStart,
          endTime: schEnd,
          room: schRoom,
          invigilatorStaffId: schInvigilatorId || null,
        }),
      });
      setNotice('Exam schedule saved.');
      setSchRoom('');
      await loadExamDetails(selectedExamId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create schedule.');
    }
  }

  async function handleCreateComponent(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedExamId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/exams/components', {
        method: 'POST',
        body: JSON.stringify({
          examinationId: selectedExamId,
          subjectId: compSubjectId,
          componentName: compName,
          componentType: compType,
          fullMarks: compFull,
          passMarks: compPass,
          weightPercent: compWeight,
          displayOrder: components.filter((c) => c.subject_id === compSubjectId).length,
        }),
      });
      setNotice('Assessment component added.');
      setCompName('');
      await loadExamDetails(selectedExamId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to add component.');
    }
  }

  async function handleSaveMarks(submit: boolean) {
    if (!marksSheet || !selectedExamId || !marksSectionId || !marksSubjectId) return;
    setSavingMarks(true);
    setError(null);
    setNotice(null);
    try {
      const entries = [];
      for (const s of marksSheet.students) {
        for (const c of marksSheet.components) {
          const cell = draftCells[`${s.studentId}:${c.id}`];
          if (!cell) continue;
          if (cell.status === 'present' && cell.marks.trim() === '') continue;
          entries.push({
            studentId: s.studentId,
            componentId: c.id,
            entryStatus: cell.status,
            marksObtained: cell.status === 'present' ? Number(cell.marks) : null,
            remarks: cell.remarks.trim() || null,
          });
        }
      }
      if (entries.length === 0) {
        setError('Enter marks or mark absent/exempted for at least one cell before saving.');
        setSavingMarks(false);
        return;
      }
      const res = await apiRequest<{ savedCount: number; workflowStatus: string }>(
        '/api/exams/marks/batch',
        {
          method: 'POST',
          body: JSON.stringify({
            examinationId: selectedExamId,
            sectionId: marksSectionId,
            subjectId: marksSubjectId,
            submit,
            entries,
          }),
        },
      );
      setNotice(
        submit
          ? `Submitted ${res.savedCount} mark entries for review.`
          : `Saved ${res.savedCount} draft mark entries.`,
      );
      await loadMarksSheet();
      await loadBaseData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save marks.');
    } finally {
      setSavingMarks(false);
    }
  }

  async function handleSubmitCorrection(e: React.FormEvent) {
    e.preventDefault();
    if (!correcting) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/exams/marks/${correcting.entryId}/correct`, {
        method: 'PATCH',
        body: JSON.stringify({
          entryStatus: correcting.status,
          marksObtained: correcting.status === 'present' ? Number(correcting.marks) : null,
          reason: correcting.reason,
        }),
      });
      setNotice('Mark correction recorded in audit log.');
      setCorrecting(null);
      await loadMarksSheet();
      if (selectedExamId) await loadExamDetails(selectedExamId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to record mark correction.');
    }
  }

  async function handleResultAction(action: 'calculate' | 'review' | 'publish') {
    if (!selectedExamId) return;
    setError(null);
    setNotice(null);
    try {
      if (action === 'calculate') {
        const res = await apiRequest<{ processedCount: number }>(
          `/api/exams/${selectedExamId}/calculate`,
          { method: 'POST' },
        );
        setNotice(`Calculated results for ${res.processedCount} student(s).`);
      } else {
        await apiRequest(`/api/exams/${selectedExamId}/${action}`, {
          method: 'POST',
          body: JSON.stringify({ notes: actionNotes.trim() || null }),
        });
        setNotice(action === 'review' ? 'Examination marked reviewed.' : 'Results published.');
        setActionNotes('');
      }
      await loadBaseData();
      await loadExamDetails(selectedExamId);
      await loadResults(selectedExamId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : `Unable to ${action} examination.`);
    }
  }

  const activeExam = exams.find((e) => e.id === selectedExamId) ?? null;

  return (
    <div className="space-y-6">
      <div className="print:hidden space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              Examinations & report cards
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Configurable grading scales, conflict-checked schedules, marks workflow, and printable transcripts.
            </p>
          </div>
          {!isStudentOrParent && exams.length > 0 && (
            <label className="text-xs font-medium text-slate-700 space-y-1">
              <span>Active examination</span>
              <select
                value={selectedExamId}
                onChange={(e) => {
                  setSelectedExamId(e.target.value);
                  setMarksSectionId('');
                  setMarksSubjectId('');
                  setSchSectionId('');
                }}
                className="block px-3 py-2 text-sm border border-slate-300 rounded-md bg-white min-w-60"
              >
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name} ({labelize(ex.status)})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="border-b border-slate-200 flex overflow-x-auto gap-6">
          {(isStudentOrParent
            ? ([{ key: 'my-results', label: 'My published results' }] as Array<{ key: ExamTab; label: string }>)
            : ([
                { key: 'exams', label: 'Examinations' },
                { key: 'setup', label: 'Grading & types' },
                { key: 'schedules', label: 'Schedules & components' },
                { key: 'marks', label: 'Marks entry' },
                { key: 'results', label: 'Results & publish' },
                { key: 'report-cards', label: 'Report cards' },
              ] as Array<{ key: ExamTab; label: string }>)
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === t.key
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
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
      </div>

      {/* Student / Parent scoped view */}
      {tab === 'my-results' && isStudentOrParent && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {myResults.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No published examination results are available yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-6 py-3">Examination</th>
                    <th className="px-6 py-3">Student</th>
                    <th className="px-6 py-3">Marks</th>
                    <th className="px-6 py-3">GPA / Grade</th>
                    <th className="px-6 py-3">Rank</th>
                    <th className="px-6 py-3">Transcript</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {myResults.map((r) => (
                    <tr key={r.result_id}>
                      <td className="px-6 py-3">
                        <p className="font-medium text-slate-900">{r.examination_name}</p>
                        <p className="text-xs text-slate-500">{r.academic_year_name}</p>
                      </td>
                      <td className="px-6 py-3">
                        <p className="font-medium text-slate-900">{r.student_name}</p>
                        <p className="text-xs text-slate-500">
                          {r.class_name} · {r.section_name}
                        </p>
                      </td>
                      <td className="px-6 py-3 font-mono text-xs tabular-nums">
                        {r.total_obtained_marks} / {r.total_full_marks} ({r.percentage}%)
                      </td>
                      <td className="px-6 py-3 font-mono text-xs tabular-nums">
                        {r.gpa ?? '—'} · {r.overall_grade} · {r.is_passed ? 'Passed' : 'Failed'}
                      </td>
                      <td className="px-6 py-3 font-mono text-xs tabular-nums">
                        {r.merit_rank ? `#${r.merit_rank}` : '—'}
                      </td>
                      <td className="px-6 py-3">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedExamId(r.examination_id);
                            setTab('report-cards');
                          }}
                          className="text-xs font-medium text-blue-700 hover:text-blue-800"
                        >
                          View report card
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Examinations list & create */}
      {tab === 'exams' && !isStudentOrParent && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Examinations directory</h2>
            </div>
            {exams.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">
                No examinations created yet. Configure an exam type and grading scale first, then create an examination below.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-6 py-3">Examination</th>
                      <th className="px-6 py-3">Academic year</th>
                      <th className="px-6 py-3">Dates</th>
                      <th className="px-6 py-3">Status</th>
                      <th className="px-6 py-3">Sections / Results</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {exams.map((ex) => (
                      <tr
                        key={ex.id}
                        className={ex.id === selectedExamId ? 'bg-blue-50/40' : undefined}
                      >
                        <td className="px-6 py-3">
                          <button
                            type="button"
                            onClick={() => setSelectedExamId(ex.id)}
                            className="font-medium text-slate-900 hover:text-blue-700 text-left"
                          >
                            {ex.name}
                          </button>
                          <p className="text-xs font-mono text-slate-500">
                            {ex.code} · {ex.examTypeName} · {ex.gradingScaleName}
                          </p>
                        </td>
                        <td className="px-6 py-3 text-slate-700">{ex.academicYearName}</td>
                        <td className="px-6 py-3 font-mono text-xs tabular-nums text-slate-600">
                          {ex.startDate} to {ex.endDate}
                        </td>
                        <td className="px-6 py-3 text-slate-700">
                          {labelize(ex.status)}
                          {ex.publicationCount > 0 ? ` · v${ex.publicationCount}` : ''}
                        </td>
                        <td className="px-6 py-3 font-mono text-xs tabular-nums text-slate-600">
                          {ex.sectionCount} sections · {ex.resultCount} results
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {canManageExams && (
            <form
              onSubmit={(e) => void handleCreateExam(e)}
              className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
            >
              <h2 className="text-sm font-semibold text-slate-900">Create examination</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <label className="text-xs font-medium text-slate-700 space-y-1">
                  <span>Name</span>
                  <input
                    required
                    value={newExamName}
                    onChange={(e) => setNewExamName(e.target.value)}
                    placeholder="Midterm Examination"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </label>
                <label className="text-xs font-medium text-slate-700 space-y-1">
                  <span>Code</span>
                  <input
                    required
                    value={newExamCode}
                    onChange={(e) => setNewExamCode(e.target.value)}
                    placeholder="MID-2026"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </label>
                <label className="text-xs font-medium text-slate-700 space-y-1">
                  <span>Academic year</span>
                  <select
                    required
                    value={newExamYearId}
                    onChange={(e) => setNewExamYearId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select year</option>
                    {years.map((y) => (
                      <option key={y.id} value={y.id}>
                        {y.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-700 space-y-1">
                  <span>Examination type</span>
                  <select
                    required
                    value={newExamTypeId}
                    onChange={(e) => setNewExamTypeId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select type</option>
                    {types.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-700 space-y-1">
                  <span>Grading scale</span>
                  <select
                    required
                    value={newExamScaleId}
                    onChange={(e) => setNewExamScaleId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select scale</option>
                    {scales.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.gpaScale} scale)
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs font-medium text-slate-700 space-y-1">
                    <span>Start date</span>
                    <input
                      type="date"
                      required
                      value={newExamStart}
                      onChange={(e) => setNewExamStart(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                    />
                  </label>
                  <label className="text-xs font-medium text-slate-700 space-y-1">
                    <span>End date</span>
                    <input
                      type="date"
                      required
                      value={newExamEnd}
                      onChange={(e) => setNewExamEnd(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-700">Applicable sections</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {sections
                    .filter((s) => !newExamYearId || s.academicYearId === newExamYearId)
                    .map((s) => {
                      const checked = newExamSectionIds.includes(s.id);
                      return (
                        <label
                          key={s.id}
                          className="flex items-center gap-2 text-xs text-slate-700 border border-slate-200 rounded-md px-3 py-2 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setNewExamSectionIds((prev) =>
                                checked ? prev.filter((id) => id !== s.id) : [...prev, s.id],
                              )
                            }
                          />
                          <span>
                            {s.className} · {s.name}
                          </span>
                        </label>
                      );
                    })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={newExamMeritRank}
                    onChange={(e) => setNewExamMeritRank(e.target.checked)}
                  />
                  Compute merit and section ranking for passed students
                </label>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create examination
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Grading scales & exam types */}
      {tab === 'setup' && !isStudentOrParent && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Examination types</h2>
            <ul className="divide-y divide-slate-200 text-sm">
              {types.length === 0 ? (
                <li className="py-2 text-slate-500">No exam types configured yet.</li>
              ) : (
                types.map((t) => (
                  <li key={t.id} className="py-2 flex items-baseline justify-between gap-2">
                    <span className="font-medium text-slate-900">{t.name}</span>
                    <span className="font-mono text-xs text-slate-500">{t.code}</span>
                  </li>
                ))
              )}
            </ul>
            {canManageExams && (
              <form onSubmit={(e) => void handleCreateExamType(e)} className="pt-4 border-t border-slate-200 space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <input
                    required
                    value={typeName}
                    onChange={(e) => setTypeName(e.target.value)}
                    placeholder="Type name (e.g. Midterm)"
                    className="px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                  <input
                    required
                    value={typeCode}
                    onChange={(e) => setTypeCode(e.target.value)}
                    placeholder="Code (e.g. MID)"
                    className="px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <input
                  value={typeDesc}
                  onChange={(e) => setTypeDesc(e.target.value)}
                  placeholder="Optional description"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  Add exam type
                </button>
              </form>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Grading scales</h2>
            {scales.length === 0 ? (
              <p className="text-sm text-slate-500">No grading scales configured yet.</p>
            ) : (
              <div className="space-y-3">
                {scales.map((sc) => (
                  <div key={sc.id} className="border border-slate-200 rounded-md p-3 space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-sm font-medium text-slate-900">
                        {sc.name}
                        {sc.isDefault ? ' · Default' : ''}
                      </p>
                      <span className="font-mono text-xs text-slate-500">
                        {sc.gpaScale} GPA · {sc.roundingMode} ({sc.roundingDecimals}dp)
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-600 tabular-nums">
                      {sc.bands
                        .map((b) => `${b.gradeLabel} ${b.minPercent}-${b.maxPercent}% (${b.gradePoint})`)
                        .join(' · ')}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {canManageComponents && (
              <form
                onSubmit={(e) => void handleCreateGradingScale(e)}
                className="pt-4 border-t border-slate-200 space-y-3"
              >
                <div className="grid grid-cols-2 gap-2">
                  <input
                    required
                    value={scaleName}
                    onChange={(e) => setScaleName(e.target.value)}
                    placeholder="Scale name"
                    className="px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                  <input
                    required
                    value={scaleCode}
                    onChange={(e) => setScaleCode(e.target.value)}
                    placeholder="Code (e.g. GPA5)"
                    className="px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={scaleRounding}
                    onChange={(e) => setScaleRounding(e.target.value as RoundingMode)}
                    className="px-2 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {ROUNDING_MODES.map((m) => (
                      <option key={m} value={m}>
                        {labelize(m)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    max={4}
                    value={scaleDecimals}
                    onChange={(e) => setScaleDecimals(Number(e.target.value))}
                    aria-label="Rounding decimals"
                    className="px-2 py-2 text-xs border border-slate-300 rounded-md"
                  />
                  <input
                    type="number"
                    step="0.5"
                    min={1}
                    max={10}
                    value={scaleGpa}
                    onChange={(e) => setScaleGpa(Number(e.target.value))}
                    aria-label="GPA scale"
                    className="px-2 py-2 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div className="space-y-1">
                  {scaleBands.map((b, i) => (
                    <div key={b.gradeLabel} className="grid grid-cols-4 gap-1 text-xs font-mono">
                      <span className="py-1 font-medium">{b.gradeLabel}</span>
                      <input
                        type="number"
                        step="0.01"
                        value={b.minPercent}
                        onChange={(e) =>
                          setScaleBands((prev) =>
                            prev.map((row, idx) =>
                              idx === i ? { ...row, minPercent: Number(e.target.value) } : row,
                            ),
                          )
                        }
                        className="px-2 py-1 border border-slate-300 rounded"
                      />
                      <input
                        type="number"
                        step="0.01"
                        value={b.maxPercent}
                        onChange={(e) =>
                          setScaleBands((prev) =>
                            prev.map((row, idx) =>
                              idx === i ? { ...row, maxPercent: Number(e.target.value) } : row,
                            ),
                          )
                        }
                        className="px-2 py-1 border border-slate-300 rounded"
                      />
                      <input
                        type="number"
                        step="0.25"
                        value={b.gradePoint}
                        onChange={(e) =>
                          setScaleBands((prev) =>
                            prev.map((row, idx) =>
                              idx === i ? { ...row, gradePoint: Number(e.target.value) } : row,
                            ),
                          )
                        }
                        className="px-2 py-1 border border-slate-300 rounded"
                      />
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={scaleDefault}
                      onChange={(e) => setScaleDefault(e.target.checked)}
                    />
                    Set as default scale
                  </label>
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                  >
                    Create scale
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}

      {/* Schedules & assessment components */}
      {tab === 'schedules' && !isStudentOrParent && (
        <div className="space-y-6">
          {!selectedExamId ? (
            <p className="text-sm text-slate-500">Select or create an examination first.</p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900">Subject schedules</h2>
                {schedules.length === 0 ? (
                  <p className="text-sm text-slate-500">No schedules added for this examination.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Date / Time</th>
                          <th className="px-3 py-2">Section / Subject</th>
                          <th className="px-3 py-2">Room / Invigilator</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {schedules.map((sc) => (
                          <tr key={sc.id}>
                            <td className="px-3 py-2 font-mono tabular-nums">
                              {sc.exam_date} · {sc.start_time.slice(0, 5)}-{sc.end_time.slice(0, 5)}
                            </td>
                            <td className="px-3 py-2">
                              {sc.class_name} {sc.section_name} · {sc.subject_name}
                            </td>
                            <td className="px-3 py-2 text-slate-600">
                              {sc.room}
                              {sc.invigilator_name ? ` · ${sc.invigilator_name}` : ''}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {canManageSchedules && (
                  <form
                    onSubmit={(e) => void handleCreateSchedule(e)}
                    className="pt-4 border-t border-slate-200 space-y-3"
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        required
                        value={schSectionId}
                        onChange={(e) => setSchSectionId(e.target.value)}
                        className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">Select section</option>
                        {examSections.map((s) => (
                          <option key={s.sectionId} value={s.sectionId}>
                            {s.className} · {s.sectionName}
                          </option>
                        ))}
                      </select>
                      <select
                        required
                        value={schSubjectId}
                        onChange={(e) => setSchSubjectId(e.target.value)}
                        className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">Select subject</option>
                        {subjects.map((sub) => (
                          <option key={sub.id} value={sub.id}>
                            {sub.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="date"
                        required
                        value={schDate}
                        onChange={(e) => setSchDate(e.target.value)}
                        className="px-2 py-2 text-xs border border-slate-300 rounded-md"
                      />
                      <input
                        type="time"
                        required
                        value={schStart}
                        onChange={(e) => setSchStart(e.target.value)}
                        className="px-2 py-2 text-xs border border-slate-300 rounded-md"
                      />
                      <input
                        type="time"
                        required
                        value={schEnd}
                        onChange={(e) => setSchEnd(e.target.value)}
                        className="px-2 py-2 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        required
                        value={schRoom}
                        onChange={(e) => setSchRoom(e.target.value)}
                        placeholder="Room (e.g. Hall A)"
                        className="px-3 py-2 text-xs border border-slate-300 rounded-md"
                      />
                      <select
                        value={schInvigilatorId}
                        onChange={(e) => setSchInvigilatorId(e.target.value)}
                        className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">No invigilator</option>
                        {staffOptions.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.fullName} ({st.employeeCode})
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                    >
                      Schedule subject
                    </button>
                  </form>
                )}
              </section>

              <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900">Assessment components</h2>
                {components.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    Define assessment components (written, MCQ, practical, oral, assignment) before entering marks.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Subject</th>
                          <th className="px-3 py-2">Component</th>
                          <th className="px-3 py-2">Full / Pass / Weight</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {components.map((c) => (
                          <tr key={c.id}>
                            <td className="px-3 py-2 font-medium text-slate-900">{c.subject_name}</td>
                            <td className="px-3 py-2">
                              {c.component_name} · {labelize(c.component_type)}
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums text-slate-600">
                              {c.full_marks} / {c.pass_marks} / {c.weight_percent}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {canManageComponents && (
                  <form
                    onSubmit={(e) => void handleCreateComponent(e)}
                    className="pt-4 border-t border-slate-200 space-y-3"
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        required
                        value={compSubjectId}
                        onChange={(e) => setCompSubjectId(e.target.value)}
                        className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">Select subject</option>
                        {subjects.map((sub) => (
                          <option key={sub.id} value={sub.id}>
                            {sub.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={compType}
                        onChange={(e) => setCompType(e.target.value as (typeof COMPONENT_TYPES)[number])}
                        className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {COMPONENT_TYPES.map((ct) => (
                          <option key={ct} value={ct}>
                            {labelize(ct)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      required
                      value={compName}
                      onChange={(e) => setCompName(e.target.value)}
                      placeholder="Component name (e.g. Written Theory)"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <label className="text-[11px] text-slate-600 space-y-1">
                        <span>Full marks</span>
                        <input
                          type="number"
                          min={1}
                          required
                          value={compFull}
                          onChange={(e) => setCompFull(Number(e.target.value))}
                          className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md"
                        />
                      </label>
                      <label className="text-[11px] text-slate-600 space-y-1">
                        <span>Pass marks</span>
                        <input
                          type="number"
                          min={0}
                          required
                          value={compPass}
                          onChange={(e) => setCompPass(Number(e.target.value))}
                          className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md"
                        />
                      </label>
                      <label className="text-[11px] text-slate-600 space-y-1">
                        <span>Weight (%)</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          required
                          value={compWeight}
                          onChange={(e) => setCompWeight(Number(e.target.value))}
                          className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md"
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                    >
                      Add component
                    </button>
                  </form>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {/* Spreadsheet marks entry */}
      {tab === 'marks' && !isStudentOrParent && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <label className="text-xs font-medium text-slate-700 space-y-1">
              <span>Section</span>
              <select
                value={marksSectionId}
                onChange={(e) => setMarksSectionId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select section</option>
                {examSections.map((s) => (
                  <option key={s.sectionId} value={s.sectionId}>
                    {s.className} · {s.sectionName}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700 space-y-1">
              <span>Subject</span>
              <select
                value={marksSubjectId}
                onChange={(e) => setMarksSubjectId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select subject</option>
                {subjects.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center justify-end gap-2">
              {canEnterMarks &&
                marksSheet &&
                marksSheet.students.length > 0 &&
                marksSheet.components.length > 0 &&
                activeExam?.status !== 'published' && (
                  <>
                    <button
                      type="button"
                      disabled={savingMarks}
                      onClick={() => void handleSaveMarks(false)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      Save draft
                    </button>
                    <button
                      type="button"
                      disabled={savingMarks}
                      onClick={() => void handleSaveMarks(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      Submit marks
                    </button>
                  </>
                )}
            </div>
          </section>

          {!marksSectionId || !marksSubjectId ? (
            <p className="text-sm text-slate-500">Select an examination, section, and subject to load the marks grid.</p>
          ) : !marksSheet || marksSheet.components.length === 0 ? (
            <p className="text-sm text-slate-500">No assessment components configured for this subject yet.</p>
          ) : marksSheet.students.length === 0 ? (
            <p className="text-sm text-slate-500">No active students are currently enrolled in this section.</p>
          ) : (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-4 py-3 sticky left-0 bg-slate-50">Roll / Student</th>
                      {marksSheet.components.map((c) => (
                        <th key={c.id} className="px-4 py-3">
                          {c.componentName}
                          <span className="block font-mono text-[11px] font-normal text-slate-400">
                            Max {c.fullMarks} · Pass {c.passMarks}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {marksSheet.students.map((s) => (
                      <tr key={s.studentId}>
                        <td className="px-4 py-2.5 sticky left-0 bg-white">
                          <p className="font-medium text-slate-900">{s.fullName}</p>
                          <p className="text-xs font-mono text-slate-500">
                            {s.studentCode}
                            {s.rollNumber ? ` · Roll ${s.rollNumber}` : ''}
                          </p>
                        </td>
                        {marksSheet.components.map((c) => {
                          const key = `${s.studentId}:${c.id}`;
                          const cell = draftCells[key] ?? { status: 'present' as MarkEntryStatus, marks: '', remarks: '' };
                          const locked = activeExam?.status === 'published' || activeExam?.status === 'archived';
                          return (
                            <td key={c.id} className="px-4 py-2.5">
                              <div className="flex items-center gap-2">
                                <select
                                  disabled={locked || !canEnterMarks}
                                  value={cell.status}
                                  onChange={(e) => {
                                    const nextStatus = e.target.value as MarkEntryStatus;
                                    setDraftCells((prev) => ({
                                      ...prev,
                                      [key]: {
                                        ...cell,
                                        status: nextStatus,
                                        marks: nextStatus === 'present' ? cell.marks : '',
                                      },
                                    }));
                                  }}
                                  className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                                >
                                  {MARK_ENTRY_STATUSES.map((st) => (
                                    <option key={st} value={st}>
                                      {labelize(st)}
                                    </option>
                                  ))}
                                </select>
                                <input
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  max={c.fullMarks}
                                  disabled={locked || !canEnterMarks || cell.status !== 'present'}
                                  value={cell.marks}
                                  onChange={(e) =>
                                    setDraftCells((prev) => ({
                                      ...prev,
                                      [key]: { ...cell, marks: e.target.value },
                                    }))
                                  }
                                  placeholder={`0-${c.fullMarks}`}
                                  className="w-20 px-2 py-1 text-xs font-mono tabular-nums border border-slate-300 rounded disabled:bg-slate-50"
                                />
                                {canCorrectMarks && cell.entryId && (
                                  <button
                                    type="button"
                                    title="Apply audited correction"
                                    onClick={() =>
                                      setCorrecting({
                                        entryId: cell.entryId!,
                                        studentName: s.fullName,
                                        componentName: c.componentName,
                                        fullMarks: c.fullMarks,
                                        status: cell.status,
                                        marks: cell.marks,
                                        reason: '',
                                      })
                                    }
                                    className="p-1 text-slate-500 hover:text-blue-700"
                                  >
                                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Results calculation, review, publish */}
      {tab === 'results' && !isStudentOrParent && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-slate-900">
                {activeExam?.name ?? 'Select an examination'}
              </p>
              <p className="text-xs text-slate-500">
                Workflow status: <strong className="text-slate-800">{labelize(resultStatus || activeExam?.status || 'draft')}</strong>
                {activeExam?.publicationCount ? ` · Publication v${activeExam.publicationCount}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={actionNotes}
                onChange={(e) => setActionNotes(e.target.value)}
                placeholder="Optional review / publish note"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
              />
              {canCalculate && (
                <button
                  type="button"
                  onClick={() => void handleResultAction('calculate')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
                  Calculate results
                </button>
              )}
              {canReview && (
                <button
                  type="button"
                  onClick={() => void handleResultAction('review')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Mark reviewed
                </button>
              )}
              {canPublish && (
                <button
                  type="button"
                  onClick={() => void handleResultAction('publish')}
                  className="px-4 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  {activeExam?.status === 'published' ? 'Republish' : 'Publish results'}
                </button>
              )}
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {results.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No calculated results yet. Submit marks and click Calculate results.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Rank</th>
                      <th className="px-5 py-3">Student</th>
                      <th className="px-5 py-3">Section</th>
                      <th className="px-5 py-3">Marks / %</th>
                      <th className="px-5 py-3">GPA / Grade</th>
                      <th className="px-5 py-3">Attendance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {results.map((r) => (
                      <tr key={r.id}>
                        <td className="px-5 py-3 font-mono text-xs tabular-nums">
                          {r.merit_rank ? `#${r.merit_rank}` : '—'}
                          {r.section_rank ? ` (Sec #${r.section_rank})` : ''}
                        </td>
                        <td className="px-5 py-3">
                          <p className="font-medium text-slate-900">{r.student_name}</p>
                          <p className="text-xs font-mono text-slate-500">{r.student_code}</p>
                        </td>
                        <td className="px-5 py-3 text-slate-600">
                          {r.class_name} · {r.section_name}
                        </td>
                        <td className="px-5 py-3 font-mono text-xs tabular-nums">
                          {r.total_obtained_marks} / {r.total_full_marks} ({r.percentage}%)
                        </td>
                        <td className="px-5 py-3 font-mono text-xs tabular-nums">
                          {r.gpa ?? '—'} · {r.overall_grade} · {r.is_passed ? 'Passed' : 'Failed'}
                        </td>
                        <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-600">
                          {r.attendance_total_days
                            ? `${r.attendance_present_days ?? 0}/${r.attendance_total_days}`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-900">
                Publication & workflow history
              </div>
              {history.length === 0 ? (
                <p className="p-4 text-xs text-slate-500">No workflow transitions recorded yet.</p>
              ) : (
                <ul className="divide-y divide-slate-200 text-xs">
                  {history.map((h) => (
                    <li key={h.id} className="px-5 py-2.5 flex items-baseline justify-between gap-2">
                      <div>
                        <span className="font-medium text-slate-900">
                          {labelize(h.action)} (v{h.versionNumber})
                        </span>
                        {h.notes && <span className="text-slate-600"> · {h.notes}</span>}
                        {h.actedByName && <span className="text-slate-500"> · {h.actedByName}</span>}
                      </div>
                      <span className="font-mono text-slate-400">
                        {new Date(h.actedAt).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {canCorrectMarks && (
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-900">
                  Mark correction audit
                </div>
                {corrections.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">No post-entry mark corrections logged.</p>
                ) : (
                  <ul className="divide-y divide-slate-200 text-xs">
                    {corrections.map((c) => (
                      <li key={c.id} className="px-5 py-2.5 space-y-0.5">
                        <p className="font-medium text-slate-900">
                          {c.studentName} · {c.subjectName} ({c.componentName})
                        </p>
                        <p className="font-mono text-slate-600 tabular-nums">
                          {c.previousStatus}({c.previousMarks ?? '—'}) → {c.newStatus}({c.newMarks ?? '—'})
                        </p>
                        <p className="text-slate-500">
                          {c.reason}
                          {c.correctedByName ? ` · ${c.correctedByName}` : ''}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        </div>
      )}

      {/* Report cards */}
      {tab === 'report-cards' && (
        <div className="space-y-4">
          <div className="print:hidden flex items-center justify-between">
            <p className="text-xs text-slate-500">
              {reportData ? `${reportData.reportCards.length} transcript(s) loaded` : 'Select an examination to preview report cards.'}
            </p>
            {reportData && reportData.reportCards.length > 0 && (
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
              >
                <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                Print report cards
              </button>
            )}
          </div>

          {!reportData || reportData.reportCards.length === 0 ? (
            <p className="text-sm text-slate-500">No report cards available for this examination.</p>
          ) : (
            <div className="space-y-6">
              {reportData.reportCards.map((card) => (
                <article
                  key={card.id}
                  className="bg-white border border-slate-200 print:border-slate-400 rounded-lg p-6 space-y-4 print:break-inside-avoid"
                >
                  <header className="border-b border-slate-200 pb-4 flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <p className="text-xs font-medium text-slate-500 uppercase tracking-wide">
                        School Monitor · Official Report Card
                      </p>
                      <h2 className="text-lg font-semibold text-slate-900 mt-0.5">
                        {reportData.examination.name}
                      </h2>
                      <p className="text-xs text-slate-600">
                        {reportData.examination.academic_year_name} · {reportData.examination.exam_type_name} ·{' '}
                        {reportData.examination.start_date} to {reportData.examination.end_date}
                      </p>
                    </div>
                    <div className="text-right text-xs font-mono text-slate-600 tabular-nums">
                      <p>Status: {labelize(reportData.examination.status)}</p>
                      <p>
                        Published:{' '}
                        {reportData.examination.published_at
                          ? new Date(reportData.examination.published_at).toLocaleDateString()
                          : 'Unpublished draft'}
                      </p>
                    </div>
                  </header>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                    <div>
                      <p className="text-slate-500">Student</p>
                      <p className="font-semibold text-slate-900">{card.student_name}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Student ID / Admission</p>
                      <p className="font-mono text-slate-900">
                        {card.student_code} · {card.admission_number}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Class / Section</p>
                      <p className="font-medium text-slate-900">
                        {card.class_name} · {card.section_name}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Attendance</p>
                      <p className="font-mono text-slate-900 tabular-nums">
                        {card.attendance_total_days
                          ? `${card.attendance_present_days ?? 0} / ${card.attendance_total_days} days`
                          : 'Not recorded'}
                      </p>
                    </div>
                  </div>

                  <table className="w-full text-xs text-left border border-slate-200">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Subject</th>
                        <th className="px-3 py-2 text-right">Full</th>
                        <th className="px-3 py-2 text-right">Obtained</th>
                        <th className="px-3 py-2 text-right">%</th>
                        <th className="px-3 py-2">Grade</th>
                        <th className="px-3 py-2 text-right">GP</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {card.subjects.map((sub) => (
                        <tr key={sub.id}>
                          <td className="px-3 py-2 font-medium text-slate-900">
                            {sub.subject_name}
                            {sub.is_optional ? ' (Optional)' : ''}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">{sub.full_marks}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">{sub.obtained_marks}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">{sub.percentage}%</td>
                          <td className="px-3 py-2 font-mono font-medium">{sub.grade_label}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">{sub.grade_point}</td>
                          <td className="px-3 py-2 text-slate-700">
                            {sub.entry_summary !== 'present' ? labelize(sub.entry_summary) : sub.is_passed ? 'Passed' : 'Failed'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <footer className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-2 border-t border-slate-200 text-xs">
                    <div>
                      <p className="text-slate-500">Total marks</p>
                      <p className="font-mono font-semibold text-slate-900 tabular-nums">
                        {card.total_obtained_marks} / {card.total_full_marks} ({card.percentage}%)
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">GPA / Grade</p>
                      <p className="font-mono font-semibold text-slate-900 tabular-nums">
                        {card.gpa ?? '—'} · {card.overall_grade}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Result</p>
                      <p className="font-semibold text-slate-900">
                        {card.is_passed ? 'Passed' : 'Failed'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Rank</p>
                      <p className="font-mono text-slate-900 tabular-nums">
                        {card.merit_rank ? `Merit #${card.merit_rank}` : '—'}
                        {card.section_rank ? ` · Sec #${card.section_rank}` : ''}
                      </p>
                    </div>
                  </footer>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Mark correction modal */}
      {correcting && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSubmitCorrection(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <div>
              <h3 className="text-base font-semibold text-slate-900">Apply audited mark correction</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {correcting.studentName} · {correcting.componentName} (Max {correcting.fullMarks})
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs font-medium text-slate-700 space-y-1">
                <span>Status</span>
                <select
                  value={correcting.status}
                  onChange={(e) =>
                    setCorrecting({ ...correcting, status: e.target.value as MarkEntryStatus })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  {MARK_ENTRY_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {labelize(st)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-medium text-slate-700 space-y-1">
                <span>New marks</span>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  max={correcting.fullMarks}
                  disabled={correcting.status !== 'present'}
                  value={correcting.marks}
                  onChange={(e) => setCorrecting({ ...correcting, marks: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700 space-y-1">
              <span>Mandatory correction reason</span>
              <textarea
                required
                minLength={3}
                rows={3}
                value={correcting.reason}
                onChange={(e) => setCorrecting({ ...correcting, reason: e.target.value })}
                placeholder="Explain why this mark is being corrected..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCorrecting(null)}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
              >
                Record correction
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
