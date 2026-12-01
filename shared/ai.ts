// 教师自有的 OpenAI 兼容模型服务配置。
// 目前统一按自定义服务处理：教师自己填写地址、模型和 API Key。

/** 拼接最终的 Chat Completions 地址；用户填到 /v1 或完整地址都可以。 */
export function aiChatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export interface AiConfigPublic {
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
