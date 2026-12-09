import { useEffect, useState, type ReactNode } from 'react';
import { Alert, App as AntApp, Button, Input, Segmented, Spin, Upload } from 'antd';
import type { UploadProps } from 'antd';
import {
  CopyOutlined,
  FileWordOutlined,
  DownloadOutlined,
  FormOutlined,
  InboxOutlined,
  PaperClipOutlined,
  RobotOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import type { ImportResult } from '../../../shared/types';
import type { AiConfigPublic } from '../../../shared/ai';
import { api, post } from '../../api';
import { Pill } from '../../ui';

type ImportMode = 'standard' | 'split' | 'ai';

function SelectedFile({ file, onRemove }: { file: File; onRemove: () => void }) {
  return (
    <div className="question-import-file">
      <PaperClipOutlined aria-hidden />
      <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
      <Button type="link" size="small" className="!px-0" onClick={onRemove}>移除</Button>
    </div>
  );
}

const MODES: Array<{ value: ImportMode; title: string; description: string; icon: ReactNode }> = [
  { value: 'standard', title: '标准试卷', description: '题目和答案在同一份 Word', icon: <FileWordOutlined /> },
  { value: 'split', title: '题目、答案分开', description: '两份 Word，分别上传', icon: <CopyOutlined /> },
  { value: 'ai', title: 'AI 智能录入', description: '粘贴文本或上传文件', icon: <RobotOutlined /> },
];

export function QuestionImportPanel({
  examId,
  hasQuestions,
  aiConfig,
  aiConfigLoaded,
  resetKey,
  onPreview,
  onManual,
  onAiSettings,
}: {
  examId: number;
  hasQuestions: boolean;
  aiConfig: AiConfigPublic | null;
  aiConfigLoaded: boolean;
  resetKey: number;
  onPreview: (result: ImportResult) => void;
  onManual: () => void;
  onAiSettings: () => void;
}) {
  const { message } = AntApp.useApp();
  const [mode, setMode] = useState<ImportMode | null>(null);
  const [files, setFiles] = useState<Partial<Record<'paper' | 'answer', File>>>({});
  const [importing, setImporting] = useState(false);
  const [aiMode, setAiMode] = useState<'text' | 'file'>('text');
  const [aiText, setAiText] = useState('');
  const [aiFile, setAiFile] = useState<File | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');

  useEffect(() => {
    setMode(null);
    setFiles({});
    setAiMode('text');
    setAiText('');
    setAiFile(null);
    setAiError('');
  }, [resetKey]);

  function uploadProps(role: 'paper' | 'answer'): UploadProps {
    const file = files[role];
    return {
      accept: '.docx',
      maxCount: 1,
      fileList: file ? [{ uid: role, name: file.name, status: 'done' }] : [],
      showUploadList: false,
      disabled: importing,
      beforeUpload: (next) => {
        if (!/\.docx$/i.test(next.name)) {
          void message.warning('请选择 .docx 文件');
          return Upload.LIST_IGNORE;
        }
        setFiles((current) => ({ ...current, [role]: next }));
        return false;
      },
      onRemove: () => setFiles((current) => ({ ...current, [role]: undefined })),
    };
  }

  async function submitFiles(includeAnswer: boolean) {
    if (!files.paper || importing) return;
    const form = new FormData();
    form.append('paper', files.paper);
    if (includeAnswer && files.answer) form.append('answer', files.answer);
    setImporting(true);
    try {
      onPreview(await api<ImportResult>(`/api/teacher/exams/${examId}/import`, { method: 'POST', body: form }));
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '解析失败');
    } finally {
      setImporting(false);
    }
  }

  async function importSample() {
    if (importing) return;
    setImporting(true);
    try {
      onPreview(await post<ImportResult>(`/api/teacher/exams/${examId}/import`, { sample: true }));
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '示例解析失败');
    } finally {
      setImporting(false);
    }
  }

  function aiUploadProps(): UploadProps {
    return {
      accept: '.docx,.txt,.md',
      maxCount: 1,
      fileList: aiFile ? [{ uid: 'ai-paper', name: aiFile.name, status: 'done' }] : [],
      showUploadList: false,
      disabled: aiLoading,
      beforeUpload: (next) => {
        if (!/\.(docx|txt|md)$/i.test(next.name)) {
          void message.warning('AI 录入支持 .docx、.txt、.md');
          return Upload.LIST_IGNORE;
        }
        if (next.size > 20 * 1024 * 1024) {
          void message.warning('文件不能超过 20MB');
          return Upload.LIST_IGNORE;
        }
        setAiFile(next);
        setAiError('');
        return false;
      },
      onRemove: () => setAiFile(null),
    };
  }

  async function runAiImport() {
    if (aiLoading) return;
    if (!aiConfig) {
      void message.warning('请先在「AI 设置」中配置模型服务');
      return;
    }
    if (aiMode === 'file' ? !aiFile : !aiText.trim()) {
      void message.warning(aiMode === 'file' ? '请上传试卷文件' : '请粘贴试卷文本');
      return;
    }
    setAiLoading(true);
    setAiError('');
    try {
      let result: ImportResult;
      if (aiMode === 'file' && aiFile) {
        const form = new FormData();
        form.append('file', aiFile);
        result = await api<ImportResult>(`/api/teacher/exams/${examId}/ai-import`, { method: 'POST', body: form });
      } else {
        result = await post<ImportResult>(`/api/teacher/exams/${examId}/ai-import`, { text: aiText.trim() });
      }
      onPreview(result);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI 解析失败，请稍后重试');
    } finally {
      setAiLoading(false);
    }
  }

  return (
    <div>
      <div className="question-import-modes" role="group" aria-label="题目录入方式">
        {MODES.map((item) => (
          <button
            key={item.value}
            type="button"
            className="question-import-mode"
            aria-pressed={mode === item.value}
            onClick={() => { setMode(item.value); setAiError(''); }}
          >
            <span className="question-import-mode-icon" aria-hidden>{item.icon}</span>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold">{item.title}</span>
              <span className="mt-1 block text-[11.5px] leading-5 text-ui-secondary">{item.description}</span>
            </span>
          </button>
        ))}
        <button type="button" className="question-import-mode" aria-haspopup="dialog" onClick={onManual}>
          <span className="question-import-mode-icon" aria-hidden><FormOutlined /></span>
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold">手动新增</span>
            <span className="mt-1 block text-[11.5px] leading-5 text-ui-secondary">逐题填写题目与答案</span>
          </span>
        </button>
      </div>

      {mode ? (
        <div className="question-import-panel">
          {hasQuestions ? <Alert className="mb-3" type="warning" showIcon title="录入会替换当前全部题目。" /> : null}

          {mode === 'standard' ? (
            <>
              <div className="question-import-drop-item">
                <Upload.Dragger {...uploadProps('paper')} className="question-import-drop" style={{ background: 'var(--ui-surface-subtle)' }}>
                  <p className="ant-upload-drag-icon"><InboxOutlined /></p>
                  <p className="ant-upload-text">拖入试卷 .docx，或点击选择</p>
                  <p className="ant-upload-hint">答案可写在题后或文末</p>
                </Upload.Dragger>
                {files.paper ? <SelectedFile file={files.paper} onRemove={() => setFiles((current) => ({ ...current, paper: undefined }))} /> : null}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button type="primary" loading={importing} disabled={!files.paper} onClick={() => void submitFiles(false)}>解析并预览</Button>
                <Button type="link" size="small" className="!px-0" disabled={importing} onClick={() => void importSample()}>用示例模板试试</Button>
                <Button
                  type="link"
                  size="small"
                  className="!ml-auto !px-0"
                  icon={<DownloadOutlined />}
                  href="/api/teacher/resources/builtin/question-template/download"
                >
                  试卷模板
                </Button>
              </div>
            </>
          ) : null}

          {mode === 'split' ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="question-import-drop-item">
                  <Upload.Dragger {...uploadProps('paper')} className="question-import-drop" style={{ background: 'var(--ui-surface-subtle)' }}>
                    <p className="ant-upload-drag-icon"><InboxOutlined /></p>
                    <p className="ant-upload-text">试卷文件</p>
                    <p className="ant-upload-hint">题目或完整试卷 .docx</p>
                  </Upload.Dragger>
                  {files.paper ? <SelectedFile file={files.paper} onRemove={() => setFiles((current) => ({ ...current, paper: undefined }))} /> : null}
                </div>
                <div className="question-import-drop-item">
                  <Upload.Dragger {...uploadProps('answer')} className="question-import-drop" style={{ background: 'var(--ui-surface-subtle)' }}>
                    <p className="ant-upload-drag-icon"><InboxOutlined /></p>
                    <p className="ant-upload-text">参考答案（可选）</p>
                    <p className="ant-upload-hint">答案与解析</p>
                  </Upload.Dragger>
                  {files.answer ? <SelectedFile file={files.answer} onRemove={() => setFiles((current) => ({ ...current, answer: undefined }))} /> : null}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button type="primary" loading={importing} disabled={!files.paper} onClick={() => void submitFiles(true)}>解析并预览</Button>
                <Button type="link" size="small" className="!px-0" disabled={importing} onClick={() => void importSample()}>用示例模板试试</Button>
                <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button type="link" size="small" className="!px-0" icon={<DownloadOutlined />} href="/api/teacher/resources/builtin/paper-sample/download">题目模板</Button>
                  <Button type="link" size="small" className="!px-0" icon={<DownloadOutlined />} href="/api/teacher/resources/builtin/paper-sample-answer/download">答案模板</Button>
                </div>
              </div>
            </>
          ) : null}

          {mode === 'ai' ? (
            !aiConfigLoaded ? <Spin size="small" /> : aiConfig ? (
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ui-secondary">
                  <Pill tone="green">模型已就绪</Pill>
                  <span className="[overflow-wrap:anywhere]">{aiConfig.model}</span>
                  <Button type="link" size="small" className="!px-0" onClick={onAiSettings}>更换</Button>
                </div>
                <Segmented
                  className="mt-4"
                  value={aiMode}
                  onChange={(value) => { setAiMode(value as 'text' | 'file'); setAiError(''); }}
                  options={[{ value: 'text', label: '粘贴文本' }, { value: 'file', label: '上传文件' }]}
                />
                {aiMode === 'text' ? (
                  <Input.TextArea
                    className="mt-3"
                    rows={5}
                    value={aiText}
                    maxLength={24_000}
                    disabled={aiLoading}
                    onChange={(event) => { setAiText(event.target.value); setAiError(''); }}
                    placeholder={'粘贴试卷文本，例如：\n1. 下列说法正确的是（ ）（2分）\nA. …  B. …\n答案：B'}
                  />
                ) : (
                  <div className="question-import-drop-item mt-3">
                    <Upload.Dragger {...aiUploadProps()} className="question-import-drop" style={{ background: 'var(--ui-surface-subtle)' }}>
                      <p className="ant-upload-drag-icon"><InboxOutlined /></p>
                      <p className="ant-upload-text">拖入试卷文件，或点击选择</p>
                      <p className="ant-upload-hint">.docx / .txt / .md，单文件 ≤ 20MB</p>
                    </Upload.Dragger>
                    {aiFile ? <SelectedFile file={aiFile} onRemove={() => setAiFile(null)} /> : null}
                  </div>
                )}
                {aiError ? <Alert className="mt-3" type="error" showIcon title={aiError} /> : null}
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button
                    type="primary"
                    icon={<ThunderboltOutlined />}
                    loading={aiLoading}
                    disabled={aiMode === 'file' ? !aiFile : !aiText.trim()}
                    onClick={() => void runAiImport()}
                  >
                    AI 解析并预览
                  </Button>
                  <span className="text-[11.5px] text-ui-tertiary">约 10–60 秒，结果需核对</span>
                </div>
              </>
            ) : (
              <Alert
                type="warning"
                showIcon
                title="还没有配置 AI 模型"
                action={<Button size="small" onClick={onAiSettings}>去配置</Button>}
              />
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
