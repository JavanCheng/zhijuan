import { createHash } from 'node:crypto';
import { all, get, nowIso, run } from './db.ts';
import { HttpError } from './http.ts';
import { loadQuestions, loadSections, loadTestCases, parseJson, toQuestionTeacher } from './serialize.ts';
import type {
  AnswerSpec,
  CodeSpec,
  Option,
  PaperDetail,
  PaperListItem,
  PaperStatus,
  PaperUsageItem,
  PaperVersionMeta,
  QuestionSection,
  QuestionTeacher,
  QuestionType,
  TestCase,
} from '../shared/types.ts';

export interface PaperContentQuestion {
  seq: number;
  type: QuestionType;
  stemHtml: string;
  score: number;
  options: Option[];
  answer: AnswerSpec | null;
  explanationHtml: string | null;
  codeSpec: CodeSpec | null;
  sectionIndex: number | null;
  needsManual: boolean;
  testCases: Array<{ stdin: string; expectedStdout: string; score: number; visible: boolean }>;
}

export interface PaperContent {
  questions: PaperContentQuestion[];
  sections: QuestionSection[];
}

export interface PaperRow {
  id: number;
  teacher_id: number;
  title: string;
  subject: string;
  grade: string;
  description: string;
  tags_json: string;
  status: PaperStatus;
  current_version: number;
  created_at: string;
  updated_at: string;
}

interface PaperVersionRow {
  id: number;
  paper_id: number;
  version: number;
  note: string;
  content_json: string;
  content_hash: string;
  question_count: number;
  total_score: number;
  created_at: string;
}

export function parseTags(raw: string | null | undefined): string[] {
  return parseJson<unknown[]>(raw, [])
    .filter((tag): tag is string => typeof tag === 'string')
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 20);
}

/** 把当前考试题目整理成可独立保存的试卷内容。 */
export function snapshotExamContent(examId: number): PaperContent {
  const cases = loadTestCases(examId);
  const exam = get<{ sections_json: string }>('SELECT sections_json FROM exams WHERE id = ?', examId);
  const questions = loadQuestions(examId).map((row, index) => {
    const teacher = toQuestionTeacher(row, cases.get(row.id) ?? []);
    return {
      seq: index + 1,
      type: teacher.type,
      stemHtml: teacher.stemHtml,
      score: teacher.score,
      options: teacher.options,
      answer: teacher.answer,
      explanationHtml: teacher.explanationHtml,
      codeSpec: teacher.codeSpec,
      sectionIndex: teacher.sectionIndex,
      needsManual: teacher.needsManual,
      testCases: teacher.testCases.map((item) => ({
        stdin: item.stdin,
        expectedStdout: item.expectedStdout,
        score: item.score,
        visible: item.visible,
      })),
    } satisfies PaperContentQuestion;
  });
  return { questions, sections: loadSections(exam?.sections_json) };
}

export function contentHash(content: PaperContent): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function contentStats(content: PaperContent): { questionCount: number; totalScore: number } {
  return {
    questionCount: content.questions.length,
    totalScore: Math.round(content.questions.reduce((sum, question) => sum + question.score, 0) * 100) / 100,
  };
}

export function getPaperRow(teacherId: number, paperId: number): PaperRow {
  const paper = get<PaperRow>('SELECT * FROM papers WHERE id = ?', paperId);
  if (!paper) throw new HttpError(404, '试卷资产不存在');
  if (paper.teacher_id !== teacherId) throw new HttpError(403, '无权访问该试卷资产');
  return paper;
}

function latestVersion(paperId: number): PaperVersionRow | undefined {
  return get<PaperVersionRow>('SELECT * FROM paper_versions WHERE paper_id = ? ORDER BY version DESC LIMIT 1', paperId);
}

function upsertUsage(paperId: number, versionId: number, examId: number, teacherId: number): void {
  run(
    `INSERT INTO paper_usages (paper_id, paper_version_id, exam_id, teacher_id, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(exam_id) DO UPDATE SET
       paper_id = excluded.paper_id,
       paper_version_id = excluded.paper_version_id,
       teacher_id = excluded.teacher_id`,
    paperId,
    versionId,
    examId,
    teacherId,
    nowIso(),
  );
}

