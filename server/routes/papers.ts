import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { nowIso, run, tx } from '../db.ts';
import { HttpError, audit, requireTeacher } from '../http.ts';
import {
  createExamFromPaper,
  createPaper,
  getPaperDetail,
  getPaperRow,
  listPapers,
  savePaperContent,
  type PaperContent,
} from '../papers.ts';
import { sanitize } from '../import/html.ts';
import { externalizeHtmlImages, externalizeQuestionImages } from '../media.ts';
import { questionsPayloadSchema } from '../question-content.ts';
import type { AnswerSpec } from '../../shared/types.ts';

const tagListSchema = z.array(z.string().trim().min(1).max(24)).max(20);
const tagsSchema = tagListSchema.optional();
const newPaperSchema = questionsPayloadSchema.extend({
  title: z.string().trim().min(1).max(160),
  subject: z.string().trim().max(40).default(''),
  grade: z.string().trim().max(40).default(''),
  description: z.string().max(2000).default(''),
  tags: tagListSchema.default([]),
});

function normalizePaperContent(data: z.infer<typeof questionsPayloadSchema>): PaperContent {
  externalizeQuestionImages(data.questions);
  return {
    questions: data.questions.map((question, index) => ({
      seq: index + 1,
      type: question.type,
      stemHtml: sanitize(question.stemHtml),
      score: question.score,
      options: question.options,
      answer: (question.answer ?? null) as AnswerSpec | null,
      explanationHtml: question.explanationHtml ? sanitize(question.explanationHtml) : null,
      codeSpec: question.codeSpec ?? null,
      sectionIndex: question.sectionIndex ?? null,
      needsManual: Boolean(question.needsManual),
      testCases: question.testCases.map((testCase) => ({
        stdin: testCase.stdin,
        expectedStdout: testCase.expectedStdout,
        score: testCase.score,
        visible: testCase.visible,
      })),
    })),
    sections: data.sections.map((section) => ({
      index: section.index,
      key: section.key,
      title: section.title,
      score: section.score ?? null,
      html: sanitize(externalizeHtmlImages(section.html).html),
    })),
  };
}

export async function paperRoutes(app: FastifyInstance): Promise<void> {
  app.get('/teacher/papers', async (req) => {
    const user = requireTeacher(req);
    const papers = listPapers(user.id);
    return { papers, total: papers.length };
  });

  app.post('/teacher/papers', async (req) => {
    const user = requireTeacher(req);
    const parsed = newPaperSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, `试卷信息不合法：${parsed.error.issues[0]?.message ?? ''}`);
    const data = parsed.data;
    const content = normalizePaperContent(data);
    const result = tx(() => createPaper(user.id, data, content));
    audit(user.id, 'paper', result.paperId, 'create', null, { title: data.title, version: result.version });
    return { ok: true, ...result, paper: getPaperDetail(user.id, result.paperId) };
  });

  app.get('/teacher/papers/:id', async (req) => {
    const user = requireTeacher(req);
    return getPaperDetail(user.id, Number((req.params as { id: string }).id));
  });

  app.put('/teacher/papers/:id/content', async (req) => {
    const user = requireTeacher(req);
    const paperId = Number((req.params as { id: string }).id);
    getPaperRow(user.id, paperId);
    const parsed = questionsPayloadSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, `试卷内容不合法：${parsed.error.issues[0]?.message ?? ''}`);

    const content = normalizePaperContent(parsed.data);
    const result = tx(() => savePaperContent(user.id, paperId, content));
    audit(user.id, 'paper', paperId, 'edit_content', null, result);
    return { ok: true, ...result, paper: getPaperDetail(user.id, paperId) };
  });

  app.patch('/teacher/papers/:id', async (req) => {
    const user = requireTeacher(req);
    const paperId = Number((req.params as { id: string }).id);
    const current = getPaperRow(user.id, paperId);
    const body = z.object({
      title: z.string().trim().min(1).max(160).optional(),
      subject: z.string().trim().max(40).optional(),
      grade: z.string().trim().max(40).optional(),
      description: z.string().max(2000).optional(),
      tags: tagsSchema,
    }).refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的字段' }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '试卷信息不合法');
    const data = body.data;
    const title = data.title ?? current.title;
    const subject = data.subject ?? current.subject;
    const grade = data.grade ?? current.grade;
    const description = data.description ?? current.description;
    const tags = data.tags ?? JSON.parse(current.tags_json || '[]');
    run(
      'UPDATE papers SET title = ?, subject = ?, grade = ?, description = ?, tags_json = ?, updated_at = ? WHERE id = ?',
      title,
      subject,
      grade,
      description,
      JSON.stringify(tags),
      nowIso(),
      paperId,
    );
    audit(user.id, 'paper', paperId, 'update', { title: current.title }, { title, tags });
    return getPaperDetail(user.id, paperId);
  });

  app.post('/teacher/papers/:id/exams', async (req) => {
    const user = requireTeacher(req);
    const paperId = Number((req.params as { id: string }).id);
    const body = z.object({
      title: z.string().trim().min(1).max(120).optional(),
      description: z.string().max(2000).optional(),
      durationMin: z.number().int().min(1).max(600).optional(),
    }).safeParse(req.body ?? {});
    if (!body.success) throw new HttpError(400, '考试信息不合法');
    const examId = tx(() => createExamFromPaper(user.id, paperId, body.data));
    audit(user.id, 'paper', paperId, 'use_in_exam', null, { examId });
    return { ok: true, examId };
  });

  app.delete('/teacher/papers/:id', async (req) => {
    const user = requireTeacher(req);
    const paperId = Number((req.params as { id: string }).id);
    getPaperRow(user.id, paperId);
    run('DELETE FROM papers WHERE id = ?', paperId);
    audit(user.id, 'paper', paperId, 'delete', null, null);
    return { ok: true, deleted: true };
  });
}
