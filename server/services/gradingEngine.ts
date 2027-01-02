import type { GradingBand, GradingPolicy, MarkEntryStatus, RoundingMode } from '../../shared/schemas/exams.ts';

export function roundNumeric(value: number, mode: RoundingMode, decimals: number): number {
  if (mode === 'none') return value;
  const factor = 10 ** Math.max(0, Math.min(4, decimals));
  switch (mode) {
    case 'half_up':
      return Math.round((value + Number.EPSILON) * factor) / factor;
    case 'floor':
      return Math.floor((value + Number.EPSILON) * factor) / factor;
    case 'ceil':
      return Math.ceil((value - Number.EPSILON) * factor) / factor;
  }
}

export function resolveGradeBand(percent: number, bands: GradingBand[]): GradingBand {
  const sorted = [...bands].sort((a, b) => b.minPercent - a.minPercent);
  const clamped = Math.max(0, Math.min(100, percent));
  const match = sorted.find((b) => clamped >= b.minPercent && clamped <= b.maxPercent);
  if (match) return match;
  // Fallback to lowest configured band if floating boundary falls between intervals
  return (
    sorted[sorted.length - 1] ?? {
      gradeLabel: 'F',
      minPercent: 0,
      maxPercent: 0,
      gradePoint: 0,
      isPass: false,
    }
  );
}

export interface SubjectComponentScoreInput {
  componentName: string;
  fullMarks: number;
  passMarks: number;
  weightPercent: number;
  entryStatus: MarkEntryStatus;
  marksObtained: number | null;
}

export interface ComputedSubjectResult {
  fullMarks: number;
  obtainedMarks: number;
  percentage: number;
  gradeLabel: string;
  gradePoint: number;
  isPassed: boolean;
  entrySummary: string;
  componentBreakdown: Array<{
    componentName: string;
    fullMarks: number;
    obtainedMarks: number | null;
    entryStatus: MarkEntryStatus;
    weightedContribution: number;
  }>;
}

/**
 * Authoritative backend calculation for a single subject across its configured components.
 * Supports weighted assessment components, absent/exempted statuses, and subject-level pass rules.
 */
export function computeSubjectResult(
  components: SubjectComponentScoreInput[],
  policy: GradingPolicy,
): ComputedSubjectResult {
  const activeComponents = components.filter((c) => c.entryStatus !== 'exempted');
  if (activeComponents.length === 0) {
    return {
      fullMarks: 0,
      obtainedMarks: 0,
      percentage: 0,
      gradeLabel: 'EX',
      gradePoint: 0,
      isPassed: true,
      entrySummary: 'exempted',
      componentBreakdown: components.map((c) => ({
        componentName: c.componentName,
        fullMarks: c.fullMarks,
        obtainedMarks: null,
        entryStatus: c.entryStatus,
        weightedContribution: 0,
      })),
    };
  }

  const totalWeight = activeComponents.reduce((sum, c) => sum + c.weightPercent, 0);
  const useNormalizedWeights = totalWeight > 0;

  let totalFull = 0;
  let totalObtained = 0;
  let weightedPctSum = 0;
  let anyComponentFailed = false;
  let anyAbsent = false;

  const breakdown = components.map((c) => {
    if (c.entryStatus === 'exempted') {
      return {
        componentName: c.componentName,
        fullMarks: c.fullMarks,
        obtainedMarks: null,
        entryStatus: c.entryStatus,
        weightedContribution: 0,
      };
    }

    const raw = c.entryStatus === 'absent' ? 0 : Math.max(0, Math.min(c.fullMarks, c.marksObtained ?? 0));
    if (c.entryStatus === 'absent') {
      anyAbsent = true;
      anyComponentFailed = true;
    } else if (raw < c.passMarks) {
      anyComponentFailed = true;
    }

    const pct = c.fullMarks > 0 ? (raw / c.fullMarks) * 100 : 0;
    const weightFactor = useNormalizedWeights ? c.weightPercent / totalWeight : 1 / activeComponents.length;
    const contribution = pct * weightFactor;

    totalFull += c.fullMarks;
    totalObtained += raw;
    weightedPctSum += contribution;

    return {
      componentName: c.componentName,
      fullMarks: c.fullMarks,
      obtainedMarks: c.entryStatus === 'absent' ? null : roundNumeric(raw, policy.roundingMode, policy.roundingDecimals),
      entryStatus: c.entryStatus,
      weightedContribution: roundNumeric(contribution, policy.roundingMode, policy.roundingDecimals),
    };
  });

  const percentage = roundNumeric(weightedPctSum, policy.roundingMode, policy.roundingDecimals);
  const band = resolveGradeBand(percentage, policy.bands);
  const isPassed = !anyComponentFailed && band.isPass;

  return {
    fullMarks: roundNumeric(totalFull, policy.roundingMode, policy.roundingDecimals),
    obtainedMarks: roundNumeric(totalObtained, policy.roundingMode, policy.roundingDecimals),
    percentage,
    gradeLabel: isPassed ? band.gradeLabel : (anyAbsent && totalObtained === 0 ? 'AB' : band.gradeLabel),
    gradePoint: isPassed ? band.gradePoint : 0,
    isPassed,
    entrySummary: anyAbsent ? 'absent_in_component' : 'present',
    componentBreakdown: breakdown,
  };
}

