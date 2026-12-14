import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Input,
  Segmented,
  Select,
  Spin,
  Table,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  ArrowLeftOutlined,
  BarChartOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { api, post } from '../../api';
import type { AiConfigPublic } from '../../../shared/ai';
import type { ExamDetailTeacher, ExamRosterRow, QuestionTeacher } from '../../../shared/types';
import { EmptyState, ExamStatusTag, Page, PageHeader, Pill, SubmissionStatusTag, TableSurface } from '../../ui';
import { formatDate, scoreText } from '../../format';
import { ExamMonitor } from './ExamMonitor';

const { Text } = Typography;

function needsManualQuestion(question: QuestionTeacher): boolean {
  if (question.needsManual || question.type === 'short') return true;
  if (question.type === 'fill' && question.answer?.kind === 'fill') {
    return Boolean(question.answer.manualBlanks?.some(Boolean));
  }
  if (question.type === 'code') return question.testCases.filter((testCase) => testCase.score > 0).length === 0;
  return false;
}

function scoreColor(score: number | null, total: number): string | undefined {
  if (score == null || total <= 0) return undefined;
  const rate = (score / total) * 100;
  if (rate >= 85) return 'var(--ui-status-success-text)';
  if (rate < 60) return 'var(--ui-status-danger-text)';
  return undefined;
}

