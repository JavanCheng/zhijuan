import type { FastifyInstance } from 'fastify';
import { all, get, nowIso } from '../db.ts';
import { loadExamRoster } from '../exam-roster.ts';
import { reviewRequired } from '../grading/review.ts';
import { HttpError, loadOwnedExam, requireTeacher, type ExamRow } from '../http.ts';
import { paperLinkForExam } from '../papers.ts';
import { loadQuestions, loadSections, parseJson, type QuestionRow } from '../serialize.ts';
import {
  QUESTION_TYPE_LABEL,
  type AnalyticsAttendance,
  type AnalyticsExamOption,
  type AnalyticsMeta,
  type AnalyticsPayload,
  type AnalyticsScope,
  type AnalyticsScopeClass,
  type AnswerSpec,
  type ClassAnalytics,
  type ClassInfo,
  type ClassTrend,
  type ExamRosterRow,
  type Option,
  type QuestionAnalytics,
  type QuestionOptionAnalytics,
  type QuestionSection,
  type QuestionType,
  type ScoreBucket,
  type SectionAnalytics,
  type StudentAnalytics,
  type StudentAnswer,
  type StudentInfo,
  type StudentProfile,
  type StudentProfileExam,
  type TrendPoint,
  type TypeAnalytics,
} from '../../shared/types.ts';

/** 及格线 / 优秀线（按卷面百分比计） */
const PASS_LINE = 60;
const EXCELLENT_LINE = 85;
const TREND_LIMIT = 8;

const BUCKETS: Array<{ label: string; min: number; max: number; test: (pct: number) => boolean }> = [
  { label: '60 以下', min: 0, max: 59.999, test: (p) => p < 60 },
  { label: '60–69', min: 60, max: 69.999, test: (p) => p >= 60 && p < 70 },
  { label: '70–79', min: 70, max: 79.999, test: (p) => p >= 70 && p < 80 },
  { label: '80–89', min: 80, max: 89.999, test: (p) => p >= 80 && p < 90 },
  { label: '90–100', min: 90, max: 100, test: (p) => p >= 90 },
];

type Param = string | number | null;

interface SubmissionRow {
  id: number;
  student_id: number;
  status: string;
  auto_score: number | null;
  final_score: number | null;
  submitted_at: string | null;
  graded_at: string | null;
  name: string;
  student_no: string;
  class_id: number | null;
  class_name: string | null;
}

interface AnswerRow {
  submission_id: number;
  question_id: number;
  raw_json: string | null;
  auto_score: number | null;
  final_score: number | null;
  type: QuestionType;
  max_score: number;
  needs_review: number;
}

const round = (value: number, digits = 1): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const ratio = (part: number, total: number): number => (total > 0 ? round((part / total) * 100) : 0);

const scoreOf = (row: { final_score: number | null; auto_score: number | null }): number =>
  round(row.final_score ?? row.auto_score ?? 0, 2);

function parseIdList(raw: unknown, limit = 200): number[] {
  const values = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return [
    ...new Set(
      values
        .map((value) => Number(String(value).trim()))
        .filter((value) => Number.isInteger(value) && value > 0),
    ),
  ].slice(0, limit);
}

function queryOf(req: unknown): Record<string, unknown> {
  return (req as { query?: Record<string, unknown> }).query ?? {};
}

