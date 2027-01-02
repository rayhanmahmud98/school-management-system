# SCHOOL MONITOR — Stage 7 Part 4B: Tie-Aware Exam Ranking Correction Report

**Date:** 2027-01-01  
**Status:** IMPLEMENTED & UNIT/BUILD VERIFIED (**LIVE POSTGRESQL & AUTHENTICATED BROWSER TESTING NOT VERIFIED**)  
**Database State in AI Studio:** PostgreSQL **UNAVAILABLE** (`DATABASE_URL` / `PG*` unset; `/api/health/ready` returns `503`)  
**Migrations Modified:** None (`001`–`020` untouched; no schema changes or migrations executed)  
**Legacy Cutover Execution Flag:** Untouched (not enabled)

---

## 1. Original Defect & Exact Source Location

In `server/repositories/examsRepository.ts` inside `calculateExamResults()` (original lines 659–677):

- Line 659 comment stated: `// Deterministic tie-aware merit & section ranking (passed students sorted by GPA desc, obtained desc)`.
- **Line 666:** `passed.forEach((p, idx) => meritMap.set(p.studentId, idx + 1));` assigned strict sequential ranks (`idx + 1`) even when multiple students had identical `(gpa, totalObtainedMarks)`.
- **Line 675:** `arr.forEach((p, idx) => sectionRankMap.set(p.studentId, idx + 1));` repeated the same sequential `idx + 1` defect for section ranking.
- **Additional partitioning gap (line 586):** `studentsRes` did not select `es.class_id`, so `meritMap` pooled passed students across the entire examination rather than partitioning merit ranks independently per class when an examination spans multiple classes via `exam_sections`.
- **Additional display ordering gap (`server/routes/exams.routes.ts` lines 471 and 511):** Queries for `GET /:id/results` and `GET /:id/report-cards` lacked deterministic secondary `ORDER BY` columns for equal-rank ties.

---

## 2. Existing Ranking Policy Discovered

Inspection of `server/repositories/examsRepository.ts`, `server/services/gradingEngine.ts`, `server/db/migrations/007_exams_grading.sql`, `server/routes/exams.routes.ts`, and `docs/audit/STAGE_7_PART3_COMPLETE_FEATURE_IMPLEMENTATION_ASSESSMENT.md` established:

- **No dense-ranking policy exists** anywhere in the repository or documentation. Standard **competition ranking** (`1, 1, 3, 4, 4, 6`, equivalent to SQL `RANK()`) is the applicable policy.
- **Authoritative score order:** `gpa` descending, then `totalObtainedMarks` descending (both computed by `computeOverallResult()` in `server/services/gradingEngine.ts`).
- **Ranking scope toggle:** `examinations.include_merit_rank` controls whether ranks are generated (`null` for all students when `false`).
- **Publication timing:** Rankings are computed during `calculateExamResults()` prior to publication (and recalculated if invoked after authorized mark corrections). Published-only access enforcement for `student` and `parent` roles remains enforced in `server/routes/exams.routes.ts` (`403 RESULT_NOT_PUBLISHED`) and `getPublishedResultsForUser()` (`e.status = 'published'`).
- **Secondary display convention:** Existing `getMarksSheet()` (`server/repositories/examsRepository.ts:855-856`) orders students by numeric roll number ascending (`NULLS LAST`), then lowercase `full_name` ascending.

---

## 3. Corrected Ranking Algorithm

Added pure, database-free `computeExamRankings()` (with `RankableStudentResult` and `ComputedExamRankings`) directly inside `server/services/gradingEngine.ts` (already imported by `server/repositories/examsRepository.ts`):

