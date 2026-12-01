// 教师 AI 配置：加密保存 API Key，并对外提供统一的模型调用入口。
// 其他功能只需要 callTeacherModel(teacherId, messages)，不必关心服务商与密钥。
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { get, nowIso, run } from './db.ts';
import { cookieSecret } from './auth.ts';
import type { AiConfigPublic, AiProvider, AiTestResult } from '../shared/ai.ts';
import { aiChatCompletionsUrl } from '../shared/ai.ts';

export class AiConfigError extends Error {
  status = 400;
}

interface AiConfigRow {
  teacher_id: number;
  provider: AiProvider;
  base_url: string;
  model: string;
  api_key_cipher: string;
  api_key_hint: string;
  created_at: string;
  updated_at: string;
  last_test_at: string | null;
  last_test_ok: number | null;
  last_test_message: string | null;
}

export interface AiResolvedConfig {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiChatOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface AiChatResult {
  text: string;
  usage: unknown;
}

const TEST_TIMEOUT_MS = 20_000;

function encryptionKey(): Buffer {
  return createHash('sha256').update(`zhijuan:teacher-ai:${cookieSecret()}`).digest();
}

function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
}

function decryptSecret(payload: string): string {
  const [version, iv, tag, data] = payload.split('.');
  if (version !== 'v1' || !iv || !tag || !data) throw new AiConfigError('API Key 保存格式异常，请重新填写');
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw new AiConfigError('API Key 无法解密，请重新填写');
  }
}

function keyHint(secret: string): string {
  const tail = secret.slice(-4);
  return tail.length === 4 ? `••••${tail}` : '••••';
}

export function normalizeBaseUrl(raw: string): string {
  const value = raw.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AiConfigError('API 地址不是合法的网址，请填写完整地址（含 https://）');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AiConfigError('API 地址只支持 http 或 https');
  if (url.username || url.password) throw new AiConfigError('API 地址里不能包含账号密码');
  if (url.search || url.hash) throw new AiConfigError('API 地址不要带查询参数或锚点');
  return value;
}

export function buildAiConfig(input: AiResolvedConfig): AiResolvedConfig {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = input.model.trim();
  const apiKey = input.apiKey.trim();
  if (!model) throw new AiConfigError('请填写模型名称');
  if (!apiKey) throw new AiConfigError('请填写 API Key');
  return { provider: input.provider, baseUrl, model, apiKey };
}

function loadRow(teacherId: number): AiConfigRow | null {
  return get<AiConfigRow>('SELECT * FROM teacher_ai_configs WHERE teacher_id = ?', teacherId) ?? null;
}

function rowToResolved(row: AiConfigRow): AiResolvedConfig {
  return {
    provider: row.provider,
    baseUrl: row.base_url,
    model: row.model,
    apiKey: decryptSecret(row.api_key_cipher),
  };
}

export function resolveAiConfig(teacherId: number): AiResolvedConfig | null {
  const row = loadRow(teacherId);
  return row ? rowToResolved(row) : null;
}

export function getPublicAiConfig(teacherId: number): AiConfigPublic | null {
  const row = loadRow(teacherId);
  if (!row) return null;
  return {
    provider: row.provider,
    baseUrl: row.base_url,
    model: row.model,
    requestUrl: aiChatCompletionsUrl(row.base_url),
    hasApiKey: true,
    apiKeyHint: row.api_key_hint,
    updatedAt: row.updated_at,
    lastTestAt: row.last_test_at,
    lastTestOk: row.last_test_ok == null ? null : !!row.last_test_ok,
    lastTestMessage: row.last_test_message,
  };
}