function placeholder(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

function isSubmittedStatus(status: ExamRosterRow['status']): boolean {
  return status === 'submitted' || status === 'grading' || status === 'graded';
}

function normalizeKey(value: string): string {
  return value.trim().toUpperCase();
}

/** 有实质作答：空字符串、空白数组、未选布尔值都不算已作答。 */
function hasStudentAnswer(type: QuestionType, raw: StudentAnswer | null): boolean {
  if (!raw) return false;
  switch (type) {
    case 'single': return Boolean(raw.key?.trim());
    case 'multiple': return Boolean(raw.keys?.some((key) => key.trim()));
    case 'truefalse': return typeof raw.value === 'boolean';
    case 'fill': return Boolean(raw.blanks?.some((blank) => blank.trim()));
    case 'short': return Boolean(raw.text?.trim());
    case 'code': return Boolean(raw.code?.trim());
    default: return true;
  }
}

function selectedOptionKeys(type: QuestionType, raw: StudentAnswer | null): string[] {
  if (!raw) return [];
  if (type === 'single') return raw.key?.trim() ? [normalizeKey(raw.key)] : [];
  if (type === 'multiple') return (raw.keys ?? []).map(normalizeKey).filter(Boolean);
  if (type === 'truefalse') return typeof raw.value === 'boolean' ? [raw.value ? '正确' : '错误'] : [];
  return [];
}

function questionOptions(question: QuestionRow): Option[] {
  if (question.type === 'truefalse') return [{ key: '正确', text: '正确' }, { key: '错误', text: '错误' }];
  return parseJson<Option[]>(question.options_json, []);
}

function correctOptionKeys(question: QuestionRow, answer: AnswerSpec | null): Set<string> {
  if (question.type === 'truefalse' && answer?.kind === 'bool') {
    return new Set([answer.value ? '正确' : '错误']);
  }
  if ((question.type === 'single' || question.type === 'multiple') && answer?.kind === 'choice') {
    return new Set(answer.keys.map(normalizeKey));
  }
  return new Set();
}

function examOptions(teacherId: number): AnalyticsExamOption[] {
  return all<{
    id: number;
    title: string;
    status: AnalyticsExamOption['status'];
    total_score: number;
    question_count: number;
    graded_count: number;
    results_published: number;
    start_at: string | null;
    end_at: string | null;
    created_at: string;
  }>(
    `SELECT e.id, e.title, e.status, e.results_published, e.start_at, e.end_at, e.created_at,
       (SELECT COALESCE(SUM(q.score), 0) FROM questions q WHERE q.exam_id = e.id) AS total_score,
       (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS question_count,
       (SELECT COUNT(*) FROM submissions s WHERE s.exam_id = e.id AND s.status = 'graded') AS graded_count
     FROM exams e
     WHERE e.teacher_id = ? AND e.status IN ('published', 'closed')
     ORDER BY e.created_at DESC, e.id DESC`,
    teacherId,
  ).map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status,
    totalScore: row.total_score,
    questionCount: row.question_count,
    gradedCount: row.graded_count,
    resultsPublished: !!row.results_published,
    startAt: row.start_at,
    endAt: row.end_at,
    createdAt: row.created_at,
  }));
}

function classOptions(): ClassInfo[] {
  return all<{ id: number; name: string; grade: string | null; student_count: number }>(
    `SELECT c.id, c.name, c.grade,
       (SELECT COUNT(*) FROM users u WHERE u.role = 'student' AND u.class_id = c.id) AS student_count
     FROM classes c ORDER BY c.sort_order, c.id`,
  ).map((row) => ({ id: row.id, name: row.name, grade: row.grade, studentCount: row.student_count }));
}

function studentOptions(): StudentInfo[] {
  return all<{
    id: number;
    name: string;
    student_no: string | null;
    class_id: number | null;
    class_name: string | null;
  }>(
    `SELECT u.id, u.name, u.student_no, u.class_id, c.name AS class_name
     FROM users u LEFT JOIN classes c ON c.id = u.class_id
     WHERE u.role = 'student'
     ORDER BY c.sort_order, u.student_no, u.id`,
  ).map((row) => ({
    id: row.id,
    name: row.name,
    studentNo: row.student_no ?? '',
    classId: row.class_id,
    className: row.class_name,
  }));
}

function buildMeta(teacherId: number): AnalyticsMeta {
  return { exams: examOptions(teacherId), classes: classOptions(), students: studentOptions() };
}

