// AI 配置自检：临时库 + 本地 mock 模型服务，不访问外网。
// 覆盖：保存、加密落库、连接测试、错误 Key、按教师隔离、清除。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureDemoTeacher } from './lib/teacher-session.mjs';

const PORT = 8796;
const MOCK_PORT = 8802;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zhijuan-ai-'));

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

const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const fail = (status, message) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message } }));
    };
    if (req.method !== 'POST') return fail(404, 'not found');
    let payload = {};
    try { payload = JSON.parse(body); } catch { /* ignore */ }

    if (req.url.endsWith('/chat/completions')) {
      if (req.headers.authorization !== 'Bearer sk-test-secret') return fail(401, 'invalid api key');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: payload.model ?? 'mock-model',
        choices: [{ index: 0, message: { role: 'assistant', content: '连接成功' } }],
        usage: { total_tokens: 12 },
      }));
      return;
    }

    if (req.url.endsWith('/responses')) {
      if (req.headers.authorization !== 'Bearer sk-test-secret') return fail(401, 'invalid api key');
      if (!Array.isArray(payload.input)) return fail(400, 'bad responses request');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'resp_mock',
        object: 'response',
        output: [{
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '连接成功' }],
        }],
        usage: { input_tokens: 8, output_tokens: 4 },
      }));
      return;
    }

    if (req.url === '/v1/messages') {
      if (req.headers['x-api-key'] !== 'sk-ant-secret') return fail(401, 'invalid x-api-key');
      if (!(payload.max_tokens > 0) || !Array.isArray(payload.messages)) return fail(400, 'bad anthropic request');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_mock',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: '连接成功' }],
        usage: { input_tokens: 8, output_tokens: 4 },
      }));
      return;
    }

    if (req.url.startsWith('/v1beta/models/') && req.url.endsWith(':generateContent')) {
      if (req.headers['x-goog-api-key'] !== 'sk-gem-secret') return fail(401, 'invalid api key');
      if (!Array.isArray(payload.contents)) return fail(400, 'bad gemini request');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: '连接成功' }] } }],
        usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4, totalTokenCount: 12 },
      }));
      return;
    }

    return fail(404, 'not found');
  });
});
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve));

const app = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR },
  stdio: ['ignore', 'pipe', 'pipe'],
});
app.stdout.on('data', () => {});
app.stderr.on('data', (data) => process.env.AI_CHECK_VERBOSE && process.stderr.write(data));

async function waitReady() {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('server did not start');
}

