import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  App as AntApp,
  AutoComplete,
  Button,
  Card,
  Input,
  Select,
  Skeleton,
  Space,
} from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  KeyOutlined,
  LinkOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { api, del, post, put } from '../../api';
import {
  AI_PROVIDERS,
  aiChatCompletionsUrl,
  aiProviderPreset,
  type AiConfigPublic,
  type AiProvider,
  type AiTestResult,
} from '../../../shared/ai';
import { formatDate } from '../../format';
import { Page, PageHeader, Pill } from '../../ui';

function providerLabel(provider: AiProvider): string {
  return aiProviderPreset(provider).label;
}

function validateForm(baseUrl: string, model: string, apiKey: string, hasSavedKey: boolean): string | null {
  const value = baseUrl.trim();
  if (!value) return '请填写 API 地址。';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return 'API 地址只支持 http 或 https。';
    if (url.username || url.password) return 'API 地址里不能包含账号密码。';
  } catch {
    return 'API 地址不是合法的网址，请填写完整地址（含 https://）。';
  }
  if (!model.trim()) return '请填写模型名称。';
  if (!apiKey.trim() && !hasSavedKey) return '请填写 API Key。';
  return null;
}

export function TeacherAiSettings() {
  const { message, modal } = AntApp.useApp();
  const [config, setConfig] = useState<AiConfigPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [provider, setProvider] = useState<AiProvider>('deepseek');
  const [baseUrl, setBaseUrl] = useState(aiProviderPreset('deepseek').baseUrl);
  const [model, setModel] = useState(aiProviderPreset('deepseek').model);
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiTestResult | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const result = await api<{ config: AiConfigPublic | null }>('/api/teacher/ai/config');
        if (!active) return;
        setConfig(result.config);
        if (result.config) {
          setProvider(result.config.provider);
          setBaseUrl(result.config.baseUrl);
          setModel(result.config.model);
        }
      } catch (err) {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : '加载 AI 配置失败');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  const preset = aiProviderPreset(provider);
  const requestUrl = useMemo(() => {
    if (!baseUrl.trim()) return '';
    try {
      const url = new URL(baseUrl.trim());
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      return aiChatCompletionsUrl(baseUrl);
    } catch {
      return '';
    }
  }, [baseUrl]);

  function changeProvider(next: AiProvider) {
    const previous = aiProviderPreset(provider);
    const target = aiProviderPreset(next);
    setProvider(next);
    setError('');
    setTestResult(null);
    if (!baseUrl.trim() || baseUrl.trim() === previous.baseUrl) setBaseUrl(target.baseUrl);
    if (!model.trim() || model.trim() === previous.model || previous.models.includes(model.trim())) setModel(target.model);
  }

  async function save() {
    if (saving || testing) return;
    const invalid = validateForm(baseUrl, model, apiKey, Boolean(config?.hasApiKey));
    if (invalid) { setError(invalid); return; }
    setSaving(true);
    setError('');
    try {
      const result = await put<{ config: AiConfigPublic }>('/api/teacher/ai/config', {
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setConfig(result.config);
      setApiKey('');
      setTestResult(null);
      void message.success('AI 配置已保存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    if (saving || testing) return;
    const invalid = validateForm(baseUrl, model, apiKey, Boolean(config?.hasApiKey));
    if (invalid) { setError(invalid); return; }
    setTesting(true);
    setError('');
    setTestResult(null);
    try {
      const result = await post<{ result: AiTestResult; config: AiConfigPublic | null }>('/api/teacher/ai/test', {
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setTestResult(result.result);
      if (result.config) setConfig(result.config);
    } catch (err) {
      setError(err instanceof Error ? err.message : '测试连接失败，请重试。');
    } finally {
      setTesting(false);
    }
  }

  function clear() {
    modal.confirm({
      title: '清除 AI 配置？',
      content: '清除后，所有使用这份配置的 AI 功能都会停止工作；可以随时重新填写。',
      okText: '清除配置',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await del('/api/teacher/ai/config');
          setConfig(null);
          setApiKey('');
          setTestResult(null);
          setError('');
          setProvider('deepseek');
          setBaseUrl(aiProviderPreset('deepseek').baseUrl);
          setModel(aiProviderPreset('deepseek').model);
          void message.success('AI 配置已清除');
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '清除失败，请重试。');
        }
      },
    });
  }

  const configured = Boolean(config);
  const lastTestOk = config?.lastTestOk;

  return (
    <Page className="teacher-ai-page">
      <PageHeader
        title="AI 设置"
        subtitle="配置你自己的模型服务。保存后，教师端的 AI 能力会统一使用这份配置，不会使用其他教师的 Key。"
        extra={<Pill tone={configured ? 'green' : 'gray'}>{configured ? '已配置' : '未配置'}</Pill>}
      />

      {loadError ? (
        <Alert
          className="mb-4"
          type="error"
          showIcon
          title="加载 AI 配置失败"
          description={loadError}
          action={<Button size="small" onClick={() => window.location.reload()}>重新加载</Button>}
        />
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card title="模型服务" extra={<span className="text-[12px] text-ui-tertiary">OpenAI 兼容接口</span>}>
          {loading ? <Skeleton active paragraph={{ rows: 7 }} /> : (
            <div className="grid gap-4">
              <label className="grid gap-1.5">
                <span className="text-[12.5px] font-medium text-ui-primary">服务商</span>
                <Select
                  value={provider}
                  onChange={changeProvider}
                  options={AI_PROVIDERS.map((item) => ({ value: item.id, label: item.label }))}
                />
                <span className="text-[11.5px] leading-5 text-ui-tertiary">
                  {preset.note ?? '选择服务商会自动填入常用地址和模型，也可以按自己的网关修改。'}
                </span>
              </label>

              <label className="grid gap-1.5">
                <span className="text-[12.5px] font-medium text-ui-primary">API 地址</span>
                <Input
                  value={baseUrl}
                  onChange={(event) => { setBaseUrl(event.target.value); setTestResult(null); }}
                  prefix={<LinkOutlined className="text-ui-tertiary" />}
                  placeholder="https://api.deepseek.com/v1"
                  spellCheck={false}
                  autoComplete="off"
                />
                <span className="text-[11.5px] leading-5 text-ui-tertiary">
                  填到 <code>/v1</code> 这一层即可，系统会自动补全 <code>/chat/completions</code>；如果填的是完整地址也会直接使用。
                </span>
              </label>

              <label className="grid gap-1.5">
                <span className="text-[12.5px] font-medium text-ui-primary">模型名称</span>
                <AutoComplete
                  value={model}
                  onChange={(value) => { setModel(value); setTestResult(null); }}
                  options={preset.models.map((value) => ({ value }))}
                  placeholder="deepseek-chat"
                  filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
                />
                <span className="text-[11.5px] leading-5 text-ui-tertiary">以服务商控制台显示的模型 ID 为准，可以直接输入自定义模型。</span>
              </label>

              <label className="grid gap-1.5">
                <span className="flex flex-wrap items-center gap-2 text-[12.5px] font-medium text-ui-primary">
                  API Key
                  {config?.hasApiKey ? <Pill tone="blue">已保存 {config.apiKeyHint}</Pill> : null}
                </span>
                <Input.Password
                  value={apiKey}
                  onChange={(event) => { setApiKey(event.target.value); setTestResult(null); }}
                  prefix={<KeyOutlined className="text-ui-tertiary" />}
                  placeholder={config?.hasApiKey ? '留空表示不修改已保存的 Key' : 'sk-...'}
                  autoComplete="new-password"
                />
                <span className="text-[11.5px] leading-5 text-ui-tertiary">
                  Key 使用 AES-256-GCM 加密后保存在本机数据库，页面和接口都不会返回完整 Key。
                </span>
              </label>

              {requestUrl ? (
                <div className="rounded-lg bg-ui-subtle px-3 py-2 text-[11.5px] leading-5 text-ui-secondary">
                  实际请求地址：<code className="[overflow-wrap:anywhere]">{requestUrl}</code>
                </div>
              ) : null}

              {error ? <Alert type="error" showIcon title={error} /> : null}

              {testResult ? (
                <Alert
                  type={testResult.ok ? 'success' : 'error'}
                  showIcon
                  icon={testResult.ok ? <CheckCircleOutlined /> : undefined}
                  title={testResult.ok ? `连接成功（${testResult.latencyMs} ms）` : `连接失败（${testResult.latencyMs} ms）`}
                  description={
                    <span className="[overflow-wrap:anywhere]">
                      {testResult.message}
                      {testResult.reply ? <> · 模型回复：{testResult.reply}</> : null}
                      {testResult.ok && !config ? <> · 保存配置后即可供其他 AI 功能使用。</> : null}
                    </span>
                  }
                />
              ) : null}

              <Space wrap>
                <Button type="primary" icon={<SaveOutlined />} loading={saving} disabled={testing} onClick={() => void save()}>
                  保存配置
                </Button>
                <Button icon={<ThunderboltOutlined />} loading={testing} disabled={saving} onClick={() => void test()}>
                  测试连接
                </Button>
                {config ? <Button danger type="text" icon={<DeleteOutlined />} onClick={clear}>清除配置</Button> : null}
              </Space>
            </div>
          )}
        </Card>

        <div className="grid content-start gap-4">
          <Card title="当前状态" extra={config ? <Pill tone={lastTestOk === false ? 'red' : lastTestOk ? 'green' : 'gray'}>{lastTestOk === false ? '上次测试失败' : lastTestOk ? '连接正常' : '尚未测试'}</Pill> : null}>
            {loading ? <Skeleton active paragraph={{ rows: 4 }} /> : config ? (
              <div className="grid gap-3 text-[12.5px]">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ui-secondary">服务商</span>
                  <span className="font-medium text-ui-primary">{providerLabel(config.provider)}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ui-secondary">模型</span>
                  <span className="max-w-[190px] truncate text-right font-medium text-ui-primary" title={config.model}>{config.model}</span>
                </div>
                <div className="grid gap-1">
                  <span className="text-ui-secondary">API 地址</span>
                  <span className="break-all text-ui-primary">{config.baseUrl}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ui-secondary">API Key</span>
                  <span className="font-mono text-ui-primary">{config.apiKeyHint}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ui-secondary">最近保存</span>
                  <span className="text-ui-primary">{formatDate(config.updatedAt)}</span>
                </div>
                {config.lastTestAt ? (
                  <div className="grid gap-1 border-t border-ui-line pt-3">
                    <span className="text-ui-secondary">最近测试 {formatDate(config.lastTestAt)}</span>
                    <span className={config.lastTestOk ? 'text-[var(--ui-status-success-text)]' : 'text-[var(--ui-status-danger-text)]'}>
                      {config.lastTestMessage ?? '—'}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="grid gap-2 text-[12.5px] leading-6 text-ui-secondary">
                <span className="flex items-center gap-2 font-medium text-ui-primary"><RobotOutlined /> 还没有配置模型服务</span>
                <span>填写左侧地址、模型和 API Key，保存后即可在其他 AI 功能中使用。</span>
              </div>
            )}
          </Card>

          <Card title="安全与范围">
            <div className="grid gap-3 text-[12px] leading-6 text-ui-secondary">
              <div className="flex gap-2.5">
                <SafetyCertificateOutlined className="mt-0.5 text-[15px] text-[var(--ui-action-primary)]" />
                <span>API Key 加密存储，只对当前教师生效；管理员也看不到完整 Key。</span>
              </div>
              <div className="flex gap-2.5">
                <ApiOutlined className="mt-0.5 text-[15px] text-[var(--ui-action-primary)]" />
                <span>请求由本机服务端直接发往你填写的地址，不经过第三方中转。</span>
              </div>
              <div className="flex gap-2.5">
                <LinkOutlined className="mt-0.5 text-[15px] text-[var(--ui-action-primary)]" />
                <span>支持 DeepSeek、OpenAI、通义千问、Kimi、GLM 以及学校自建网关或本地模型。</span>
              </div>
            </div>
          </Card>
        </div>
      </div>

      <Card className="mt-4" title="配置会被谁使用">
        <div className="grid gap-3 text-[12.5px] leading-6 text-ui-secondary sm:grid-cols-3">
          <div className="rounded-lg border border-ui-line p-3.5">
            <div className="mb-1 font-medium text-ui-primary">统一入口</div>
            教师端的 AI 功能通过服务端的统一方法读取这份配置，不需要每个功能重复填写 Key。
          </div>
          <div className="rounded-lg border border-ui-line p-3.5">
            <div className="mb-1 font-medium text-ui-primary">按教师隔离</div>
            每位教师使用自己的服务商、模型和额度，互不影响；切换账号不会串用配置。
          </div>
          <div className="rounded-lg border border-ui-line p-3.5">
            <div className="mb-1 font-medium text-ui-primary">随时切换</div>
            修改服务商或模型并保存后，后续调用立即使用新配置；测试连接可以先验证是否可用。
          </div>
        </div>
      </Card>
    </Page>
  );
}