function loadParticipants(exam: ExamRow, classIds: number[], studentIds: number[]): SubmissionRow[] {
  const where = ["s.exam_id = ?", "s.status = 'graded'"];
  const params: Param[] = [exam.id];
  if (classIds.length) {
    where.push(`(CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END) IN (${placeholder(classIds.length)})`);
    params.push(...classIds);
  }
  if (studentIds.length) {
    where.push(`s.student_id IN (${placeholder(studentIds.length)})`);
    params.push(...studentIds);
  }
  return all<SubmissionRow>(
    `SELECT s.id, s.student_id, s.status, s.auto_score, s.final_score, s.submitted_at, s.graded_at,
       u.name, u.student_no, CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END AS class_id,
       CASE WHEN ep.student_id IS NOT NULL THEN ep.class_name ELSE c.name END AS class_name
     FROM submissions s
     JOIN users u ON u.id = s.student_id
     LEFT JOIN classes c ON c.id = u.class_id
     LEFT JOIN exam_participants ep ON ep.exam_id = s.exam_id AND ep.student_id = s.student_id
     WHERE ${where.join(' AND ')}
     ORDER BY class_id, u.student_no, u.id`,
    ...params,
  );
}

function rankMap<T extends { id: number }>(items: T[], score: (item: T) => number): Map<number, number> {
  const sorted = [...items].sort((a, b) => score(b) - score(a) || a.id - b.id);
  const ranks = new Map<number, number>();
  sorted.forEach((item, index) => {
    const previous = index > 0 ? sorted[index - 1] : null;
    const rank = previous && score(previous) === score(item) ? ranks.get(previous.id)! : index + 1;
    ranks.set(item.id, rank);
  });
  return ranks;
}

function emptyBuckets(): number[] {
  return BUCKETS.map(() => 0);
}

function bucketIndex(percent: number): number {
  return BUCKETS.findIndex((bucket) => bucket.test(percent));
}

function buildScope(fullRoster: ExamRosterRow[]): AnalyticsScope {
  const classOrder: number[] = [];
  const classNames = new Map<number, string>();
  for (const row of fullRoster) {
    if (row.classId == null) continue;
    if (!classNames.has(row.classId)) classOrder.push(row.classId);
    classNames.set(row.classId, row.className ?? `班级 ${row.classId}`);
  }
  return {
    classes: classOrder.map((id): AnalyticsScopeClass => ({
      id,
      name: classNames.get(id) ?? `班级 ${id}`,
      expected: fullRoster.filter((row) => row.classId === id).length,
    })),
    students: fullRoster.map((row) => ({
      id: row.studentId,
      name: row.studentName,
      studentNo: row.studentNo,
      classId: row.classId,
      className: row.className,
    })),
  };
}

function attendanceOf(roster: ExamRosterRow[]): AnalyticsAttendance {
  let notStarted = 0;
  let inProgress = 0;
  let grading = 0;
  let failed = 0;
  let graded = 0;
  let needsReview = 0;
  let discarded = 0;
  for (const row of roster) {
    if (row.status === 'not_started') notStarted += 1;
    else if (row.status === 'in_progress') inProgress += 1;
    else if (row.status === 'discarded') discarded += 1;
    else if (isSubmittedStatus(row.status)) {
      if (row.status === 'graded') {
        graded += 1;
        if (row.needsReview > 0) needsReview += 1;
      } else {
        grading += 1;
        if (row.gradingFailed) failed += 1;
      }
    }
  }
  const submitted = grading + graded;
  const expected = roster.length;
  return {
    expected,
    notStarted,
    inProgress,
    submitted,
    grading,
    failed,
    graded,
    needsReview,
    finalized: graded - needsReview,
    discarded,
    unsubmitted: notStarted + discarded,
    submitRate: ratio(submitted, expected),
  };
}

function buildClassStats(
  classes: AnalyticsScopeClass[],
  roster: ExamRosterRow[],
  participants: SubmissionRow[],
  totalScore: number,
): ClassAnalytics[] {
  return classes.map((info) => {
    const classRoster = roster.filter((row) => row.classId === info.id);
    const rows = participants.filter((row) => row.class_id === info.id);
    const scores = rows.map(scoreOf);
    const buckets = emptyBuckets();
    for (const score of scores) {
      const index = bucketIndex(ratio(score, totalScore));
      if (index >= 0) buckets[index] += 1;
    }
    return {
      id: info.id,
      name: info.name,
      expected: classRoster.length,
      submitted: classRoster.filter((row) => isSubmittedStatus(row.status)).length,
      graded: rows.length,
      needsReview: classRoster.filter((row) => row.status === 'graded' && row.needsReview > 0).length,
      avg: scores.length ? round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : 0,
      max: scores.length ? Math.max(...scores) : 0,
      min: scores.length ? Math.min(...scores) : 0,
      passRate: ratio(scores.filter((score) => ratio(score, totalScore) >= PASS_LINE).length, scores.length),
      excellentRate: ratio(
        scores.filter((score) => ratio(score, totalScore) >= EXCELLENT_LINE).length,
        scores.length,
      ),
      buckets,
    };
  });
}