export interface ComputedOverallResult {
  totalFullMarks: number;
  totalObtainedMarks: number;
  percentage: number;
  gpa: number;
  overallGrade: string;
  isPassed: boolean;
}

/**
 * Computes deterministic overall student result across mandatory and optional subjects.
 * If any mandatory (non-optional) subject fails, overall is failed and GPA is 0.00.
 */
export function computeOverallResult(
  subjectResults: Array<ComputedSubjectResult & { isOptional: boolean }>,
  policy: GradingPolicy,
): ComputedOverallResult {
  const mandatory = subjectResults.filter((s) => !s.isOptional && s.entrySummary !== 'exempted');
  const pool = mandatory.length > 0 ? mandatory : subjectResults.filter((s) => s.entrySummary !== 'exempted');

  const totalFull = pool.reduce((sum, s) => sum + s.fullMarks, 0);
  const totalObtained = pool.reduce((sum, s) => sum + s.obtainedMarks, 0);
  const pct = totalFull > 0 ? (totalObtained / totalFull) * 100 : 0;

  const roundedPct = roundNumeric(pct, policy.roundingMode, policy.roundingDecimals);
  const allMandatoryPassed = mandatory.every((s) => s.isPassed);

  const rawGpa =
    pool.length > 0
      ? Math.min(policy.gpaScale, pool.reduce((sum, s) => sum + s.gradePoint, 0) / pool.length)
      : 0;
  const gpa = allMandatoryPassed ? roundNumeric(rawGpa, policy.roundingMode, policy.roundingDecimals) : 0;
  const band = resolveGradeBand(roundedPct, policy.bands);

  return {
    totalFullMarks: roundNumeric(totalFull, policy.roundingMode, policy.roundingDecimals),
    totalObtainedMarks: roundNumeric(totalObtained, policy.roundingMode, policy.roundingDecimals),
    percentage: roundedPct,
    gpa,
    overallGrade: allMandatoryPassed ? band.gradeLabel : 'F',
    isPassed: allMandatoryPassed && band.isPass,
  };
}

export interface RankableStudentResult {
  studentId: string;
  classId?: string;
  sectionId: string;
  isPassed: boolean;
  gpa: number;
  totalObtainedMarks: number;
  totalFullMarks?: number;
  rollNumber?: string | null;
  fullName?: string;
}

export interface ComputedExamRankings {
  meritRanks: Map<string, number>;
  sectionRanks: Map<string, number>;
  orderedEligibleStudentIds: string[];
}

const SCORE_TIE_EPSILON = 1e-9;

