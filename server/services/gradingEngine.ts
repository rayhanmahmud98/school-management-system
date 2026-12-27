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