function buildTrend(
  exams: AnalyticsExamOption[],
  classIds: number[],
  studentIds: number[],
  classList: Array<{ id: number; name: string }>,
): { trend: TrendPoint[]; classTrend: ClassTrend[] } {
  const trend: TrendPoint[] = [];
  const pointsByClass = new Map<number, TrendPoint[]>(classList.map((item) => [item.id, []]));

  for (const exam of [...exams].slice(0, TREND_LIMIT).reverse()) {
    const where = ["s.exam_id = ?", "s.status = 'graded'"];
    const params: Param[] = [exam.id];
    if (classIds.length) {
      where.push(`(CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END) IN (${placeholder(classIds.length)})`);
      params.push(...classIds);
    }
    if (studentIds.length) {
      where.push(`s.student_id IN (${placeholder(studentIds.length)})`);
      params.push(...studentIds);
    }
    const rows = all<{ class_id: number | null; final_score: number | null; auto_score: number | null }>(
      `SELECT CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END AS class_id,
         s.final_score, s.auto_score
       FROM submissions s
       JOIN users u ON u.id = s.student_id
       LEFT JOIN exam_participants ep ON ep.exam_id = s.exam_id AND ep.student_id = s.student_id
       WHERE ${where.join(' AND ')}`,
      ...params,
    );
    if (!rows.length) continue;

    const percents = rows.map((row) => ratio(scoreOf(row), exam.totalScore));
    trend.push({
      examId: exam.id,
      title: exam.title,
      date: exam.createdAt,
      avg: round(percents.reduce((sum, value) => sum + value, 0) / percents.length),
      max: round(Math.max(...percents)),
      min: round(Math.min(...percents)),
      participants: rows.length,
    });

    for (const classInfo of classList) {
      const classRows = rows.filter((row) => row.class_id === classInfo.id);
      if (!classRows.length) continue;
      const values = classRows.map((row) => ratio(scoreOf(row), exam.totalScore));
      pointsByClass.get(classInfo.id)!.push({
        examId: exam.id,
        title: exam.title,
        date: exam.createdAt,
        avg: round(values.reduce((sum, value) => sum + value, 0) / values.length),
        max: round(Math.max(...values)),
        min: round(Math.min(...values)),
        participants: classRows.length,
      });
    }
  }

  return {
    trend,
    classTrend: classList.map((item) => ({ id: item.id, name: item.name, points: pointsByClass.get(item.id) ?? [] })),
  };
}

function buildSectionSummary(
  questionStats: QuestionAnalytics[],
  sections: QuestionSection[],
): SectionAnalytics[] {
  const grouped = new Map<number, QuestionAnalytics[]>();
  const standalone: QuestionAnalytics[] = [];
  for (const question of questionStats) {
    if (question.sectionIndex == null) standalone.push(question);
    else {
      const list = grouped.get(question.sectionIndex) ?? [];
      list.push(question);
      grouped.set(question.sectionIndex, list);
    }
  }
  const rows: SectionAnalytics[] = [];
  for (const section of sections) {
    const questions = grouped.get(section.index);
    if (!questions?.length) continue;
    const totalScore = round(questions.reduce((sum, question) => sum + question.score, 0), 2);
    const avgScore = round(questions.reduce((sum, question) => sum + question.avgScore, 0), 2);
    rows.push({
      index: section.index,
      title: section.title,
      questionCount: questions.length,
      totalScore,
      avgScore,
      scoreRate: ratio(avgScore, totalScore),
    });
  }
  if (standalone.length) {
    const totalScore = round(standalone.reduce((sum, question) => sum + question.score, 0), 2);
    const avgScore = round(standalone.reduce((sum, question) => sum + question.avgScore, 0), 2);
    rows.push({
      index: null,
      title: '独立题目',
      questionCount: standalone.length,
      totalScore,
      avgScore,
      scoreRate: ratio(avgScore, totalScore),
    });
  }
  return rows;
}

