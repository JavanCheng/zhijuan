// 教师自有的 OpenAI 兼容模型服务配置。
// 服务商只用于快速填充地址和模型名，实际请求统一走 /chat/completions。
export type AiProvider = 'deepseek' | 'openai' | 'qwen' | 'moonshot' | 'zhipu' | 'siliconflow' | 'custom';

export interface AiProviderPreset {
  id: AiProvider;
  label: string;
  baseUrl: string;
  model: string;
  models: string[];
  note?: string;
}

export const AI_PROVIDERS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o4-mini'],
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen3-235b-a22b'],
    note: '使用 DashScope 的 OpenAI 兼容模式',
  },
  {
    id: 'moonshot',
    label: '月之暗面 Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-air', 'glm-4-plus'],
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen3-8B',
    models: ['Qwen/Qwen3-8B', 'Qwen/Qwen3-32B', 'deepseek-ai/DeepSeek-V3'],
  },
  {
    id: 'custom',
    label: '自定义 / 本地模型',
    baseUrl: '',
    model: '',
    models: [],
    note: '任何兼容 OpenAI Chat Completions 的服务，例如 Ollama、vLLM 或学校自建网关',
  },
];

export const AI_PROVIDER_IDS = AI_PROVIDERS.map((provider) => provider.id) as [AiProvider, ...AiProvider[]];

export function aiProviderPreset(provider: AiProvider): AiProviderPreset {
  return AI_PROVIDERS.find((item) => item.id === provider) ?? AI_PROVIDERS[AI_PROVIDERS.length - 1];
}

/** 拼接最终的 Chat Completions 地址；用户填到 /v1 或完整地址都可以。 */
export function aiChatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export interface AiConfigPublic {
  provider: AiProvider;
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
