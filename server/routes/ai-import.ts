import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { get } from '../db.ts';
import { HttpError, loadOwnedExam, requireTeacher } from '../http.ts';
import { extractAiPaperText, generateAiPaper, MAX_AI_TEXT } from '../import/ai-paper.ts';

const bodySchema = z.object({ text: z.string().min(1) });

/**
 * AI 试卷录入：只负责「文本 → 模型 → 校验后的预览数据」，不写库。
 * 教师确认后仍走 PUT /teacher/exams/:id/questions，与 Word 录入共用同一入库与校验路径。
 */
export async function aiImportRoutes(app: FastifyInstance): Promise<void> {
  app.post('/teacher/exams/:id/ai-import', async (req) => {
    const user = requireTeacher(req);
    const exam = loadOwnedExam(user.id, Number((req.params as { id: string }).id));
    if (exam.status !== 'draft') throw new HttpError(409, '已发布的考试只允许预览');
    const submitted = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?', exam.id)?.c ?? 0;
    if (submitted > 0) throw new HttpError(400, '已有学生提交，不能重新录入题目');

    let text = '';
    let source = '粘贴文本';
    if (req.isMultipart()) {
      const part = await req.file();
      if (!part) throw new HttpError(400, '请上传试卷文件');
      if (!part.filename) throw new HttpError(400, '文件名不能为空');
      const buffer = await part.toBuffer();
      if (!buffer.length) throw new HttpError(400, '文件为空');
      if (buffer.length > 20 * 1024 * 1024) throw new HttpError(413, '文件不能超过 20MB');
      source = part.filename;
      text = await extractAiPaperText(buffer, part.filename);
    } else {
      const parsed = bodySchema.safeParse(req.body);
      if (!parsed.success) throw new HttpError(400, '请粘贴试卷文本');
      text = parsed.data.text;
    }

    text = text.trim();
    if (text.length < 20) throw new HttpError(400, '试卷文本太短，至少需要 20 个字');
    if (text.length > MAX_AI_TEXT) {
      throw new HttpError(413, `试卷文本过长（${text.length} 字），请控制在 ${MAX_AI_TEXT} 字以内，或分段录入`);
    }

    const { result, model, latencyMs } = await generateAiPaper(user.id, text);
    result.notes.unshift(`AI 解析完成：${source} · 模型 ${model} · 用时 ${(latencyMs / 1000).toFixed(1)} 秒`);
    result.notes.push('AI 解析结果仅供参考，请逐题核对题干、答案与分值后再确认录入。');
    return result;
  });
}
