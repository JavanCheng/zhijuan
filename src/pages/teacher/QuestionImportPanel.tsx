import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, App as AntApp, Button, Spin, Upload } from 'antd';
import type { UploadProps } from 'antd';
import {
  CopyOutlined,
  FileWordOutlined,
  DownloadOutlined,
  FireFilled,
  FormOutlined,
  InboxOutlined,
  PaperClipOutlined,
  RobotOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import type { ImportResult } from '../../../shared/types';
import { AI_PAPER_MAX_BYTES, AI_PAPER_MAX_FILES, type AiConfigPublic } from '../../../shared/ai';
import { api, post } from '../../api';
import { Pill } from '../../ui';

type ImportMode = 'standard' | 'split' | 'ai';
type AiImportResponse = ImportResult & { sourceText?: string };

function SelectedFile({ file, onRemove }: { file: File; onRemove: () => void }) {
  return (
    <div className="question-import-file">
      <PaperClipOutlined aria-hidden />
      <span className="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
      <Button type="link" size="small" className="!px-0" onClick={onRemove}>移除</Button>
    </div>
  );
}

const MODES: Array<{ value: ImportMode; title: string; description: string; icon: ReactNode; recommended?: boolean }> = [
  { value: 'standard', title: '标准试卷', description: '题目和答案在同一份 Word', icon: <FileWordOutlined /> },
  { value: 'split', title: '题目、答案分开', description: '两份 Word，分别上传', icon: <CopyOutlined /> },
  { value: 'ai', title: 'AI 智能录入', description: '可传多份，AI 自动整理', icon: <RobotOutlined />, recommended: true },
];

export function QuestionImportPanel({
  importPath,
  aiImportPath,
  aiValidatePath,
  hasQuestions,
  aiConfig,
  aiConfigLoaded,
  resetKey,
  onPreview,
  onManual,
  onAiSettings,
}: {
  importPath: string;
  aiImportPath: string;
  aiValidatePath: string;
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
  const [aiFiles, setAiFiles] = useState<File[]>([]);
  const aiFilesRef = useRef<File[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiStage, setAiStage] = useState<'parse' | 'validate' | null>(null);

  useEffect(() => {
    setMode(null);
    setFiles({});
    aiFilesRef.current = [];
    setAiFiles([]);
  }, [resetKey]);

  function uploadProps(role: 'paper' | 'answer'): UploadProps {
    const file = files[role];
    return {
      accept: '.doc,.docx',
      maxCount: 1,
      fileList: file ? [{ uid: role, name: file.name, status: 'done' }] : [],
      showUploadList: false,
      disabled: importing,
      beforeUpload: (next) => {
        if (!/\.docx?$/i.test(next.name)) {
          void message.warning('请选择 .doc 或 .docx 文件');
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
      onPreview(await api<ImportResult>(importPath, { method: 'POST', body: form }));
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
      onPreview(await post<ImportResult>(importPath, { sample: true }));
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '示例解析失败');
    } finally {
      setImporting(false);
    }
  }

  function setAiFileList(next: File[]) {
    aiFilesRef.current = next;
    setAiFiles(next);
  }

  function removeAiFile(index: number) {
    setAiFileList(aiFilesRef.current.filter((_, itemIndex) => itemIndex !== index));
  }

  function aiUploadProps(): UploadProps {
    return {
      accept: '.doc,.docx,.txt,.md',
      multiple: true,
      fileList: aiFiles.map((file, index) => ({ uid: `ai-paper-${index}`, name: file.name, status: 'done' })),
      showUploadList: false,
      disabled: aiLoading,
      beforeUpload: (next) => {
        if (!/\.(doc|docx|txt|md)$/i.test(next.name)) {
          void message.warning('AI 录入支持 .doc、.docx、.txt、.md');
          return Upload.LIST_IGNORE;
        }
        if (next.size > AI_PAPER_MAX_BYTES) {
          void message.warning('单份文件不能超过 50MB');
          return Upload.LIST_IGNORE;
        }
        const current = aiFilesRef.current;
        if (current.some((file) => file.name === next.name && file.size === next.size && file.lastModified === next.lastModified)) {
          void message.info('该文件已添加');
          return Upload.LIST_IGNORE;
        }
        if (current.length >= AI_PAPER_MAX_FILES) {
          void message.warning(`一次最多上传 ${AI_PAPER_MAX_FILES} 份文件`);
          return Upload.LIST_IGNORE;
        }
        if (next.size + current.reduce((total, file) => total + file.size, 0) > AI_PAPER_MAX_BYTES) {
          void message.warning('上传文件合计不能超过 50MB');
          return Upload.LIST_IGNORE;
        }
        setAiFileList([...current, next]);
        return false;
      },
    };
  }

  async function runAiImport() {
    if (aiLoading) return;
    if (!aiConfig) {
      void message.warning('请先在「AI 设置」中配置模型服务');
      return;
    }
    if (!aiFilesRef.current.length) {
      void message.warning('请上传试卷文件');
      return;
    }
    setAiLoading(true);
    setAiStage('parse');
    try {
      const form = new FormData();
      for (const file of aiFilesRef.current) form.append('file', file);
      const initial = await api<AiImportResponse>(aiImportPath, { method: 'POST', body: form });
      if (!initial.sourceText) {
        onPreview(initial);
        return;
      }
      setAiStage('validate');
      const { sourceText, ...parsed } = initial;
      onPreview(await api<ImportResult>(aiValidatePath, {
        method: 'POST',
        body: { text: sourceText, result: parsed },
      }));
    } catch (err) {
      void message.error(err instanceof Error ? err.message : 'AI 解析失败，请稍后重试');
    } finally {
      setAiLoading(false);
      setAiStage(null);
    }
  }

  return (
    <div>
      <div className="question-import-modes" role="group" aria-label="题目录入方式">
        {MODES.map((item) => (
          <button
            key={item.value}
            type="button"
            className={`question-import-mode${item.recommended ? ' is-recommended' : ''}`}
            aria-pressed={mode === item.value}
            onClick={() => setMode(item.value)}
          >
            <span className="question-import-mode-icon" aria-hidden>{item.icon}</span>
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span className="block text-[13px] font-semibold">{item.title}</span>
                {item.recommended ? (
                  <span className="question-import-mode-badge">
                    <FireFilled aria-hidden />
                    热门推荐
                  </span>
                ) : null}
              </span>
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
                  <p className="ant-upload-text">拖入试卷 .doc / .docx，或点击选择</p>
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
                    <p className="ant-upload-hint">题目或完整试卷 .doc / .docx</p>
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
                <div className="question-import-drop-item mt-3">
                  <Upload.Dragger {...aiUploadProps()} className="question-import-drop" style={{ background: 'var(--ui-surface-subtle)' }}>
                    <p className="ant-upload-drag-icon"><InboxOutlined /></p>
                    <p className="ant-upload-text">拖入试卷 / 答案文件，或点击选择</p>
                    <p className="ant-upload-hint">题目与答案可一起选 · .doc / .docx / .txt / .md · 最多 {AI_PAPER_MAX_FILES} 份，合计 ≤ 50MB</p>
                  </Upload.Dragger>
                  {aiFiles.map((file, index) => (
                    <SelectedFile
                      key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
                      file={file}
                      onRemove={() => removeAiFile(index)}
                    />
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button
                    type="primary"
                    icon={<ThunderboltOutlined />}
                    loading={aiLoading}
                    disabled={!aiFiles.length}
                    onClick={() => void runAiImport()}
                  >
                    AI 解析并预览
                  </Button>
                  <span className="text-[11.5px] text-ui-tertiary">约 20–120 秒，结果需核对</span>
                </div>
                {aiLoading ? (
                  <div className="question-import-ai-progress" role="status" aria-live="polite">
                    <Spin size="small" />
                    <div>
                      <div className="font-medium text-ui-primary">
                        {aiStage === 'validate' ? 'AI 正在校验导入结果…' : 'AI 正在解析原卷…'}
                      </div>
                      <div className="mt-1 text-[11.5px] leading-5 text-ui-secondary">
                        {aiStage === 'validate'
                          ? '正在对照原卷逐项复核题干、选项、答案、分值与解析，遗漏内容会直接补进表单。'
                          : '正在提取文字、图片并整理题目结构；完成后还会进行一轮 AI 校验。'}
                      </div>
                    </div>
                  </div>
                ) : null}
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
