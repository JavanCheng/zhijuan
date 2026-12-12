import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ROOT, all, get, nowIso, run, tx } from '../db.ts';
import { HttpError, audit, loadOwnedExam, requireTeacher, type ExamRow } from '../http.ts';
import { examSummary, loadQuestions, loadSections, loadTestCases, parseJson, toQuestionTeacher } from '../serialize.ts';
import { sanitize, stripTags } from '../import/html.ts';
import { parseExamDocx, type ImportFile } from '../import/docx.ts';
import { enqueueGrading } from '../grading/worker.ts';
import { examLifecycle, examLifecycles, queueSubmission, snapshotAudience } from '../exam-lifecycle.ts';
import { reviewRequired } from '../grading/review.ts';
import { capturePaperFromExam, paperLinkForExam } from '../papers.ts';
import { externalizeHtmlImages, externalizeQuestionImages, saveImageBuffer } from '../media.ts';
import type { AnswerSpec, ExamDetailTeacher, ExamListItemTeacher, ExamRosterRow, GradeDetail, QuestionTeacher, SubmissionRow } from '../../shared/types.ts';

const QUESTION_TYPES = ['single', 'multiple', 'truefalse', 'fill', 'short', 'code'] as const;

const codeSpecSchema = z.object({
  languages: z.array(z.string()).min(1),
  starterCode: z.string().default(''),
  timeLimitMs: z.number().int().positive().default(2000),
  memoryLimitMb: z.number().int().positive().default(256),
});

const testCaseSchema = z.object({
  stdin: z.string().default(''),
  expectedStdout: z.string().default(''),
  score: z.number().min(0),
  visible: z.boolean().default(false),
});

const sectionSchema = z.object({
  index: z.number().int().min(0),
  key: z.string(),
  title: z.string(),
  score: z.number().nullable().optional(),
  html: z.string().default(''),
});

const questionSchema = z.object({
  type: z.enum(QUESTION_TYPES),
  stemHtml: z.string(),
  score: z.number().positive(),
  options: z.array(z.object({ key: z.string(), text: z.string() })).default([]),
  answer: z.any(),
  explanationHtml: z.string().nullable().optional(),
  codeSpec: codeSpecSchema.nullable().optional(),
  testCases: z.array(testCaseSchema).default([]),
  sectionIndex: z.number().int().min(0).nullable().optional(),
  needsManual: z.boolean().optional(),
});

const questionsPayloadSchema = z.object({
  questions: z.array(questionSchema).min(1),
  sections: z.array(sectionSchema).default([]),
});

function examStats(examId: number): { totalScore: number; questionCount: number } {
  const row = get<{ total: number | null; count: number }>(
    'SELECT COALESCE(SUM(score), 0) AS total, COUNT(*) AS count FROM questions WHERE exam_id = ?',
    examId,
  );
  return { totalScore: row?.total ?? 0, questionCount: row?.count ?? 0 };
}

function reviewCountMap(examId: number): Map<number, number> {
  const rows = all<{ submission_id: number; n: number }>(
    `SELECT a.submission_id, COUNT(*) AS n
     FROM answers a JOIN questions q ON q.id = a.question_id
     WHERE q.exam_id = ? AND a.final_score IS NULL
       AND ${reviewRequired}
     GROUP BY a.submission_id`,
    examId,
  );
  return new Map(rows.map((row) => [row.submission_id, row.n]));
}

function examDetail(exam: ExamRow): ExamDetailTeacher {
  const questions = loadQuestions(exam.id);
  const cases = loadTestCases(exam.id);
  const submissionCount =
    get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', exam.id)?.c ?? 0;
  return {
    ...examSummary(exam, examStats(exam.id)),
    questions: questions.map((q) => toQuestionTeacher(q, cases.get(q.id) ?? [])),
    sections: loadSections(exam.sections_json),
    submissionCount,
    paper: paperLinkForExam(exam.id),
    ...examLifecycle(exam),
  };
}

function recomputeSubmissionFinal(submissionId: number): number {
  const row = get<{ total: number | null }>(
    'SELECT SUM(COALESCE(final_score, auto_score, 0)) AS total FROM answers WHERE submission_id = ?',
    submissionId,
  );
  const total = Math.round((row?.total ?? 0) * 100) / 100;
  run('UPDATE submissions SET final_score = ? WHERE id = ?', total, submissionId);
  return total;
}