export function TeacherGrading() {
  const { id } = useParams();
  const examId = Number(id);
  const navigate = useNavigate();
  const { message, modal } = AntApp.useApp();

  const [exam, setExam] = useState<ExamDetailTeacher | null>(null);
  const [rows, setRows] = useState<ExamRosterRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useSearchParams();
  const filter: 'all' | 'not_started' | 'active' | 'review' | 'failed' =
    query.get('queue') === 'not_started' ? 'not_started'
      : query.get('queue') === 'active' ? 'active'
        : query.get('queue') === 'review' ? 'review'
          : query.get('queue') === 'failed' ? 'failed' : 'all';
  const classFilter = Number(query.get('classId')) || 'all';
  const keyword = query.get('q') ?? '';
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [aiConfig, setAiConfig] = useState<AiConfigPublic | null>(null);
  const [aiConfigLoaded, setAiConfigLoaded] = useState(false);
  const request = useRef(0);

  function updateQuery(values: Record<string, string | null>) {
    setQuery((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(values)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace: true });
  }

  function openSubmission(row: ExamRosterRow) {
    if (row.id == null) return;
    const search = query.toString();
    const reviewQueue = visible
      .filter((entry) => entry.id != null && entry.status === 'graded' && entry.needsReview > 0)
      .map((entry) => entry.id as number);
    navigate(`/teacher/submission/${row.id}`, { state: { gradingSearch: search ? `?${search}` : '', reviewQueue } });
  }

  const load = useCallback(async (isCurrent: () => boolean = () => true, full = true) => {
    const version = ++request.current;
    try {
      const [detail, subs] = await Promise.all([
        full ? api<ExamDetailTeacher>(`/api/teacher/exams/${examId}`)
          : api<Pick<ExamDetailTeacher, 'status' | 'progress' | 'audience' | 'resultsPublished'>>(`/api/teacher/exams/${examId}/progress`),
        api<ExamRosterRow[]>(`/api/teacher/exams/${examId}/roster`),
      ]);
      if (!isCurrent() || version !== request.current) return;
      setExam((current) => full ? detail as ExamDetailTeacher : current && { ...current, ...detail });
      setRows(subs);
      setLoadFailed(false);
      setLastSync(new Date().toISOString());
    } catch (err) {
      if (!isCurrent() || version !== request.current) return;
      setLoadFailed(true);
      if (full) void message.error({ key: 'teacher-grading-load', content: err instanceof Error ? err.message : '加载失败' });
    }
  }, [message, examId]);

  useEffect(() => {
    setExam(null);
    setRows(null);
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    let active = true;
    api<{ config: AiConfigPublic | null }>('/api/teacher/ai/config')
      .then((result) => { if (active) setAiConfig(result.config); })
      .catch(() => { if (active) setAiConfig(null); })
      .finally(() => { if (active) setAiConfigLoaded(true); });
    return () => { active = false; };
  }, []);

  const polling = exam?.status === 'published' || (exam?.progress.grading ?? 0) > 0;
  useEffect(() => {
    if (!polling) return;
    let active = true;
    let timer: number;
    async function tick() {
      if (document.visibilityState === 'visible') await load(() => active, false);
      if (active) timer = window.setTimeout(() => void tick(), 3500);
    }
    timer = window.setTimeout(() => void tick(), 3500);
    return () => { active = false; window.clearTimeout(timer); };
  }, [load, polling]);
  const classOptions = useMemo(() => {
    const seen = new Map<number, string>();
    for (const row of rows ?? []) {
      if (row.classId != null) seen.set(row.classId, row.className ?? `班级 ${row.classId}`);
    }
    return [...seen.entries()].map(([value, label]) => ({ value, label }));
  }, [rows]);

  const stats = useMemo(() => {
    const list = rows ?? [];
    const active = list.filter((row) => row.status === 'in_progress');
    const submitted = list.filter((row) => row.status === 'submitted' || row.status === 'grading' || row.status === 'graded');
    const notStarted = list.filter((row) => row.status === 'not_started').length;
    const review = list.filter((row) => row.status === 'graded' && row.needsReview > 0);
    const activeAverageAnswered = active.length
      ? active.reduce((sum, row) => sum + row.answered, 0) / active.length
      : 0;
    const submittedAverageCompletion = submitted.length
      ? Math.round(submitted.reduce((sum, row) => sum + (row.answered / Math.max(1, row.questionCount)) * 100, 0) / submitted.length)
      : 0;
    return { active: active.length, notStarted, review: review.length, activeAverageAnswered, submittedAverageCompletion };
  }, [rows]);

  const activeRows = useMemo(() => (rows ?? []).filter((row) => row.status === 'in_progress'), [rows]);

  const visible = useMemo(() => {
    const text = keyword.trim();
    return (rows ?? []).filter((row) => {
      if (filter === 'not_started' && row.status !== 'not_started') return false;
      if (filter === 'active' && row.status !== 'in_progress') return false;
      if (filter === 'failed' && !row.gradingFailed) return false;
      if (filter === 'review' && (row.status !== 'graded' || row.needsReview === 0)) return false;
      if (classFilter !== 'all' && row.classId !== classFilter) return false;
      if (text && !row.studentName.includes(text) && !row.studentNo.includes(text)) return false;
      return true;
    });
  }, [rows, filter, classFilter, keyword]);

  function endExam() {
    if (!exam) return;
    const dialog = modal.confirm({
      title: '结束考试并收卷',
      content: `当前 ${exam.progress.inProgress} 人答题中。默认按最后保存的答案收卷并评分；如需排除未交草稿，请选下方选项。`,
      footer: (_, { OkBtn, CancelBtn }) => <><Button danger disabled={busy} onClick={() => {
        modal.confirm({ title: '不收未交草稿', content: '未交卷的草稿不会计入成绩。确定结束吗？', okText: '结束且不收草稿', okButtonProps: { danger: true }, onOk: async () => { await finishExam('discard'); dialog.destroy(); } });
      }}>不收未交草稿</Button><CancelBtn /><OkBtn /></>,
      okText: '收卷并结束', cancelText: '取消', onOk: () => finishExam('collect'),
    });
  }

  async function finishExam(action: 'collect' | 'discard') {
    setBusy(true);
    try {
      const result = await post<{ collected: number; discarded: number }>(`/api/teacher/exams/${examId}/close`, { action });
      void message.success(`考试已结束 · 收卷 ${result.collected} 份 · 未收卷 ${result.discarded} 份`);
      if (filter === 'active') updateQuery({ queue: null });
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '结束考试失败');
      throw err;
    } finally { setBusy(false); }
  }

  function toggleResults() {
    if (!exam) return;
    const next = !exam.resultsPublished;
    const progress = exam.progress;
    if (next && (exam.status !== 'closed' || !progress.submitted || progress.finalized !== progress.submitted)) {
      void message.warning(exam.status !== 'closed' ? '请先结束考试' : !progress.submitted ? '没有可发布的已交卷成绩' : `还有 ${progress.grading} 份评分中、${progress.failed} 份评分异常、${progress.needsReview} 份待复核`);
      return;
    }
    modal.confirm({
      title: next ? '发布成绩' : '撤回成绩',
      content: next ? `发布 ${progress.finalized} 份成绩后，学生即可查看各题得分与解析。` : '确定撤回已发布的成绩吗？',
      okText: next ? '发布' : '撤回',
      okButtonProps: next ? undefined : { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setBusy(true);
        try {
          await post(`/api/teacher/exams/${examId}/publish-results`, { published: next });
          await load();
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '操作失败');
        } finally {
          setBusy(false);
        }
      },
    });
  }

  if (!exam || rows === null) {
    return (
      <Page className="teacher-layout-grading">
        {loadFailed ? <EmptyState title="批改列表暂不可用" action={<Button onClick={() => void load()}>重试</Button>} /> : <Spin />}
      </Page>
    );
  }

  const manualQuestionCount = exam.questions.filter(needsManualQuestion).length;

  const columns: TableProps<ExamRosterRow>['columns'] = [
    {
      title: '学生',
      width: 150,
      render: (_, row) => (
        <div className="leading-tight [overflow-wrap:anywhere]">
          <div className="text-[13px] font-medium text-ui-primary">{row.studentName}</div>
          <div className="text-[10.5px] text-ui-tertiary">{row.studentNo}</div>
        </div>
      ),
    },
    {
      title: '班级',
      dataIndex: 'className',
      width: 112,
      render: (value: string | null) => (value ? <Pill tone="teal">{value}</Pill> : <Text type="secondary">—</Text>),
    },
    { title: '状态', dataIndex: 'status', width: 108, render: (_, row) => row.status === 'not_started' ? <Pill tone="gray">未开始</Pill> : row.gradingFailed ? <Pill tone="red">评分异常</Pill> : <SubmissionStatusTag status={row.status} /> },
    {
      title: '完成度',
      width: 154,
      render: (_, row) => {
        const rate = Math.round((row.answered / Math.max(1, row.questionCount)) * 100);
        const done = row.status !== 'in_progress' && row.status !== 'discarded';
        return (
          <div
            className={`grading-completion${done ? ' is-done' : ''}`}
            title={`已完成 ${row.answered}/${row.questionCount} 题`}
          >
            <span className="grading-completion-bar" aria-hidden>
              <i style={{ width: `${rate}%` }} />
            </span>
            <span className="grading-completion-count">{row.answered}/{row.questionCount} 题</span>
            <span className="grading-completion-pct">{rate}%</span>
          </div>
        );
      },
    },
    {
      title: '自动分',
      width: 84,
      render: (_, row) => <span className="tabular-nums text-ui-secondary">{scoreText(row.autoScore)}</span>,
    },
    {
      title: '最终分',
      width: 96,
      render: (_, row) => {
        const value = row.finalScore ?? row.autoScore;
        if (value == null) return <Text type="secondary">—</Text>;
        return (
          <span className="font-semibold tabular-nums" style={{ color: scoreColor(value, exam.totalScore) }}>
            {scoreText(value)}
            <span className="ml-1 text-[10.5px] font-normal text-ui-tertiary">/ {scoreText(exam.totalScore)}</span>
          </span>
        );
      },
    },
    {
      title: '评分状态',
      width: 116,
      render: (_, row) =>
        row.needsReview > 0 || row.aiGraded > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            {row.needsReview > 0 ? <Pill tone="amber">待人工 {row.needsReview} 题</Pill> : null}
            {row.aiGraded > 0 ? <Pill tone="blue">AI 初评 {row.aiGraded} 题</Pill> : null}
          </div>
        ) : <Text type="secondary">—</Text>,
    },
    {
      title: '提交时间',
      width: 140,
      render: (_, row) => (
        <Text type="secondary" style={{ fontSize: 11.5 }}>
          {formatDate(row.submittedAt)}
        </Text>
      ),
    },
    {
      title: '',
      width: 74,
      render: (_, row) => row.gradingFailed ? (
        <Button size="small" type="link" loading={busy} onClick={async (event) => {
          event.stopPropagation();
          if (busy) return;
          setBusy(true);
          try {
            await post(`/api/teacher/submissions/${row.id}/retry-grading`);
            void message.success('已重新排队评分');
            await load();
          } catch (error) {
            void message.error(error instanceof Error ? error.message : '重试失败');
          } finally { setBusy(false); }
        }}>重新评分</Button>
      ) : row.status === 'graded' ? (
        <Button
          size="small"
          type="link"
          onClick={(event) => {
            event.stopPropagation();
            openSubmission(row);
          }}
        >
          批改
        </Button>
      ) : null,
    },
  ];

  return (
    <Page className="teacher-layout-grading">
      <PageHeader
        back={
          <Button type="link" icon={<ArrowLeftOutlined />} className="!px-0" onClick={() => navigate('/teacher')}>
            返回考试列表
          </Button>
        }
        title={exam.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2.5">
            <ExamStatusTag status={exam.status} />
            {exam.resultsPublished ? <Pill tone="green">成绩已发布</Pill> : null}
          </span>
        }
        extra={
          <>
            <Button icon={<BarChartOutlined />} onClick={() => navigate(`/teacher/analytics?examId=${examId}`)}>
              学情分析
            </Button>
            {exam.status === 'published' ? <Button loading={busy} onClick={endExam}>结束考试</Button> : null}
            <Button
              type={exam.resultsPublished ? 'default' : 'primary'}
              danger={exam.resultsPublished}
              loading={busy}
              onClick={toggleResults}
            >
              {exam.resultsPublished ? '撤回成绩' : '发布成绩'}
            </Button>
          </>
        }
      />


      <ExamMonitor
        exam={exam}
        activeRows={activeRows}
        activeAverageAnswered={stats.activeAverageAnswered}
        submittedAverageCompletion={stats.submittedAverageCompletion}
      />

      {loadFailed ? (
        <Alert className="mb-4" type="warning" showIcon title="刷新失败，仍显示上次数据"
          description={lastSync ? `上次更新：${formatDate(lastSync)}` : undefined}
          action={<Button icon={<ReloadOutlined />} onClick={() => void load()}>重试</Button>} />
      ) : null}

      {aiConfigLoaded && !aiConfig && manualQuestionCount > 0 ? (
        <Alert
          className="mb-4"
          type="info"
          showIcon
          title="主观题还没有 AI 初评"
          description="还没有配置模型服务。简答、主观填空等题目会保留为人工评分；配置后 AI 会先给初评分，可再人工修改。"
          action={<Button size="small" onClick={() => navigate('/teacher/ai')}>配置 AI</Button>}
        />
      ) : null}

      <Card className="mb-4" styles={{ body: { padding: '14px 16px' } }}>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented className="max-w-full overflow-x-auto"
            value={filter}
            onChange={(value) => updateQuery({ queue: value === 'all' ? null : String(value) })}
            options={[
              { label: `全部（${rows.length}）`, value: 'all' },
              { label: `未开始（${stats.notStarted}）`, value: 'not_started' },
              { label: `答题中（${stats.active}）`, value: 'active' },
              { label: `需校准（${stats.review}）`, value: 'review' },
              { label: `评分异常（${exam.progress.failed}）`, value: 'failed' },
            ]}
          />
          <Select
            value={classFilter}
            onChange={(value) => updateQuery({ classId: value === 'all' ? null : String(value) })}
            style={{ width: 150, maxWidth: '100%' }}
            options={[{ value: 'all', label: '全部班级' }, ...classOptions]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined className="text-ui-tertiary" />}
            placeholder="搜索姓名或学号"
            value={keyword}
            onChange={(event) => updateQuery({ q: event.target.value })}
            style={{ width: 220, maxWidth: '100%' }}
          />
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto text-[11.5px] text-ui-tertiary">
            <span>筛选结果 {visible.length} 人</span>
            {classFilter !== 'all' || keyword ? (
              <Button
                size="small"
                type="text"
                onClick={() => {
                  updateQuery({ classId: null, q: null });
                }}
              >
                清除筛选
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      <Card styles={{ body: { padding: 0 } }}>
        <TableSurface>
          <Table
            rowKey="studentId"
            columns={columns}
            dataSource={visible}
            pagination={{
              pageSize: 12,
              showSizeChanger: false,
              showTotal: (total) => `共 ${total} 名学生`,
            }}
            scroll={{ x: 1034 }}
            locale={{
              emptyText:
                rows.length === 0
                  ? '这场考试还没有应考学生，发布时固定的应考名单会出现在这里'
                  : filter === 'not_started'
                    ? '所有学生都已开始考试'
                    : filter === 'active'
                      ? '暂无学生正在作答'
                      : '当前筛选条件下没有学生',
            }}
            onRow={(record) => ({
              onClick: record.status === 'graded' && record.id != null ? () => openSubmission(record) : undefined,
              style: { cursor: record.status === 'graded' && record.id != null ? 'pointer' : 'default' },
            })}
          />
        </TableSurface>
      </Card>
    </Page>
  );
}
