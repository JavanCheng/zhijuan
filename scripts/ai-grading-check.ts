// 主观题 AI 初评自检：临时库 + 本地 mock 模型，不访问外网。
// 覆盖：客观题自动确认、简答/主观填空/无测试点代码 AI 初评、AI 失败回退人工、发布成绩。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import http from 'node:http';
import { ensureDemoTeacher } from './lib/teacher-session.mjs';

const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const PORT = socket.address().port;
await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
const MOCK = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    let prompt: { messages?: Array<{ content?: string }> } = {};
    try { prompt = JSON.parse(body); } catch { /* ignore */ }
    const content = prompt.messages?.at(-1)?.content ?? '';
    if (content.includes('AI_FAIL')) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock ai unavailable' } }));
      return;
    }
    let payload: { questions?: Array<{ seq: number; type: string; maxScore: number }> } = {};
    try { payload = JSON.parse(content); } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad prompt' } }));
      return;
    }
    const grades = (payload.questions ?? []).map((question) => ({
      seq: question.seq,
      score: question.type === 'short' ? 8 : question.type === 'code' ? 7 : Math.min(question.maxScore, 2),
      comment: `mock AI 初评：${question.type}`,
    }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'mock-grader', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ grades }) } }] }));
  });
});
await new Promise<void>((resolve) => MOCK.listen(0, '127.0.0.1', resolve));
const MOCK_PORT = (MOCK.address() as { port: number }).port;
const BASE = `http://127.0.0.1:${PORT}`;
const temp = await mkdtemp(join(tmpdir(), 'zhijuan-ai-grade-'));
const app = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: temp },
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
    await delay(100);
  }
  throw new Error(`server did not start\n${serverLog.slice(-2000)}`);
}

let teacherCookie = '';
async function teacherApi<T = unknown>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> {
  const headers: Record<string, string> = {};
  if (teacherCookie) headers.cookie = teacherCookie;
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}/api${url}`, { method, headers, body: payload });
  for (const item of res.headers.getSetCookie?.() ?? []) if (item.startsWith('sid=')) teacherCookie = item.split(';')[0];
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as T };
}

let studentCookie = '';
async function studentApi<T = unknown>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> {
  const headers: Record<string, string> = {};
  if (studentCookie) headers.cookie = studentCookie;
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}/api${url}`, { method, headers, body: payload });
  for (const item of res.headers.getSetCookie?.() ?? []) if (item.startsWith('sid=')) studentCookie = item.split(';')[0];
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as T };
}

interface Detail {
  id: number;
  status: string;
  questionCount: number;
  questions: Array<{ id: number; seq: number; type: string; needsManual: boolean }>;
  progress: { needsReview: number; finalized: number; submitted: number };
}
interface SubmissionDetail {
  finalScore: number;
  status: string;
  answers: Array<{
    questionId: number;
    autoScore: number | null;
    finalScore: number | null;
    autoDetail: { aiGraded?: boolean; aiScore?: number; aiBaseScore?: number; aiComment?: string; aiError?: string; needsManual?: boolean } | null;
  }>;
}