function insertVersion(
  paper: PaperRow,
  content: PaperContent,
  note: string,
): { versionId: number; version: number; changed: boolean } {
  const hash = contentHash(content);
  const latest = latestVersion(paper.id);
  if (latest && latest.content_hash === hash) {
    return { versionId: latest.id, version: latest.version, changed: false };
  }
  const nextVersion = Math.max(paper.current_version, latest?.version ?? 0) + 1;
  const stats = contentStats(content);
  const ts = nowIso();
  const result = run(
    `INSERT INTO paper_versions (paper_id, version, note, content_json, content_hash, question_count, total_score, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    paper.id,
    nextVersion,
    note.slice(0, 200),
    JSON.stringify(content),
    hash,
    stats.questionCount,
    stats.totalScore,
    ts,
  );
  run('UPDATE papers SET current_version = ?, updated_at = ? WHERE id = ?', nextVersion, ts, paper.id);
  return { versionId: result.lastInsertRowid, version: nextVersion, changed: true };
}

/**
 * 把一场考试的内容沉淀成试卷资产：
 * - 已有来源资产：内容变化时追加新版本；
 * - 没有来源资产：新建试卷资产并记录这次考试作为首次使用。
 */
export function capturePaperFromExam(
  teacherId: number,
  examId: number,
  meta: { title?: string; description?: string; tags?: string[]; note?: string } = {},
): { paperId: number; version: number; created: boolean; changed: boolean } {
  const exam = get<{ id: number; teacher_id: number; title: string; description: string }>(
    'SELECT id, teacher_id, title, description FROM exams WHERE id = ?',
    examId,
  );
  if (!exam) throw new HttpError(404, '考试不存在');
  if (exam.teacher_id !== teacherId) throw new HttpError(403, '无权访问该考试');
  const content = snapshotExamContent(examId);
  if (!content.questions.length) throw new HttpError(400, '这场考试还没有题目，不能保存为试卷资产');

  const usage = get<{ paper_id: number }>('SELECT paper_id FROM paper_usages WHERE exam_id = ?', examId);
  if (usage) {
    const paper = getPaperRow(teacherId, usage.paper_id);
    const version = insertVersion(paper, content, meta.note ?? '从考试更新');
    upsertUsage(paper.id, version.versionId, examId, teacherId);
    return { paperId: paper.id, version: version.version, created: false, changed: version.changed };
  }

  const ts = nowIso();
  const result = run(
    `INSERT INTO papers (teacher_id, title, subject, grade, description, tags_json, status, current_version, created_at, updated_at)
     VALUES (?, ?, '', '', ?, ?, 'active', 0, ?, ?)`,
    teacherId,
    (meta.title ?? exam.title).trim().slice(0, 160) || exam.title,
    meta.description ?? exam.description,
    JSON.stringify(meta.tags ?? []),
    ts,
    ts,
  );
  const paper = get<PaperRow>('SELECT * FROM papers WHERE id = ?', result.lastInsertRowid)!;
  const version = insertVersion(paper, content, meta.note ?? '从考试导入');
  upsertUsage(paper.id, version.versionId, examId, teacherId);
  return { paperId: paper.id, version: version.version, created: true, changed: true };
}

/** 从任意一场自己的考试追加一个版本，并把这场考试记为该试卷的使用记录。 */
export function addVersionFromExam(
  teacherId: number,
  paperId: number,
  examId: number,
  note: string,
): { versionId: number; version: number; changed: boolean } {
  const paper = getPaperRow(teacherId, paperId);
  const exam = get<{ id: number; teacher_id: number }>('SELECT id, teacher_id FROM exams WHERE id = ?', examId);
  if (!exam) throw new HttpError(404, '考试不存在');
  if (exam.teacher_id !== teacherId) throw new HttpError(403, '无权访问该考试');
  const content = snapshotExamContent(examId);
  if (!content.questions.length) throw new HttpError(400, '这场考试还没有题目，不能保存为试卷版本');
  const version = insertVersion(paper, content, note || '从考试保存');
  upsertUsage(paper.id, version.versionId, examId, teacherId);
  return version;
}

export function createExamFromPaper(
  teacherId: number,
  paperId: number,
  input: { title?: string; description?: string; durationMin?: number },
): number {
  const paper = getPaperRow(teacherId, paperId);
  if (paper.status !== 'active') throw new HttpError(409, '已归档的试卷不能直接新建考试，请先恢复');
  const version = latestVersion(paper.id);
  if (!version) throw new HttpError(409, '试卷还没有版本内容');
  const content = parseJson<PaperContent>(version.content_json, { questions: [], sections: [] });
  if (!content.questions.length) throw new HttpError(409, '试卷还没有题目');

  const title = (input.title ?? paper.title).trim();
  if (!title) throw new HttpError(400, '请填写考试名称');
  if (title.length > 120) throw new HttpError(400, '考试名称不能超过 120 字');
  const duration = input.durationMin ?? 60;
  if (!Number.isInteger(duration) || duration < 1 || duration > 600) throw new HttpError(400, '考试时长须为 1–600 分钟');
  const description = input.description ?? paper.description;
  if (description.length > 2000) throw new HttpError(400, '考试说明不能超过 2000 字');

  const ts = nowIso();
  const exam = run(
    `INSERT INTO exams (title, description, teacher_id, status, duration_min, start_at, end_at, results_published, sections_json, created_at)
     VALUES (?, ?, ?, 'draft', ?, NULL, NULL, 0, ?, ?)`,
    title,
    description,
    teacherId,
    duration,
    JSON.stringify(content.sections),
    ts,
  );
  const examId = exam.lastInsertRowid;

  content.questions.forEach((question, index) => {
    const inserted = run(
      `INSERT INTO questions (exam_id, seq, type, stem_html, score, options_json, answer_json, explanation_html, code_spec_json, section_index, needs_manual)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      examId,
      index + 1,
      question.type,
      question.stemHtml,
      question.score,
      JSON.stringify(question.options ?? []),
      question.answer == null ? null : JSON.stringify(question.answer),
      question.explanationHtml,
      question.codeSpec ? JSON.stringify(question.codeSpec) : null,
      question.sectionIndex ?? null,
      question.needsManual ? 1 : 0,
    );
    (question.testCases ?? []).forEach((testCase, caseIndex) => {
      run(
        'INSERT INTO test_cases (question_id, seq, stdin, expected_stdout, score, visible) VALUES (?, ?, ?, ?, ?, ?)',
        inserted.lastInsertRowid,
        caseIndex + 1,
        testCase.stdin,
        testCase.expectedStdout,
        testCase.score,
        testCase.visible ? 1 : 0,
      );
    });
  });

  upsertUsage(paper.id, version.id, examId, teacherId);
  return examId;
}

