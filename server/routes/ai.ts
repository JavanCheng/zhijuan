import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, HttpError, requireTeacher } from '../http.ts';
import {
  AiConfigError,
  buildAiConfig,
  getPublicAiConfig,
  recordAiTest,
  removeAiConfig,
  resolveAiConfig,
  sameAiConfig,
  saveAiConfig,
  testAiConfig,
  type AiResolvedConfig,
} from '../ai.ts';
import { AI_PROVIDER_IDS } from '../../shared/ai.ts';

const providerSchema = z.enum(AI_PROVIDER_IDS);

const saveSchema = z.object({
  provider: providerSchema,
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1).max(120),
  apiKey: z.string().trim().max(500).optional(),
});

const testSchema = z.object({
  provider: providerSchema.optional(),
  baseUrl: z.string().trim().max(500).optional(),
  model: z.string().trim().max(120).optional(),
  apiKey: z.string().trim().max(500).optional(),
});

function safeAuditShape(config: { provider: string; baseUrl: string; model: string } | null) {
  if (!config) return null;
  return { provider: config.provider, baseUrl: config.baseUrl, model: config.model };
}

export async function aiRoutes(app: FastifyInstance): Promise<void> {
  app.get('/teacher/ai/config', async (req) => {
    const user = requireTeacher(req);
    return { config: getPublicAiConfig(user.id) };
  });

  app.put('/teacher/ai/config', async (req) => {
    const user = requireTeacher(req);
    const body = saveSchema.safeParse(req.body);
    if (!body.success) throw new HttpError(400, '请填写完整的 AI 配置');
    const before = getPublicAiConfig(user.id);
    let config;
    try {
      config = saveAiConfig(user.id, body.data);
    } catch (error) {
      if (error instanceof AiConfigError) throw new HttpError(error.status, error.message);
      throw error;
    }
    audit(user.id, 'ai_config', user.id, 'update_ai_config', safeAuditShape(before), {
      provider: config.provider,
      baseUrl: config.baseUrl,
      model: config.model,
      keyHint: config.apiKeyHint,
    });
    return { config };
  });

  app.post('/teacher/ai/test', async (req) => {
    const user = requireTeacher(req);
    const body = testSchema.safeParse(req.body ?? {});
    if (!body.success) throw new HttpError(400, 'AI 配置参数不合法');
    let stored: AiResolvedConfig | null;
    try {
      stored = resolveAiConfig(user.id);
    } catch (error) {
      if (error instanceof AiConfigError) throw new HttpError(error.status, error.message);
      throw error;
    }
    const draft = body.data;
    const hasDraft = Boolean(draft.provider || draft.baseUrl || draft.model || draft.apiKey);
    if (!hasDraft && !stored) throw new HttpError(400, '请先填写并保存 AI 配置');
    let config: AiResolvedConfig;
    try {
      config = buildAiConfig({
        provider: draft.provider ?? stored?.provider ?? 'custom',
        baseUrl: draft.baseUrl ?? stored?.baseUrl ?? '',
        model: draft.model ?? stored?.model ?? '',
        apiKey: draft.apiKey || stored?.apiKey || '',
      });
    } catch (error) {
      if (error instanceof AiConfigError) throw new HttpError(error.status, error.message);
      throw error;
    }
    const result = await testAiConfig(config);
    if (stored && sameAiConfig(config, stored)) recordAiTest(user.id, result);
    return { result, config: getPublicAiConfig(user.id) };
  });

  app.delete('/teacher/ai/config', async (req) => {
    const user = requireTeacher(req);
    const before = getPublicAiConfig(user.id);
    if (before) {
      removeAiConfig(user.id);
      audit(user.id, 'ai_config', user.id, 'delete_ai_config', {
        provider: before.provider,
        baseUrl: before.baseUrl,
        model: before.model,
      }, null);
    }
    return { ok: true };
  });
}
