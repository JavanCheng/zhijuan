import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseExamWord } from '../server/import/docx.ts';
import { extractLegacyDocText } from '../server/import/legacy-doc.ts';

const fixture = path.join(import.meta.dirname, 'fixtures', 'legacy-template.doc');

test('旧版 .doc 可按模板格式解析出题目，并提示仅保留文字', async () => {
  const result = await parseExamWord([
    { buffer: fs.readFileSync(fixture), filename: '旧版模板.doc' },
  ]);
  assert.equal(result.title, '旧版 Word 导入自检卷');
  assert.equal(result.counts.total, 3);
  assert.equal(result.counts.errors, 0);
  assert.equal(result.questions[0]?.type, 'single');
  const firstAnswer = result.questions[0]?.answer;
  assert.equal(firstAnswer?.kind, 'choice');
  if (firstAnswer?.kind === 'choice') assert.deepEqual(firstAnswer.keys, ['B']);
  assert.equal(result.questions[1]?.type, 'truefalse');
  assert.equal(result.questions[2]?.type, 'fill');
  assert.ok(result.notes.some((note) => note.includes('.doc') && note.includes('图片')));
});

test('旧版 .doc 正文提取保留换行与中文', async () => {
  const text = await extractLegacyDocText(fs.readFileSync(fixture));
  assert.match(text, /旧版 Word 导入自检卷/);
  assert.match(text, /答案：B/);
});

test('损坏的 .doc 返回可读提示', async () => {
  await assert.rejects(
    extractLegacyDocText(Buffer.from('not a word file')),
    /Word 97-2003 文档/,
  );
});