function parseNumericRoll(rollNumber: string | null | undefined): number | null {
  if (!rollNumber) return null;
  const digits = rollNumber.replace(/[^0-9]/g, '');
  if (!digits) return null;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function scoresEqual(a: RankableStudentResult, b: RankableStudentResult): boolean {
  return (
    Math.abs(a.gpa - b.gpa) <= SCORE_TIE_EPSILON &&
    Math.abs(a.totalObtainedMarks - b.totalObtainedMarks) <= SCORE_TIE_EPSILON
  );
}

function compareRankableStudents(a: RankableStudentResult, b: RankableStudentResult): number {
  const gpaDiff = b.gpa - a.gpa;
  if (Math.abs(gpaDiff) > SCORE_TIE_EPSILON) return gpaDiff;

  const marksDiff = b.totalObtainedMarks - a.totalObtainedMarks;
  if (Math.abs(marksDiff) > SCORE_TIE_EPSILON) return marksDiff;

  // Deterministic secondary display ordering only — never changes assigned rank.
  const rollA = parseNumericRoll(a.rollNumber);
  const rollB = parseNumericRoll(b.rollNumber);
  if (rollA !== null && rollB !== null && rollA !== rollB) return rollA - rollB;
  if (rollA !== null && rollB === null) return -1;
  if (rollA === null && rollB !== null) return 1;

  const nameCmp = (a.fullName ?? '').toLowerCase().localeCompare((b.fullName ?? '').toLowerCase());
  if (nameCmp !== 0) return nameCmp;

  return a.studentId.localeCompare(b.studentId);
}

function assignCompetitionRanks(
  sortedEntries: RankableStudentResult[],
  target: Map<string, number>,
): void {
  let previous: RankableStudentResult | null = null;
  let currentRank = 0;

  for (let idx = 0; idx < sortedEntries.length; idx += 1) {
    const entry = sortedEntries[idx]!;
    if (!previous || !scoresEqual(previous, entry)) {
      currentRank = idx + 1;
    }
    target.set(entry.studentId, currentRank);
    previous = entry;
  }
}

/**
 * Standard competition ranking (1, 1, 3, 4, 4, 6 — equivalent to SQL RANK()).
 * - Only passed students with finite scores (and positive full marks when supplied) are ranked.
 * - Class merit ranking is partitioned independently per classId across all its sections.
 * - Section ranking is partitioned independently per classId + sectionId.
 * - Ranking score uses GPA desc, then totalObtainedMarks desc. Secondary sort (roll, name, id)
 *   only provides deterministic display ordering and never alters assigned ranks.
 */
export function computeExamRankings(
  entries: ReadonlyArray<RankableStudentResult>,
  includeMeritRank: boolean,
): ComputedExamRankings {
  const meritRanks = new Map<string, number>();
  const sectionRanks = new Map<string, number>();

  if (!includeMeritRank) {
    return { meritRanks, sectionRanks, orderedEligibleStudentIds: [] };
  }

  const eligible = entries
    .filter(
      (entry) =>
        entry.isPassed &&
        Number.isFinite(entry.gpa) &&
        Number.isFinite(entry.totalObtainedMarks) &&
        (entry.totalFullMarks === undefined || entry.totalFullMarks > 0),
    )
    .sort(compareRankableStudents);

  const byClass = new Map<string, RankableStudentResult[]>();
  const bySection = new Map<string, RankableStudentResult[]>();

  for (const entry of eligible) {
    const classKey = entry.classId ?? '__exam__';
    const classArr = byClass.get(classKey) ?? [];
    classArr.push(entry);
    byClass.set(classKey, classArr);

    const sectionKey = `${classKey}::${entry.sectionId}`;
    const sectionArr = bySection.get(sectionKey) ?? [];
    sectionArr.push(entry);
    bySection.set(sectionKey, sectionArr);
  }

  for (const classArr of byClass.values()) {
    assignCompetitionRanks(classArr, meritRanks);
  }

  for (const sectionArr of bySection.values()) {
    assignCompetitionRanks(sectionArr, sectionRanks);
  }

  return {
    meritRanks,
    sectionRanks,
    orderedEligibleStudentIds: eligible.map((entry) => entry.studentId),
  };
}

