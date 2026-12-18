// 旧版 Word（Word 97-2003 的 OLE .doc）只有二进制正文，没有可交给 mammoth 的 OOXML 结构。
// word-extractor 能直接读出正文文字；图片和复杂版式无法保留，由录入流程显式提示。
import WordExtractor from 'word-extractor';
import { escapeHtml, type Block } from './html.ts';

export class LegacyDocReadError extends Error {
  readonly statusCode = 400;

  constructor() {
    super('无法读取该 .doc 文件，请确认是有效的 Word 97-2003 文档');
    this.name = 'LegacyDocReadError';
  }
}

/** 读取 .doc 正文并规范换行；损坏或伪装成 .doc 的文件给出可读的 400 提示。 */
export async function extractLegacyDocText(buffer: Buffer): Promise<string> {
  let body: string;
  try {
    const document = await new WordExtractor().extract(buffer);
    body = document.getBody();
  } catch {
    throw new LegacyDocReadError();
  }
  return body
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replaceAll('\u000B', '\n')
    .replaceAll('\u000C', '\n')
    .replaceAll('\u0000', '')
    .trim();
}

/** 把 .doc 的纯文本拆成与 mammoth 相同的块，复用本项目的两套 Word 解析器。 */
export function legacyDocTextToBlocks(text: string): Block[] {
  return text
    .split('\n')
    .map((line) => line.replace(/\u3000/g, ' ').trim())
    .filter(Boolean)
    .map((line) => ({ tag: 'p', html: `<p>${escapeHtml(line)}</p>`, lines: [line] }));
}

export async function legacyDocToBlocks(buffer: Buffer): Promise<{ blocks: Block[]; warnings: number }> {
  return { blocks: legacyDocTextToBlocks(await extractLegacyDocText(buffer)), warnings: 0 };
}
