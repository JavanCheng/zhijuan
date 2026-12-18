// AI 试卷录入自检：临时库 + 本地 mock 模型服务，不访问外网。
// 覆盖：未配置模型、文本解析预览、预览不写库、确认录入、文件录入、模型坏输出。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ensureDemoTeacher } from './lib/teacher-session.mjs';

const PORT = 8797;
const MOCK_PORT = 8803;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zhijuan-ai-import-'));

const MOCK_PAPER = {
  title: 'AI 自检卷',
  sections: [{ title: '综合题一', score: 20, html: '<p>阅读下面的材料，完成 1–6 题。</p>' }],
  questions: [
    {
      type: 'single', stem: '下列属于输入设备的是（　）。', score: 2, sectionIndex: 0,
      options: [{ key: 'A', text: '显示器' }, { key: 'B', text: '键盘' }, { key: 'C', text: '打印机' }, { key: 'D', text: '音箱' }],
      answer: 'B', explanation: '键盘是输入设备。',
    },
    {
      type: 'multiple', stem: '下列属于输出设备的有（　）。', score: 4, sectionIndex: 0,
      options: [{ key: 'A', text: '显示器' }, { key: 'B', text: '键盘' }, { key: 'C', text: '打印机' }, { key: 'D', text: '鼠标' }],
      answer: ['A', 'C'], missedDeduct: 1,
    },
    { type: 'truefalse', stem: '算法必须在有穷步内结束。', score: 2, answer: true },
    { type: 'fill', stem: '1KB = ______ 字节，1MB = ______ KB。', score: 6, blanks: [['1024', '1024B'], ['1024']], blankScores: [3, 3] },
    { type: 'short', stem: '简述什么是死循环。', score: 6, referenceAnswer: '程序无法自行结束、一直重复执行。' },
    {
      type: 'code', stem: '读入正整数 n，输出 1 到 n 的和。', score: 20, language: 'python',
      testCases: [
        { stdin: '1', stdout: '1', score: 10, visible: true },
        { stdin: '2', stdout: '3', score: 10, visible: false },
      ],
    },
  ],
};

let passed = 0;
let failed = 0;
let lastPrompt = '';
let validationImagePaper: unknown = null;
function check(name: string, ok: boolean, extra = '') {
  if (ok) {
    passed += 1;
    console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    let payload: { messages?: Array<{ content?: string }> } = {};
    try { payload = JSON.parse(body); } catch { /* ignore */ }
    const prompt = (payload.messages ?? []).map((message) => message.content ?? '').join('\n');
    lastPrompt = prompt;
    const repairing = prompt.includes('上面的输出不是合法的约定 JSON');
    const validating = prompt.includes('试卷录入复核员');
    const mockPaper = validating
      ? validationImagePaper ?? {
          ...MOCK_PAPER,
          title: 'AI 校验修订卷',
          questions: MOCK_PAPER.questions.map((question, index) => (
            index === 0 ? { ...question, explanation: 'AI 校验补充的解析' } : question
          )),
        }
      : prompt.includes('AI 图片导入自检卷')
        ? {
          ...MOCK_PAPER,
          questions: [
            {
              ...MOCK_PAPER.questions[0],
              stem: `${MOCK_PAPER.questions[0].stem} [[IMG_1]]`,
              options: MOCK_PAPER.questions[0].options.map((option, index) => (
                index === 0 ? { ...option, text: '[[IMG_2]]' } : option
              )),
            },
            ...MOCK_PAPER.questions.slice(1),
          ],
        }
        : MOCK_PAPER;
    const content = prompt.includes('触发坏响应') || (prompt.includes('触发修复成功') && !repairing)
      ? '抱歉，我无法按要求输出 JSON。'
      : JSON.stringify(mockPaper);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'mock-paper', choices: [{ index: 0, message: { role: 'assistant', content } }] }));
  });
});
await new Promise<void>((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve));

const app = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
app.stdout.on('data', (data) => { serverLog += String(data); });
app.stderr.on('data', (data) => { serverLog += String(data); });

async function waitReady() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`server did not start\n${serverLog.slice(-2000)}`);
}