function analyticsPayload(
  exam: ExamRow,
  meta: AnalyticsMeta,
  classIds: number[],
  studentIds: number[],
): AnalyticsPayload {
  const questions = loadQuestions(exam.id);
  const sections = loadSections(exam.sections_json);
  const sectionTitles = new Map(sections.map((section) => [section.index, section.title]));
  const totalScore = round(questions.reduce((sum, question) => sum + question.score, 0), 2);
  const fullRoster = loadExamRoster(exam.id, questions.length);
  const scope = buildScope(fullRoster);

  const validClassIds = classIds.filter((id) => fullRoster.some((row) => row.classId === id));
  const validStudentIds = studentIds.filter((id) => {
    const row = fullRoster.find((item) => item.studentId === id);
    return Boolean(row) && (!validClassIds.length || (row!.classId != null && validClassIds.includes(row!.classId)));
  });
  const roster = fullRoster.filter((row) => (
    (!validClassIds.length || (row.classId != null && validClassIds.includes(row.classId)))
    && (!validStudentIds.length || validStudentIds.includes(row.studentId))
  ));
  const participants = loadParticipants(exam, validClassIds, validStudentIds);
  const participantIds = new Set(participants.map((row) => row.id));
  const attendance = attendanceOf(roster);

  const answerRows = all<AnswerRow>(
    `SELECT a.submission_id, a.question_id, a.raw_json, a.auto_score, a.final_score,
       CASE WHEN a.final_score IS NULL AND ${reviewRequired} THEN 1 ELSE 0 END AS needs_review,
       q.type, q.score AS max_score
     FROM answers a JOIN questions q ON q.id = a.question_id
     WHERE q.exam_id = ?`,
    exam.id,
  ).filter((row) => participantIds.has(row.submission_id));
  const answerKey = (submissionId: number, questionId: number) => `${submissionId}:${questionId}`;
  const answerMap = new Map(answerRows.map((row) => [answerKey(row.submission_id, row.question_id), row]));

  const scores = participants.map(scoreOf);
  const percentOf = (score: number) => ratio(score, totalScore);
  // 排名始终以「所选班级的全部已评学生」为分母，避免勾选少数学生后排名被压缩成 1/3。
  const rankUniverse = validStudentIds.length ? loadParticipants(exam, validClassIds, []) : participants;
  const overallRanks = rankMap(rankUniverse, scoreOf);
  const classGroups = new Map<number, SubmissionRow[]>();
  for (const row of rankUniverse) {
    if (row.class_id == null) continue;
    const group = classGroups.get(row.class_id) ?? [];
    group.push(row);
    classGroups.set(row.class_id, group);
  }
  const classRanks = new Map<number, number>();
  for (const group of classGroups.values()) {
    for (const [id, rank] of rankMap(group, scoreOf)) classRanks.set(id, rank);
  }

  const gradedStudents: StudentAnalytics[] = participants.map((row) => {
    const answers = questions.map((question) => answerMap.get(answerKey(row.id, question.id)));
    return {
      id: row.student_id,
      submissionId: row.id,
      name: row.name,
      studentNo: row.student_no,
      classId: row.class_id,
      className: row.class_name,
      score: scoreOf(row),
      totalScore,
      rank: overallRanks.get(row.id) ?? 0,
      classRank: classRanks.get(row.id) ?? 0,
      classSize: row.class_id == null ? 0 : (classGroups.get(row.class_id)?.length ?? 0),
      answered: questions.filter((question, index) => hasStudentAnswer(question.type, parseJson<StudentAnswer | null>(answers[index]?.raw_json ?? null, null))).length,
      questionCount: questions.length,
      needsReview: answers.filter((answer) => !!answer?.needs_review).length,
      submittedAt: row.submitted_at,
      questionScores: answers.map((answer) => (answer ? scoreOf(answer) : null)),
    };
  });

  const distribution: ScoreBucket[] = BUCKETS.map((bucket) => ({
    label: bucket.label,
    min: bucket.min,
    max: bucket.max,
    count: 0,
  }));
  for (const score of scores) {
    const index = bucketIndex(percentOf(score));
    if (index >= 0) distribution[index].count += 1;
  }

  const currentClassIds = new Set(roster.map((row) => row.classId).filter((id): id is number => id != null));
  const classList = scope.classes.filter((item) => currentClassIds.has(item.id));
  const classes = buildClassStats(classList, roster, participants, totalScore);

  const questionStats = questions.map((question, index) => {
    const answer = parseJson<AnswerSpec | null>(question.answer_json, null);
    const options = questionOptions(question);
    const correctKeys = correctOptionKeys(question, answer);
    const optionCounts = new Map<string, number>();
    let sum = 0;
    let full = 0;
    let zero = 0;
    let answered = 0;
    for (const student of gradedStudents) {
      const score = student.questionScores[index] ?? 0;
      sum += score;
      if (score >= question.score) full += 1;
      if (score <= 0) zero += 1;
      const row = answerMap.get(answerKey(student.submissionId, question.id));
      const raw = parseJson<StudentAnswer | null>(row?.raw_json ?? null, null);
      if (!hasStudentAnswer(question.type, raw)) continue;
      answered += 1;
      if (question.type === 'single' || question.type === 'multiple' || question.type === 'truefalse') {
        for (const key of selectedOptionKeys(question.type, raw)) {
          optionCounts.set(key, (optionCounts.get(key) ?? 0) + 1);
        }
      }
    }
    const count = gradedStudents.length;
    const optionStats: QuestionOptionAnalytics[] | null =
      question.type === 'single' || question.type === 'multiple' || question.type === 'truefalse'
        ? options.map((option) => {
          const key = normalizeKey(option.key);
          const choiceCount = optionCounts.get(key) ?? 0;
          return {
            key: option.key,
            text: option.text,
            ...(option.images?.length ? { images: option.images } : {}),
            count: choiceCount,
            rate: ratio(choiceCount, count),
            correct: correctKeys.has(key),
          };
        })
        : null;
    return {
      id: question.id,
      seq: question.seq,
      type: question.type,
      score: question.score,
      avgScore: count ? round(sum / count, 2) : 0,
      scoreRate: ratio(sum, question.score * count),
      fullRate: ratio(full, count),
      zeroRate: ratio(zero, count),
      answered,
      unanswered: Math.max(0, count - answered),
      unansweredRate: ratio(Math.max(0, count - answered), count),
      sectionIndex: question.section_index ?? null,
      sectionTitle: question.section_index == null ? null : sectionTitles.get(question.section_index) ?? null,
      stemHtml: question.stem_html,
      options,
      answer,
      explanationHtml: question.explanation_html,
      optionStats,
    };
  });

  const sectionSummary = buildSectionSummary(questionStats, sections);

  const typeOrder: QuestionType[] = ['single', 'multiple', 'truefalse', 'fill', 'short', 'code'];
  const typeSummary: TypeAnalytics[] = typeOrder
    .map((type) => {
      const indexes = questions
        .map((question, index) => (question.type === type ? index : -1))
        .filter((index) => index >= 0);
      if (!indexes.length) return null;
      const maxTotal = indexes.reduce((sum, index) => sum + questions[index].score, 0);
      const earned = gradedStudents.reduce(
        (sum, student) => sum + indexes.reduce((inner, index) => inner + (student.questionScores[index] ?? 0), 0),
        0,
      );
      return {
        type,
        label: QUESTION_TYPE_LABEL[type],
        totalScore: round(maxTotal, 2),
        avgScore: gradedStudents.length ? round(earned / gradedStudents.length, 2) : 0,
        rate: ratio(earned, maxTotal * gradedStudents.length),
      };
    })
    .filter((item): item is TypeAnalytics => item != null);

  const passCount = scores.filter((score) => percentOf(score) >= PASS_LINE).length;
  const excellentCount = scores.filter((score) => percentOf(score) >= EXCELLENT_LINE).length;
  const answeredRate = gradedStudents.length
    ? gradedStudents.reduce((sum, student) => sum + ratio(student.answered, Math.max(1, student.questionCount)), 0) /
      gradedStudents.length
    : 0;
  const { trend, classTrend } = buildTrend(meta.exams, validClassIds, validStudentIds, classes);

  return {
    exam: {
      ...(meta.exams.find((item) => item.id === exam.id) ?? {
        id: exam.id,
        title: exam.title,
        status: exam.status,
        totalScore,
        questionCount: questions.length,
        gradedCount: gradedStudents.length,
        resultsPublished: !!exam.results_published,
        startAt: exam.start_at,
        endAt: exam.end_at,
        createdAt: exam.created_at,
      }),
      description: exam.description,
      durationMin: exam.duration_min,
      paper: paperLinkForExam(exam.id),
    },
    filters: { classIds: validClassIds, studentIds: validStudentIds },
    scope,
    roster,
    attendance,
    kpi: {
      graded: gradedStudents.length,
      avg: scores.length ? round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : 0,
      max: scores.length ? Math.max(...scores) : 0,
      min: scores.length ? Math.min(...scores) : 0,
      passRate: ratio(passCount, scores.length),
      excellentRate: ratio(excellentCount, scores.length),
      passCount,
      excellentCount,
      avgCompletionRate: round(answeredRate),
    },
    distribution,
    classes,
    students: gradedStudents,
    questions: questionStats,
    sectionSummary,
    typeSummary,
    trend,
    classTrend,
    generatedAt: nowIso(),
  };
}

