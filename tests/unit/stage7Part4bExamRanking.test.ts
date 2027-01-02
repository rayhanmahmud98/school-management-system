import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { GradingPolicy } from '../../shared/schemas/exams.ts';
import {
  computeExamRankings,
  computeOverallResult,
  computeSubjectResult,
  type RankableStudentResult,
} from '../../server/services/gradingEngine.ts';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

const DEFAULT_POLICY: GradingPolicy = {
  roundingMode: 'half_up',
  roundingDecimals: 2,
  gpaScale: 5,
  bands: [
    { gradeLabel: 'A+', minPercent: 80, maxPercent: 100, gradePoint: 5, isPass: true },
    { gradeLabel: 'A', minPercent: 70, maxPercent: 79.99, gradePoint: 4, isPass: true },
    { gradeLabel: 'B', minPercent: 60, maxPercent: 69.99, gradePoint: 3, isPass: true },
    { gradeLabel: 'C', minPercent: 50, maxPercent: 59.99, gradePoint: 2, isPass: true },
    { gradeLabel: 'D', minPercent: 40, maxPercent: 49.99, gradePoint: 1, isPass: true },
    { gradeLabel: 'F', minPercent: 0, maxPercent: 39.99, gradePoint: 0, isPass: false },
  ],
};

// A. No ties
test('Stage 7 Part 4B A: No ties produces sequential ranks 1, 2, 3, 4 regardless of input order', () => {
  const input: RankableStudentResult[] = [
    { studentId: 's4', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 80, totalFullMarks: 100 },
    { studentId: 's2', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100 },
    { studentId: 's1', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 95, totalFullMarks: 100 },
    { studentId: 's3', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 85, totalFullMarks: 100 },
  ];

  const { meritRanks, sectionRanks, orderedEligibleStudentIds } = computeExamRankings(input, true);
  assert.deepEqual(orderedEligibleStudentIds, ['s1', 's2', 's3', 's4']);
  assert.equal(meritRanks.get('s1'), 1);
  assert.equal(meritRanks.get('s2'), 2);
  assert.equal(meritRanks.get('s3'), 3);
  assert.equal(meritRanks.get('s4'), 4);
  assert.deepEqual([...sectionRanks.entries()], [...meritRanks.entries()]);
});

// B. Two students tied for first
test('Stage 7 Part 4B B: Two students tied for first produce competition ranks 1, 1, 3, 4', () => {
  const input: RankableStudentResult[] = [
    { studentId: 'sC', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100, fullName: 'Charlie' },
    { studentId: 'sB', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 95, totalFullMarks: 100, fullName: 'Bob' },
    { studentId: 'sD', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 85, totalFullMarks: 100, fullName: 'Dana' },
    { studentId: 'sA', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 95, totalFullMarks: 100, fullName: 'Alice' },
  ];

  const { meritRanks, sectionRanks } = computeExamRankings(input, true);
  assert.equal(meritRanks.get('sA'), 1);
  assert.equal(meritRanks.get('sB'), 1);
  assert.equal(meritRanks.get('sC'), 3);
  assert.equal(meritRanks.get('sD'), 4);
  assert.equal(sectionRanks.get('sA'), 1);
  assert.equal(sectionRanks.get('sB'), 1);
  assert.equal(sectionRanks.get('sC'), 3);
  assert.equal(sectionRanks.get('sD'), 4);
});

// C. Multiple tie groups + floating point safety
test('Stage 7 Part 4B C: Multiple tie groups produce competition ranks 1, 1, 3, 4, 4, 6 and handle GPA priority', () => {
  const input: RankableStudentResult[] = [
    { studentId: 'F', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 80, totalFullMarks: 100 },
    { studentId: 'E', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 85, totalFullMarks: 100 },
    { studentId: 'B', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 95, totalFullMarks: 100 },
    { studentId: 'D', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 85, totalFullMarks: 100 },
    { studentId: 'C', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100 },
    { studentId: 'A', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 95, totalFullMarks: 100 },
  ];

  const { meritRanks } = computeExamRankings(input, true);
  assert.equal(meritRanks.get('A'), 1);
  assert.equal(meritRanks.get('B'), 1);
  assert.equal(meritRanks.get('C'), 3);
  assert.equal(meritRanks.get('D'), 4);
  assert.equal(meritRanks.get('E'), 4);
  assert.equal(meritRanks.get('F'), 6);

  // Higher GPA ranks ahead even with lower raw obtained marks; equal GPA+marks within epsilon tie.
  const gpaPriority = computeExamRankings(
    [
      { studentId: 'highMarksLowGpa', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 4.5, totalObtainedMarks: 170, totalFullMarks: 200 },
      { studentId: 'highGpaLowerMarks', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5.0, totalObtainedMarks: 160, totalFullMarks: 200 },
      { studentId: 'floatTie', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5.0, totalObtainedMarks: 159.9999999999, totalFullMarks: 200 },
    ],
    true,
  );
  assert.equal(gpaPriority.meritRanks.get('highGpaLowerMarks'), 1);
  assert.equal(gpaPriority.meritRanks.get('floatTie'), 1);
  assert.equal(gpaPriority.meritRanks.get('highMarksLowGpa'), 3);
});

