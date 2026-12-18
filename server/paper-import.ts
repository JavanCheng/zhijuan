import fs from 'node:fs';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ROOT } from './db.ts';
import { HttpError } from './http.ts';
import { parseExamWord, type ImportFile } from './import/docx.ts';
import { extractAiPaperContent, generateAiPaper, MAX_AI_TEXT, validateAiPaperResult } from './import/ai-paper.ts';
import { resolveAiInputImages, type AiInputImage } from './import/ai-images.ts';
import { externalizeHtmlImages, externalizeQuestionImages } from './media.ts';
import { AI_PAPER_MAX_BYTES, AI_PAPER_MAX_FILES } from '../shared/ai.ts';
import type { ImportResult } from '../shared/types.ts';

const aiBodySchema = z.object({ text: z.string().min(1) });
const aiValidateBodySchema = z.object({
  text: z.string().trim().min(20).max(MAX_AI_TEXT),
  result: z.object({
    title: z.string().nullable().optional(),
    sections: z.array(z.any()).max(30),
    questions: z.array(z.any()).min(1).max(200),
    notes: z.array(z.string()).optional(),
  }).passthrough(),
});

/** 解析 Word 试卷文件（或模板示例），只返回预览，不落库。 */
export async function parseWordPaperRequest(req: FastifyRequest): Promise<ImportResult & { filename: string }> {
  const files: ImportFile[] = [];

  if (req.isMultipart()) {
    for await (const part of req.files()) {
      const name = part.filename ?? '';
      if (name && !/\.docx?$/i.test(name)) throw new HttpError(400, `只支持 .doc 或 .docx 格式：${name}`);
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

  const result = await parseExamWord(files);
  let imageCount = externalizeQuestionImages(result.questions);
  for (const section of result.sections) {
    if (!section.html) continue;
    const externalized = externalizeHtmlImages(section.html);
    section.html = externalized.html;
    imageCount += externalized.count;
  }
  if (imageCount) result.notes.unshift(`已提取并保留 ${imageCount} 张题目图片`);
  return { ...result, filename: files.map((file) => file.filename).join(' + ') };
}

/** AI 试卷解析：只生成预览，不落库。 */
export async function parseAiPaperRequest(
  req: FastifyRequest,
  teacherId: number,
): Promise<ImportResult & { sourceText: string }> {
  let text = '';
  let source = '文本内容';
  const images: AiInputImage[] = [];
  let failedImages = 0;

  if (req.isMultipart()) {
    const uploads: Array<{ filename: string; buffer: Buffer }> = [];
    let totalBytes = 0;
    for await (const part of req.files()) {
      if (uploads.length >= AI_PAPER_MAX_FILES) {
        throw new HttpError(400, `AI 录入一次最多上传 ${AI_PAPER_MAX_FILES} 份文件`);
      }
      const filename = part.filename?.trim() ?? '';
      if (!filename) throw new HttpError(400, '文件名不能为空');
      const buffer = await part.toBuffer();
      if (!buffer.length) throw new HttpError(400, `文件为空：${filename}`);
      totalBytes += buffer.length;
      if (totalBytes > AI_PAPER_MAX_BYTES) throw new HttpError(413, '上传文件合计不能超过 50MB');
      uploads.push({ filename, buffer });
    }
    if (!uploads.length) throw new HttpError(400, '请上传试卷文件');

    const texts: Array<{ filename: string; text: string }> = [];
    let nextImageId = 1;
    for (const upload of uploads) {
      const extracted = await extractAiPaperContent(upload.buffer, upload.filename, nextImageId);
      texts.push({ filename: upload.filename, text: extracted.text });
      images.push(...extracted.images);
      failedImages += extracted.failedImages;
      nextImageId = images.length + 1;
    }
    source = texts.map((item) => item.filename).join(' + ');
    text = texts.length === 1
      ? texts[0].text
      : texts.map((item, index) => `=== 文件 ${index + 1}：${item.filename} ===\n${item.text}`).join('\n\n');
  } else {
    const parsed = aiBodySchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, '请提供试卷文本');
    text = parsed.data.text;
  }

  text = text.trim();
  if (text.length < 20) throw new HttpError(400, '试卷文本太短，至少需要 20 个字');
  if (text.length > MAX_AI_TEXT) {
    throw new HttpError(413, `试卷文本过长（${text.length} 字），请控制在 ${MAX_AI_TEXT} 字以内，或分段录入`);
  }

  const { result, model, latencyMs } = await generateAiPaper(teacherId, text);
  const restoredImages = resolveAiInputImages(result, images);
  result.notes.unshift(`AI 解析完成：${source} · 模型 ${model} · 用时 ${(latencyMs / 1000).toFixed(1)} 秒`);
  if (images.length || failedImages) {
    const parts = [`已恢复 ${restoredImages.placed} 张图片`];
    if (restoredImages.unused) parts.push(`${restoredImages.unused} 张未能定位到题目正文`);
    const failed = failedImages + restoredImages.failed;
    if (failed) parts.push(`${failed} 张图片无法转换或无法保存`);
    result.notes.push(parts.join('；'));
  }
  result.notes.push('AI 解析结果仅供参考，请逐题核对题干、答案与分值后再确认录入。');
  return { ...result, sourceText: text };
}

/** 第二轮 AI 校验：对照原卷复核可编辑字段，补齐或修正遗漏内容；只返回预览，不写库。 */
export async function validateAiPaperRequest(req: FastifyRequest, teacherId: number): Promise<ImportResult> {
  const parsed = aiValidateBodySchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, '校验内容不完整或已过期，请重新解析试卷');
  const current = parsed.data.result as unknown as ImportResult;
  if (!current.questions.length) throw new HttpError(400, '没有可校验的题目，请重新解析试卷');
  const { result } = await validateAiPaperResult(teacherId, parsed.data.text, current);
  return result;
}