let cookie = '';
async function api(method, url, body) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}/api${url}`, { method, headers, body: payload });
  for (const item of res.headers.getSetCookie?.() ?? []) {
    if (item.startsWith('sid=')) cookie = item.split(';')[0];
  }
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
}

try {
  await waitReady();
  const teacher = await ensureDemoTeacher(BASE);
  await api('POST', '/auth/teacher/login', { username: teacher.phone, password: teacher.password });

  let res = await api('GET', '/teacher/ai/config');
  check('初始没有配置', res.status === 200 && res.json.config === null);

  res = await api('PUT', '/teacher/ai/config', {
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1/`,
    model: 'mock-model',
    apiKey: 'sk-test-secret',
  });
  check('保存配置并返回 Key 提示', res.status === 200 && res.json.config?.apiKeyHint === '••••cret');
  check('接口不回传完整 Key', !JSON.stringify(res.json).includes('sk-test-secret'));
  check('请求地址自动补全', res.json.config?.requestUrl === `http://127.0.0.1:${MOCK_PORT}/v1/chat/completions`);

  const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
  const row = db.prepare('SELECT api_key_cipher, api_key_hint FROM teacher_ai_configs WHERE teacher_id = ?').get(teacher.id);
  db.close();
  check('Key 加密落库', !!row && row.api_key_cipher.startsWith('v1.') && row.api_key_cipher !== 'sk-test-secret' && row.api_key_hint === '••••cret');

  res = await api('POST', '/teacher/ai/test', {
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
    model: 'mock-model',
    apiKey: 'sk-test-secret',
  });
  check('测试连接成功', res.status === 200 && res.json.result?.ok === true && res.json.result?.reply === '连接成功');

  res = await api('GET', '/teacher/ai/config');
  check('测试状态已记录', res.json.config?.lastTestOk === true && Boolean(res.json.config?.lastTestAt));

  res = await api('PUT', '/teacher/ai/config', {
    protocol: 'openai-responses',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
    model: 'gpt-test',
    apiKey: 'sk-test-secret',
  });
  check('OpenAI Responses 地址补全', res.json.config?.requestUrl === `http://127.0.0.1:${MOCK_PORT}/v1/responses`, res.json.config?.requestUrl);
  res = await api('POST', '/teacher/ai/test', {});
  check('OpenAI Responses 连接成功', res.json.result?.ok === true && res.json.result?.reply === '连接成功', res.json.result?.message);

  res = await api('PUT', '/teacher/ai/config', {
    protocol: 'anthropic',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}`,
    model: 'claude-test',
    apiKey: 'sk-ant-secret',
  });
  check('Anthropic 地址补全', res.json.config?.requestUrl === `http://127.0.0.1:${MOCK_PORT}/v1/messages`, res.json.config?.requestUrl);
  res = await api('POST', '/teacher/ai/test', {});
  check('Anthropic 连接成功', res.json.result?.ok === true && res.json.result?.reply === '连接成功', res.json.result?.message);

  res = await api('PUT', '/teacher/ai/config', {
    protocol: 'gemini',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}`,
    model: 'gemini-test',
    apiKey: 'sk-gem-secret',
  });
  check('Gemini 地址补全', res.json.config?.requestUrl === `http://127.0.0.1:${MOCK_PORT}/v1beta/models/gemini-test:generateContent`, res.json.config?.requestUrl);
  res = await api('POST', '/teacher/ai/test', {});
  check('Gemini 连接成功', res.json.result?.ok === true && res.json.result?.reply === '连接成功', res.json.result?.message);

  res = await api('PUT', '/teacher/ai/config', {
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
    model: 'mock-model',
    apiKey: 'sk-wrong-secret',
  });
  check('换 Key 后清空旧测试状态', res.json.config?.lastTestOk === null);

  res = await api('POST', '/teacher/ai/test', {});
  check('错误 Key 返回可读错误', res.json.result?.ok === false && res.json.result?.message.includes('401'), res.json.result?.message);

  res = await api('PUT', '/teacher/ai/config', { protocol: 'openai', baseUrl: 'not-a-url', model: 'x', apiKey: 'y' });
  check('非法地址被拒绝', res.status === 400);

  // 第二位教师：自己的配置为空
  cookie = '';
  await api('POST', '/auth/admin/login', { username: 'admin', password: 'yby19980523' });
  const second = await api('POST', '/admin/teachers', { name: 'AI 隔离测试', phone: '13900000001' });
  await api('POST', `/admin/teachers/${second.json.id}/reset-password`);
  cookie = '';
  await api('POST', '/auth/teacher/login', { username: '13900000001', password: '13900000001' });
  res = await api('GET', '/teacher/ai/config');
  check('另一位教师看不到配置', res.json.config === null);

  cookie = '';
  await api('POST', '/auth/teacher/login', { username: teacher.phone, password: teacher.password });
  res = await api('DELETE', '/teacher/ai/config');
  check('清除配置', res.status === 200);
  res = await api('GET', '/teacher/ai/config');
  check('清除后为空', res.json.config === null);
  res = await api('POST', '/teacher/ai/test', {});
  check('未配置时测试返回 400', res.status === 400);
} catch (error) {
  failed += 1;
  console.error('\n✗ AI 配置自检失败：', error.message);
  process.exitCode = 1;
} finally {
  app.kill('SIGTERM');
  mock.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  if (failed) process.exitCode = 1;
}
