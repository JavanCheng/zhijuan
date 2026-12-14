import type { FastifyInstance } from 'fastify';
import { get } from '../db.ts';
import { HttpError, loadOwnedExam, requireTeacher } from '../http.ts';
import { parseAiPaperRequest } from '../paper-import.ts';

/** 考试侧的 AI 解析入口：仅保留给历史考试 / 兼容接口，新流程统一走试卷库。 */
export async function aiImportRoutes(app: FastifyInstance): Promise<void> {
  app.post('/teacher/exams/:id/ai-import', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    if (exam.status !== 'draft') throw new HttpError(409, '已发布的考试只允许预览');
    const submitted = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', exam.id)?.c ?? 0;
    if (submitted > 0) throw new HttpError(400, '已有学生提交，不能重新录入题目');
    return parseAiPaperRequest(req, user.id);
  });
}