// D. Section ranking independence & class merit ranking independence
test('Stage 7 Part 4B D: Section ranks are isolated per section while merit ranks span the class independently of other classes', () => {
  const input: RankableStudentResult[] = [
    // Class 6, Section A
    { studentId: 'c6a1', classId: 'c6', sectionId: 'sec6A', isPassed: true, gpa: 5, totalObtainedMarks: 95, totalFullMarks: 100 },
    { studentId: 'c6a2', classId: 'c6', sectionId: 'sec6A', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100 },
    { studentId: 'c6a3', classId: 'c6', sectionId: 'sec6A', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100 },
    // Class 6, Section B
    { studentId: 'c6b1', classId: 'c6', sectionId: 'sec6B', isPassed: true, gpa: 5, totalObtainedMarks: 95, totalFullMarks: 100 },
    { studentId: 'c6b2', classId: 'c6', sectionId: 'sec6B', isPassed: true, gpa: 4, totalObtainedMarks: 80, totalFullMarks: 100 },
    // Class 7, Section A (must NOT affect Class 6 merit or section ranks)
    { studentId: 'c7a1', classId: 'c7', sectionId: 'sec7A', isPassed: true, gpa: 5, totalObtainedMarks: 99, totalFullMarks: 100 },
  ];

  const { meritRanks, sectionRanks } = computeExamRankings(input, true);

  // Class 6 merit ranks (across sec6A + sec6B)
  assert.equal(meritRanks.get('c6a1'), 1);
  assert.equal(meritRanks.get('c6b1'), 1);
  assert.equal(meritRanks.get('c6a2'), 3);
  assert.equal(meritRanks.get('c6a3'), 3);
  assert.equal(meritRanks.get('c6b2'), 5);

  // Section 6A ranks (isolated to sec6A)
  assert.equal(sectionRanks.get('c6a1'), 1);
  assert.equal(sectionRanks.get('c6a2'), 2);
  assert.equal(sectionRanks.get('c6a3'), 2);

  // Section 6B ranks (isolated to sec6B)
  assert.equal(sectionRanks.get('c6b1'), 1);
  assert.equal(sectionRanks.get('c6b2'), 2);

  // Class 7 rank starts independently at 1
  assert.equal(meritRanks.get('c7a1'), 1);
  assert.equal(sectionRanks.get('c7a1'), 1);
});

// E. Deterministic secondary display ordering never alters assigned rank
test('Stage 7 Part 4B E: Secondary display order sorts by roll, name, then id without splitting tied ranks', () => {
  const input: RankableStudentResult[] = [
    { studentId: 'u4', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100, rollNumber: null, fullName: 'Zara' },
    { studentId: 'u2', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100, rollNumber: '10', fullName: 'Alice' },
    { studentId: 'u3', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100, rollNumber: null, fullName: 'Aaron' },
    { studentId: 'u1', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 90, totalFullMarks: 100, rollNumber: '2', fullName: 'Maya' },
    { studentId: 'u5', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 4, totalObtainedMarks: 75, totalFullMarks: 100, rollNumber: '1', fullName: 'First Roll' },
  ];

  const { meritRanks, sectionRanks, orderedEligibleStudentIds } = computeExamRankings(input, true);
  // Numeric roll order (2 before 10), then null rolls sorted alphabetically by name (Aaron before Zara)
  assert.deepEqual(orderedEligibleStudentIds, ['u1', 'u2', 'u3', 'u4', 'u5']);
  // All four tied students share rank 1; next distinct student gets rank 5
  assert.equal(meritRanks.get('u1'), 1);
  assert.equal(meritRanks.get('u2'), 1);
  assert.equal(meritRanks.get('u3'), 1);
  assert.equal(meritRanks.get('u4'), 1);
  assert.equal(meritRanks.get('u5'), 5);
  assert.equal(sectionRanks.get('u5'), 5);
});

