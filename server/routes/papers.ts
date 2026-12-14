import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { nowIso, run, tx } from '../db.ts';
import { HttpError, audit, requireTeacher } from '../http.ts';
import {
  addVersionFromExam,
  createExamFromPaper,
  getPaperDetail,
  getPaperRow,
  listPapers,
} from '../papers.ts';

const tagsSchema = z.array(z.string().trim().min(1).max(24)).max(20).optional();

export async function paperRoutes(app: FastifyInstance): Promise<void> {
  app.get('/teacher/papers', async (req) => {
    const user = requireTeacher(req);
    const papers = listPapers(user.id);
    return { papers, total: papers.length };
  });

  app.get('/teacher/papers/:id', async (req) => {
    const user = requireTeacher(req);
    return getPaperDetail(user.id, Number((req.params as { id: string }).id));
  });

  app.post('/teacher/papers/:id/versions', async (req) => {
    const user = requireTeacher(req);
    const paperId = Number((req.params as { id: string }).id);
    getPaperRow(user.id, paperId);
    const body = z.object({
      examId: z.number().int().positive(),
      note: z.string().trim().max(200).optional(),
    }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '请选择要保存为新版本的考试');
    const result = tx(() => addVersionFromExam(user.id, paperId, body.data.examId, body.data.note ?? '从考试保存'));
    audit(user.id, 'paper', paperId, 'new_version', null, result);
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
