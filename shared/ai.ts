// 教师自有的模型服务配置：接口地址、模型、API Key 与协议类型。
// 协议名称按各服务商的官方叫法，地址统一由前端提示示例。
export type AiProtocol = 'openai' | 'openai-responses' | 'anthropic' | 'gemini';

export interface AiProtocolMeta {
  id: AiProtocol;
  label: string;
  hint: string;
  exampleBaseUrl: string;
  baseUrlPlaceholder: string;
}

export const AI_PROTOCOLS: AiProtocolMeta[] = [
  {
    id: 'openai',
    label: 'OpenAI Chat Completions',
    hint: '使用 /chat/completions 接口。',
    exampleBaseUrl: 'https://api.openai.com/v1',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
  },
  {
    id: 'openai-responses',
    label: 'OpenAI Responses',
    hint: '使用 /responses 接口。',
    exampleBaseUrl: 'https://api.openai.com/v1',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Messages',
    hint: '使用 /v1/messages 接口。',
    exampleBaseUrl: 'https://api.anthropic.com',
    baseUrlPlaceholder: 'https://api.anthropic.com',
  },
  {
    id: 'gemini',
    label: 'Google Gemini GenerateContent',
    hint: '使用 generateContent 接口。',
    exampleBaseUrl: 'https://generativelanguage.googleapis.com',
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com',
  },
];

export const AI_PROTOCOL_IDS = AI_PROTOCOLS.map((protocol) => protocol.id) as [AiProtocol, ...AiProtocol[]];

/** AI 试卷录入一次最多可选择的文件和合计字节数；前端校验与后端限制共用同一口径。 */
export const AI_PAPER_MAX_FILES = 6;
export const AI_PAPER_MAX_BYTES = 50 * 1024 * 1024;

/**
 * DeepSeek 官方 deepseek-flash / deepseek-v4-pro 默认开启思考模式，会先输出 reasoning_content。
 * 结构化调用只需要 content；命中这个组合时才能安全地显式传 thinking。
 */
export function isDeepSeekThinkingModel(protocol: AiProtocol, baseUrl: string, model: string): boolean {
  if (protocol !== 'openai') return false;
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.deepseek.com'
      && ['deepseek-flash', 'deepseek-v4-pro'].includes(model.trim().toLowerCase());
  } catch {
    return false;
  }
}

export function aiProtocolMeta(protocol: AiProtocol): AiProtocolMeta {
  return AI_PROTOCOLS.find((item) => item.id === protocol) ?? AI_PROTOCOLS[0];
}

/** 拼出最终请求地址；用户填到版本路径或直接填域名都可以。 */
export function aiRequestUrl(protocol: AiProtocol, baseUrl: string, model: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (protocol === 'openai-responses') {
    if (/\/responses$/i.test(base)) return base;
    return `${base}/responses`;
  }
  if (protocol === 'anthropic') {
    if (/\/messages$/i.test(base)) return base;
    if (/\/v1$/i.test(base)) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  if (protocol === 'gemini') {
    const modelName = model.trim().replace(/^models\//i, '');
    if (/\/models$/i.test(base)) return `${base}/${encodeURIComponent(modelName)}:generateContent`;
    const root = /\/(v1beta|v1)$/i.test(base) ? base : `${base}/v1beta`;
    return `${root}/models/${encodeURIComponent(modelName)}:generateContent`;
  }
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export interface AiConfigPublic {
  protocol: AiProtocol;
  baseUrl: string;
  model: string;
  requestUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string;
  updatedAt: string;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
}

export interface AiTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  reply?: string;
}
