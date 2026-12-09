import { useEffect, useState } from 'react';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Input,
  Select,
  Skeleton,
  Space,
  Tooltip,
} from 'antd';
import {
  CheckCircleOutlined,
  DeleteOutlined,
  KeyOutlined,
  LinkOutlined,
  QuestionCircleOutlined,
  RobotOutlined,
  SaveOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { api, del, post, put } from '../../api';
import { AI_PROTOCOLS, aiProtocolMeta, type AiConfigPublic, type AiProtocol, type AiTestResult } from '../../../shared/ai';
import { formatDate } from '../../format';
import { Page, PageHeader, Pill } from '../../ui';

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
  const [protocol, setProtocol] = useState<AiProtocol>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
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
          setProtocol(result.config.protocol);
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

  const protocolMeta = aiProtocolMeta(protocol);

  async function save() {
    if (saving || testing) return;
    const invalid = validateForm(baseUrl, model, apiKey, Boolean(config?.hasApiKey));
    if (invalid) { setError(invalid); return; }
    setSaving(true);
    setError('');
    try {
      const result = await put<{ config: AiConfigPublic }>('/api/teacher/ai/config', {
        protocol,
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
        protocol,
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
          setProtocol('openai');
          setBaseUrl('');
          setModel('');
          void message.success('AI 配置已清除');
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '清除失败，请重试。');
        }
      },
    });
  }

  const configured = Boolean(config);
  const lastTestOk = config?.lastTestOk;
  const protocolExamples = (
    <div className="grid max-w-[340px] gap-2">
      {AI_PROTOCOLS.map((item) => (
        <div key={item.id}>
          <div className="text-[12px] font-medium">{item.label}</div>
          <div className="font-mono text-[11px] opacity-80">{item.exampleBaseUrl}</div>
        </div>
      ))}
    </div>
  );

  return (
    <Page className="teacher-ai-page">
      <PageHeader
        title="AI 设置"
        subtitle="填写你的模型服务信息，保存后即可在教师端使用 AI 功能。"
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
        <Card title="模型服务">
          {loading ? <Skeleton active paragraph={{ rows: 7 }} /> : (
            <div className="grid gap-4">
              <label className="grid gap-1.5">
                <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ui-primary">
                  协议类型
                  <Tooltip title={protocolExamples} placement="right" trigger={['hover', 'focus']}>
                    <QuestionCircleOutlined
                      tabIndex={0}
                      role="img"
                      aria-label="查看各协议的示例地址"
                      className="cursor-help text-[13px] text-ui-tertiary"
                    />
                  </Tooltip>
                </span>
                <Select
                  value={protocol}
                  onChange={(value) => { setProtocol(value); setTestResult(null); }}
                  options={AI_PROTOCOLS.map((item) => ({ value: item.id, label: item.label }))}
                />
                <span className="text-[11.5px] leading-5 text-ui-tertiary">
                  示例地址：<code className="[overflow-wrap:anywhere]">{protocolMeta.exampleBaseUrl}</code>
                </span>
              </label>

              <label className="grid gap-1.5">
                <span className="text-[12.5px] font-medium text-ui-primary">API 地址</span>
                <Input
                  value={baseUrl}
                  onChange={(event) => { setBaseUrl(event.target.value); setTestResult(null); }}
                  prefix={<LinkOutlined className="text-ui-tertiary" />}
                  placeholder={protocolMeta.baseUrlPlaceholder}
                  spellCheck={false}
                  autoComplete="off"
                />
                <span className="text-[11.5px] leading-5 text-ui-tertiary">
                  {protocol === 'openai'
                    ? '填到 /v1 即可，系统会自动补 /chat/completions。'
                    : protocol === 'openai-responses'
                      ? '填到 /v1 即可，系统会自动补 /responses。'
                      : protocol === 'anthropic'
                        ? '填到域名或 /v1 即可，系统会自动补 /v1/messages。'
                        : '填到域名或 /v1beta 即可，系统会自动补 generateContent 路径。'}
                </span>
              </label>

              <label className="grid gap-1.5">
                <span className="text-[12.5px] font-medium text-ui-primary">模型名称</span>
                <Input
                  value={model}
                  onChange={(event) => { setModel(event.target.value); setTestResult(null); }}
                  placeholder="模型名称"
                  spellCheck={false}
                  autoComplete="off"
                />
                <span className="text-[11.5px] leading-5 text-ui-tertiary">填写模型名称，具体以服务端接口要求为准。</span>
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
                <span className="text-[11.5px] leading-5 text-ui-tertiary">保存后只显示末四位。</span>
              </label>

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
                      {testResult.ok && !config ? <> · 保存后即可使用。</> : null}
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
                  <span className="text-ui-secondary">协议</span>
                  <span className="font-medium text-ui-primary">{aiProtocolMeta(config.protocol).label}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ui-secondary">模型</span>
                  <span className="max-w-[190px] truncate text-right font-medium text-ui-primary" title={config.model}>{config.model}</span>
                </div>
                <div className="grid gap-1">
                  <span className="text-ui-secondary">API 地址</span>
                  <span className="break-all text-ui-primary">{config.baseUrl}</span>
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
                <span>填写左侧信息并保存即可。</span>
              </div>
            )}
          </Card>
        </div>
      </div>
    </Page>
  );
}