function examClassForStudent(examId: number, studentId: number, fallback: number | null): number | null {
  const row = get<{ class_id: number | null }>(
    'SELECT class_id FROM exam_participants WHERE exam_id = ? AND student_id = ?',
    examId,
    studentId,
  );
  return row ? row.class_id : fallback;
}

function studentProfile(teacherId: number, studentId: number): StudentProfile {
  const student = get<{
    id: number;
    name: string;
    student_no: string | null;
    class_id: number | null;
    class_name: string | null;
  }>(
    `SELECT u.id, u.name, u.student_no, u.class_id, c.name AS class_name
     FROM users u LEFT JOIN classes c ON c.id = u.class_id
     WHERE u.id = ? AND u.role = 'student'`,
    studentId,
  );
  if (!student) throw new HttpError(404, '学生不存在');

  const exams = all<{
    exam_id: number;
    title: string;
    status: StudentProfileExam['status'];
    total_score: number;
    final_score: number | null;
    auto_score: number | null;
    submitted_at: string | null;
  }>(
    `SELECT e.id AS exam_id, e.title, e.status,
       (SELECT COALESCE(SUM(q.score), 0) FROM questions q WHERE q.exam_id = e.id) AS total_score,
       s.final_score, s.auto_score, s.submitted_at
     FROM submissions s JOIN exams e ON e.id = s.exam_id
     WHERE s.student_id = ? AND e.teacher_id = ? AND s.status = 'graded'
     ORDER BY s.submitted_at DESC, e.id DESC`,
    studentId,
    teacherId,
  );

  const examRows: StudentProfileExam[] = exams.map((exam) => {
    const score = scoreOf(exam);
    const classId = examClassForStudent(exam.exam_id, studentId, student.class_id);
    const peers = all<{ student_id: number; final_score: number | null; auto_score: number | null }>(
      `SELECT s.student_id, s.final_score, s.auto_score
       FROM submissions s
       JOIN users u ON u.id = s.student_id
       LEFT JOIN exam_participants ep ON ep.exam_id = s.exam_id AND ep.student_id = s.student_id
       WHERE s.exam_id = ? AND s.status = 'graded'
         AND (CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END) IS ?`,
      exam.exam_id,
      classId,
    );
    const peerScores = peers.map(scoreOf);
    const classSize = peerScores.length;
    const classAvg = classSize ? round(peerScores.reduce((sum, value) => sum + value, 0) / classSize) : 0;
    const classRank = peerScores.filter((value) => value > score).length + 1;
    return {
      examId: exam.exam_id,
      title: exam.title,
      status: exam.status,
      totalScore: exam.total_score,
      score,
      classAvg,
      classRank,
      classSize,
      submittedAt: exam.submitted_at,
    };
  });

  const percents = examRows.map((exam) => ratio(exam.score, exam.totalScore));
  const latest = examRows[0] ?? null;
  const latestDelta = latest ? round(ratio(latest.score, latest.totalScore) - ratio(latest.classAvg, latest.totalScore)) : null;

  let latestDetail: StudentProfile['latest'] = null;
  if (latest) {
    const classId = examClassForStudent(latest.examId, studentId, student.class_id);
    const questions = loadQuestions(latest.examId);
    const answers = all<{ question_id: number; final_score: number | null; auto_score: number | null }>(
      `SELECT a.question_id, a.final_score, a.auto_score FROM answers a
       JOIN submissions s ON s.id = a.submission_id
       WHERE s.exam_id = ? AND s.student_id = ?`,
      latest.examId,
      studentId,
    );
    const answerMap = new Map(answers.map((answer) => [answer.question_id, scoreOf(answer)]));
    const peers = all<{ student_id: number; question_id: number; final_score: number | null; auto_score: number | null }>(
      `SELECT s.student_id, a.question_id, a.final_score, a.auto_score
       FROM answers a
       JOIN submissions s ON s.id = a.submission_id
       JOIN users u ON u.id = s.student_id
       LEFT JOIN exam_participants ep ON ep.exam_id = s.exam_id AND ep.student_id = s.student_id
       WHERE s.exam_id = ? AND s.status = 'graded'
         AND (CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END) IS ?`,
      latest.examId,
      classId,
    );
    const peerMap = new Map<number, number[]>();
    for (const row of peers) {
      const list = peerMap.get(row.question_id) ?? [];
      list.push(scoreOf(row));
      peerMap.set(row.question_id, list);
    }
    latestDetail = {
      examId: latest.examId,
      title: latest.title,
      totalScore: latest.totalScore,
      score: latest.score,
      classAvg: latest.classAvg,
      classRank: latest.classRank,
      classSize: latest.classSize,
      questions: questions.map((question) => {
        const values = peerMap.get(question.id) ?? [];
        return {
          id: question.id,
          seq: question.seq,
          type: question.type,
          score: answerMap.get(question.id) ?? 0,
          maxScore: question.score,
          classAvg: values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : 0,
        };
      }),
    };
  }

  return {
    student: {
      id: student.id,
      name: student.name,
      studentNo: student.student_no ?? '',
      classId: student.class_id,
      className: student.class_name,
    },
    summary: {
      taken: examRows.length,
      avg: percents.length ? round(percents.reduce((sum, value) => sum + value, 0) / percents.length) : 0,
      best: percents.length ? round(Math.max(...percents)) : 0,
      worst: percents.length ? round(Math.min(...percents)) : 0,
      latestRank: latest?.classRank ?? null,
      latestClassSize: latest?.classSize ?? 0,
      latestDelta,
    },
    exams: examRows,
    latest: latestDetail,
  };
}

export async function analyticsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/teacher/analytics/meta', async (req) => {
    const user = requireTeacher(req);
    return buildMeta(user.id);
  });

  app.get('/teacher/analytics', async (req) => {
    const user = requireTeacher(req);
    const query = queryOf(req);
    const meta = buildMeta(user.id);
    if (!meta.exams.length) throw new HttpError(404, '还没有可分析的考试');

    const requestedExam = Number(query.examId);
    const examId = Number.isInteger(requestedExam) && requestedExam > 0
      ? requestedExam
      : (meta.exams.find((exam) => exam.gradedCount > 0) ?? meta.exams[0]).id;
    const exam = loadOwnedExam(user.id, examId);
    return analyticsPayload(exam, meta, parseIdList(query.classIds), parseIdList(query.studentIds));
  });

  app.get('/teacher/students/:id/profile', async (req) => {
    const user = requireTeacher(req);
    return studentProfile(user.id, Number((req.params as { id: string }).id));
  });
}
