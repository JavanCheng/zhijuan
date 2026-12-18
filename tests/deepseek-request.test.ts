import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepSeekThinkingModel } from '../shared/ai.ts';

test('DeepSeek 官方思考模型会被识别为需要显式关闭思考', () => {
  assert.equal(isDeepSeekThinkingModel('openai', 'https://api.deepseek.com', 'deepseek-flash'), true);
  assert.equal(isDeepSeekThinkingModel('openai', 'https://api.deepseek.com/v1', 'deepseek-v4-pro'), true);
  assert.equal(isDeepSeekThinkingModel('openai', 'https://example.com', 'deepseek-flash'), false);
  assert.equal(isDeepSeekThinkingModel('openai', 'https://api.deepseek.com', 'deepseek-chat'), false);
  assert.equal(isDeepSeekThinkingModel('anthropic', 'https://api.deepseek.com', 'deepseek-flash'), false);
});
