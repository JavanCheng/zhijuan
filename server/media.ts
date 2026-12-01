// 题目图片存储：导入 Word 时，mammoth 会把图片转成 data URI。
// 直接入库会让题干、试卷版本和学生答题接口都背上几百 KB 的 base64，
// 因此这里把图片落到 data/media/，题干里只保留内容哈希文件名。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './db.ts';

export const MEDIA_DIR = path.join(DATA_DIR, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

export const MEDIA_URL_PREFIX = '/api/media/';
export const MEDIA_NAME_RE = /^[a-f0-9]{32}\.(?:png|jpg|gif|webp|bmp)$/;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

interface ImageKind {
  ext: string;
  match: (buffer: Buffer) => boolean;
}

const KINDS: ImageKind[] = [
  { ext: 'png', match: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: 'jpg', match: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', match: (b) => b.subarray(0, 6).toString('ascii') === 'GIF87a' || b.subarray(0, 6).toString('ascii') === 'GIF89a' },
  {
    ext: 'webp',
    match: (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP',
  },
  { ext: 'bmp', match: (b) => b.length > 2 && b[0] === 0x42 && b[1] === 0x4d },
];

function detectKind(buffer: Buffer): string | null {
  return KINDS.find((kind) => kind.match(buffer))?.ext ?? null;
}

/** 保存一张图片并返回站内地址；不是受支持的图片时返回 null。 */
export function saveImageBuffer(buffer: Buffer): string | null {
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) return null;
  const ext = detectKind(buffer);
  if (!ext) return null;
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  const name = `${hash}.${ext}`;
  const file = path.join(MEDIA_DIR, name);
  if (!fs.existsSync(file)) {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, buffer);
    fs.renameSync(temp, file);
  }
  return `${MEDIA_URL_PREFIX}${name}`;
}

/** 把 HTML 里的 data:image 替换成站内图片地址，返回替换数量。 */
export function externalizeHtmlImages(html: string): { html: string; count: number } {
  let count = 0;
  const next = html.replace(/<img\b[^>]*>/gi, (tag) =>
    tag.replace(/(\ssrc\s*=\s*)(["'])(data:image\/[a-z0-9.+-]+;base64,[^"']+)\2/i, (whole, prefix: string, quote: string, uri: string) => {
      const comma = uri.indexOf(',');
      if (comma < 0) return whole;
      const buffer = Buffer.from(uri.slice(comma + 1).replace(/\s+/g, ''), 'base64');
      const url = saveImageBuffer(buffer);
      if (!url) return whole;
      count += 1;
      return `${prefix}${quote}${url}${quote}`;
    }),
  );
  return { html: next, count };
}

export interface ContentWithImages {
  stemHtml: string;
  explanationHtml?: string | null;
}

/** 对一组题目做图片外置，供导入预览、整卷保存和单题编辑复用。 */
export function externalizeQuestionImages<T extends ContentWithImages>(questions: T[]): number {
  let count = 0;
  for (const question of questions) {
    const stem = externalizeHtmlImages(question.stemHtml);
    question.stemHtml = stem.html;
    count += stem.count;
    if (question.explanationHtml) {
      const explanation = externalizeHtmlImages(question.explanationHtml);
      question.explanationHtml = explanation.html;
      count += explanation.count;
    }
  }
  return count;
}