export function saveAiConfig(
  teacherId: number,
  input: { provider: AiProvider; baseUrl: string; model: string; apiKey?: string },
): AiConfigPublic {
  const existing = loadRow(teacherId);
  const apiKey = input.apiKey?.trim() || (existing ? decryptSecret(existing.api_key_cipher) : '');
  const config = buildAiConfig({
    provider: input.provider,
    baseUrl: input.baseUrl,
    model: input.model,
    apiKey,
  });
  const ts = nowIso();
  run(
    `INSERT INTO teacher_ai_configs
       (teacher_id, provider, base_url, model, api_key_cipher, api_key_hint, created_at, updated_at,
        last_test_at, last_test_ok, last_test_message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
     ON CONFLICT(teacher_id) DO UPDATE SET
       provider = excluded.provider,
       base_url = excluded.base_url,
       model = excluded.model,
       api_key_cipher = excluded.api_key_cipher,
       api_key_hint = excluded.api_key_hint,
       updated_at = excluded.updated_at,
       last_test_at = NULL,
       last_test_ok = NULL,
       last_test_message = NULL`,
    teacherId,
    config.provider,
    config.baseUrl,
    config.model,
    encryptSecret(config.apiKey),
    keyHint(config.apiKey),
    existing?.created_at ?? ts,
    ts,
  );
  return getPublicAiConfig(teacherId)!;
}

export function removeAiConfig(teacherId: number): void {
  run('DELETE FROM teacher_ai_configs WHERE teacher_id = ?', teacherId);
}

export function recordAiTest(teacherId: number, result: AiTestResult): void {
  run(
    'UPDATE teacher_ai_configs SET last_test_at = ?, last_test_ok = ?, last_test_message = ? WHERE teacher_id = ?',
    nowIso(),
    result.ok ? 1 : 0,
    result.message.slice(0, 500),
    teacherId,
  );
}

function responseError(status: number, body: string): string {
  try {
    const json = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
    const message = typeof json.error?.message === 'string' ? json.error.message : typeof json.message === 'string' ? json.message : '';
    if (message.trim()) return `模型服务返回 ${status}：${message.trim().slice(0, 240)}`;
  } catch {
    /* not JSON */
  }
  const compact = body.replace(/\s+/g, ' ').trim().slice(0, 200);
  return `模型服务返回 ${status}${compact ? `：${compact}` : ''}`;
}

function contentOf(json: unknown): string {
  const choices = (json as { choices?: Array<{ message?: { content?: unknown } }> })?.choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('');
  }
  return '';
}

async function requestChat(
  config: AiResolvedConfig,
  messages: AiChatMessage[],
  options: AiChatOptions,
): Promise<AiChatResult> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? TEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(aiChatCompletionsUrl(config.baseUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: false,
        ...(options.temperature != null ? { temperature: options.temperature } : {}),
        ...(options.maxTokens != null ? { max_tokens: options.maxTokens } : {}),
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new AiConfigError(responseError(res.status, text));
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AiConfigError('模型服务返回的不是 JSON，请确认地址指向 OpenAI 兼容接口');
    }
    const content = contentOf(json).trim();
    if (!content) throw new AiConfigError('模型服务返回了空内容，请检查模型名称是否可用');
    return { text: content, usage: (json as { usage?: unknown }).usage };
  } catch (error) {
    if (error instanceof AiConfigError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new AiConfigError(`请求超时（${Math.round(timeoutMs / 1000)} 秒），请检查地址、网络或代理`);
    }
    throw new AiConfigError('无法连接到模型服务，请检查 API 地址、网络或代理');
  } finally {
    clearTimeout(timer);
  }
}

export async function testAiConfig(config: AiResolvedConfig): Promise<AiTestResult> {
  const started = Date.now();
  try {
    const result = await requestChat(
      config,
      [{ role: 'user', content: '这是一次连接测试。请只回复：连接成功' }],
      { timeoutMs: TEST_TIMEOUT_MS },
    );
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: '连接成功，模型已返回内容',
      reply: result.text.slice(0, 200),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: error instanceof Error ? error.message : '连接失败',
    };
  }
}

/** 供其他 AI 功能统一调用；读取教师自己的配置，未配置时抛出可展示的错误。 */
export async function callTeacherModel(
  teacherId: number,
  messages: AiChatMessage[],
  options: AiChatOptions = {},
): Promise<AiChatResult> {
  const config = resolveAiConfig(teacherId);
  if (!config) throw new AiConfigError('请先在「AI 设置」中配置自己的模型服务');
  if (!messages.length) throw new AiConfigError('至少需要一条消息');
  return requestChat(config, messages, options);
}

export function sameAiConfig(a: AiResolvedConfig | null, b: AiResolvedConfig | null): boolean {
  if (!a || !b) return a === b;
  return a.provider === b.provider && a.baseUrl === b.baseUrl && a.model === b.model && a.apiKey === b.apiKey;
}
