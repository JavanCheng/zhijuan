import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { get, nowIso, run, tx } from '../db.ts';
import { HttpError, audit, requireTeacher } from '../http.ts';
import {
  addVersionFromExam,
  capturePaperFromExam,
  createExamFromPaper,
  getPaperDetail,
  getPaperRow,
  listPapers,
} from '../papers.ts';

const tagsSchema = z.array(z.string().trim().min(1).max(24)).max(20).optional();

export async function paperRoutes(app: FastifyInstance): Promise<void> {
  app.get('/teacher/papers', async (req) => {
    const user = requireTeacher(req);
    const query = req.query as { status?: string };
    const status = query.status === 'active' || query.status === 'archived' ? query.status : undefined;
    const papers = listPapers(user.id, status);
    return {
      papers,
      total: papers.length,
      active: papers.filter((paper) => paper.status === 'active').length,
      archived: papers.filter((paper) => paper.status === 'archived').length,
      versions: papers.reduce((sum, paper) => sum + paper.versionCount, 0),
      usages: papers.reduce((sum, paper) => sum + paper.usageCount, 0),
    };
  });

  app.get('/teacher/papers/:id', async (req) => {
    const user = requireTeacher(req);
    return getPaperDetail(user.id, Number((req.params as { id: string }).id));
  });

  // 把一场已有考试沉淀成资产；已有来源资产时追加版本。
  app.post('/teacher/papers/from-exam', async (req) => {
    const user = requireTeacher(req);
    const body = z.object({
      examId: z.number().int().positive(),
      title: z.string().trim().min(1).max(160).optional(),
      description: z.string().max(2000).optional(),
      tags: tagsSchema,
      note: z.string().trim().max(200).optional(),
    }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '请选择要保存的考试');
    const result = tx(() => capturePaperFromExam(user.id, body.data.examId, {
      title: body.data.title,
      description: body.data.description,
      tags: body.data.tags,
      note: body.data.note,
    }));
    audit(user.id, 'paper', result.paperId, result.created ? 'create' : 'new_version', null, result);
    return { ok: true, ...result, paper: getPaperDetail(user.id, result.paperId) };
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
      status: z.enum(['active', 'archived']).optional(),
    }).refine((value) => Object.keys(value).length > 0, { message: '没有需要更新的字段' }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '试卷信息不合法');
    const data = body.data;
    const title = data.title ?? current.title;
    const subject = data.subject ?? current.subject;
    const grade = data.grade ?? current.grade;
    const description = data.description ?? current.description;
    const tags = data.tags ?? JSON.parse(current.tags_json || '[]');
    const status = data.status ?? current.status;
    run(
      'UPDATE papers SET title = ?, subject = ?, grade = ?, description = ?, tags_json = ?, status = ?, updated_at = ? WHERE id = ?',
      title,
      subject,
      grade,
      description,
      JSON.stringify(tags),
      status,
      nowIso(),
      paperId,
    );
    audit(user.id, 'paper', paperId, 'update', { title: current.title, status: current.status }, { title, status, tags });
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
    const usageCount = get<{ c: number }>('SELECT COUNT(*) AS c FROM paper_usages WHERE paper_id = ?', paperId)?.c ?? 0;
    if (usageCount > 0) throw new HttpError(409, `这份试卷已被 ${usageCount} 场考试使用，请改为归档以保留追溯关系`);
    run('DELETE FROM papers WHERE id = ?', paperId);
    audit(user.id, 'paper', paperId, 'delete', null, null);
    return { ok: true, deleted: true };
  });
}
