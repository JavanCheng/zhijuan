// AI 录入之前只把 Word 变纯文本，图片在 extractRawText 阶段就丢了。
// 这里保留图片位置为占位符，交给模型放回题干 / 选项，再把占位符换回站内媒体地址。
import { convertMetafileToJpegDataUrl } from 'emf-converter';
import mammoth from 'mammoth';
import type { ImportResult } from '../../shared/types.ts';
import { saveImageBuffer } from '../media.ts';
import { stripTags } from './html.ts';

const IMAGE_TAG_RE = /<img\b[^>]*>/gi;
const IMAGE_TOKEN_RE = /\[\[IMG_(\d+)\]\]/g;
const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/bmp', 'image/x-ms-bmp']);

export interface AiInputImage {
  id: number;
  dataUrl: string;
}

export interface AiDocxExtraction {
  text: string;
  images: AiInputImage[];
  failedImages: number;
}

async function docxImageAsDataUrl(tag: string): Promise<string | null> {
  const src = /\bsrc\s*=\s*(["'])([^"']+)\1/i.exec(tag)?.[2] ?? '';
  const match = /^data:([^;]+);base64,([\s\S]+)$/i.exec(src);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');

  // Word 的流程图经常以 EMF 嵌入，浏览器无法直接显示；转成白底 JPEG 后再交给现有媒体存储。
  if (mime === 'image/x-emf' || mime === 'image/emf' || mime === 'image/x-wmf' || mime === 'image/wmf') {
    try {
      // EMF 通常带透明背景；转成白底 JPEG，避免深色界面下黑色线条看不见。
      return await convertMetafileToJpegDataUrl(buffer, { quality: 0.95, dpiScale: 2, maxWidth: 1600, maxHeight: 1600 });
    } catch {
      return null;
    }
  }
  return RASTER_MIMES.has(mime) ? src : null;
}

/** 把 docx 里的图片原位换成 [[IMG_n]]，并返回对应图片；正文沿用 mammoth 的 HTML 文本层。 */
export async function extractDocxForAi(buffer: Buffer, firstImageId: number): Promise<AiDocxExtraction> {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const chunks: string[] = [];
  const images: AiInputImage[] = [];
  let failedImages = 0;
  let cursor = 0;
  let nextImageId = firstImageId;

  for (const match of html.matchAll(IMAGE_TAG_RE)) {
    const index = match.index ?? 0;
    chunks.push(html.slice(cursor, index));
    const dataUrl = await docxImageAsDataUrl(match[0]);
    if (dataUrl) {
      images.push({ id: nextImageId, dataUrl });
      chunks.push(`[[IMG_${nextImageId}]]`);
      nextImageId += 1;
    } else {
      failedImages += 1;
    }
    cursor = index + match[0].length;
  }
  chunks.push(html.slice(cursor));

  const text = stripTags(chunks.join(''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, images, failedImages };
}

function replaceTokens(html: string, urls: Map<number, string>, used: Set<number>): string {
  return html.replace(IMAGE_TOKEN_RE, (whole, rawId: string) => {
    const id = Number(rawId);
    const url = urls.get(id);
    if (!url) return whole;
    used.add(id);
    return `<img src="${url}" alt="题目图片" />`;
  });
}

/** 把模型输出中保留的图片占位符换回题干、选项、解析与大题材料里的图片地址。 */
export function resolveAiInputImages(
  result: ImportResult,
  images: AiInputImage[],
): { placed: number; unused: number; failed: number } {
  const urls = new Map<number, string>();
  let failed = 0;
  for (const image of images) {
    const match = /^data:image\/[^;]+;base64,([\s\S]+)$/i.exec(image.dataUrl);
    const url = match ? saveImageBuffer(Buffer.from(match[1], 'base64')) : null;
    if (url) urls.set(image.id, url);
    else failed += 1;
  }

  const used = new Set<number>();
  for (const question of result.questions) {
    question.stemHtml = replaceTokens(question.stemHtml, urls, used);
    if (question.explanationHtml) question.explanationHtml = replaceTokens(question.explanationHtml, urls, used);
    for (const option of question.options) {
      const optionImages: string[] = [];
      const text = option.text.replace(IMAGE_TOKEN_RE, (_whole, rawId: string) => {
        const id = Number(rawId);
        const url = urls.get(id);
        if (!url) return '';
        used.add(id);
        optionImages.push(url);
        return '';
      });
      if (optionImages.length) {
        option.images = [...new Set([...(option.images ?? []), ...optionImages])];
        option.text = text.replace(/\s+/g, ' ').trim();
      }
    }
  }
  for (const section of result.sections) {
    if (section.html) section.html = replaceTokens(section.html, urls, used);
  }

  // 模型偶尔会丢掉占位符；图片已经落在 data/media，不能静默当成成功。
  return {
    placed: used.size,
    unused: [...urls.keys()].filter((id) => !used.has(id)).length,
    failed,
  };
}