let cookie = '';
async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}/api${url}`, { method, headers, body: payload });
  for (const item of res.headers.getSetCookie?.() ?? []) {
    if (item.startsWith('sid=')) cookie = item.split(';')[0];
  }
  const text = await res.text();
  let json: T;
  try { json = (text ? JSON.parse(text) : null) as T; } catch { json = text as T; }
  return { status: res.status, json };
}

interface ImportPreview {
  title: string | null;
  questions: Array<{
    type: string;
    stemHtml: string;
    explanationHtml?: string | null;
    options: Array<{ key: string; text: string; images?: string[] }>;
    answer: { kind: string; blanks?: string[][]; keys?: string[] };
    testCases: Array<{ expectedStdout: string }>;
    needsManual: boolean;
  }>;
  sections: Array<{ title: string }>;
  counts: { total: number; errors: number; warnings: number; totalScore: number };
  notes: string[];
  sourceText?: string;
}

try {
  await waitReady();
  const teacher = await ensureDemoTeacher(BASE);
  await api('POST', '/auth/teacher/login', { username: teacher.phone, password: teacher.password });
  const unconfigured = await api<{ error?: string }>('POST', '/teacher/papers/ai-import', { text: '这是一份还没有配置模型的试卷文本，至少二十个字。' });
  check('未配置模型时返回可读错误', unconfigured.status === 400 && String(unconfigured.json.error).includes('AI 设置'), String(unconfigured.json.error));

  const saved = await api('PUT', '/teacher/ai/config', {
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
    model: 'mock-paper',
    apiKey: 'sk-ai-import',
  });
  check('保存 mock 模型配置', saved.status === 200);

  const text = 'AI 自检试卷：请解析以下题目……（此处为测试文本，长度足够触发模型调用）';
  const preview = await api<ImportPreview>('POST', '/teacher/papers/ai-import', { text });
  check('AI 文本录入返回预览', preview.status === 200 && preview.json.counts?.total === 6, `status=${preview.status}`);
  check('预览包含大题', preview.json.sections?.length === 1 && preview.json.sections[0].title === '综合题一');
  check('题型与答案被转换', preview.json.questions?.[0]?.answer.kind === 'choice' && preview.json.questions[1].answer.kind === 'choice');
  check('填空题保留逐空答案', preview.json.questions?.[3]?.answer.blanks?.length === 2);
  check('代码题测试点被转换', preview.json.questions?.[5]?.testCases?.[0]?.expectedStdout === '1');
  check('预览统计无错误', preview.json.counts?.errors === 0 && preview.json.counts?.warnings === 0, JSON.stringify(preview.json.counts));
  check('笔记包含 AI 与核对提示', preview.json.notes?.some((note) => note.includes('AI 解析完成')) && preview.json.notes.some((note) => note.includes('仅供参考')));
  check('解析响应携带供第二轮校验的原卷文本', String(preview.json.sourceText).includes('AI 自检试卷'));

  const validation = await api<ImportPreview>('POST', '/teacher/papers/ai-validate', {
    text: preview.json.sourceText,
    result: preview.json,
  });
  check('第二轮 AI 校验补齐遗漏字段', validation.status === 200
    && validation.json.title === 'AI 校验修订卷'
    && String(validation.json.questions?.[0]?.explanationHtml).includes('AI 校验补充')
    && validation.json.counts?.total === 6,
  `status=${validation.status}`);
  check('校验笔记说明修改数量与耗时', validation.json.notes?.some((note) => note.includes('AI 校验完成') && note.includes('补齐或修正') && note.includes('用时')));

  const before = await api<{ total: number }>('GET', '/teacher/papers');
  check('预览阶段不写库', before.json.total === 0);

  const created = await api<{ ok: boolean; paper: { questions: Array<unknown> } }>('POST', '/teacher/papers', {
    title: 'AI 录入自检',
    description: 'AI 解析后保存',
    tags: ['ai'],
    questions: validation.json.questions,
    sections: preview.json.sections,
  });
  check('确认后保存到试卷库', created.status === 200 && created.json.paper.questions.length === 6, `status=${created.status}`);

  const form = new FormData();
  const docx = fs.readFileSync(path.join(ROOT, 'templates', '题目模板.docx'));
  form.append('file', new Blob([docx], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), '试卷.docx');
  const fromFile = await api<ImportPreview>('POST', '/teacher/papers/ai-import', form);
  check('上传 .docx 走 AI 录入', fromFile.status === 200 && fromFile.json.counts?.total === 6, `status=${fromFile.status}`);

  const doc = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'legacy-template.doc'));
  const docForm = new FormData();
  docForm.append('file', new Blob([doc], { type: 'application/msword' }), '旧版试卷.doc');
  const fromLegacyDoc = await api<ImportPreview>('POST', '/teacher/papers/ai-import', docForm);
  check(
    '上传 .doc 走 AI 录入',
    fromLegacyDoc.status === 200
      && fromLegacyDoc.json.counts?.total === 6
      && fromLegacyDoc.json.notes?.some((note) => note.includes('旧版试卷.doc')),
    `status=${fromLegacyDoc.status}`,
  );

  const multiForm = new FormData();
  multiForm.append('file', new Blob([docx], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), '试卷.docx');
  multiForm.append('file', new Blob([doc], { type: 'application/msword' }), '旧版试卷.doc');
  const fromMultiple = await api<ImportPreview>('POST', '/teacher/papers/ai-import', multiForm);
  check(
    '一次上传题目与答案两份文件合并解析',
    fromMultiple.status === 200
      && fromMultiple.json.counts?.total === 6
      && fromMultiple.json.notes?.some((note) => note.includes('试卷.docx + 旧版试卷.doc'))
      && lastPrompt.includes('文件 1：试卷.docx')
      && lastPrompt.includes('文件 2：旧版试卷.doc')
      && lastPrompt.includes('信息科技基础测评')
      && lastPrompt.includes('旧版 Word 导入自检卷'),
    `status=${fromMultiple.status}`,
  );

  const imageForm = new FormData();
  imageForm.append('file', new Blob([fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'ai-images.docx'))],
    { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'ai-images.docx');
  const fromImages = await api<ImportPreview>('POST', '/teacher/papers/ai-import', imageForm);
  const imageUrl = fromImages.json.questions?.[0]?.stemHtml.match(/<img\b[^>]*\bsrc="([^"]+)"/)?.[1] ?? '';
  check(
    'AI .docx 题干图片原位恢复',
    fromImages.status === 200
      && fromImages.json.questions?.[0]?.stemHtml.includes('<img')
      && imageUrl.startsWith('/api/media/')
      && fromImages.json.notes?.some((note) => note.includes('已恢复 2 张图片')),
    `status=${fromImages.status} url=${imageUrl}`,
  );
  check(
    'AI .docx 选项图片原位恢复',
    fromImages.json.questions?.[0]?.options?.[0]?.text === ''
      && fromImages.json.questions?.[0]?.options?.[0]?.images?.length === 1,
    JSON.stringify(fromImages.json.questions?.[0]?.options?.[0]),
  );
  const imageResponse = imageUrl ? await fetch(`${BASE}${imageUrl}`) : null;
  check('恢复后的图片可通过媒体接口读取', imageResponse?.ok === true && imageResponse.headers.get('content-type') === 'image/png', `status=${imageResponse?.status}`);

  const optionImageUrl = fromImages.json.questions?.[0]?.options?.[0]?.images?.[0] ?? '';
  validationImagePaper = {
    ...MOCK_PAPER,
    questions: [
      {
        ...MOCK_PAPER.questions[0],
        stem: `${MOCK_PAPER.questions[0].stem} <img src="${imageUrl}" alt="题目图片" />`,
        options: MOCK_PAPER.questions[0].options.map((option, index) => (
          index === 0 ? { ...option, text: '', images: [optionImageUrl] } : option
        )),
      },
      ...MOCK_PAPER.questions.slice(1),
    ],
  };
  const validatedImages = await api<ImportPreview>('POST', '/teacher/papers/ai-validate', {
    text: fromImages.json.sourceText,
    result: fromImages.json,
  });
  check(
    '第二轮校验后题干与选项图片仍保留',
    validatedImages.status === 200
      && validatedImages.json.questions?.[0]?.stemHtml.includes(imageUrl)
      && validatedImages.json.questions?.[0]?.options?.[0]?.images?.[0] === optionImageUrl,
    `status=${validatedImages.status}`,
  );

  const savedImagePaper = await api<{
    ok: boolean;
    paper: { questions: Array<{ stemHtml: string; options: Array<{ images?: string[] }> }> };
  }>('POST', '/teacher/papers', {
    title: 'AI 图片保存自检',
    description: '',
    tags: [],
    questions: validatedImages.json.questions,
    sections: validatedImages.json.sections,
  });
  check(
    '保存试卷后题干与选项图片仍保留',
    savedImagePaper.status === 200
      && savedImagePaper.json.paper.questions[0]?.stemHtml.includes('<img')
      && savedImagePaper.json.paper.questions[0]?.options[0]?.images?.length === 1,
    `status=${savedImagePaper.status}`,
  );

  const repaired = await api<ImportPreview>('POST', '/teacher/papers/ai-import', { text: '触发修复成功：第一次返回坏 JSON，第二次要求修正，至少二十个字。' });
  check('坏 JSON 自动修正一次后成功', repaired.status === 200 && repaired.json.counts?.total === 6, `status=${repaired.status}`);

  const broken = await api<{ error?: string }>('POST', '/teacher/papers/ai-import', { text: '触发坏响应：这段文本会让 mock 返回非 JSON，至少二十个字。' });
  check('模型坏输出返回 422', broken.status === 422 && String(broken.json.error).includes('不是可解析的题目 JSON'), `status=${broken.status} ${broken.json.error ?? ''}`);

  await api('DELETE', '/teacher/ai/config');
  const afterDelete = await api<{ error?: string }>('POST', '/teacher/papers/ai-import', { text: '清除配置后再次尝试录入，应该收到未配置提示。' });
  check('清除配置后拒绝 AI 录入', afterDelete.status === 400 && String(afterDelete.json.error).includes('AI 设置'));
} catch (error) {
  failed += 1;
  console.error('\n✗ AI 试卷录入自检失败：', error);
  console.error(serverLog.slice(-2000));
  process.exitCode = 1;
} finally {
  app.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    if (app.exitCode != null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try { app.kill('SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 3000);
    app.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  mock.close();
  try {
    fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    console.warn('临时目录清理失败（不影响自检结果）：', error);
  }
  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  if (failed) process.exitCode = 1;
}
