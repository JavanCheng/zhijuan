// 教师 AI 配置：加密保存 API Key，并对外提供统一的模型调用入口。
// 其他功能只需要 callTeacherModel(teacherId, messages)，不必关心地址与密钥。
// 当前 AI 试卷录入与主观题初评都通过这一入口；新增 AI 功能不要绕过它。
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { get, nowIso, run } from './db.ts';
import { cookieSecret } from './auth.ts';
import type { AiConfigPublic, AiProtocol, AiTestResult } from '../shared/ai.ts';
import { AI_PROTOCOL_IDS, aiRequestUrl, isDeepSeekThinkingModel } from '../shared/ai.ts';

export class AiConfigError extends Error {
  status = 400;
}

interface AiConfigRow {
  teacher_id: number;
  protocol: AiProtocol;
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
  protocol: AiProtocol;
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
  /** DeepSeek 官方思考模型可显式关闭思考；其他模型会忽略此参数。 */
  thinking?: 'enabled' | 'disabled';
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
  if (!AI_PROTOCOL_IDS.includes(input.protocol)) throw new AiConfigError('请选择协议类型');
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = input.model.trim();
  const apiKey = input.apiKey.trim();
  if (!model) throw new AiConfigError('请填写模型名称');
  if (!apiKey) throw new AiConfigError('请填写 API Key');
  return { protocol: input.protocol, baseUrl, model, apiKey };
}

function loadRow(teacherId: number): AiConfigRow | null {
  return get<AiConfigRow>('SELECT * FROM teacher_ai_configs WHERE teacher_id = ?', teacherId) ?? null;
}