1. **Disabled toggle:** If `includeMeritRank` is `false`, returns empty `meritRanks` and `sectionRanks` maps.
2. **Eligibility filter:** Includes only entries with `isPassed === true`, finite `gpa` and `totalObtainedMarks`, and `totalFullMarks > 0` (when provided).
3. **Authoritative sort:** Sorts descending by `gpa`, then descending by `totalObtainedMarks` using a narrow floating-point epsilon (`1e-9`) so rounding-mode-`none` float jitter does not falsely split identical scores.
4. **Deterministic secondary display sort (non-rank-affecting):** Parses numeric roll number ascending (nulls last), then case-insensitive `fullName` ascending, then `studentId` ascending. `scoresEqual()` inspects **only** `(gpa, totalObtainedMarks)` so display tie-breakers can never create artificial merit differences.
5. **Standard competition rank assignment (`assignCompetitionRanks`):**
   - For index `idx`, if the entry is first or its `(gpa, totalObtainedMarks)` differs from the previous entry, `currentRank = idx + 1`.
   - Equal scores inherit the same `currentRank`.
   - Example: `[95, 95, 90, 85, 85, 80]` → ranks `[1, 1, 3, 4, 4, 6]`.

Architecture choice: Retained application-layer calculation in `gradingEngine.ts` rather than introducing SQL window migrations so the correction stays code-only, zero-migration, consistent with the existing grading engine, and directly unit-testable without PostgreSQL.

---

## 4. Class Merit & Section Ranking Behavior

- `studentsRes` in `server/repositories/examsRepository.ts` now selects `es.class_id`, `e.section_id`, `e.roll_number`, and `st.full_name` in the same single parameterized query (no N+1 added).
- **Class merit ranking (`meritRanks`):** Partitioned independently by `classId`. Students in different sections of the same class are compared together; students in other classes never affect each other's class merit rank.
- **Section ranking (`sectionRanks`):** Partitioned independently by `${classId}::${sectionId}`. Students in different sections never affect each other's section rank.
- **Display ordering:** `GET /api/exams/:id/results` and `GET /api/exams/:id/report-cards` now include deterministic tie-break ordering (`r.percentage DESC, LOWER(st.full_name) ASC, st.student_code ASC`) without modifying stored ranks.

---

## 5. Handling of Incomplete & Ineligible Results

- **Inactive students:** Excluded upstream by `st.status = 'active'` and `e.is_current = TRUE`.
- **Students with zero mark entries:** Skipped (`!subMap || subMap.size === 0`); no scores fabricated and no rank assigned.
- **Absent in a mandatory component:** `computeSubjectResult()` marks the component failed (`anyComponentFailed = true`), so `computeOverallResult()` yields `isPassed = false`, `gpa = 0` → student receives `null` rank and does not distort rank positions.
- **Failed students:** Excluded from ranking (`merit_rank = null`, `section_rank = null`).
- **Exempted-only results:** `computeSubjectResult()` returns `totalFullMarks = 0` and `computeOverallResult()` yields `isPassed = false`; `computeExamRankings()` also explicitly excludes `totalFullMarks <= 0`.
- **Partially exempted passing students:** Valid exempted components remain excluded from full-marks/obtained-marks sums per existing `gradingEngine.ts` rules; passing students are ranked normally.
- **Non-finite scores (`NaN` / `Infinity`):** Filtered out defensively so they cannot corrupt sort order or rank sequence.
- **Unpublished results:** Existing `403 RESULT_NOT_PUBLISHED` and `e.status = 'published'` checks remain untouched.

---

## 6. Files Changed

| File | Change |
|------|--------|
| `server/services/gradingEngine.ts` | Added `RankableStudentResult`, `ComputedExamRankings`, and pure competition-ranking function `computeExamRankings()`. |
| `server/repositories/examsRepository.ts` | Updated `calculateExamResults()` to select `es.class_id`, `e.roll_number`, `st.full_name`, and delegate merit/section ranking to `computeExamRankings()`. |
| `server/routes/exams.routes.ts` | Added deterministic secondary `ORDER BY` columns (`percentage DESC, LOWER(st.full_name) ASC, st.student_code ASC`) to `GET /:id/results` and `GET /:id/report-cards`. |
| `tests/unit/stage7Part4bExamRanking.test.ts` | Added 7 focused regression tests (cases A–G) covering ties, class/section partitioning, secondary ordering, eligibility, and contracts. |

