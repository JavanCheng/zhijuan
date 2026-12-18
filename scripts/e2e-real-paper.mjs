// 端到端校验：真实试卷 + 参考答案 → 录入 → 发布 → 学生作答 → 自动判分
// 用临时 DATA_DIR，不碰 data/app.db
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDemoTeacher } from './lib/teacher-session.mjs';

const PORT = 8799;
const ROOT_BASE = `http://127.0.0.1:${PORT}`;
const BASE = `http://127.0.0.1:${PORT}/api`;
const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zhijuan-e2e-'));

const PAPER = path.join(ROOT, 'templates', '川沙中学信息技术综合练习卷(1)(1).docx');
const ANSWER = path.join(ROOT, 'templates', '川沙中学信息技术综合练习卷(1)（参考答案）(1).docx');

let passed = 0;
let failed = 0;
function check(name, ok, extra = '') {
  if (ok) {
    passed += 1;
    console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

const server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => process.env.E2E_VERBOSE && process.stderr.write(d));

async function waitReady() {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}

let cookie = '';
async function call(method, url, body, isForm = false) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (isForm) {
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${url}`, { method, headers, body: payload });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  for (const item of setCookie) {
    if (item.startsWith('sid=')) cookie = item.split(';')[0];
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}

try {
  await waitReady();
  console.log('\n▶ 录入解析（HTTP 上传两份 docx）');
  const teacher = await ensureDemoTeacher(ROOT_BASE);
  await call('POST', '/auth/teacher/login', { username: teacher.phone, password: teacher.password });
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(PAPER)]), path.basename(PAPER));
  form.append('file', new Blob([fs.readFileSync(ANSWER)]), path.basename(ANSWER));
  const parsed = await call('POST', '/teacher/papers/import', form, true);

  check('解析出 32 题', parsed.counts.total === 32, `total=${parsed.counts.total}`);
  check('全卷 100 分', parsed.counts.totalScore === 100, `score=${parsed.counts.totalScore}`);
  check('没有错误', parsed.counts.errors === 0, `errors=${parsed.counts.errors}`);
  check('4 道大题', parsed.sections.length === 4, parsed.sections.map((s) => `${s.title}${s.score}`).join('/'));
  check('每题都带大题归属', parsed.questions.every((q) => q.sectionIndex != null));
  check('题目/答案已合并', !parsed.notes.some((n) => n.includes('没有匹配到参考答案')));

  const legacyForm = new FormData();
  legacyForm.append(
    'file',
    new Blob([fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'legacy-template.doc'))], { type: 'application/msword' }),
    'legacy-template.doc',
  );
  const legacyParsed = await call('POST', '/teacher/papers/import', legacyForm, true);
  check('旧版 .doc 可通过 HTTP 上传并解析', legacyParsed.counts.total === 3 && legacyParsed.counts.errors === 0, `total=${legacyParsed.counts.total}`);
  check('旧版 .doc 提示只保留文字', legacyParsed.notes.some((n) => n.includes('.doc') && n.includes('图片')));

  const parsedHtml = [...parsed.questions.map((q) => q.stemHtml), ...parsed.sections.map((s) => s.html)].join('\n');
  const imageSrcs = [...parsedHtml.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
  check('试卷图片全部保留', imageSrcs.length === 10, `images=${imageSrcs.length}`);
  check('图片改写为站内地址', imageSrcs.every((src) => src.startsWith('/api/media/')) && !/data:image/.test(parsedHtml));
  const imageRes = await fetch(`${ROOT_BASE}${imageSrcs[0]}`);
  check('图片可通过地址访问', imageRes.ok && imageRes.headers.get('content-type') === 'image/png', `status=${imageRes.status}`);

  const created = await call('POST', '/teacher/papers', {
    title: '川沙中学信息技术综合练习卷(1)',
    subject: '信息科技',
    grade: '高一',
    description: '端到端自检试卷',
    tags: ['e2e'],
    questions: parsed.questions,
    sections: parsed.sections,
  });
  const paperId = created.paperId;
  const paper = created.paper;
  check('试卷库创建试卷', created.ok && paper.questions.length === 32, `paper=${paperId}`);
  check('创建后 4 道大题', paper.sections.length === 4);
  check('创建后 32 题', paper.questions.length === 32);
  check('多选带漏选扣分', paper.questions.some((q) => q.answer?.missedDeduct === 1));
  check('填空带逐空分值', paper.questions.some((q) => q.answer?.blankScores?.length > 0));
  check('含人工评分空', paper.questions.some((q) => q.answer?.manualBlanks?.some(Boolean)));
  check('编程题需人工', paper.questions.some((q) => q.type === 'code' && q.needsManual));
  const savedHtml = [...paper.questions.map((q) => q.stemHtml), ...paper.sections.map((s) => s.html)].join('\n');
  check('入库后图片地址仍可展示', [...savedHtml.matchAll(/<img\b/g)].length === 10 && !/data:image/.test(savedHtml));

  const examResult = await call('POST', `/teacher/papers/${paperId}/exams`, { title: '川沙中学信息技术综合练习卷(1)', durationMin: 60 });
  const exam = { id: examResult.examId };
  const detail = await call('GET', `/teacher/exams/${exam.id}`);
  check('考试使用所选试卷', detail.questions.length === 32 && detail.paper?.id === paperId && detail.paper?.version === 1);

  console.log('\n▶ 试卷资产');
  const paperList = await call('GET', '/teacher/papers');
  check('试卷列表包含新试卷', paperList.total === 1, `total=${paperList.total}`);
  check('列表带出使用考试', paperList.papers[0]?.usages?.[0]?.examId === exam.id);
  check('资产版本为 v1 且 32 题', paperList.papers[0]?.currentVersion === 1 && paperList.papers[0]?.questionCount === 32);
  const asset = await call('GET', `/teacher/papers/${paperId}`);
  check('资产保留参考答案', asset.questions.length === 32 && asset.questions.some((q) => q.answer != null));
  const assetHtml = [...asset.questions.map((q) => q.stemHtml), ...asset.sections.map((s) => s.html)].join('\n');
  check('资产版本保留图片', [...assetHtml.matchAll(/<img\b/g)].length === 10 && !/data:image/.test(assetHtml));
  const copyResult = await call('POST', `/teacher/papers/${paperId}/exams`, { title: '从试卷库复制', durationMin: 45 });
  const copyDetail = await call('GET', `/teacher/exams/${copyResult.examId}`);
  check('从试卷资产新建考试并固定版本', copyDetail.questions.length === 32 && copyDetail.paper?.version === 1);
  const assetAfter = await call('GET', `/teacher/papers/${paperId}`);
  check('资产使用记录包含两场考试', assetAfter.usageCount === 2 && assetAfter.usages.length === 2, `usage=${assetAfter.usageCount}`);

  await call('POST', `/teacher/exams/${exam.id}/publish`, { audience: { type: 'school' } });
  const publishedAsset = await call('GET', `/teacher/papers/${paperId}`);
  check('发布不会改写试卷版本', publishedAsset.currentVersion === 1, `version=${publishedAsset.currentVersion}`);

  // 回归：模板格式（【题型】）仍可解析；产品流程走试卷库。
  const legacy = await call('POST', '/teacher/papers/import', { sample: true });
  check('模板格式仍解析 6 题 / 100 分', legacy.counts.total === 6 && legacy.counts.totalScore === 100, `${legacy.counts.total} 题 / ${legacy.counts.totalScore} 分`);
  check('模板格式没有大题', legacy.sections.length === 0);

  console.log('\n▶ 学生作答 + 自动判分');
  cookie = '';
  await call('POST', '/auth/student/login', { name: '李子涵', studentNo: '20250301' });
  const page = await call('GET', `/student/exams/${exam.id}`);
  check('学生端拿到大题材料', page.sections.length === 4);
  check('学生端每题有大题序号', page.questions.every((q) => q.sectionIndex != null));
  check('学生端不下发答案', page.questions.every((q) => q.answer === undefined));

  const bySeq = new Map(page.questions.map((q) => [q.seq, q]));
  const answers = {
    // #1 单选正确
    [bySeq.get(1).id]: { key: 'C' },
    // #2 填空正确
    [bySeq.get(2).id]: { blanks: ['85'] },
    // #4 填空：第 1 空自动，第 2/3 空人工
    [bySeq.get(4).id]: { blanks: ['有损压缩', '压缩率高', '画面质量损失且不可逆'] },
    // #5 多选漏选 1 个（BCD → BC），应扣 1 分
    [bySeq.get(5).id]: { keys: ['B', 'C'] },
    // #6 单选错误
    [bySeq.get(6).id]: { key: 'A' },
    // #10 多选全对（ABCD），漏选扣 0.5 规则不影响满分
    [bySeq.get(10).id]: { keys: ['A', 'B', 'C', 'D'] },
    // #13 填空两空：2 分 + 3 分
    [bySeq.get(13).id]: { blanks: ['广域网', '路由器'] },
    // #30 匹配题 3 框
    [bySeq.get(30).id]: { blanks: ['②', '①', '③'] },
    // #20 SQL 填空：写成无空格版本，验证宽松比对
    [bySeq.get(20).id]: { blanks: ['event="男子三级跳远"', 'studentid="20240742"'] },
  };
  await call('PUT', `/student/submissions/${page.submission.id}/draft`, { answers });
  await call('POST', `/student/submissions/${page.submission.id}/submit`);

  let status = 'grading';
  for (let i = 0; i < 60 && status !== 'graded'; i++) {
    await new Promise((r) => setTimeout(r, 400));
    const sub = await call('GET', `/student/submissions/${page.submission.id}`);
    status = sub.submission.status;
  }
  check('评分完成', status === 'graded', status);

  cookie = '';
  await call('POST', '/auth/teacher/login', { username: teacher.phone, password: teacher.password });
  const sub = await call('GET', `/teacher/submissions/${page.submission.id}`);
  const autoOf = (seq) => sub.answers.find((a) => a.questionId === bySeq.get(seq).id)?.autoScore;

  check('单选答对得 2 分', autoOf(1) === 2, `auto=${autoOf(1)}`);
  check('单选答错得 0 分', autoOf(6) === 0, `auto=${autoOf(6)}`);
  check('填空答对得 3 分', autoOf(2) === 3, `auto=${autoOf(2)}`);
  check('多选漏选 1 个扣 1 分（3-1=2）', autoOf(5) === 2, `auto=${autoOf(5)}`);
  check('多选全对得满分 3 分', autoOf(10) === 3, `auto=${autoOf(10)}`);
  check('填空按空给分（2+3=5）', autoOf(13) === 5, `auto=${autoOf(13)}`);
  check('匹配题 3 框全对（6 分）', autoOf(30) === 6, `auto=${autoOf(30)}`);
  check('SQL 填空忽略空格差异（6 分）', autoOf(20) === 6, `auto=${autoOf(20)}`);
  check('含人工空的填空只给自动分（2 分）', autoOf(4) === 2, `auto=${autoOf(4)}`);
  check('含人工空的填空标记需人工', sub.answers.find((a) => a.questionId === bySeq.get(4).id)?.autoDetail?.needsManual === true);
  check('未作答编程题无需人工复核', sub.answers.find((a) => a.questionId === bySeq.get(32).id)?.autoDetail?.needsManual === false);

  console.log('\n▶ 学生成绩页');
  await call('POST', `/teacher/exams/${exam.id}/close`, { action: 'collect' });
  const pending = (await call('GET', `/teacher/exams/${exam.id}/submissions`)).find((row) => row.id === page.submission.id);
  for (const answer of sub.answers) {
    const question = sub.questions.find((q) => q.id === answer.questionId);
    if (answer.finalScore == null && (question.needsManual || question.type === 'short' || answer.autoScore == null || answer.autoDetail?.needsManual || answer.autoDetail?.runtimeError || (question.type === 'code' && answer.autoScore < question.score))) {
      await call('PATCH', `/teacher/answers/${answer.id}`, { finalScore: answer.autoScore ?? 0 });
    }
  }
  check('人工复核已清空', pending?.needsReview > 0 && (await call('GET', `/teacher/exams/${exam.id}`)).progress.needsReview === 0);
  // 教师端发布成绩后再以学生身份查看
  await call('POST', `/teacher/exams/${exam.id}/publish-results`, { published: true });
  cookie = '';
  await call('POST', '/auth/student/login', { name: '李子涵', studentNo: '20250301' });
  const result = await call('GET', `/student/submissions/${page.submission.id}`);
  check('成绩页返回大题材料', result.sections?.length === 4);
  check('成绩页每题带大题序号', result.questions.every((q) => q.sectionIndex != null));
} catch (err) {
  failed += 1;
  console.error('\n✗ 端到端测试异常：', err.message);
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}
