// 教师自有的模型服务配置：接口地址、模型、API Key 与协议类型。
// 目前支持 OpenAI Chat Completions、Anthropic Messages、Google Gemini 三种协议。
export type AiProtocol = 'openai' | 'anthropic' | 'gemini';

export interface AiProtocolMeta {
  id: AiProtocol;
  label: string;
  hint: string;
  baseUrlPlaceholder: string;
}

export const AI_PROTOCOLS: AiProtocolMeta[] = [
  {
    id: 'openai',
    label: 'OpenAI 兼容',
    hint: '使用 /chat/completions 接口。',
    baseUrlPlaceholder: 'https://api.example.com/v1',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Messages',
    hint: '使用 /v1/messages 接口。',
    baseUrlPlaceholder: 'https://api.anthropic.com',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    hint: '使用 generateContent 接口。',
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com',
  },
];

export const AI_PROTOCOL_IDS = AI_PROTOCOLS.map((protocol) => protocol.id) as [AiProtocol, ...AiProtocol[]];

export function aiProtocolMeta(protocol: AiProtocol): AiProtocolMeta {
  return AI_PROTOCOLS.find((item) => item.id === protocol) ?? AI_PROTOCOLS[0];
}

/** 拼出最终请求地址；用户填到版本路径或直接填域名都可以。 */
export function aiRequestUrl(protocol: AiProtocol, baseUrl: string, model: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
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