// F. Eligibility: failed, absent, exempted-only, invalid scores, includeMeritRank=false
test('Stage 7 Part 4B F: Absent, failed, exempted-only, non-finite, and disabled merit-rank results are unranked and never distort sequence', () => {
  // Absent in a mandatory component fails student via gradingEngine
  const absentSubject = computeSubjectResult(
    [{ componentName: 'Written', fullMarks: 100, passMarks: 33, weightPercent: 100, entryStatus: 'absent', marksObtained: null }],
    DEFAULT_POLICY,
  );
  const absentOverall = computeOverallResult([{ ...absentSubject, isOptional: false }], DEFAULT_POLICY);
  assert.equal(absentOverall.isPassed, false);

  // All exempted yields zero full marks and must not receive a rank
  const exemptedSubject = computeSubjectResult(
    [{ componentName: 'Written', fullMarks: 100, passMarks: 33, weightPercent: 100, entryStatus: 'exempted', marksObtained: null }],
    DEFAULT_POLICY,
  );
  const exemptedOverall = computeOverallResult([{ ...exemptedSubject, isOptional: false }], DEFAULT_POLICY);
  assert.equal(exemptedOverall.totalFullMarks, 0);
  assert.equal(exemptedOverall.isPassed, false);

  // Student exempted from one optional/component while passing mandatory subject IS ranked normally
  const validSubject = computeSubjectResult(
    [
      { componentName: 'Written', fullMarks: 80, passMarks: 32, weightPercent: 100, entryStatus: 'present', marksObtained: 72 },
      { componentName: 'Practical', fullMarks: 20, passMarks: 8, weightPercent: 0, entryStatus: 'exempted', marksObtained: null },
    ],
    DEFAULT_POLICY,
  );
  const validOverall = computeOverallResult([{ ...validSubject, isOptional: false }], DEFAULT_POLICY);
  assert.equal(validOverall.isPassed, true);

  const rankings = computeExamRankings(
    [
      { studentId: 'absent', classId: 'c6', sectionId: 'secA', ...absentOverall },
      { studentId: 'exemptAll', classId: 'c6', sectionId: 'secA', ...exemptedOverall },
      { studentId: 'failed', classId: 'c6', sectionId: 'secA', isPassed: false, gpa: 0, totalObtainedMarks: 95, totalFullMarks: 100 },
      { studentId: 'zeroFull', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 5, totalObtainedMarks: 0, totalFullMarks: 0 },
      { studentId: 'nanScore', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: Number.NaN, totalObtainedMarks: 90, totalFullMarks: 100 },
      { studentId: 'pass1', classId: 'c6', sectionId: 'secA', ...validOverall },
      { studentId: 'pass2', classId: 'c6', sectionId: 'secA', isPassed: true, gpa: 4, totalObtainedMarks: 70, totalFullMarks: 100 },
    ],
    true,
  );

  assert.equal(rankings.meritRanks.has('absent'), false);
  assert.equal(rankings.meritRanks.has('exemptAll'), false);
  assert.equal(rankings.meritRanks.has('failed'), false);
  assert.equal(rankings.meritRanks.has('zeroFull'), false);
  assert.equal(rankings.meritRanks.has('nanScore'), false);
  assert.equal(rankings.meritRanks.get('pass1'), 1);
  assert.equal(rankings.meritRanks.get('pass2'), 2);
  assert.equal(rankings.sectionRanks.get('pass1'), 1);
  assert.equal(rankings.sectionRanks.get('pass2'), 2);

  // includeMeritRank = false leaves both maps empty
  const disabled = computeExamRankings(
    [{ studentId: 'pass1', classId: 'c6', sectionId: 'secA', ...validOverall }],
    false,
  );
  assert.equal(disabled.meritRanks.size, 0);
  assert.equal(disabled.sectionRanks.size, 0);
  assert.deepEqual(disabled.orderedEligibleStudentIds, []);
});

// G. Regression & contract verification across repository, routes, and migrations
test('Stage 7 Part 4B G: examsRepository delegates to computeExamRankings, preserves published-only access, and leaves migrations untouched', () => {
  const repo = readProjectFile('server/repositories/examsRepository.ts');
  assert.match(repo, /computeExamRankings\(/);
  assert.doesNotMatch(repo, /meritMap\.set\(p\.studentId,\s*idx \+ 1\)/);
  assert.doesNotMatch(repo, /sectionRankMap\.set\(p\.studentId,\s*idx \+ 1\)/);
  assert.match(repo, /es\.class_id/);
  assert.match(repo, /meritMap\.get\(c\.studentId\) \?\? null/);
  assert.match(repo, /sectionRankMap\.get\(c\.studentId\) \?\? null/);
  assert.match(repo, /e\.status = 'published'/);

  const routes = readProjectFile('server/routes/exams.routes.ts');
  assert.match(routes, /RESULT_NOT_PUBLISHED/);
  assert.match(routes, /ORDER BY r\.merit_rank ASC NULLS LAST, r\.percentage DESC, LOWER\(st\.full_name\) ASC, st\.student_code ASC/);
  assert.match(routes, /ORDER BY c\.display_order ASC, LOWER\(sec\.name\) ASC, r\.merit_rank ASC NULLS LAST, r\.percentage DESC, LOWER\(st\.full_name\) ASC, st\.student_code ASC/);

  const migrationsDir = path.resolve(process.cwd(), 'server/db/migrations');
  const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(migrationFiles.length, 20);
  assert.ok(migrationFiles[0]?.startsWith('001_'));
  assert.ok(migrationFiles[19]?.startsWith('020_'));
});