function toListItem(row: PaperRow & {
  question_count: number | null;
  total_score: number | null;
  version_count: number;
  usage_count: number;
  student_count: number;
  last_used_at: string | null;
}): PaperListItem {
  return {
    id: row.id,
    title: row.title,
    subject: row.subject,
    grade: row.grade,
    description: row.description,
    tags: parseTags(row.tags_json),
    status: row.status,
    currentVersion: row.current_version,
    questionCount: row.question_count ?? 0,
    totalScore: row.total_score ?? 0,
    versionCount: row.version_count,
    usageCount: row.usage_count,
    studentCount: row.student_count,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listPapers(teacherId: number, status?: PaperStatus): PaperListItem[] {
  const rows = all<PaperRow & {
    question_count: number | null;
    total_score: number | null;
    version_count: number;
    usage_count: number;
    student_count: number;
    last_used_at: string | null;
  }>(
    `SELECT p.*, v.question_count, v.total_score,
       (SELECT COUNT(*) FROM paper_versions pv WHERE pv.paper_id = p.id) AS version_count,
       (SELECT COUNT(*) FROM paper_usages pu WHERE pu.paper_id = p.id) AS usage_count,
       (SELECT COALESCE(SUM((SELECT COUNT(*) FROM submissions s WHERE s.exam_id = pu.exam_id)), 0)
          FROM paper_usages pu WHERE pu.paper_id = p.id) AS student_count,
       (SELECT MAX(pu.created_at) FROM paper_usages pu WHERE pu.paper_id = p.id) AS last_used_at
     FROM papers p
     LEFT JOIN paper_versions v ON v.paper_id = p.id AND v.version = p.current_version
     WHERE p.teacher_id = ? ${status ? "AND p.status = ?" : ''}
     ORDER BY p.updated_at DESC, p.id DESC`,
    ...(status ? [teacherId, status] : [teacherId]),
  );
  return rows.map(toListItem);
}

export function getPaperDetail(teacherId: number, paperId: number): PaperDetail {
  const paper = getPaperRow(teacherId, paperId);
  const score = get<{ question_count: number; total_score: number }>(
    'SELECT question_count, total_score FROM paper_versions WHERE paper_id = ? AND version = ?',
    paper.id,
    paper.current_version,
  );
  const listItem = listPapers(teacherId).find((item) => item.id === paper.id);
  if (!listItem) throw new HttpError(404, '试卷资产不存在');
  const current = get<PaperVersionRow>(
    'SELECT * FROM paper_versions WHERE paper_id = ? AND version = ?',
    paper.id,
    paper.current_version,
  );
  const content = current ? parseJson<PaperContent>(current.content_json, { questions: [], sections: [] }) : { questions: [], sections: [] };
  const questions: QuestionTeacher[] = content.questions.map((question, index) => ({
    id: index + 1,
    seq: index + 1,
    type: question.type,
    stemHtml: question.stemHtml,
    score: question.score,
    options: question.options ?? [],
    answer: question.answer ?? null,
    explanationHtml: question.explanationHtml ?? null,
    codeSpec: question.codeSpec ?? null,
    testCases: (question.testCases ?? []).map((item, caseIndex) => ({
      id: caseIndex + 1,
      seq: caseIndex + 1,
      stdin: item.stdin,
      expectedStdout: item.expectedStdout,
      score: item.score,
      visible: item.visible,
    })) as TestCase[],
    sectionIndex: question.sectionIndex ?? null,
    needsManual: Boolean(question.needsManual),
  }));

  const versions: PaperVersionMeta[] = all<PaperVersionRow>(
    'SELECT * FROM paper_versions WHERE paper_id = ? ORDER BY version DESC',
    paper.id,
  ).map((row) => ({
    id: row.id,
    version: row.version,
    note: row.note,
    questionCount: row.question_count,
    totalScore: row.total_score,
    createdAt: row.created_at,
  }));

  const usages: PaperUsageItem[] = all<{
    exam_id: number;
    paper_version_id: number;
    version: number;
    title: string;
    status: PaperUsageItem['examStatus'];
    created_at: string;
    student_count: number;
  }>(
    `SELECT pu.exam_id, pu.paper_version_id, pv.version, e.title, e.status, pu.created_at,
       (SELECT COUNT(*) FROM submissions s WHERE s.exam_id = e.id) AS student_count
     FROM paper_usages pu
     JOIN paper_versions pv ON pv.id = pu.paper_version_id
     JOIN exams e ON e.id = pu.exam_id
     WHERE pu.paper_id = ?
     ORDER BY pu.created_at DESC`,
    paper.id,
  ).map((row) => ({
    examId: row.exam_id,
    examTitle: row.title,
    examStatus: row.status,
    version: row.version,
    studentCount: row.student_count,
    createdAt: row.created_at,
  }));

  return {
    ...listItem,
    questionCount: score?.question_count ?? listItem.questionCount,
    totalScore: score?.total_score ?? listItem.totalScore,
    questions,
    sections: content.sections ?? [],
    versions,
    usages,
  };
}

export function paperLinkForExam(examId: number): { id: number; title: string; version: number } | null {
  const row = get<{ id: number; title: string; version: number }>(
    `SELECT p.id, p.title, pv.version
     FROM paper_usages pu
     JOIN papers p ON p.id = pu.paper_id
     JOIN paper_versions pv ON pv.id = pu.paper_version_id
     WHERE pu.exam_id = ?`,
    examId,
  );
  return row ?? null;
}