function rowToResolved(row: AiConfigRow): AiResolvedConfig {
  return {
    protocol: row.protocol,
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
    protocol: row.protocol,
    baseUrl: row.base_url,
    model: row.model,
    requestUrl: aiRequestUrl(row.protocol, row.base_url, row.model),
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
  input: { protocol: AiProtocol; baseUrl: string; model: string; apiKey?: string },
): AiConfigPublic {
  const existing = loadRow(teacherId);
  const apiKey = input.apiKey?.trim() || (existing ? decryptSecret(existing.api_key_cipher) : '');
  const config = buildAiConfig({
    protocol: input.protocol,
    baseUrl: input.baseUrl,
    model: input.model,
    apiKey,
  });
  const ts = nowIso();
  run(
    `INSERT INTO teacher_ai_configs
       (teacher_id, provider, protocol, base_url, model, api_key_cipher, api_key_hint, created_at, updated_at,
        last_test_at, last_test_ok, last_test_message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
     ON CONFLICT(teacher_id) DO UPDATE SET
       provider = 'custom',
       protocol = excluded.protocol,
       base_url = excluded.base_url,
       model = excluded.model,
       api_key_cipher = excluded.api_key_cipher,
       api_key_hint = excluded.api_key_hint,
       updated_at = excluded.updated_at,
       last_test_at = NULL,
       last_test_ok = NULL,
       last_test_message = NULL`,
    teacherId,
    'custom',
    config.protocol,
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

function openAiResponsesText(json: unknown): string {
  const direct = (json as { output_text?: unknown }).output_text;
  if (typeof direct === 'string') return direct;
  const output = (json as { output?: unknown })?.output;
  if (!Array.isArray(output)) return '';
  return output
    .flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const content = (item as { content?: unknown }).content;
      if (!Array.isArray(content)) return [];
      return content.map((part) =>
        part && typeof part === 'object' && (part as { type?: unknown }).type === 'output_text' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : '',
      );
    })
    .join('');
}

function openAiText(json: unknown): string {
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

function anthropicText(json: unknown): string {
  const content = (json as { content?: unknown })?.content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
    .join('');
}

function geminiText(json: unknown): string {
  const parts = (json as { candidates?: Array<{ content?: { parts?: unknown } }> })?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
    .join('');
}

function textOf(json: unknown, protocol: AiProtocol): string {
  if (protocol === 'anthropic') return anthropicText(json);
  if (protocol === 'gemini') return geminiText(json);
  if (protocol === 'openai-responses') return openAiResponsesText(json);
  return openAiText(json);
}

function usageOf(json: unknown, protocol: AiProtocol): unknown {
  if (protocol === 'anthropic') return (json as { usage?: unknown }).usage;
  if (protocol === 'gemini') return (json as { usageMetadata?: unknown }).usageMetadata;
  return (json as { usage?: unknown }).usage;
}

interface ProviderRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function buildProviderRequest(
  config: AiResolvedConfig,
  messages: AiChatMessage[],
  options: AiChatOptions,
): ProviderRequest {
  const url = aiRequestUrl(config.protocol, config.baseUrl, config.model);
  if (config.protocol === 'openai-responses') {
    const instructions = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
    const input = messages.filter((message) => message.role !== 'system');
    if (!input.length) throw new AiConfigError('至少需要一条用户消息');
    return {
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: {
        model: config.model,
        input: input.map((message) => ({ role: message.role, content: message.content })),
        ...(instructions ? { instructions } : {}),
        ...(options.temperature != null ? { temperature: options.temperature } : {}),
        ...(options.maxTokens != null ? { max_output_tokens: options.maxTokens } : {}),
      },
    };
  }

  if (config.protocol === 'anthropic') {
    const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
    const contents = messages.filter((message) => message.role !== 'system');
    if (!contents.length) throw new AiConfigError('至少需要一条用户消息');
    return {
      url,
      headers: {
        'content-type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: {
        model: config.model,
        max_tokens: options.maxTokens ?? 2048,
        ...(system ? { system } : {}),
        messages: contents.map((message) => ({ role: message.role, content: message.content })),
        ...(options.temperature != null ? { temperature: options.temperature } : {}),
      },
    };
  }

  if (config.protocol === 'gemini') {
    const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
    const contents = messages.filter((message) => message.role !== 'system');
    if (!contents.length) throw new AiConfigError('至少需要一条用户消息');
    const generationConfig = {
      ...(options.temperature != null ? { temperature: options.temperature } : {}),
      ...(options.maxTokens != null ? { maxOutputTokens: options.maxTokens } : {}),
    };
    return {
      url,
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': config.apiKey,
      },
      body: {
        contents: contents.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: message.content }],
        })),
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
      },
    };
  }

  return {
    url,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.apiKey}`,
    },
    body: {
      model: config.model,
      messages,
      stream: false,
      ...(options.thinking && isDeepSeekThinkingModel(config.protocol, config.baseUrl, config.model)
        ? { thinking: { type: options.thinking } }
        : {}),
      ...(options.temperature != null ? { temperature: options.temperature } : {}),
      ...(options.maxTokens != null ? { max_tokens: options.maxTokens } : {}),
    },
  };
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
    const request = buildProviderRequest(config, messages, options);
    const res = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new AiConfigError(responseError(res.status, text));
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AiConfigError('接口返回的不是 JSON，请确认协议类型和地址是否匹配');
    }
    const content = textOf(json, config.protocol).trim();
    if (!content) {
      const blocked = (json as { promptFeedback?: { blockReason?: unknown } }).promptFeedback?.blockReason;
      const choice = (json as {
        choices?: Array<{ finish_reason?: unknown; message?: { reasoning_content?: unknown } }>;
      }).choices?.[0];
      const hasReasoning = typeof choice?.message?.reasoning_content === 'string' && Boolean(choice.message.reasoning_content.trim());
      if (hasReasoning) {
        throw new AiConfigError('模型只返回了思考内容，没有输出最终答案，请重试或关闭模型的思考模式');
      }
      if (choice?.finish_reason === 'length') {
        throw new AiConfigError('模型输出达到长度上限，请缩小试卷规模或提高模型输出上限');
      }
      throw new AiConfigError(typeof blocked === 'string' ? `模型服务拒绝了这个请求：${blocked}` : '模型服务返回了空内容，请检查模型名称是否可用');
    }
    return { text: content, usage: usageOf(json, config.protocol) };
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
  return a.protocol === b.protocol && a.baseUrl === b.baseUrl && a.model === b.model && a.apiKey === b.apiKey;
}
