import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Image,
  InputNumber,
  Modal,
  Space,
  Checkbox,
  Spin,
  Steps,
  Table,
  Tooltip,
} from 'antd';
import type { TableProps } from 'antd';
import {
  ArrowLeftOutlined,

  DeleteOutlined,
  DownOutlined,
  RightOutlined,
  RollbackOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { api, del, patch, post, put } from '../../api';
import type { ExamDetailTeacher, ImportResult, ParsedQuestion, QuestionTeacher } from '../../../shared/types';
import type { AiConfigPublic } from '../../../shared/ai';
import { EmptyState, ExamStatusTag, IconButton, Page, PageHeader, Pill, SectionMaterial, SectionTag, TableSurface, TypeTag } from '../../ui';
import { TeacherPaperPreview } from './TeacherPaperPreview';
import { QuestionImportPanel } from './QuestionImportPanel';
import { QuestionCreator } from './QuestionCreator';
import { QuestionEditor } from './QuestionEditor';
import { ExamSettingsModal } from './ExamSettingsModal';
import './paper-workspace.css';
import { formatAnswerSpec, formatDate, imageSources, scoreText, stripHtml } from '../../format';

function ScoreCell({ question, onSave }: { question: QuestionTeacher; onSave: (value: number) => void }) {
  const [value, setValue] = useState<number | null>(question.score);
  return (
    <InputNumber
      size="small"
      min={0.5}
      max={200}
      step={1}
      value={value}
      style={{ width: 82 }}
      onChange={setValue}
      onBlur={() => {
        if (value != null && value !== question.score) onSave(value);
      }}
    />
  );
}

function previewAnswerSummary(question: ParsedQuestion): string {
  if (question.type === 'code') {
    return `代码题 · ${question.testCases.length} 个测试点`;
  }
  const answer = formatAnswerSpec(question.type, question.answer, question.options).replace(/\n/g, ' · ');
  const compact = answer.length > 90 ? `${answer.slice(0, 90)}…` : answer;
  return `${question.options.length ? `${question.options.length} 个选项 · ` : ''}答案：${compact}`;
}

function PreviewQuestionDetails({ question }: { question: ParsedQuestion }) {
  const correctKeys = question.answer.kind === 'choice' ? new Set(question.answer.keys) : null;
  return (
    <div className="question-preview-details">
      {question.options.length ? (
        <div>
          <div className="question-preview-label">选项</div>
          <div className="question-preview-options">
            {question.options.map((option) => {
              const correct = correctKeys?.has(option.key) ?? false;
              return (
                <div key={option.key} className={`question-preview-option${correct ? ' is-correct' : ''}`}>
                  <span className="question-preview-option-key">{option.key}</span>
                  <span className="question-preview-option-text">{option.text}</span>
                  {correct ? <span className="question-preview-option-mark">正确答案</span> : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {question.type === 'code' && question.codeSpec ? (
        <div>
          <div className="question-preview-label">代码题</div>
          <div className="question-preview-answer">
            语言：{question.codeSpec.languages.join(', ') || 'python'}
          </div>
          {question.codeSpec.starterCode ? (
            <pre className="question-preview-code">{question.codeSpec.starterCode}</pre>
          ) : null}
        </div>
      ) : null}

      <div>
        <div className="question-preview-label">答案</div>
        <div className="question-preview-answer">{formatAnswerSpec(question.type, question.answer, question.options)}</div>
      </div>

      {question.explanationHtml ? (
        <div>
          <div className="question-preview-label">解析</div>
          <div
            className="prose-question question-preview-explanation"
            dangerouslySetInnerHTML={{ __html: question.explanationHtml }}
          />
        </div>
      ) : null}

      {question.type === 'code' && question.testCases.length ? (
        <div>
          <div className="question-preview-label">测试点</div>
          <div className="grid gap-2">
            {question.testCases.map((testCase, index) => (
              <div key={index} className="question-preview-test">
                <div className="question-preview-test-head">
                  测试点 {index + 1} · {testCase.score} 分 · {testCase.visible ? '公开' : '隐藏'}
                </div>
                <div className="question-preview-test-body">
                  <span>输入</span>
                  <pre>{testCase.stdin || '（空）'}</pre>
                  <span>输出</span>
                  <pre>{testCase.expectedStdout}</pre>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function examWindowText(exam: { startAt: string | null; endAt: string | null }): string {
  if (exam.startAt && exam.endAt) return `${formatDate(exam.startAt)} 至 ${formatDate(exam.endAt)}`;
  if (exam.startAt) return `${formatDate(exam.startAt)} 开始`;
  if (exam.endAt) return `${formatDate(exam.endAt)} 截止`;
  return '未限定开放时间';
}

function answerCellText(question: QuestionTeacher): string {
  if (question.type === 'code') return `${question.testCases.length} 个测试点`;
  if (question.type === 'short') return 'AI 初评 / 人工';
  const spec = question.answer;
  if (!spec) return '—';
  switch (spec.kind) {
    case 'choice':
      return spec.keys.join(' / ') || '—';
    case 'bool':
      return spec.value ? '正确' : '错误';
    case 'fill':
      return spec.blanks.map((accepted, index) => `第 ${index + 1} 空 ${accepted[0] ?? '—'}`).join('；');
    case 'reference':
      return spec.text ? '见参考答案' : '—';
    default:
      return '—';
  }
}

export function TeacherExam() {
  const { id } = useParams();
  const examId = Number(id);
  const navigate = useNavigate();
  const location = useLocation();
  const from: unknown = location.state?.returnTo;
  const returnTo = typeof from === 'string' && /^\/teacher(?:\?|$)/.test(from) ? from : '/teacher';
  const { message, modal } = AntApp.useApp();

  const [exam, setExam] = useState<ExamDetailTeacher | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [classIds, setClassIds] = useState<number[]>([]);
  const [classes, setClasses] = useState<Array<{ id: number; name: string; activeCount: number }> | null>(null);
  const [publishError, setPublishError] = useState('');

  const [studentPreview, setStudentPreview] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionTeacher | null>(null);
  const [creatingQuestion, setCreatingQuestion] = useState(false);
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<number[]>([]);

  const [runtimeAvailable, setRuntimeAvailable] = useState<boolean | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importExpanded, setImportExpanded] = useState(false);
  const [importReset, setImportReset] = useState(0);
  const [expandedPreview, setExpandedPreview] = useState<Set<number>>(() => new Set());
  const [aiConfig, setAiConfig] = useState<AiConfigPublic | null>(null);
  const [aiConfigLoaded, setAiConfigLoaded] = useState(false);
  const load = useCallback(async (isCurrent: () => boolean = () => true) => {
    try {
      const data = await api<ExamDetailTeacher>(`/api/teacher/exams/${examId}`);
      if (!isCurrent()) return;
      setExam(data);
      setLoadFailed(false);
    } catch (err) {
      if (!isCurrent()) return;
      setLoadFailed(true);
      void message.error({ key: 'teacher-exam-load', content: err instanceof Error ? err.message : '加载失败' });
    }
  }, [message, examId]);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    let active = true;
    api<{ config: AiConfigPublic | null }>('/api/teacher/ai/config')
      .then((result) => {
        if (active) setAiConfig(result.config);
      })
      .catch(() => {
        if (active) setAiConfig(null);
      })
      .finally(() => {
        if (active) setAiConfigLoaded(true);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setSelectedQuestionIds((current) => current.filter((id) => exam?.questions.some((question) => question.id === id)));
  }, [exam]);

  async function confirmImport() {
    if (!importResult || !exam) return;
    setBusy(true);
    try {
      await put(`/api/teacher/exams/${exam.id}/questions`, {
        questions: importResult.questions as unknown as Record<string, unknown>[],
        sections: importResult.sections as unknown as Record<string, unknown>[],
      });
      setImportOpen(false);
      setImportResult(null);
      setImportExpanded(false);
      setImportReset((value) => value + 1);
      void message.success('题目已录入，请核对分值后发布考试');
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '录入失败');
    } finally {
      setBusy(false);
    }
  }

  async function openPublish() {
    setPublishOpen(true);
    setPublishError('');
    setRuntimeAvailable(null);
    if (exam?.questions.some((question) => question.type === 'code')) {
      void api<{ python: boolean }>('/api/auth/runtime').then((runtime) => setRuntimeAvailable(Boolean(runtime.python)), () => setRuntimeAvailable(false));
    }
    try {
      const result = await api<{ classes: Array<{ id: number; name: string; activeCount: number }> }>('/api/teacher/classes/overview');
      setClasses(result.classes);
    } catch {
      setPublishError('班级名册加载失败，请关闭后重试。');
    }
  }

  async function publish() {
    setBusy(true);
    setPublishError('');
    try {
      await post(`/api/teacher/exams/${examId}/publish`, { audience: { type: 'classes', classIds } });
      setPublishOpen(false);
      void message.success('考试已发布，应考名单已保存');
      await load();
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : '发布失败');
    } finally {
      setBusy(false);
    }
  }

  function removeExam() {
    if (!exam) return;
    const submissions = exam.submissionCount;
    const active = exam.progress.inProgress;
    modal.confirm({
      title: submissions ? '删除考试及全部答卷' : '删除考试',
      content: submissions
        ? `将同时删除 ${submissions} 份答卷、评分记录和 ${exam.questions.length} 道题，且不可恢复。${active ? `当前还有 ${active} 人正在作答。` : ''}`
        : `删除后学生将无法看到这场考试，且不可恢复。${exam.paper ? '试卷库中已归档的试卷会保留。' : ''}`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await del(`/api/teacher/exams/${examId}`);
          navigate(returnTo, { replace: true });
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '删除考试失败');
          throw err;
        }
      },
    });
  }

  function withdrawExam() {
    if (!exam) return;
    modal.confirm({
      title: '撤回考试',
      content: `撤回后考试回到未发布状态，学生将无法看到。${exam.paper ? '试卷库中已归档的试卷会保留。' : ''}`,
      okText: '确认撤回',
      cancelText: '取消',
      onOk: async () => {
        try {
          await post(`/api/teacher/exams/${examId}/withdraw`);
          void message.success('考试已撤回，可以继续修改');
          await load();
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '撤回失败');
          throw err;
        }
      },
    });
  }

  async function updateScore(question: QuestionTeacher, value: number) {
    try {
      await patch(`/api/teacher/questions/${question.id}`, { score: value });
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存分值失败');
    }
  }

  function removeQuestion(question: QuestionTeacher) {
    modal.confirm({
      title: `删除第 ${question.seq} 题`,
      content: '删除后题号会自动重排，确定删除吗？',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await del(`/api/teacher/questions/${question.id}`);
          setSelectedQuestionIds((current) => current.filter((id) => id !== question.id));
          await load();
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '删除失败');
        }
      },
    });
  }

  function removeSelectedQuestions() {
    if (!selectedQuestionIds.length || locked) return;
    modal.confirm({
      title: `删除 ${selectedQuestionIds.length} 道题`,
      content: '删除后题号会自动重排，确定删除吗？',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          const result = await post<{ deleted: number }>(`/api/teacher/exams/${examId}/questions/bulk-delete`, { ids: selectedQuestionIds });
          setSelectedQuestionIds([]);
          void message.success(`已删除 ${result.deleted} 道题`);
          await load();
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '删除失败');
          throw err;
        }
      },
    });
  }

  if (!exam) {
    return (
      <Page>
        {loadFailed ? <EmptyState title="试卷详情暂不可用" action={<Button onClick={() => void load()}>重试</Button>} /> : <Spin />}
      </Page>
    );
  }

  if (exam.status !== 'draft') {
    const canWithdraw = exam.status === 'published' && exam.submissionCount === 0;
    return (
      <Page className="teacher-paper-workspace">
        <TeacherPaperPreview
          exam={exam}
          onBack={() => navigate(returnTo)}
          actions={
            <>
              {exam.status === 'published' ? (
                <Tooltip title={canWithdraw ? undefined : '已有学生开始作答，不能撤回'}>
                  <span>
                    <Button icon={<RollbackOutlined />} disabled={!canWithdraw} onClick={withdrawExam}>
                      撤回考试
                    </Button>
                  </span>
                </Tooltip>
              ) : null}
              <Button danger icon={<DeleteOutlined />} onClick={removeExam}>删除考试</Button>
            </>
          }
        />
      </Page>
    );
  }

  const hasQuestions = exam.questions.length > 0;
  const locked = exam.submissionCount > 0;
  const showImport = !hasQuestions || importExpanded;
  const selectableClasses = classes?.filter((item) => item.activeCount > 0) ?? [];
  const selectedStudentCount = classes?.filter((item) => classIds.includes(item.id)).reduce((total, item) => total + item.activeCount, 0) ?? 0;
  const allClassesSelected = selectableClasses.length > 0 && selectableClasses.every((item) => classIds.includes(item.id));
  const someClassesSelected = classIds.length > 0 && !allClassesSelected;
  const errorCount = importResult?.counts.errors ?? 0;
  const previewQuestions = importResult?.questions ?? [];
  const reviewQuestions = previewQuestions.filter((question) => question.needsManual).length;
  const missingAnswers = previewQuestions.filter((question) => !question.needsManual && question.type !== 'code' && question.answer.kind === 'none').length;
  const problemQuestions = previewQuestions.filter((question) => question.issues.length > 0);
  const allPreviewExpanded = previewQuestions.length > 0 && previewQuestions.every((question) => expandedPreview.has(question.seq));

  function togglePreviewQuestion(seq: number) {
    setExpandedPreview((current) => {
      const next = new Set(current);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  }

  function toggleAllPreview() {
    setExpandedPreview(allPreviewExpanded ? new Set() : new Set(previewQuestions.map((question) => question.seq)));
  }

  // 每个大题的第一题（用于预览里只展示一次材料）
  const sectionFirstSeq = new Map<number, number>();
  for (const q of importResult?.questions ?? []) {
    if (q.sectionIndex != null && !sectionFirstSeq.has(q.sectionIndex)) sectionFirstSeq.set(q.sectionIndex, q.seq);
  }

  let stepCurrent = 0;
  if (hasQuestions) stepCurrent = 1;

  const columns: TableProps<QuestionTeacher>['columns'] = [
    { title: '题号', dataIndex: 'seq', width: 56, align: 'center' },
    ...(exam.sections.length ? [{
      title: '大题',
      width: 104,
      render: (_: unknown, q: QuestionTeacher) => {
        const section = q.sectionIndex != null ? exam.sections[q.sectionIndex] : undefined;
        return section ? <SectionTag section={section} /> : <span className="text-[12px] text-ui-tertiary">—</span>;
      },
    }] : []),
    { title: '题型', dataIndex: 'type', width: 84, render: (_, q) => <TypeTag type={q.type} /> },
    {
      title: '题干',
      dataIndex: 'stemHtml',
      render: (_, q) => {
        const images = imageSources(q.stemHtml);
        const text = stripHtml(q.stemHtml).slice(0, 130);
        return (
          <div className="paper-stem-cell">
            <div className="paper-stem-summary">
              {text || (images.length ? '（图片题）' : '')}
              {images.length ? <Pill tone="blue">{images.length} 张图片</Pill> : null}
            </div>
            {images.length ? (
              <div className="paper-stem-thumbs">
                {images.slice(0, 3).map((src, index) => (
                  <Image
                    key={`${src}-${index}`}
                    src={src}
                    alt={`第 ${q.seq} 题图片 ${index + 1}`}
                    width={56}
                    height={42}
                    className="paper-stem-thumb"
                    preview
                  />
                ))}
                {images.length > 3 ? <span className="paper-stem-more">+{images.length - 3}</span> : null}
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      title: '答案 / 测试点',
      width: 170,
      render: (_, q) => <span className="question-answer-cell">{answerCellText(q)}</span>,
    },
    {
      title: '分值',
      width: 100,
      render: (_, q) => <ScoreCell question={q} onSave={(value) => updateScore(q, value)} />,
    },
    {
      title: '操作',
      width: 116,
      align: 'right',
      render: (_, q) => (
        <Space size={3}><Button size="small" type="link" disabled={locked} onClick={() => setEditingQuestion(q)}>编辑题目</Button><IconButton
          type="text"
          label={`删除第 ${q.seq} 题`}
          danger
          size="small"
          disabled={locked}
          icon={<DeleteOutlined />}
          onClick={() => removeQuestion(q)}
        /></Space>
      ),
    },
  ];

  const rowSelection: TableProps<QuestionTeacher>['rowSelection'] = {
    selectedRowKeys: selectedQuestionIds,
    onChange: (keys) => setSelectedQuestionIds(keys.map(Number)),
    columnWidth: 40,
    getCheckboxProps: () => ({ disabled: locked }),
  };

  return (
    <Page className="teacher-paper-workspace">
      <PageHeader
        back={
          <Button type="link" icon={<ArrowLeftOutlined />} className="!px-0" onClick={() => navigate(returnTo)}>
            返回考试列表
          </Button>
        }
        title={exam.title}
        subtitle={
          <Space size={10} wrap>
            <ExamStatusTag status={exam.status} />
            {exam.resultsPublished ? <Pill tone="green">成绩已发布</Pill> : null}
            <span>
              共 {exam.questionCount} 题 · 合计 {exam.totalScore} 分 · {exam.progress.submitted} 人交卷
            </span>
            <span>{exam.durationMin} 分钟 · {examWindowText(exam)}</span>
          </Space>
        }
        extra={
          <>
            <Button icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>考试设置</Button>
            <Button disabled={!hasQuestions} onClick={() => setStudentPreview(true)}>学生视角预览</Button>
            <Button danger onClick={removeExam}>删除考试</Button>
            <Button type="primary" loading={busy} disabled={!hasQuestions} onClick={() => void openPublish()}>发布考试</Button>
          </>
        }
      />


      <div className="exam-detail-stack">
        <Card styles={{ body: { padding: '20px 24px' } }}>
          <Steps
            size="small"
            current={Math.min(stepCurrent, 4)}
            items={[
              { title: '录入题目', description: `${exam.questionCount} 题` },
              { title: '发布考试', description: '学生开始作答' },
              { title: '批改与校准', description: `${exam.progress.submitted} 份已交卷` },
              { title: '成绩发布', description: exam.resultsPublished ? '已发布' : '待发布' },
            ]}
          />
        </Card>

        {locked ? (
          <Alert
            type="info"
            showIcon
            title="已有学生提交，题目与分值已锁定。"
          />
        ) : (
          <Card
            className={`question-entry-card${showImport ? '' : ' is-collapsed'}`}
            title={hasQuestions ? '题目录入' : '开始录入题目'}
            extra={hasQuestions ? (
              <Button size="small" onClick={() => setImportExpanded((value) => !value)}>
                {importExpanded ? '收起' : '添加或替换题目'}
              </Button>
            ) : null}
            styles={showImport ? undefined : { body: { display: 'none' } }}
          >
            {showImport ? (
              <>
                <p className="mb-4 mt-0 text-[12.5px] leading-6 text-ui-secondary">请选择你的录入方式</p>
                <QuestionImportPanel
                  examId={exam.id}
                  hasQuestions={hasQuestions}
                  aiConfig={aiConfig}
                  aiConfigLoaded={aiConfigLoaded}
                  resetKey={importReset}
                  onPreview={(result) => { setImportResult(result); setImportOpen(true); setExpandedPreview(new Set()); }}
                  onManual={() => setCreatingQuestion(true)}
                  onAiSettings={() => navigate('/teacher/ai')}
                />
              </>
            ) : null}
          </Card>
        )}

        {hasQuestions ? (
          <Card
            className="question-list-card"
            title="题目列表"
            extra={
              <Space size={8} wrap>
                {exam.sections.length ? <Pill>{exam.sections.length} 道大题</Pill> : null}
                <Pill>{exam.questions.length} 题</Pill>
                <Pill>合计 {scoreText(exam.totalScore)} 分</Pill>
                {selectedQuestionIds.length ? (
                  <>
                    <span className="text-[12px] text-ui-secondary">已选 {selectedQuestionIds.length} 题</span>
                    <Button size="small" danger icon={<DeleteOutlined />} disabled={locked} onClick={removeSelectedQuestions}>
                      批量删除
                    </Button>
                  </>
                ) : null}
              </Space>
            }
            styles={{ body: { padding: 0 } }}
          >
            <TableSurface>
              <Table
                rowKey="id"
                size="middle"
                rowSelection={rowSelection}
                columns={columns}
                dataSource={exam.questions}
                pagination={false}
                scroll={{ x: exam.sections.length ? 1070 : 980 }}
              />
            </TableSurface>
          </Card>
        ) : null}
      </div>

      <Modal
        open={importOpen}
        width={860}
        title="解析预览"
        onCancel={() => setImportOpen(false)}
        styles={{ body: { maxHeight: '60vh', overflowY: 'auto' } }}
        footer={[
          <Button key="cancel" onClick={() => setImportOpen(false)}>
            取消
          </Button>,
          <Button key="ok" type="primary" loading={busy} disabled={errorCount > 0 || !previewQuestions.length} onClick={confirmImport}>
            {errorCount > 0 ? '请先修正文件中的错误' : hasQuestions ? '替换现有题目' : '确认录入'}
          </Button>,
        ]}
      >
        {importResult ? (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <Space size={8} wrap>
                {importResult.sections.length ? <Pill tone="purple">{importResult.sections.length} 道大题</Pill> : null}
                <Pill tone="blue">{importResult.counts.total} 题</Pill>
                <Pill tone="green">总分 {importResult.counts.totalScore} 分</Pill>
                {importResult.counts.errors > 0 ? <Pill tone="red">{importResult.counts.errors} 个错误</Pill> : null}
                {importResult.counts.warnings > 0 ? <Pill tone="amber">{importResult.counts.warnings} 个警告</Pill> : null}
              </Space>
              <Button size="small" type="link" className="!px-0" onClick={toggleAllPreview}>
                {allPreviewExpanded ? '收起全部' : '展开全部'}
              </Button>
            </div>

            {reviewQuestions > 0 || missingAnswers > 0 ? (
              <Space size={8} wrap className="mb-3">
                {reviewQuestions ? <Pill tone="amber">{reviewQuestions} 题需人工复核</Pill> : null}
                {missingAnswers ? <Pill tone="amber">{missingAnswers} 题缺少自动评分答案</Pill> : null}
              </Space>
            ) : null}
            {hasQuestions ? <Alert className="mb-3" type="warning" showIcon title="确认后会替换现有全部题目" /> : null}
            {problemQuestions.length ? (
              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-ui-secondary">定位问题题目：</span>
                {problemQuestions.map((q) => <Button key={q.seq} size="small" type="link" onClick={() => {
                  setExpandedPreview((current) => {
                    const next = new Set(current);
                    next.add(q.seq);
                    return next;
                  });
                  const target = document.getElementById(`import-preview-q-${q.seq}`);
                  target?.scrollIntoView({ block: 'nearest' });
                  target?.focus({ preventScroll: true });
                }}>第 {q.seq} 题</Button>)}
              </div>
            ) : null}
            {importResult.notes.length ? (
              <Alert type="info" message={importResult.notes.join('；')} className="mb-3" />
            ) : null}

            <div className="pr-1">
              {importResult.questions.map((q) => {
                const hardError = q.issues.some((i) => i.level === 'error');
                const section = q.sectionIndex != null ? importResult.sections[q.sectionIndex] : undefined;
                const showSection = Boolean(section) && sectionFirstSeq.get(q.sectionIndex!) === q.seq;
                return (
                  <div key={q.seq}>
                    {showSection && section ? <SectionMaterial section={section} defaultOpen={/<img\b/i.test(section.html)} /> : null}
                    <div
                      id={`import-preview-q-${q.seq}`}
                      role="button"
                      tabIndex={0}
                      aria-expanded={expandedPreview.has(q.seq)}
                      onClick={(event) => {
                        const selection = window.getSelection();
                        if (selection?.toString() && selection.anchorNode && event.currentTarget.contains(selection.anchorNode)) return;
                        togglePreviewQuestion(q.seq);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          togglePreviewQuestion(q.seq);
                        }
                      }}
                      className={`question-preview-card mb-3 rounded-xl border p-3.5 ${hardError ? 'is-error border-[var(--ui-status-danger-accent)] bg-[var(--ui-status-danger-bg)]' : 'border-ui-line'}${expandedPreview.has(q.seq) ? ' is-expanded' : ''}`}
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="question-preview-caret" aria-hidden>
                          {expandedPreview.has(q.seq) ? <DownOutlined /> : <RightOutlined />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <Space size={8} wrap className="mb-2">
                            <Pill>第 {q.seq} 题</Pill>
                            {section ? <Pill>{section.title}</Pill> : null}
                            <TypeTag type={q.type} />
                            <Pill>{q.score} 分</Pill>
                            {q.needsManual ? <Pill tone="amber">需人工复核</Pill> : null}
                            {q.type === 'code' ? <Pill>{q.testCases.length} 个测试点</Pill> : null}
                          </Space>
                          <div className="prose-question paper-import-stem" dangerouslySetInnerHTML={{ __html: q.stemHtml }} />
                          <div className="question-preview-summary">
                            <span>{previewAnswerSummary(q)}</span>
                            <span className="question-preview-hint">
                              {expandedPreview.has(q.seq) ? '点击收起' : '点击展开选项、答案与解析'}
                            </span>
                          </div>
                          {expandedPreview.has(q.seq) ? <PreviewQuestionDetails question={q} /> : null}
                          {q.issues.length ? (
                            <Space direction="vertical" size={4} className="mt-2">
                              {q.issues.map((issue, idx) => (
                                <Pill key={idx} tone={issue.level === 'error' ? 'red' : 'amber'}>
                                  {issue.level === 'error' ? '错误' : '提示'}：{issue.message}
                                </Pill>
                              ))}
                            </Space>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
      </Modal>
      <ExamSettingsModal
        exam={exam}
        open={settingsOpen}
        onCancel={() => setSettingsOpen(false)}
        onSaved={(updated) => { setExam(updated); setSettingsOpen(false); }}
      />
      {editingQuestion ? <QuestionEditor key={editingQuestion.id} question={editingQuestion} onCancel={() => setEditingQuestion(null)} onSaved={() => { setEditingQuestion(null); void message.success('题目已保存'); void load(); }} /> : null}
      {creatingQuestion ? <QuestionCreator examId={exam.id} onCancel={() => setCreatingQuestion(false)} onCreated={() => { setCreatingQuestion(false); void message.success('题目已添加'); void load(); }} /> : null}
      <Modal open={studentPreview} title="学生视角预览" width={1080} footer={null} onCancel={() => setStudentPreview(false)}
        styles={{ body: { maxHeight: '72vh', overflowY: 'auto' } }}>
        <TeacherPaperPreview exam={exam} draft />
      </Modal>
      <Modal open={publishOpen} title="发布考试" okText="确认发布" confirmLoading={busy} onOk={() => void publish()}
        onCancel={() => setPublishOpen(false)} okButtonProps={{ disabled: !classes || classIds.length === 0 }}>
        <div className="grid gap-4">
          {runtimeAvailable === false ? <Alert type="warning" showIcon title="暂无法确认 Python 运行环境，代码题可能无法自动评分。" /> : null}
          {!classes ? (publishError ? null : <div className="py-2"><Spin size="small" /></div>) : classes.length ? (
            <div className="publish-class-box">
              <div className="publish-class-head">
                <Checkbox
                  checked={allClassesSelected}
                  indeterminate={someClassesSelected}
                  disabled={!selectableClasses.length}
                  onChange={(event) => setClassIds(event.target.checked ? selectableClasses.map((item) => item.id) : [])}
                >
                  全选
                </Checkbox>
                <span>{classIds.length ? `已选 ${classIds.length} 个班 · ${selectedStudentCount} 人` : '请选择班级'}</span>
              </div>
              <div className="publish-class-list" role="group" aria-label="应考班级">
                {classes.map((item) => (
                  <Checkbox
                    key={item.id}
                    checked={classIds.includes(item.id)}
                    disabled={item.activeCount === 0}
                    onChange={(event) => setClassIds((current) => event.target.checked
                      ? [...current, item.id]
                      : current.filter((id) => id !== item.id))}
                  >
                    <span className="publish-class-name">{item.name}</span>
                    <span className="publish-class-count">{item.activeCount} 人</span>
                  </Checkbox>
                ))}
              </div>
            </div>
          ) : <p className="m-0 text-[13px] text-ui-secondary">暂无可用班级，请联系管理员在「班级与学生」中配置。</p>}
          {publishError ? <Alert type="error" showIcon title={publishError} /> : null}
        </div>
      </Modal>
    </Page>
  );
}