try {
  await waitReady();
  const teacher = await ensureDemoTeacher(BASE);
  await teacherApi('POST', '/auth/teacher/login', { username: teacher.phone, password: teacher.password });
  const overview = await teacherApi<{ classes: Array<{ id: number; name: string; activeCount: number }>; students: Array<{ name: string; studentNo: string; className: string }> }>('GET', '/teacher/classes/overview');
  const selected = overview.json.classes.find((item) => item.activeCount > 0);
  const student = overview.json.students.find((item) => item.className === selected?.name);
  assert.ok(selected && student, '需要演示班级与学生');
  await teacherApi('PUT', '/teacher/ai/config', {
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
    model: 'mock-grader',
    apiKey: 'sk-mock-grade',
  });

  const exam = await teacherApi<{ id: number }>('POST', '/teacher/exams', { title: 'AI 初评自检', durationMin: 60 });
  const examId = exam.json.id;
  const written = await teacherApi<Detail>('PUT', `/teacher/exams/${examId}/questions`, {
    sections: [],
    questions: [
      {
        type: 'single', stemHtml: '<p>下列属于输入设备的是（　）。</p>', score: 5,
        options: [{ key: 'A', text: '显示器' }, { key: 'B', text: '键盘' }, { key: 'C', text: '打印机' }],
        answer: { kind: 'choice', keys: ['B'] }, needsManual: false,
      },
      {
        type: 'short', stemHtml: '<p>简述什么是死循环。</p>', score: 10,
        options: [], answer: { kind: 'reference', text: '程序无法自行结束、一直重复执行。' }, needsManual: true,
      },
      {
        type: 'fill', stemHtml: '<p>1KB = ______ 字节，请说明 1MB 等于多少 KB。</p>', score: 6,
        options: [], answer: { kind: 'fill', blanks: [['1024'], ['1024']], blankScores: [3, 3], manualBlanks: [false, true] }, needsManual: true,
      },
      {
        type: 'code', stemHtml: '<p>读入正整数 n，输出 1 到 n 的和。</p>', score: 10,
        options: [], answer: { kind: 'reference', text: 'print(sum(range(1, n + 1)))' }, needsManual: true,
        codeSpec: { languages: ['python'], starterCode: '', timeLimitMs: 2000, memoryLimitMb: 256 }, testCases: [],
      },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.json));
  const questionIds = written.json.questions.map((question) => question.id);
  const published = await teacherApi('POST', `/teacher/exams/${examId}/publish`, { audience: { type: 'classes', classIds: [selected!.id] } });
  assert.equal(published.status, 200, JSON.stringify(published.json));

  const login = await studentApi('POST', '/auth/student/login', { name: student!.name, studentNo: student!.studentNo });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  const page = await studentApi<{ submission: { id: number } }>('GET', `/student/exams/${examId}`);
  assert.equal(page.status, 200, JSON.stringify(page.json));
  const submissionId = page.json.submission.id;
  await studentApi('PUT', `/student/submissions/${submissionId}/draft`, {
    answers: {
      [questionIds[0]]: { key: 'B' },
      [questionIds[1]]: { text: '程序没有终止条件，会一直重复执行，无法自行结束。' },
      [questionIds[2]]: { blanks: ['1024', '1024'] },
      [questionIds[3]]: { language: 'python', code: 'n = int(input())\nprint(sum(range(1, n + 1)))' },
    },
  });
  const submitted = await studentApi('POST', `/student/submissions/${submissionId}/submit`);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.json));

  let list: Array<{ id: number; status: string; needsReview: number; aiGraded: number }> = [];
  for (let i = 0; i < 100; i += 1) {
    const rows = await teacherApi<typeof list>('GET', `/teacher/exams/${examId}/submissions`);
    list = rows.json;
    if (list[0]?.status === 'graded') break;
    await delay(150);
  }
  assert.equal(list[0]?.status, 'graded', '评分应在超时前完成');
  assert.equal(list[0].needsReview, 0, 'AI 初评后不应有待人工题目');
  assert.equal(list[0].aiGraded, 3, '简答、主观填空、无测试点代码应各有一条 AI 初评');

  const detail = await teacherApi<SubmissionDetail>('GET', `/teacher/submissions/${submissionId}`);
  const answer = (seq: number) => detail.json.answers.find((item) => item.questionId === questionIds[seq - 1])!;
  assert.equal(answer(1).finalScore, 5, '客观题自动确认');
  assert.equal(answer(1).autoDetail?.aiGraded, undefined);
  assert.equal(answer(2).finalScore, 8, '简答题采用 AI 初评分');
  assert.equal(answer(2).autoDetail?.aiGraded, true);
  assert.equal(answer(2).autoDetail?.aiScore, 8);
  assert.equal(answer(2).autoDetail?.aiComment, 'mock AI 初评：short');
  assert.equal(answer(3).finalScore, 5, '主观填空 = 自动 3 分 + AI 2 分');
  assert.equal(answer(3).autoDetail?.aiBaseScore, 3);
  assert.equal(answer(3).autoDetail?.aiScore, 2);
  assert.equal(answer(4).finalScore, 7, '无测试点代码采用 AI 初评分');
  assert.equal(detail.json.finalScore, 25);

  const beforePublish = await teacherApi<Detail>('GET', `/teacher/exams/${examId}`);
  assert.equal(beforePublish.json.progress.needsReview, 0);
  assert.equal(beforePublish.json.progress.finalized, 1);
  await teacherApi('POST', `/teacher/exams/${examId}/close`, { action: 'collect' });
  const release = await teacherApi('POST', `/teacher/exams/${examId}/publish-results`, { published: true });
  assert.equal(release.status, 200, JSON.stringify(release.json));

  // AI 服务异常：保留人工评分，不得把失败当成 0 分发布。
  const failedExam = await teacherApi<{ id: number }>('POST', '/teacher/exams', { title: 'AI 失败回退' });
  const failedWritten = await teacherApi<Detail>('PUT', `/teacher/exams/${failedExam.json.id}/questions`, {
    sections: [],
    questions: [{
      type: 'short', stemHtml: '<p>AI_FAIL 请说明算法的有穷性。</p>', score: 10,
      options: [], answer: { kind: 'reference', text: '算法必须在有穷步内结束。' }, needsManual: true,
    }],
  });
  const failedQuestionId = failedWritten.json.questions[0].id;
  await teacherApi('POST', `/teacher/exams/${failedExam.json.id}/publish`, { audience: { type: 'classes', classIds: [selected!.id] } });
  const failedPage = await studentApi<{ submission: { id: number } }>('GET', `/student/exams/${failedExam.json.id}`);
  await studentApi('PUT', `/student/submissions/${failedPage.json.submission.id}/draft`, {
    answers: { [failedQuestionId]: { text: '算法必须在有限步内结束，并且每一步都有明确含义。' } },
  });
  await studentApi('POST', `/student/submissions/${failedPage.json.submission.id}/submit`);
  let failedList: Array<{ id: number; status: string; needsReview: number; aiGraded: number }> = [];
  for (let i = 0; i < 100; i += 1) {
    const rows = await teacherApi<typeof failedList>('GET', `/teacher/exams/${failedExam.json.id}/submissions`);
    failedList = rows.json;
    if (failedList[0]?.status === 'graded') break;
    await delay(150);
  }
  assert.equal(failedList[0]?.status, 'graded');
  assert.equal(failedList[0].needsReview, 1, 'AI 失败时必须保留人工评分');
  assert.equal(failedList[0].aiGraded, 0);
  const failedDetail = await teacherApi<SubmissionDetail>('GET', `/teacher/submissions/${failedList[0].id}`);
  assert.equal(failedDetail.json.answers[0].finalScore, null);
  assert.ok(failedDetail.json.answers[0].autoDetail?.aiError?.includes('mock ai unavailable'));

  console.log('AI 初评回归通过：客观题自动定分；简答 / 主观填空 / 无测试点代码 AI 初评并标注；AI 异常回退人工；AI 分数可发布。');
} finally {
  app.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    if (app.exitCode != null) return resolve();
    const timer = setTimeout(() => {
      try { app.kill('SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 3000);
    app.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  MOCK.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