---

## 7. Tests Added & Exact Results

Focused test file: `tests/unit/stage7Part4bExamRanking.test.ts`

- **A:** No ties (`95, 90, 85, 80` unsorted input) → ranks `1, 2, 3, 4` — **PASS**
- **B:** Two students tied for first (`95, 95, 90, 85`) → ranks `1, 1, 3, 4` — **PASS**
- **C:** Multiple tie groups (`95, 95, 90, 85, 85, 80`) → ranks `1, 1, 3, 4, 4, 6`, plus GPA-first priority and epsilon float-tie check — **PASS**
- **D:** Section rank isolation across sections and class merit rank isolation across classes — **PASS**
- **E:** Deterministic secondary display ordering (numeric roll, name, id) never alters assigned rank — **PASS**
- **F:** Absent, failed, exempted-only, zero-full-marks, `NaN`, and `includeMeritRank = false` exclusions (plus valid partially exempted passing student) — **PASS**
- **G:** Repository/route contract verification (`computeExamRankings` wired, old `idx + 1` assignments removed, published-only access preserved, migrations `001`–`020` intact) — **PASS**

### Suite Execution Totals
- Focused run (`npx --yes tsx --test tests/unit/stage7Part4bExamRanking.test.ts`): **PASS** (`7/7`)
- Full unit & contract suite (`npx --yes tsx --test server/lib/*.test.ts tests/unit/*.test.ts`): **`277/277` passed** (`38` suites, `0` failed, `0` skipped, `0` cancelled)

---

## 8. TypeScript, Lint, Build & HTTP Verification

- **TypeScript (`lint_applet` / `npm run lint` → `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`):** **PASS** (note: `package.json` defines `"lint": "npm run typecheck"` — no separate ESLint config exists).
- **Production Build (`compile_applet` / Vite build):** **PASS**
- **Safe Unauthenticated HTTP Smoke Check (after dev server restart):**
  - `GET /api/health/live` → `200`
  - `GET /api/health/ready` → `503` (expected: PostgreSQL unavailable)
  - `GET /api/exams` → `401`
  - `GET /api/exams/published-results` → `401`

---

## 9. Unresolved Limitations

1. **No `exam_subjects` table in schema `007_exams_grading.sql`:** Subject-completeness validation for partial-subject submissions relies on which rows exist in `exam_marks_entries`; no new subject-requirement schema was invented.
2. **Pre-existing per-student attendance query in `calculateExamResults()`:** Lines 680–688 of `examsRepository.ts` retain their existing structure (left unchanged to keep this fix strictly focused on ranking).
3. **Existing stored rankings in populated databases:** Any previously calculated `exam_results` rows in an external PostgreSQL database will retain old sequential ranks until an authorized user recalculates results for those examinations.

---

## 10. Verified vs. Blocked by Environment

| Check | Status | Notes |
|-------|--------|-------|
| Pure tie-aware competition ranking algorithm & edge cases | **VERIFIED** | 7 focused tests passing in `stage7Part4bExamRanking.test.ts` |
| Full unit & contract test suite | **VERIFIED** | `277/277` passing |
| TypeScript & `npm run lint` | **VERIFIED** | `lint_applet` PASS |
| Production build | **VERIFIED** | `compile_applet` PASS |
| Unauthenticated HTTP guard checks | **VERIFIED** | `200` live, `503` ready, `401` on protected exam routes |
| Live PostgreSQL `calculateExamResults()` SQL execution | **NOT VERIFIED** | Blocked: PostgreSQL is unavailable in AI Studio |
| Authenticated browser UI verification of rankings & report cards | **NOT VERIFIED** | Blocked: PostgreSQL is unavailable in AI Studio |
