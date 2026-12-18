import type { FastifyInstance } from 'fastify';
import { requireTeacher } from '../http.ts';
import { parseAiPaperRequest, parseWordPaperRequest, validateAiPaperRequest } from '../paper-import.ts';

/** 试卷库的解析预览入口：只解析，不写库；确认后由前端组织内容并通过 POST /teacher/papers 保存。 */
export async function paperImportRoutes(app: FastifyInstance): Promise<void> {
  app.post('/teacher/papers/import', async (req) => {
    requireTeacher(req);
    return parseWordPaperRequest(req);
  });

  app.post('/teacher/papers/ai-import', async (req) => {
    const user = requireTeacher(req);
    return parseAiPaperRequest(req, user.id);
  });

  app.post('/teacher/papers/ai-validate', async (req) => {
    const user = requireTeacher(req);
    return validateAiPaperRequest(req, user.id);
  });
}