export async function teacherRoutes(app: FastifyInstance): Promise<void> {
  app.get('/teacher/exams', async (req) => {
    const user = requireTeacher(req);
    const rows = all<ExamRow & { total_score: number; question_count: number }>(
      `SELECT e.*,
        (SELECT COALESCE(SUM(q.score), 0) FROM questions q WHERE q.exam_id = e.id) AS total_score,
        (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS question_count
       FROM exams e WHERE e.teacher_id = ? ORDER BY e.created_at DESC, e.id DESC`, user.id,
    );
    const lifecycles = examLifecycles(rows);
    return rows.map((row): ExamListItemTeacher => {
      const lifecycle = lifecycles.get(row.id)!;
      const { progress } = lifecycle;
      return {
        ...examSummary(row, { totalScore: row.total_score, questionCount: row.question_count }),
        ...lifecycle,
        submissionCount: progress.submitted,
        gradedCount: progress.finalized + progress.needsReview,
        pendingCount: progress.grading,
        reviewCount: progress.needsReview,
      };
    });
  });

  app.post('/teacher/exams', async (req) => {
    const user = requireTeacher(req);
    const body = z
      .object({
        title: z.string().trim().min(1).max(120),
        description: z.string().max(2000).optional(),
        durationMin: z.number().int().min(1).max(600).optional(),
        startAt: z.string().nullable().optional(),
        endAt: z.string().nullable().optional(),
      })
      .safeParse(req.body);
    if (!body.success) throw new HttpError(400, '考试标题不能为空（1-120 字）');

    const ts = nowIso();
    const res = run(
      'INSERT INTO exams (title, description, teacher_id, status, duration_min, start_at, end_at, results_published, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)',
      body.data.title,
      body.data.description ?? '',
      user.id,
      'draft',
      body.data.durationMin ?? 60,
      body.data.startAt ?? null,
      body.data.endAt ?? null,
      ts,
    );
    const exam = get<ExamRow>('SELECT * FROM exams WHERE id = ?', res.lastInsertRowid)!;
    return examDetail(exam);
  });

  app.get('/teacher/exams/:id', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    return examDetail(exam);
  });

  app.patch('/teacher/exams/:id', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    if (exam.status !== 'draft') throw new HttpError(409, '请先撤回考试，再修改考试信息');
    const body = z
      .object({
        title: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(2000).optional(),
        durationMin: z.number().int().min(1).max(600).optional(),
        startAt: z.string().trim().min(1).max(40).nullable().optional(),
        endAt: z.string().trim().min(1).max(40).nullable().optional(),
      })
      .safeParse(req.body);
    if (!body.success) throw new HttpError(400, '考试信息不合法，请检查标题、时长与时间');

    const normalizeTime = (value: string | null | undefined, label: string): string | null | undefined => {
      if (value === undefined) return undefined;
      if (value === null) return null;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) throw new HttpError(400, `${label}格式不正确`);
      return date.toISOString();
    };
    const startAt = normalizeTime(body.data.startAt, '开始时间');
    const endAt = normalizeTime(body.data.endAt, '结束时间');
    const nextStart = startAt === undefined ? exam.start_at : startAt;
    const nextEnd = endAt === undefined ? exam.end_at : endAt;
    if (nextStart && nextEnd && new Date(nextEnd).getTime() <= new Date(nextStart).getTime()) {
      throw new HttpError(400, '结束时间必须晚于开始时间');
    }

    const next = {
      title: body.data.title ?? exam.title,
      description: body.data.description ?? exam.description,
      durationMin: body.data.durationMin ?? exam.duration_min,
      startAt: nextStart,
      endAt: nextEnd,
    };
    tx(() => {
      run(
        'UPDATE exams SET title = ?, description = ?, duration_min = ?, start_at = ?, end_at = ? WHERE id = ?',
        next.title,
        next.description,
        next.durationMin,
        next.startAt,
        next.endAt,
        exam.id,
      );
      audit(user.id, 'exam', exam.id, 'edit_exam', {
        title: exam.title,
        description: exam.description,
        durationMin: exam.duration_min,
        startAt: exam.start_at,
        endAt: exam.end_at,
      }, next);
    });
    return examDetail(get<ExamRow>('SELECT * FROM exams WHERE id = ?', exam.id)!);
  });

  // 删除考试：任意状态都可删。连同答卷、评分任务与应考名单一起清理；
  // 试卷库中已归档的试卷资产保留，只移除这场考试的使用记录（外键级联）。
  app.delete('/teacher/exams/:id', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    const counts = get<{ submissions: number; questions: number }>(
      `SELECT (SELECT COUNT(*) FROM submissions WHERE exam_id = ?) AS submissions,
              (SELECT COUNT(*) FROM questions WHERE exam_id = ?) AS questions`,
      exam.id,
      exam.id,
    );
    tx(() => {
      run('DELETE FROM grading_tasks WHERE submission_id IN (SELECT id FROM submissions WHERE exam_id = ?)', exam.id);
      audit(user.id, 'exam', exam.id, 'delete_exam', {
        title: exam.title,
        status: exam.status,
        submissionCount: counts?.submissions ?? 0,
        questionCount: counts?.questions ?? 0,
      }, null);
      run('DELETE FROM exams WHERE id = ?', exam.id);
    });
    return { ok: true };
  });

  // 试卷解析预览：不写库。支持模板格式与真实试卷格式，可同时上传「试卷 + 参考答案」两份文件。
  app.post('/teacher/exams/:id/import', async (req) => {
    const user = requireTeacher(req);
    loadOwnedExam(user.id, Number((req.params as { id: string }).id));

    const files: ImportFile[] = [];

    if (req.isMultipart()) {
      for await (const part of req.files()) {
        const name = part.filename ?? '';
        if (name && !/\.docx$/i.test(name)) throw new HttpError(400, `只支持 .docx 格式：${name}`);
        const buffer = await part.toBuffer();
        if (!buffer.length) throw new HttpError(400, `文件为空：${name || '未命名'}`);
        if (buffer.length > 20 * 1024 * 1024) throw new HttpError(413, `文件超过 20MB：${name}`);
        files.push({ buffer, filename: name, role: part.fieldname === 'paper' || part.fieldname === 'answer' ? part.fieldname : undefined });
      }
      if (!files.length) throw new HttpError(400, '没有收到文件');
      if (files.some((file) => file.role) && (files.filter((file) => file.role === 'paper').length !== 1 || files.some((file) => !file.role))) {
        throw new HttpError(400, '请上传一份试卷和至多一份参考答案');
      }
      if (files.length > 2) throw new HttpError(400, '一次最多上传「试卷 + 参考答案」两份文件');
    } else {
      const body = req.body as { sample?: boolean } | undefined;
      if (body?.sample) {
        const sample = path.join(ROOT, 'templates', '题目模板.docx');
        if (!fs.existsSync(sample)) throw new HttpError(404, '示例模板不存在，请先运行 pnpm template');
        files.push({ buffer: fs.readFileSync(sample), filename: '题目模板.docx' });
      }
    }

    if (!files.length) throw new HttpError(400, '文件为空');

    const result = await parseExamDocx(files);
    let imageCount = externalizeQuestionImages(result.questions);
    for (const section of result.sections) {
      if (!section.html) continue;
      const externalized = externalizeHtmlImages(section.html);
      section.html = externalized.html;
      imageCount += externalized.count;
    }
    if (imageCount) result.notes.unshift(`已提取并保留 ${imageCount} 张题目图片`);
    return { ...result, filename: files.map((f) => f.filename).join(' + ') };
  });

  // 单题配图：手动新增/编辑题目时上传，也用于粘贴截图。
  app.post('/teacher/media', async (req) => {
    requireTeacher(req);
    if (!req.isMultipart()) throw new HttpError(400, '请上传图片文件');
    const part = await req.file();
    if (!part) throw new HttpError(400, '没有收到图片');
    const buffer = await part.toBuffer();
    const url = saveImageBuffer(buffer);
    if (!url) throw new HttpError(400, '仅支持 PNG、JPG、GIF、WebP、BMP 图片，且单张不超过 10MB');
    return { url };
  });

  // 确认录入：整卷替换
  app.put('/teacher/exams/:id/questions', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    if (exam.status !== 'draft') throw new HttpError(409, '已发布的试卷只允许预览');
    const parsed = questionsPayloadSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, `题目数据不合法：${parsed.error.issues[0]?.message ?? ''}`);

    const submitted = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', exam.id)?.c ?? 0;
    if (submitted > 0) throw new HttpError(400, '已有学生提交，不能重新录入题目');

    externalizeQuestionImages(parsed.data.questions);
    for (const section of parsed.data.sections) section.html = externalizeHtmlImages(section.html).html;

    tx(() => {
      run('DELETE FROM test_cases WHERE question_id IN (SELECT id FROM questions WHERE exam_id = ?)', exam.id);
      run('DELETE FROM questions WHERE exam_id = ?', exam.id);
      run('UPDATE exams SET sections_json = ? WHERE id = ?', JSON.stringify(parsed.data.sections.map((section) => ({ ...section, html: sanitize(section.html) }))), exam.id);

      parsed.data.questions.forEach((q, i) => {
        const inserted = run(
          `INSERT INTO questions (exam_id, seq, type, stem_html, score, options_json, answer_json, explanation_html, code_spec_json, section_index, needs_manual)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          exam.id,
          i + 1,
          q.type,
          sanitize(q.stemHtml),
          q.score,
          JSON.stringify(q.options),
          q.answer == null ? null : JSON.stringify(q.answer),
          q.explanationHtml ? sanitize(externalizeHtmlImages(q.explanationHtml).html) : null,
          q.codeSpec ? JSON.stringify(q.codeSpec) : null,
          q.sectionIndex ?? null,
          q.needsManual ? 1 : 0,
        );
        q.testCases.forEach((tc, j) => {
          run(
            'INSERT INTO test_cases (question_id, seq, stdin, expected_stdout, score, visible) VALUES (?, ?, ?, ?, ?, ?)',
            inserted.lastInsertRowid,
            j + 1,
            tc.stdin,
            tc.expectedStdout,
            tc.score,
            tc.visible ? 1 : 0,
          );
        });
      });
    });

    return examDetail(get<ExamRow>('SELECT * FROM exams WHERE id = ?', exam.id)!);
  });

  // 手动新增一道题：追加到卷末，不改动已有题目。
  app.post('/teacher/exams/:id/questions', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    if (exam.status !== 'draft') throw new HttpError(409, '已发布的试卷只允许预览');
    const submitted = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', exam.id)?.c ?? 0;
    if (submitted > 0) throw new HttpError(400, '已有学生提交，不能再新增题目');

    const parsed = questionSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, `题目数据不合法：${parsed.error.issues[0]?.message ?? ''}`);
    const q = parsed.data;
    const answer = (q.answer ?? null) as AnswerSpec | null;

    if (q.type === 'single' || q.type === 'multiple') {
      if (q.options.length < 2) throw new HttpError(400, '选择题至少需要两个选项');
      if (new Set(q.options.map((option) => option.key)).size !== q.options.length) throw new HttpError(400, '选项编号不能重复');
      if (q.options.some((option) => !option.text.trim())) throw new HttpError(400, '选项内容不能为空');
      if (answer?.kind !== 'choice' || !answer.keys.length) throw new HttpError(400, '请选择参考答案');
      if (new Set(answer.keys).size !== answer.keys.length) throw new HttpError(400, '参考答案不能重复');
      if (answer.keys.some((key) => !q.options.some((option) => option.key === key))) throw new HttpError(400, '参考答案不在选项中');
      if (q.type === 'single' && answer.keys.length !== 1) throw new HttpError(400, '单选题只能有一个正确答案');
    } else if (q.type === 'truefalse') {
      if (answer?.kind !== 'bool') throw new HttpError(400, '请选择判断题答案');
    } else if (q.type === 'fill') {
      if (answer?.kind !== 'fill' || !answer.blanks.length) throw new HttpError(400, '填空题至少需要一个空');
      if (answer.blanks.some((blank) => !blank.some((value) => value.trim()))) throw new HttpError(400, '请填写每个空的参考答案');
      if (answer.blankScores && answer.blankScores.length !== answer.blanks.length) throw new HttpError(400, '逐空分值与空数不一致');
      if (answer.manualBlanks && answer.manualBlanks.length !== answer.blanks.length) throw new HttpError(400, '人工评分标记与空数不一致');
    } else if (q.type === 'short') {
      if (answer && answer.kind !== 'reference' && answer.kind !== 'none') throw new HttpError(400, '简答题答案格式不合法');
    } else if (q.type === 'code') {
      if (!q.codeSpec || !q.codeSpec.languages.length) throw new HttpError(400, '请选择代码题语言');
      if (answer && answer.kind !== 'reference' && answer.kind !== 'none') throw new HttpError(400, '代码题答案格式不合法');
    }

    const stem = sanitize(externalizeHtmlImages(q.stemHtml).html);
    if (!stripTags(stem).trim() && !/<img\b[^>]*\bsrc=/i.test(stem)) throw new HttpError(400, '请填写题干');
    const needsManual = q.type === 'short'
      || (q.type === 'code' && q.testCases.length === 0)
      || (answer?.kind === 'fill' && (answer.manualBlanks?.some(Boolean) ?? false));

    const questionId = tx(() => {
      const maxSeq = get<{ value: number | null }>('SELECT MAX(seq) AS value FROM questions WHERE exam_id = ?', exam.id)?.value ?? 0;
      const inserted = run(
        `INSERT INTO questions (exam_id, seq, type, stem_html, score, options_json, answer_json, explanation_html, code_spec_json, section_index, needs_manual)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        exam.id,
        maxSeq + 1,
        q.type,
        stem,
        q.score,
        JSON.stringify(q.options),
        answer == null ? null : JSON.stringify(answer),
        q.explanationHtml ? sanitize(externalizeHtmlImages(q.explanationHtml).html) : null,
        q.codeSpec ? JSON.stringify(q.codeSpec) : null,
        needsManual ? 1 : 0,
      );
      q.testCases.forEach((testCase, index) => {
        run(
          'INSERT INTO test_cases (question_id, seq, stdin, expected_stdout, score, visible) VALUES (?, ?, ?, ?, ?, ?)',
          inserted.lastInsertRowid,
          index + 1,
          testCase.stdin,
          testCase.expectedStdout,
          testCase.score,
          testCase.visible ? 1 : 0,
        );
      });
      audit(user.id, 'question', inserted.lastInsertRowid, 'create_question', null, { type: q.type, score: q.score });
      return inserted.lastInsertRowid;
    });

    const created = loadQuestions(exam.id).find((question) => question.id === questionId)!;
    return { ok: true, question: toQuestionTeacher(created, loadTestCases(exam.id).get(questionId) ?? []) };
  });

  app.patch('/teacher/questions/:id', async (req) => {
    const user = requireTeacher(req);
    const qid = Number((req.params as { id: string }).id);
    const q = get<{ id: number; exam_id: number; score: number }>('SELECT id, exam_id, score FROM questions WHERE id = ?', qid);
    if (!q) throw new HttpError(404, '题目不存在');
    const owned = loadOwnedExam(user.id, q.exam_id);
    if (owned.status !== 'draft') throw new HttpError(409, '已发布的试卷只允许预览');

    const existing = loadQuestions(q.exam_id).find((item) => item.id === qid)!;
    const question = toQuestionTeacher(existing, loadTestCases(q.exam_id).get(qid) ?? []);
    const body = z.object({
      stemHtml: z.string().max(18_000_000).optional(),
      explanationHtml: z.string().max(4_000_000).nullable().optional(),
      score: z.number().positive().max(200).optional(),
      options: z.array(z.object({ key: z.string().min(1).max(24), text: z.string().trim().min(1).max(4000) })).max(80).optional(),
      answer: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('choice'), keys: z.array(z.string()).min(1).max(80), missedDeduct: z.number().nonnegative().optional() }),
        z.object({ kind: z.literal('bool'), value: z.boolean() }),
        z.object({ kind: z.literal('fill'), blanks: z.array(z.array(z.string().trim().min(1).max(4000)).max(30)).min(1).max(100), blankScores: z.array(z.number().nonnegative()).optional(), manualBlanks: z.array(z.boolean()).optional() }),
        z.object({ kind: z.literal('reference'), text: z.string().trim().min(1).max(20000) }),
        z.object({ kind: z.literal('none') }),
      ]).optional(),
    }).refine((value) => Object.keys(value).length > 0).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '题目字段不合法，分值须大于 0 且不超过 200');
    const data = body.data;
    const options = data.options ?? question.options;
    const answer = data.answer ?? question.answer;
    const score = data.score ?? question.score;
    if (new Set(options.map((option) => option.key)).size !== options.length) throw new HttpError(400, '选项编号不能重复');
    if (data.answer !== undefined || data.options !== undefined) {
      const kindForType = { single: 'choice', multiple: 'choice', truefalse: 'bool', fill: 'fill', short: 'reference', code: 'reference' } as const;
      if (answer && answer.kind !== kindForType[question.type] && !(answer.kind === 'none' && (question.type === 'short' || question.type === 'code'))) {
        throw new HttpError(400, '参考答案与题型不匹配');
      }
      if (answer?.kind === 'choice' && (new Set(answer.keys).size !== answer.keys.length || answer.keys.some((key) => !options.some((option) => option.key === key)) || (question.type === 'single' && answer.keys.length !== 1))) {
        throw new HttpError(400, '请从有效选项中选择参考答案');
      }
      if (answer?.kind === 'fill' && ((answer.manualBlanks && answer.manualBlanks.length !== answer.blanks.length) || (answer.blankScores && answer.blankScores.length !== answer.blanks.length))) {
        throw new HttpError(400, '各空分值和人工评分标记须与空数一致');
      }
    }
    if (answer?.kind === 'fill' && answer.blankScores && Math.abs(answer.blankScores.reduce((sum, value) => sum + value, 0) - score) > 0.01 && data.score !== undefined && data.score !== question.score) {
      throw new HttpError(400, '这道题按空计分，逐空分值合计应等于总分');
    }
    const stem = data.stemHtml === undefined ? question.stemHtml : sanitize(externalizeHtmlImages(data.stemHtml).html);
    if (data.stemHtml !== undefined && !stripTags(stem).trim() && !/<img\b[^>]*\bsrc=/i.test(stem)) throw new HttpError(400, '请填写题干');
    const explanation = data.explanationHtml === undefined
      ? question.explanationHtml
      : data.explanationHtml
        ? sanitize(externalizeHtmlImages(data.explanationHtml).html)
        : null;
    return tx(() => {
      run('UPDATE questions SET stem_html = ?, explanation_html = ?, score = ?, options_json = ?, answer_json = ? WHERE id = ?',
        stem, explanation, score, JSON.stringify(options), answer == null ? null : JSON.stringify(answer), qid);
      audit(user.id, 'question', qid, 'edit_question', { score: question.score }, { score, fields: Object.keys(data) });
      return { ok: true, question: toQuestionTeacher(loadQuestions(q.exam_id).find((item) => item.id === qid)!, question.testCases) };
    });
  });

  app.delete('/teacher/questions/:id', async (req) => {
    const user = requireTeacher(req);
    const qid = Number((req.params as { id: string }).id);
    const q = get<{ id: number; exam_id: number }>('SELECT id, exam_id FROM questions WHERE id = ?', qid);
    if (!q) throw new HttpError(404, '题目不存在');
    const owned = loadOwnedExam(user.id, q.exam_id);
    if (owned.status !== 'draft') throw new HttpError(409, '已发布的试卷只允许预览');
    const submitted = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', q.exam_id)?.c ?? 0;
    if (submitted > 0) throw new HttpError(400, '已有学生提交，不能删除题目');

    tx(() => {
      run('DELETE FROM questions WHERE id = ?', qid);
      const left = all<{ id: number }>('SELECT id FROM questions WHERE exam_id = ? ORDER BY seq', q.exam_id);
      left.forEach((row, i) => run('UPDATE questions SET seq = ? WHERE id = ?', i + 1, row.id));
    });
    return { ok: true };
  });

  // 批量删除题目：一次事务内删除并重排题号，避免前端逐题请求造成半删除状态。
  app.post('/teacher/exams/:id/questions/bulk-delete', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    if (exam.status !== 'draft') throw new HttpError(409, '已发布的试卷只允许预览');
    const parsed = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, '请选择要删除的题目');
    const submitted = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', exam.id)?.c ?? 0;
    if (submitted > 0) throw new HttpError(400, '已有学生提交，不能删除题目');

    const uniqueIds = [...new Set(parsed.data.ids)];
    const placeholders = uniqueIds.map(() => '?').join(',');
    const existing = all<{ id: number }>(
      `SELECT id FROM questions WHERE exam_id = ? AND id IN (${placeholders})`,
      exam.id,
      ...uniqueIds,
    );
    if (!existing.length) throw new HttpError(400, '没有可删除的题目');
    const ids = existing.map((row) => row.id);
    const idPlaceholders = ids.map(() => '?').join(',');

    tx(() => {
      run(`DELETE FROM questions WHERE id IN (${idPlaceholders})`, ...ids);
      const left = all<{ id: number }>('SELECT id FROM questions WHERE exam_id = ? ORDER BY seq', exam.id);
      left.forEach((row, index) => run('UPDATE questions SET seq = ? WHERE id = ?', index + 1, row.id));
      audit(user.id, 'exam', exam.id, 'delete_questions', { ids }, { deleted: ids.length });
    });
    return { ok: true, deleted: ids.length };
  });

  app.post('/teacher/exams/:id/publish', async (req) => {
    const user = requireTeacher(req);
    const body = z.object({ audience: z.discriminatedUnion('type', [
      z.object({ type: z.literal('school') }),
      z.object({ type: z.literal('classes'), classIds: z.array(z.number().int().positive()).min(1).max(500) }),
    ]) }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '请选择发布班级或明确选择全校');
    return tx(() => {
      const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
      if (exam.status !== 'draft') throw new HttpError(409, '只有未发布的考试可以发布');
      const stats = examStats(exam.id);
      if (!stats.questionCount) throw new HttpError(400, '试卷还没有题目，请先录入 Word');
      const audience = snapshotAudience(exam.id, body.data.audience);
      run("UPDATE exams SET status = 'published' WHERE id = ?", exam.id);
      // 未发布前的解析、修改都不沉淀；正式发布时才把这场试卷同步到试卷库。
      capturePaperFromExam(user.id, exam.id, { note: '从考试发布' });
      audit(user.id, 'exam', exam.id, 'publish', null, { audience });
      return { ok: true, totalScore: stats.totalScore, audience };
    });
  });

  // 撤回发布：仅限还没有学生开始作答时。撤回后回到未发布状态，可继续修改题目与考试信息。
  app.post('/teacher/exams/:id/withdraw', async (req) => {
    const user = requireTeacher(req);
    return tx(() => {
      const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
      if (exam.status !== 'published') throw new HttpError(409, '只有进行中的考试可以撤回');
      const submitted = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', exam.id)?.c ?? 0;
      if (submitted > 0) throw new HttpError(409, `已有 ${submitted} 名学生开始作答，不能撤回`);
      const audience = examDetail(exam).audience;
      run('DELETE FROM exam_audiences WHERE exam_id = ?', exam.id);
      run('DELETE FROM exam_participants WHERE exam_id = ?', exam.id);
      run("UPDATE exams SET status = 'draft', results_published = 0 WHERE id = ?", exam.id);
      audit(user.id, 'exam', exam.id, 'withdraw', { audience }, null);
      return { ok: true };
    });
  });

  app.post('/teacher/exams/:id/close', async (req) => {
    const user = requireTeacher(req);
    const body = z.object({ action: z.enum(['collect', 'discard']).optional() }).safeParse(req.body ?? {});
    if (!body.success) throw new HttpError(400, '请选择未交卷草稿的处理方式');
    return tx(() => {
      const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
      if (exam.status === 'closed') return { ok: true, collected: 0, discarded: 0 };
      if (exam.status !== 'published') throw new HttpError(409, '只有已发布的考试可以结束');
      const active = all<{ id: number }>("SELECT id FROM submissions WHERE exam_id = ? AND status = 'in_progress'", exam.id);
      if (active.length && !body.data.action) throw new HttpError(409, `还有 ${active.length} 份答卷正在作答，请选择收卷或不计入`);
      const ts = nowIso();
      let collected = 0;
      let discarded = 0;
      if (body.data.action === 'discard') {
        // Retain draft answers for audit; the tombstone keeps this cohort distinct from students who never started.
        discarded = run("UPDATE submissions SET status = 'discarded' WHERE exam_id = ? AND status = 'in_progress'", exam.id).changes;
      } else {
        for (const row of active) if (queueSubmission(row.id, exam.id, ts)) collected++;
      }
      run("UPDATE exams SET status = 'closed' WHERE id = ?", exam.id);
      audit(user.id, 'exam', exam.id, 'close', null, { collected, discarded });
      return { ok: true, collected, discarded };
    });
  });

  app.post('/teacher/exams/:id/publish-results', async (req) => {
    const user = requireTeacher(req);
    const body = z.object({ published: z.boolean() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '参数不合法');
    return tx(() => {
      const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
      if (body.data.published) {
        if (exam.status !== 'closed') throw new HttpError(409, '请先结束考试，再发布成绩');
        const { progress } = examLifecycle(exam);
        if (!progress.submitted) throw new HttpError(409, '没有可发布的已交卷成绩');
        if (progress.inProgress || progress.grading || progress.failed || progress.needsReview || progress.finalized !== progress.submitted) {
          throw new HttpError(409, `暂不能发布成绩：${progress.inProgress} 人答题中、${progress.grading} 人评分中、${progress.failed} 人评分异常、${progress.needsReview} 人待复核`);
        }
      }
      run('UPDATE exams SET results_published = ? WHERE id = ?', body.data.published ? 1 : 0, exam.id);
      audit(user.id, 'exam', exam.id, body.data.published ? 'publish_results' : 'withdraw_results', null, null);
      return { ok: true };
    });
  });
  app.get('/teacher/exams/:id/progress', async (req) => {
    const exam = loadOwnedExam(requireTeacher(req).id, Number((req.params as { id: string }).id));
    return { status: exam.status, resultsPublished: Boolean(exam.results_published), ...examLifecycle(exam) };
  });

  app.get('/teacher/exams/:id/submissions', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    const stats = examStats(exam.id);
    const rows = all<{
      id: number;
      student_id: number;
      student_name: string;
      student_no: string;
      class_id: number | null;
      class_name: string | null;
      status: SubmissionRow['status'];
      auto_score: number | null;
      final_score: number | null;
      submitted_at: string | null;
      answered: number;
      grading_failed: number | null;
      ai_graded: number;
    }>(
      `SELECT s.id, s.student_id, u.name AS student_name, u.student_no, CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END AS class_id,
         CASE WHEN ep.student_id IS NOT NULL THEN ep.class_name ELSE c.name END AS class_name,
        s.status, s.auto_score, s.final_score, s.submitted_at,
         (SELECT gt.status = 'failed' FROM grading_tasks gt WHERE gt.submission_id = s.id ORDER BY gt.id DESC LIMIT 1) AS grading_failed,
        (SELECT COUNT(*) FROM answers a WHERE a.submission_id = s.id AND a.raw_json IS NOT NULL) AS answered,
        (SELECT COUNT(*) FROM answers a WHERE a.submission_id = s.id AND json_valid(a.auto_detail_json)
           AND COALESCE(json_extract(a.auto_detail_json, '$.aiGraded'), 0) = 1) AS ai_graded
       FROM submissions s
       JOIN users u ON u.id = s.student_id
       LEFT JOIN classes c ON c.id = u.class_id
       LEFT JOIN exam_participants ep ON ep.exam_id = s.exam_id AND ep.student_id = s.student_id
       WHERE s.exam_id = ? ORDER BY class_name, u.student_no`,
      exam.id,
    );

    const reviewMap = reviewCountMap(exam.id);

    return rows.map((r) => ({
      id: r.id,
      studentId: r.student_id,
      studentName: r.student_name,
      studentNo: r.student_no,
      classId: r.class_id,
      className: r.class_name,
      status: r.status,
      autoScore: r.auto_score,
      finalScore: r.final_score,
      submittedAt: r.submitted_at,
      answered: r.answered,
      gradingFailed: r.status !== 'graded' && Boolean(r.grading_failed),
      needsReview: r.status === 'graded' ? reviewMap.get(r.id) ?? 0 : 0,
      aiGraded: r.status === 'graded' ? r.ai_graded : 0,
      questionCount: stats.questionCount,
    }));
  });

  // 批改台完整应考名单：有发布快照时以 exam_participants 为准（含未开始）；
  // 无快照的历史考试回退为当前启用学生 + 已有提交的停用学生。
  app.get('/teacher/exams/:id/roster', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    const stats = examStats(exam.id);
    const reviewMap = reviewCountMap(exam.id);
    interface RosterDbRow {
      student_id: number;
      student_name: string;
      student_no: string | null;
      class_id: number | null;
      class_name: string | null;
      submission_id: number | null;
      submission_status: SubmissionRow['status'] | null;
      auto_score: number | null;
      final_score: number | null;
      submitted_at: string | null;
      answered: number;
      grading_failed: number | null;
      ai_graded: number;
    }
    const selection = `s.id AS submission_id, s.status AS submission_status, s.auto_score, s.final_score, s.submitted_at,
      (SELECT COUNT(*) FROM answers a WHERE a.submission_id = s.id AND a.raw_json IS NOT NULL) AS answered,
      (SELECT gt.status = 'failed' FROM grading_tasks gt WHERE gt.submission_id = s.id ORDER BY gt.id DESC LIMIT 1) AS grading_failed,
      (SELECT COUNT(*) FROM answers a WHERE a.submission_id = s.id AND json_valid(a.auto_detail_json)
         AND COALESCE(json_extract(a.auto_detail_json, '$.aiGraded'), 0) = 1) AS ai_graded`;
    const hasAudience = Boolean(get('SELECT 1 FROM exam_audiences WHERE exam_id = ?', exam.id));
    const rows = hasAudience
      ? all<RosterDbRow>(
        `SELECT ep.student_id,
           COALESCE(u.name, '学生 #' || ep.student_id) AS student_name,
           COALESCE(u.student_no, '') AS student_no,
           ep.class_id, ep.class_name,
           ${selection}
         FROM exam_participants ep
         LEFT JOIN users u ON u.id = ep.student_id
         LEFT JOIN submissions s ON s.exam_id = ep.exam_id AND s.student_id = ep.student_id
         WHERE ep.exam_id = ?
         ORDER BY ep.class_name, u.student_no, ep.student_id`,
        exam.id,
      )
      : all<RosterDbRow>(
        `SELECT u.id AS student_id, u.name AS student_name, COALESCE(u.student_no, '') AS student_no,
           u.class_id, c.name AS class_name,
           ${selection}
         FROM users u
         LEFT JOIN classes c ON c.id = u.class_id
         LEFT JOIN submissions s ON s.exam_id = ? AND s.student_id = u.id
         WHERE u.role = 'student' AND (u.is_active = 1 OR s.id IS NOT NULL)
         ORDER BY c.name, u.student_no`,
        exam.id,
      );

    return rows.map((r): ExamRosterRow => ({
      id: r.submission_id,
      studentId: r.student_id,
      studentName: r.student_name,
      studentNo: r.student_no ?? '',
      classId: r.class_id,
      className: r.class_name,
      status: r.submission_status ?? 'not_started',
      autoScore: r.auto_score,
      finalScore: r.final_score,
      submittedAt: r.submitted_at,
      answered: r.answered,
      gradingFailed: r.submission_status != null && r.submission_status !== 'graded' && Boolean(r.grading_failed),
      needsReview: r.submission_status === 'graded' && r.submission_id != null ? reviewMap.get(r.submission_id) ?? 0 : 0,
      aiGraded: r.submission_status === 'graded' && r.submission_id != null ? r.ai_graded : 0,
      questionCount: stats.questionCount,
    }));
  });

  app.get('/teacher/submissions/:id', async (req) => {
    const user = requireTeacher(req);
    const sid = Number((req.params as { id: string }).id);
    const sub = get<{
      id: number;
      exam_id: number;
      student_id: number;
      status: SubmissionRow['status'];
      auto_score: number | null;
      final_score: number | null;
      submitted_at: string | null;
      student_name: string;
      student_no: string;
      class_id: number | null;
      class_name: string | null;
      exam_title: string;
      teacher_id: number;
      sections_json: string;
    }>(
      `SELECT s.*, u.name AS student_name, u.student_no, CASE WHEN ep.student_id IS NOT NULL THEN ep.class_id ELSE u.class_id END AS class_id,
         CASE WHEN ep.student_id IS NOT NULL THEN ep.class_name ELSE c.name END AS class_name,
        e.title AS exam_title, e.teacher_id, e.sections_json
       FROM submissions s
       JOIN users u ON u.id = s.student_id
       LEFT JOIN classes c ON c.id = u.class_id
       JOIN exams e ON e.id = s.exam_id
       LEFT JOIN exam_participants ep ON ep.exam_id = s.exam_id AND ep.student_id = s.student_id
       WHERE s.id = ?`,
      sid,
    );
    if (!sub) throw new HttpError(404, '提交不存在');
    if (sub.teacher_id !== user.id) throw new HttpError(403, '无权访问');

    const questions = loadQuestions(sub.exam_id);
    const cases = loadTestCases(sub.exam_id);
    const answerRows = all<{
      id: number;
      question_id: number;
      raw_json: string | null;
      auto_score: number | null;
      auto_detail_json: string | null;
      final_score: number | null;
      comment: string | null;
      graded_at: string | null;
    }>('SELECT * FROM answers WHERE submission_id = ?', sub.id);
    const byQuestion = new Map(answerRows.map((r) => [r.question_id, r]));

    const questionsDto: QuestionTeacher[] = questions.map((q) => toQuestionTeacher(q, cases.get(q.id) ?? []));
    const answers = questions.map((q) => {
      const row = byQuestion.get(q.id);
      return {
        id: row?.id ?? 0,
        questionId: q.id,
        raw: row ? parseJson<Record<string, unknown> | null>(row.raw_json, null) : null,
        autoScore: row?.auto_score ?? null,
        autoDetail: row ? parseJson<GradeDetail | null>(row.auto_detail_json, null) : null,
        finalScore: row?.final_score ?? null,
        comment: row?.comment ?? null,
        gradedAt: row?.graded_at ?? null,
      };
    });

    const totalAuto = answers.reduce((s, a) => s + (a.autoScore ?? 0), 0);
    const totalFinal = answers.reduce((s, a) => s + (a.finalScore ?? a.autoScore ?? 0), 0);
    const aiGraded = answers.filter((a) => a.autoDetail?.aiGraded).length;

    return {
      id: sub.id,
      studentId: sub.student_id,
      studentName: sub.student_name,
      studentNo: sub.student_no,
      classId: sub.class_id,
      className: sub.class_name,
      status: sub.status,
      autoScore: sub.auto_score,
      finalScore: sub.final_score ?? totalFinal,
      submittedAt: sub.submitted_at,
      answered: answers.filter((a) => a.raw != null).length,
      needsReview: 0,
      aiGraded,
      questionCount: questions.length,
      examId: sub.exam_id,
      examTitle: sub.exam_title,
      examTotalScore: questions.reduce((s, q) => s + q.score, 0),
      questions: questionsDto,
      sections: loadSections(sub.sections_json),
      answers,
      totalAutoScore: Math.round(totalAuto * 100) / 100,
    };
  });

  app.post('/teacher/submissions/:id/retry-grading', async (req) => {
    const user = requireTeacher(req);
    const id = Number((req.params as { id: string }).id);
    return tx(() => {
      const row = get<{ exam_id: number; status: string }>('SELECT exam_id, status FROM submissions WHERE id = ?', id);
      if (!row) throw new HttpError(404, '答卷不存在');
      loadOwnedExam(user.id, row.exam_id);
      const task = get<{ status: string }>('SELECT status FROM grading_tasks WHERE submission_id = ? ORDER BY id DESC LIMIT 1', id);
      if (row.status !== 'grading' || task?.status !== 'failed') throw new HttpError(409, '该答卷当前无需重新评分');
      enqueueGrading(id);
      audit(user.id, 'submission', id, 'retry_grading', null, null);
      return { ok: true };
    });
  });
  app.patch('/teacher/answers/:id', async (req) => {
    const user = requireTeacher(req);
    const aid = Number((req.params as { id: string }).id);
    const row = get<{
      id: number;
      submission_id: number;
      question_id: number;
      final_score: number | null;
      comment: string | null;
    }>('SELECT * FROM answers WHERE id = ?', aid);
    if (!row) throw new HttpError(404, '答题记录不存在');

    const ctx = get<{ exam_id: number; teacher_id: number; score: number; type: string }>(
      `SELECT q.exam_id, e.teacher_id, q.score, q.type FROM answers a
       JOIN questions q ON q.id = a.question_id JOIN exams e ON e.id = q.exam_id WHERE a.id = ?`,
      aid,
    );
    if (!ctx || ctx.teacher_id !== user.id) throw new HttpError(403, '无权操作');

    const body = z
      .object({ finalScore: z.number().min(0), comment: z.string().max(1000).nullable().optional() })
      .safeParse(req.body);
    if (!body.success) throw new HttpError(400, '分数不合法');
    if (body.data.finalScore > ctx.score) throw new HttpError(400, `得分不能超过该题满分 ${ctx.score}`);

    run(
      'UPDATE answers SET final_score = ?, comment = ?, graded_at = ? WHERE id = ?',
      body.data.finalScore,
      body.data.comment ?? null,
      nowIso(),
      aid,
    );
    const total = recomputeSubmissionFinal(row.submission_id);
    audit(
      user.id,
      'answer',
      aid,
      'grade_override',
      { finalScore: row.final_score, comment: row.comment },
      { finalScore: body.data.finalScore, comment: body.data.comment ?? null },
      body.data.comment ?? null,
    );

    return { ok: true, submissionFinalScore: total };
  });

  function automaticCandidates(examId: number) {
    return all<{ id: number; submission_id: number }>(
      `SELECT a.id, a.submission_id FROM answers a
       JOIN submissions s ON s.id = a.submission_id JOIN questions q ON q.id = a.question_id
       WHERE s.exam_id = ? AND s.status = 'graded' AND a.final_score IS NULL
         AND a.auto_score IS NOT NULL AND NOT ${reviewRequired}`, examId,
    );
  }

  app.get('/teacher/exams/:id/confirm-auto', async (req) => {
    const exam = loadOwnedExam(requireTeacher(req).id, Number((req.params as { id: string }).id));
    const candidates = automaticCandidates(exam.id);
    return { answerCount: candidates.length, submissionCount: new Set(candidates.map((row) => row.submission_id)).size };
  });

  app.post('/teacher/exams/:id/confirm-auto', async (req) => {
    const user = requireTeacher(req);
    return tx(() => {
      const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
      const candidates = automaticCandidates(exam.id);
      const ids = new Set<number>();
      const stamp = nowIso();
      for (const row of candidates) {
        run('UPDATE answers SET final_score = auto_score, graded_at = ? WHERE id = ?', stamp, row.id);
        ids.add(row.submission_id);
      }
      for (const id of ids) recomputeSubmissionFinal(id);
      if (candidates.length) audit(user.id, 'exam', exam.id, 'confirm_auto', null, { changed: candidates.length, submissionCount: ids.size });
      return { ok: true, changed: candidates.length, submissionCount: ids.size };
    });
  });
}
