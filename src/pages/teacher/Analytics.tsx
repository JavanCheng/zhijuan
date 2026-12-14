import './analytics.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert,
  App as AntApp,
  Button,
  Progress,
  Segmented,
  Select,
  Skeleton,
  Table,
  Tabs,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  BarChartOutlined,
  CheckCircleOutlined,
  DownloadOutlined,
  FallOutlined,
  FileTextOutlined,
  ReloadOutlined,
  RiseOutlined,
  StarOutlined,
  TeamOutlined,
  TrophyOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { api } from '../../api';
import type {
  AnalyticsExamOption,
  AnalyticsMeta,
  AnalyticsPayload,
  ClassAnalytics,
  ExamRosterRow,
  QuestionAnalytics,
  StudentAnalytics,
} from '../../../shared/types';
import {
  EmptyState,
  ExamStatusTag,
  Page,
  PageHeader,
  Panel,
  Pill,
  StatCard,
  TableSurface,
  TypeTag,
} from '../../ui';
import { formatDate, scoreText, typeLabel } from '../../format';
import { CHART_COLORS, Chart, axisLabel, chartTooltip, splitLine } from '../../charts/Chart';
import { QuestionAnalyticsDrawer } from './QuestionAnalyticsDrawer';
import { StudentProfileDrawer } from './StudentProfileDrawer';
import { filteredAnalyticsCsv } from './analytics-csv';

const { Text } = Typography;

type TabKey = 'overview' | 'classes' | 'students' | 'questions';
type StudentView = 'all' | 'attention' | 'belowPass' | 'review' | 'unsubmitted';

interface InsightAction {
  label: string;
  onClick: () => void;
}

interface Insight {
  key: string;
  icon: ReactNode;
  text: ReactNode;
  action?: InsightAction;
}

type RosterRow = ExamRosterRow & { graded: StudentAnalytics | null; rate: number | null };

const BUCKET_COLORS = ['var(--ui-status-danger-accent)', 'var(--ui-status-warning-accent)', 'var(--ui-content-secondary)', 'var(--ui-status-info-accent)', 'var(--ui-status-success-accent)'];

const shortTitle = (title: string, max = 8) => (title.length > max ? `${title.slice(0, max)}…` : title);
const percent = (score: number, total: number) => (total > 0 ? Math.round((score / total) * 1000) / 10 : 0);
const parseIds = (value: string | null): number[] =>
  (value ?? '')
    .split(',')
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0);

const TAB_KEYS: TabKey[] = ['overview', 'classes', 'students', 'questions'];
const STUDENT_VIEWS: Array<{ label: string; value: StudentView }> = [
  { label: '全部', value: 'all' },
  { label: '需关注', value: 'attention' },
  { label: '低于及格', value: 'belowPass' },
  { label: '待校准', value: 'review' },
  { label: '未交', value: 'unsubmitted' },
];

function rateColor(rate: number, kind: 'accent' | 'text' = 'accent'): string {
  if (rate >= 85) return `var(--ui-status-success-${kind})`;
  if (rate >= 70) return `var(--ui-status-info-${kind})`;
  if (rate >= 60) return `var(--ui-status-warning-${kind})`;
  return `var(--ui-status-danger-${kind})`;
}

function rosterRate(row: RosterRow): number | null {
  return row.graded && row.graded.totalScore > 0 ? percent(row.graded.score, row.graded.totalScore) : null;
}

function attentionLevel(row: RosterRow): number {
  if (row.status === 'not_started' || row.status === 'discarded') return 0;
  if (row.status === 'in_progress' || row.status === 'submitted' || row.status === 'grading') return 1;
  if (row.graded && row.graded.needsReview > 0) return 2;
  if (row.graded && rosterRate(row) != null && (rosterRate(row) as number) < 60) return 3;
  return 4;
}

function examOptionLabel(exam: AnalyticsExamOption): string {
  const date = (exam.startAt ?? exam.createdAt).slice(0, 10);
  const state = exam.status === 'closed' ? '已结束' : '进行中';
  return `${exam.title} · ${state} · ${date} · 已评 ${exam.gradedCount} 人`;
}

function buildInsights(
  data: AnalyticsPayload,
  actions: {
    openQuestion: (id: number) => void;
    goGrading: (queue?: string) => void;
    openStudents: (view: StudentView) => void;
    goClasses: () => void;
  },
): Insight[] {
  if (data.kpi.graded === 0) return [];
  const items: Insight[] = [];
  const weak = [...data.questions].sort((a, b) => a.scoreRate - b.scoreRate || a.seq - b.seq)[0];
  if (weak) {
    const wrong = weak.optionStats
      ?.filter((option) => !option.correct && option.count > 0)
      .sort((a, b) => b.count - a.count)[0];
    const detail = wrong
      ? `；错选 ${wrong.key} 的人最多（${wrong.count} 人）`
      : weak.unanswered > 0
        ? `；${weak.unanswered} 人未作答`
        : '';
    items.push({
      key: 'weak-question',
      icon: <WarningOutlined />,
      text: `第 ${weak.seq} 题（${typeLabel(weak.type)}）得分率 ${weak.scoreRate}%${detail}，建议优先讲评。`,
      action: { label: `看第 ${weak.seq} 题`, onClick: () => actions.openQuestion(weak.id) },
    });
  }

  const attendance = data.attendance;
  const normalPending = Math.max(0, attendance.grading - attendance.failed);
  const pendingParts: string[] = [];
  if (attendance.failed > 0) pendingParts.push(`${attendance.failed} 份评分异常`);
  if (normalPending > 0) pendingParts.push(`${normalPending} 份待批改`);
  if (attendance.needsReview > 0) pendingParts.push(`${attendance.needsReview} 份答卷待校准`);
  if (attendance.inProgress > 0) pendingParts.push(`${attendance.inProgress} 人作答中`);
  if (attendance.unsubmitted > 0) pendingParts.push(`${attendance.unsubmitted} 人未交`);
  if (pendingParts.length) {
    let action: InsightAction;
    if (attendance.failed > 0) action = { label: '处理评分异常', onClick: () => actions.goGrading('failed') };
    else if (attendance.needsReview > 0) action = { label: '去校准', onClick: () => actions.goGrading('review') };
    else if (attendance.grading > 0) action = { label: '去批改台', onClick: () => actions.goGrading() };
    else if (attendance.unsubmitted > 0) action = { label: '查看未交', onClick: () => actions.openStudents('unsubmitted') };
    else action = { label: '查看名单', onClick: () => actions.openStudents('attention') };
    items.push({
      key: 'pending',
      icon: <CheckCircleOutlined />,
      text: `还有 ${pendingParts.join('、')}；成绩统计只包含已评答卷。`,
      action,
    });
  }

  if (data.trend.length >= 2) {
    const current = data.trend[data.trend.length - 1];
    const previous = data.trend[data.trend.length - 2];
    const delta = Math.round((current.avg - previous.avg) * 10) / 10;
    items.push({
      key: 'trend',
      icon: delta >= 0 ? <RiseOutlined /> : <FallOutlined />,
      text: `与上一场相比，平均得分率${delta > 0 ? `提升 ${delta}` : delta < 0 ? `下降 ${Math.abs(delta)}` : '持平'}${delta !== 0 ? ' 个百分点' : ''}。`,
    });
  }

  const classes = data.classes.filter((item) => item.graded > 0).sort((a, b) => b.avg - a.avg);
  if (classes.length > 1) {
    const best = classes[0];
    const worst = classes[classes.length - 1];
    items.push({
      key: 'class-gap',
      icon: <TrophyOutlined />,
      text: `${best.name} 平均分最高（${scoreText(best.avg)} 分），${worst.name} 最低（${scoreText(worst.avg)} 分），相差 ${scoreText(best.avg - worst.avg)} 分。`,
      action: { label: '看班级对比', onClick: actions.goClasses },
    });
  }

  if (!items.length) {
    items.push({
      key: 'summary',
      icon: <CheckCircleOutlined />,
      text: `本场已评 ${data.kpi.graded} 人，平均得分率 ${percent(data.kpi.avg, data.exam.totalScore)}%。`,
    });
  }
  return items.slice(0, 3);
}

function rosterStatusTag(row: ExamRosterRow) {
  if (row.status === 'not_started') return <Pill tone="gray">未开始</Pill>;
  if (row.status === 'discarded') return <Pill tone="gray">未收卷</Pill>;
  if (row.gradingFailed) return <Pill tone="red">评分异常</Pill>;
  if (row.status === 'graded') {
    return row.needsReview > 0
      ? <Pill tone="amber">已评 · 待校准</Pill>
      : <Pill tone="green">已评分</Pill>;
  }
  if (row.status === 'submitted') return <Pill tone="amber">待批改</Pill>;
  if (row.status === 'grading') return <Pill tone="blue">自动评分中</Pill>;
  return <Pill tone="gray">作答中</Pill>;
}

function AttendanceSegment({
  label,
  value,
  hint,
  tone,
  onClick,
}: {
  label: string;
  value: number;
  hint?: string;
  tone?: 'warning' | 'danger' | 'success';
  onClick?: () => void;
}) {
  const content = (
    <>
      <span>{label}</span>
      <strong>{value}</strong>
    </>
  );
  const className = `attendance-stat${tone ? ` is-${tone}` : ''}${onClick ? ' is-action' : ''}`;
  return onClick ? (
    <button type="button" className={className} title={hint} onClick={onClick}>{content}</button>
  ) : (
    <span className={className} title={hint}>{content}</span>
  );
}

export function TeacherAnalytics() {
  const navigate = useNavigate();
  const { message } = AntApp.useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useMemo(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('tab');
    return next.toString();
  }, [searchParams]);
  const latestSearch = useRef(searchParams);
  latestSearch.current = searchParams;

  const [meta, setMeta] = useState<AnalyticsMeta | null>(null);
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [dataQuery, setDataQuery] = useState<string | null>(null);
  const lastFetchKey = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [metaFailed, setMetaFailed] = useState(false);
  const [dataFailed, setDataFailed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [profileId, setProfileId] = useState<number | null>(null);
  const [questionId, setQuestionId] = useState<number | null>(null);
  const tabsAnchorRef = useRef<HTMLDivElement>(null);
  const [studentView, setStudentView] = useState<StudentView>('all');

  const classIds = useMemo(() => parseIds(searchParams.get('classIds')), [searchParams]);
  const studentIds = useMemo(() => parseIds(searchParams.get('studentIds')), [searchParams]);
  const rawTab = searchParams.get('tab');
  const tab: TabKey = TAB_KEYS.includes(rawTab as TabKey) ? rawTab as TabKey : 'overview';
  const selectedExamId = Number(searchParams.get('examId')) || data?.exam.id || meta?.exams[0]?.id;

  useEffect(() => {
    let alive = true;
    api<AnalyticsMeta>('/api/teacher/analytics/meta')
      .then((result) => {
        if (!alive) return;
        setMeta(result);
        setMetaFailed(false);
      })
      .catch((err) => {
        if (!alive) return;
        setMetaFailed(true);
        void message.error({ key: 'teacher-analytics-meta-load', content: err instanceof Error ? err.message : '加载失败' });
      });
    return () => { alive = false; };
  }, [refreshKey, message]);

  useEffect(() => {
    if (!meta) return;
    if (!meta.exams.length) {
      setLoading(false);
      return;
    }
    let alive = true;
    const requested = new URLSearchParams(query);
    if (!requested.get('examId')) {
      const fallback = meta.exams.find((exam) => exam.gradedCount > 0) ?? meta.exams[0];
      requested.set('examId', String(fallback.id));
    }
    const fetchKey = `${requested.toString()}|${refreshKey}`;
    if (lastFetchKey.current === fetchKey) return;
    setLoading(true);
    api<AnalyticsPayload>(`/api/teacher/analytics${requested.toString() ? `?${requested.toString()}` : ''}`)
      .then((result) => {
        if (!alive) return;
        lastFetchKey.current = fetchKey;
        setData(result);
        setDataQuery(requested.toString());
        setDataFailed(false);

        // 把服务端裁剪后的筛选值写回 URL：无效的班级 / 学生选择不会留下空表。
        const current = latestSearch.current;
        const next = new URLSearchParams(current);
        let changed = false;
        if (!next.get('examId')) {
          next.set('examId', requested.get('examId') ?? String(result.exam.id));
          changed = true;
        }
        const classValue = result.filters.classIds.join(',');
        if ((next.get('classIds') ?? '') !== classValue) {
          if (classValue) next.set('classIds', classValue);
          else next.delete('classIds');
          changed = true;
        }
        const studentValue = result.filters.studentIds.join(',');
        if ((next.get('studentIds') ?? '') !== studentValue) {
          if (studentValue) next.set('studentIds', studentValue);
          else next.delete('studentIds');
          changed = true;
        }
        if (changed) setSearchParams(next, { replace: true });
      })
      .catch((err) => {
        if (!alive) return;
        setDataFailed(true);
        void message.error({ key: 'teacher-analytics-data-load', content: err instanceof Error ? err.message : '加载失败' });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [meta, query, refreshKey, message, setSearchParams]);

  const updateQuery = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(patch)) {
        if (value == null || value === '') next.delete(key);
        else next.set(key, value);
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const revealTabContent = useCallback(() => {
    window.requestAnimationFrame(() => {
      const anchor = tabsAnchorRef.current;
      if (!anchor) return;
      const topbar = document.querySelector<HTMLElement>('.app-topbar');
      const filterBar = document.querySelector<HTMLElement>('.filter-bar');
      const offset = (topbar?.getBoundingClientRect().height ?? 0) + (filterBar?.getBoundingClientRect().height ?? 0) + 12;
      const top = anchor.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    });
  }, []);

  const changeTab = useCallback((next: TabKey, reveal = false) => {
    updateQuery({ tab: next === 'overview' ? null : next });
    if (reveal) revealTabContent();
  }, [updateQuery, revealTabContent]);

  function changeExam(examId: number) {
    const next = new URLSearchParams(searchParams);
    next.set('examId', String(examId));
    next.delete('classIds');
    next.delete('studentIds');
    setSearchParams(next, { replace: true });
    setStudentView('all');
    setQuestionId(null);
    setProfileId(null);
  }

  function changeClasses(ids: number[]) {
    const next = new URLSearchParams(searchParams);
    if (ids.length) next.set('classIds', ids.join(','));
    else next.delete('classIds');
    const allowed = new Set(
      (data?.scope.students ?? meta?.students ?? [])
        .filter((student) => !ids.length || (student.classId != null && ids.includes(student.classId)))
        .map((student) => student.id),
    );
    const kept = studentIds.filter((id) => allowed.has(id));
    if (kept.length) next.set('studentIds', kept.join(','));
    else next.delete('studentIds');
    setSearchParams(next, { replace: true });
  }

  function changeStudents(ids: number[]) {
    updateQuery({ studentIds: ids.length ? ids.join(',') : null });
  }

  function clearFilters() {
    const next = new URLSearchParams(searchParams);
    next.delete('classIds');
    next.delete('studentIds');
    setSearchParams(next, { replace: true });
    setStudentView('all');
  }

  const scopeClasses = useMemo(
    () => data?.scope.classes ?? (meta?.classes ?? []).map((item) => ({ id: item.id, name: item.name, expected: item.studentCount })),
    [data, meta],
  );
  const scopeStudents = useMemo(() => data?.scope.students ?? meta?.students ?? [], [data, meta]);

  const studentGroups = useMemo(() => {
    const groups = new Map<string, { label: string; options: Array<{ value: number; label: string }> }>();
    const allowedClasses = new Set(classIds);
    for (const student of scopeStudents) {
      if (allowedClasses.size && (student.classId == null || !allowedClasses.has(student.classId))) continue;
      const key = student.classId == null ? 'unassigned' : String(student.classId);
      const group = groups.get(key) ?? { label: student.className ?? '未分班', options: [] };
      group.options.push({ value: student.id, label: `${student.name}（${student.studentNo || '—'}）` });
      groups.set(key, group);
    }
    return [...groups.values()].filter((group) => group.options.length > 0);
  }, [scopeStudents, classIds]);

  const studentRows = useMemo<RosterRow[]>(() => {
    if (!data) return [];
    const graded = new Map(data.students.map((student) => [student.id, student]));
    return data.roster
      .map((row) => {
        const item = graded.get(row.studentId) ?? null;
        const merged = { ...row, graded: item } as RosterRow;
        merged.rate = rosterRate(merged);
        return merged;
      })
      .sort((a, b) => attentionLevel(a) - attentionLevel(b)
        || (a.className ?? '').localeCompare(b.className ?? '', 'zh-CN')
        || a.studentNo.localeCompare(b.studentNo, 'zh-CN')
        || a.studentId - b.studentId);
  }, [data]);

  const studentViewCounts = useMemo(() => ({
    all: studentRows.length,
    attention: studentRows.filter((row) => attentionLevel(row) < 4).length,
    belowPass: studentRows.filter((row) => row.rate != null && row.rate < 60).length,
    review: studentRows.filter((row) => (row.graded?.needsReview ?? 0) > 0).length,
    unsubmitted: studentRows.filter((row) => row.status === 'not_started' || row.status === 'discarded').length,
  }), [studentRows]);

  const visibleStudents = useMemo(() => {
    if (studentView === 'all') return studentRows;
    if (studentView === 'attention') return studentRows.filter((row) => attentionLevel(row) < 4);
    if (studentView === 'belowPass') return studentRows.filter((row) => row.rate != null && row.rate < 60);
    if (studentView === 'review') return studentRows.filter((row) => (row.graded?.needsReview ?? 0) > 0);
    return studentRows.filter((row) => row.status === 'not_started' || row.status === 'discarded');
  }, [studentRows, studentView]);

  const compareStudents = useMemo(() => {
    if (!data) return [];
    const selected = new Set(studentIds);
    return data.students
      .filter((student) => selected.has(student.id))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 8);
  }, [data, studentIds]);

  const selectedGradedCount = useMemo(() => {
    if (!data) return 0;
    const selected = new Set(studentIds);
    return data.students.filter((student) => selected.has(student.id)).length;
  }, [data, studentIds]);

  const weakQuestions = useMemo(
    () => [...(data?.questions ?? [])].sort((a, b) => a.scoreRate - b.scoreRate || a.seq - b.seq).slice(0, 6),
    [data],
  );
  const selectedQuestionIndex = data && questionId != null ? data.questions.findIndex((question) => question.id === questionId) : -1;
  const selectedQuestion = selectedQuestionIndex >= 0 ? data!.questions[selectedQuestionIndex] : null;

  const distributionOption = useMemo(() => {
    const distribution = data?.distribution ?? [];
    return {
      grid: { left: 12, right: 18, top: 26, bottom: 4, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
      xAxis: {
        type: 'category',
        data: distribution.map((item) => item.label),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel(),
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        name: '人数',
        nameTextStyle: { color: 'var(--ui-content-tertiary)', fontSize: 11, padding: [0, 0, 0, -14] },
        axisLabel: axisLabel(),
        splitLine: splitLine(),
      },
      series: [
        {
          type: 'bar',
          barWidth: '48%',
          data: distribution.map((item, index) => ({
            value: item.count,
            itemStyle: { color: BUCKET_COLORS[index], borderRadius: [7, 7, 2, 2] },
          })),
          label: { show: true, position: 'top', color: 'var(--ui-content-secondary)', fontSize: 11 },
        },
      ],
    };
  }, [data]);

  const trendOption = useMemo(() => {
    const trend = data?.trend ?? [];
    return {
      grid: { left: 10, right: 16, top: 36, bottom: 4, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', valueFormatter: (value: number) => `${value}%` },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { color: 'var(--ui-content-secondary)', fontSize: 11 },
      },
      xAxis: {
        type: 'category',
        data: trend.map((item) => shortTitle(item.title)),
        boundaryGap: false,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel({ interval: 0, rotate: trend.length > 4 ? 18 : 0 }),
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLabel: axisLabel({ formatter: '{value}%' }),
        splitLine: splitLine(),
      },
      series: [
        {
          name: '平均得分率',
          type: 'line',
          smooth: true,
          symbolSize: 7,
          data: trend.map((item) => item.avg),
          lineStyle: { width: 3, color: CHART_COLORS[0] },
          itemStyle: { color: CHART_COLORS[0] },
          areaStyle: { color: 'var(--ui-status-info-bg)' },
          label: { show: true, position: 'top', color: 'var(--ui-action-primary)', fontSize: 10.5, formatter: '{c}%' },
        },
        {
          name: '最高',
          type: 'line',
          smooth: true,
          symbolSize: 4,
          data: trend.map((item) => item.max),
          lineStyle: { width: 1.5, type: 'dashed', color: 'var(--ui-status-success-accent)' },
          itemStyle: { color: 'var(--ui-status-success-accent)' },
        },
        {
          name: '最低',
          type: 'line',
          smooth: true,
          symbolSize: 4,
          data: trend.map((item) => item.min),
          lineStyle: { width: 1.5, type: 'dashed', color: 'var(--ui-status-warning-accent)' },
          itemStyle: { color: 'var(--ui-status-warning-accent)' },
        },
      ],
    };
  }, [data]);

  const classScoreOption = useMemo(() => {
    const classes = data?.classes ?? [];
    return {
      grid: { left: 10, right: 16, top: 38, bottom: 4, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { color: 'var(--ui-content-secondary)', fontSize: 11 },
      },
      xAxis: {
        type: 'category',
        data: classes.map((item) => item.name),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel(),
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: data?.exam.totalScore ?? undefined,
        axisLabel: axisLabel(),
        splitLine: splitLine(),
      },
      series: [
        {
          name: '平均分',
          type: 'bar',
          barWidth: '38%',
          data: classes.map((item) => item.avg),
          itemStyle: { color: 'var(--ui-action-primary)', borderRadius: [7, 7, 0, 0] },
          label: { show: true, position: 'top', color: 'var(--ui-content-secondary)', fontSize: 10.5 },
        },
        {
          name: '最高分',
          type: 'line',
          smooth: true,
          symbolSize: 6,
          data: classes.map((item) => item.max),
          lineStyle: { width: 1.5, type: 'dashed', color: 'var(--ui-status-success-accent)' },
          itemStyle: { color: 'var(--ui-status-success-accent)' },
        },
        {
          name: '最低分',
          type: 'line',
          smooth: true,
          symbolSize: 6,
          data: classes.map((item) => item.min),
          lineStyle: { width: 1.5, type: 'dashed', color: 'var(--ui-status-warning-accent)' },
          itemStyle: { color: 'var(--ui-status-warning-accent)' },
        },
      ],
    };
  }, [data]);

  const classRateOption = useMemo(() => {
    const classes = data?.classes ?? [];
    return {
      grid: { left: 10, right: 16, top: 38, bottom: 4, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', valueFormatter: (value: number) => `${value}%` },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { color: 'var(--ui-content-secondary)', fontSize: 11 },
      },
      xAxis: {
        type: 'category',
        data: classes.map((item) => item.name),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel(),
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLabel: axisLabel({ formatter: '{value}%' }),
        splitLine: splitLine(),
      },
      series: [
        {
          name: '及格率',
          type: 'bar',
          barWidth: '30%',
          data: classes.map((item) => item.passRate),
          itemStyle: { color: 'var(--ui-status-success-accent)', borderRadius: [6, 6, 0, 0] },
          label: { show: true, position: 'top', color: 'var(--ui-status-success-text)', fontSize: 10.5, formatter: '{c}%' },
        },
        {
          name: '优秀率',
          type: 'bar',
          barWidth: '30%',
          data: classes.map((item) => item.excellentRate),
          itemStyle: { color: 'var(--ui-status-warning-accent)', borderRadius: [6, 6, 0, 0] },
          label: { show: true, position: 'top', color: 'var(--ui-status-warning-text)', fontSize: 10.5, formatter: '{c}%' },
        },
      ],
    };
  }, [data]);

  const classDistributionOption = useMemo(() => {
    const classes = data?.classes ?? [];
    const labels = (data?.distribution ?? []).map((item) => item.label);
    return {
      grid: { left: 10, right: 16, top: 38, bottom: 26, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: {
        bottom: 0,
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: 'var(--ui-content-secondary)', fontSize: 11 },
      },
      xAxis: {
        type: 'category',
        data: classes.map((item) => item.name),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel(),
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLabel: axisLabel(),
        splitLine: splitLine(),
      },
      series: labels.map((label, index) => ({
        name: label,
        type: 'bar',
        stack: 'total',
        barWidth: '44%',
        data: classes.map((item) => item.buckets[index] ?? 0),
        itemStyle: {
          color: BUCKET_COLORS[index],
          borderRadius: index === labels.length - 1 ? [4, 4, 0, 0] : 0,
        },
      })),
    };
  }, [data]);

  const classTrendOption = useMemo(() => {
    const trend = data?.trend ?? [];
    const series = (data?.classTrend ?? [])
      .filter((item) => item.points.length > 0)
      .map((item, index) => {
        const byExam = new Map(item.points.map((point) => [point.examId, point.avg]));
        return {
          name: item.name,
          type: 'line',
          smooth: true,
          connectNulls: true,
          symbolSize: 5,
          data: trend.map((point) => byExam.get(point.examId) ?? null),
          lineStyle: { width: 2, color: CHART_COLORS[index % CHART_COLORS.length] },
          itemStyle: { color: CHART_COLORS[index % CHART_COLORS.length] },
        };
      });
    return {
      grid: { left: 10, right: 16, top: 36, bottom: 4, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', valueFormatter: (value: number) => `${value}%` },
      legend: {
        top: 0,
        right: 0,
        type: 'scroll',
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { color: 'var(--ui-content-secondary)', fontSize: 11 },
      },
      xAxis: {
        type: 'category',
        data: trend.map((item) => shortTitle(item.title)),
        boundaryGap: false,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel({ interval: 0, rotate: trend.length > 4 ? 18 : 0 }),
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLabel: axisLabel({ formatter: '{value}%' }),
        splitLine: splitLine(),
      },
      series,
    };
  }, [data]);

  const questionRateOption = useMemo(() => {
    const questions = data?.questions ?? [];
    return {
      grid: { left: 12, right: 48, top: 14, bottom: 8, containLabel: true },
      tooltip: {
        ...chartTooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (value: number) => `${value}%`,
      },
      xAxis: {
        type: 'value',
        min: 0,
        max: 100,
        axisLabel: axisLabel({ formatter: '{value}%' }),
        splitLine: splitLine(),
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: questions.map((item) => `第${item.seq}题`),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: axisLabel(),
      },
      series: [
        {
          type: 'bar',
          barWidth: '52%',
          data: questions.map((item) => ({
            value: item.scoreRate,
            itemStyle: { color: rateColor(item.scoreRate), borderRadius: [0, 6, 6, 0] },
          })),
          label: {
            show: true,
            position: 'right',
            color: 'var(--ui-content-secondary)',
            fontSize: 10.5,
            formatter: '{c}%',
          },
        },
      ],
    };
  }, [data]);

  const studentScoreOption = useMemo(() => {
    return {
      grid: { left: 10, right: 54, top: 26, bottom: 4, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
      xAxis: {
        type: 'category',
        data: compareStudents.map((student) => student.name),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel({ hideOverlap: true, overflow: 'truncate', width: 80 }),
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: data?.exam.totalScore ?? undefined,
        axisLabel: axisLabel(),
        splitLine: splitLine(),
      },
      series: [
        {
          type: 'bar',
          barWidth: '44%',
          data: compareStudents.map((student, index) => {
            const color = CHART_COLORS[index % CHART_COLORS.length];
            return {
              value: student.score,
              itemStyle: { color, borderRadius: [7, 7, 0, 0] },
            };
          }),
          label: { show: true, position: 'top', color: 'var(--ui-content-secondary)', fontSize: 10.5 },
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: 'var(--ui-status-warning-accent)', type: 'dashed', width: 1.5 },
            label: {
              show: true,
              position: 'insideEndTop',
              color: 'var(--ui-status-warning-text)',
              fontSize: 10,
              formatter: '平均 {c}',
              padding: [0, 0, 2, 4],
            },
            data: [{ type: 'average' }],
          },
        },
      ],
    };
  }, [compareStudents, data]);

  const studentQuestionOption = useMemo(() => {
    const questions = data?.questions ?? [];
    return {
      grid: { left: 10, right: 18, top: 38, bottom: 32, containLabel: true },
      tooltip: { ...chartTooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: {
        type: 'scroll',
        bottom: 0,
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: 'var(--ui-content-secondary)', fontSize: 11 },
      },
      xAxis: {
        type: 'category',
        data: questions.map((question) => `第${question.seq}题`),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: 'var(--ui-border-default)' } },
        axisLabel: axisLabel(),
      },
      yAxis: {
        type: 'value',
        min: 0,
        axisLabel: axisLabel(),
        splitLine: splitLine(),
      },
      series: compareStudents.map((student, index) => ({
        name: student.name,
        type: 'bar',
        barMaxWidth: 22,
        data: student.questionScores.map((score) => score ?? 0),
        itemStyle: { color: CHART_COLORS[index % CHART_COLORS.length], borderRadius: [4, 4, 0, 0] },
      })),
    };
  }, [compareStudents, data]);

  const passCount = data?.kpi.passCount ?? 0;
  const excellentCount = data?.kpi.excellentCount ?? 0;
  const avgScoreRate = data ? percent(data.kpi.avg, data.exam.totalScore) : 0;
  const canExport = Boolean(data?.roster.length && !loading && !dataFailed && dataQuery === query);

  function exportCsv() {
    if (!data || !canExport) return;
    const csv = filteredAnalyticsCsv(data);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${data.exam.title}-学情明细.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const goGrading = useCallback((queue?: string) => {
    if (!data) return;
    navigate(`/teacher/exam/${data.exam.id}/grading${queue ? `?queue=${queue}` : ''}`);
  }, [data, navigate]);

  const openStudents = useCallback((view: StudentView) => {
    setStudentView(view);
    updateQuery({ tab: 'students' });
    revealTabContent();
  }, [updateQuery, revealTabContent]);

  const insights = useMemo(() => (data ? buildInsights(data, {
    openQuestion: setQuestionId,
    goGrading,
    openStudents,
    goClasses: () => changeTab('classes', true),
  }) : []), [data, goGrading, openStudents, changeTab]);

  const studentColumns: TableProps<RosterRow>['columns'] = [
    {
      title: '学生',
      dataIndex: 'studentName',
      width: 150,
      render: (_, row) => (
        <div className="leading-tight [overflow-wrap:anywhere]">
          <div className="text-[13px] font-medium text-ui-primary">{row.studentName}</div>
          <div className="text-[10.5px] text-ui-tertiary">{row.studentNo || '—'}</div>
        </div>
      ),
    },
    {
      title: '班级',
      dataIndex: 'className',
      width: 112,
      render: (value: string | null) => (value ? <Pill tone="teal">{value}</Pill> : <Text type="secondary">未分班</Text>),
    },
    {
      title: '状态',
      width: 132,
      render: (_, row) => rosterStatusTag(row),
    },
    {
      title: '得分',
      width: 116,
      sorter: (a, b) => (a.graded?.score ?? -1) - (b.graded?.score ?? -1),
      render: (_, row) => row.graded ? (
        <span className="font-semibold tabular-nums" style={{ color: rateColor(row.rate ?? 0, 'text') }}>
          {scoreText(row.graded.score)}
          <span className="ml-1 text-[11px] font-normal text-ui-tertiary">/ {scoreText(row.graded.totalScore)}</span>
        </span>
      ) : <Text type="secondary">—</Text>,
    },
    {
      title: '得分率',
      width: 154,
      sorter: (a, b) => (a.rate ?? -1) - (b.rate ?? -1),
      render: (_, row) => row.rate == null ? <Text type="secondary">—</Text> : (
        <div className="flex items-center gap-2">
          <Progress percent={row.rate} showInfo={false} size="small" strokeColor={rateColor(row.rate)} style={{ margin: 0, width: 76 }} trailColor="var(--ui-background-muted)" />
          <span className="tabular-nums text-[11.5px] text-ui-secondary">{row.rate}%</span>
        </div>
      ),
    },
    {
      title: '班级排名',
      width: 98,
      sorter: (a, b) => (a.graded?.classRank ?? 9999) - (b.graded?.classRank ?? 9999),
      render: (_, row) => row.graded ? <span className="tabular-nums text-ui-secondary">{row.graded.classRank} / {row.graded.classSize}</span> : <Text type="secondary">—</Text>,
    },
    {
      title: '总排名',
      width: 82,
      sorter: (a, b) => (a.graded?.rank ?? 9999) - (b.graded?.rank ?? 9999),
      render: (_, row) => row.graded ? <span className="tabular-nums text-ui-secondary">{row.graded.rank}</span> : <Text type="secondary">—</Text>,
    },
    {
      title: '操作',
      width: 132,
      render: (_, row) => (
        <div className="student-row-actions" onClick={(event) => event.stopPropagation()}>
          <Button size="small" type="link" onClick={() => setProfileId(row.studentId)}>画像</Button>
          {row.graded ? (
            <Button size="small" type="link" onClick={() => navigate(`/teacher/submission/${row.graded!.submissionId}`)}>批改</Button>
          ) : null}
        </div>
      ),
    },
  ];

  const classColumns: TableProps<ClassAnalytics>['columns'] = [
    {
      title: '班级',
      dataIndex: 'name',
      render: (value: string) => <span className="font-medium text-ui-primary [overflow-wrap:anywhere]">{value}</span>,
    },
    {
      title: '已交 / 应考',
      width: 124,
      render: (_, row) => <span className="tabular-nums">{row.submitted} / {row.expected}</span>,
    },
    {
      title: '已评',
      width: 78,
      render: (_, row) => <span className="tabular-nums">{row.graded}</span>,
    },
    {
      title: '平均分',
      width: 88,
      render: (_, row) => <span className="font-semibold tabular-nums">{row.graded ? scoreText(row.avg) : '—'}</span>,
    },
    {
      title: '及格率',
      width: 150,
      render: (_, row) => (
        <div className="flex items-center gap-2">
          <Progress percent={row.passRate} showInfo={false} size="small" strokeColor="var(--ui-status-success-accent)" style={{ margin: 0, width: 72 }} />
          <span className="tabular-nums text-[11.5px]">{row.graded ? `${row.passRate}%` : '—'}</span>
        </div>
      ),
    },
    {
      title: '优秀率',
      width: 150,
      render: (_, row) => (
        <div className="flex items-center gap-2">
          <Progress percent={row.excellentRate} showInfo={false} size="small" strokeColor="var(--ui-status-warning-accent)" style={{ margin: 0, width: 72 }} />
          <span className="tabular-nums text-[11.5px]">{row.graded ? `${row.excellentRate}%` : '—'}</span>
        </div>
      ),
    },
    {
      title: '待校准',
      width: 88,
      render: (_, row) => row.needsReview > 0 ? <Pill tone="amber">{row.needsReview} 人</Pill> : <Text type="secondary">—</Text>,
    },
    {
      title: '',
      width: 92,
      render: (_, row) => (
        <Button size="small" type="link" onClick={() => changeClasses([row.id])}>
          只看此班
        </Button>
      ),
    },
  ];

  const questionColumns: TableProps<QuestionAnalytics>['columns'] = [
    {
      title: '题号 / 大题',
      dataIndex: 'seq',
      width: 148,
      render: (_, row) => (
        <div className="leading-tight">
          <div className="font-semibold">第 {row.seq} 题</div>
          <div className="mt-1 text-[10.5px] text-ui-tertiary">{row.sectionTitle ?? '独立题目'}</div>
        </div>
      ),
    },
    { title: '题型', dataIndex: 'type', width: 82, render: (_, row) => <TypeTag type={row.type} /> },
    { title: '满分', dataIndex: 'score', width: 70, render: (value: number) => scoreText(value) },
    { title: '平均分', dataIndex: 'avgScore', width: 80, render: (value: number) => <span className="font-semibold tabular-nums">{scoreText(value)}</span> },
    {
      title: '得分率',
      width: 190,
      defaultSortOrder: 'ascend',
      sorter: (a, b) => a.scoreRate - b.scoreRate,
      render: (_, row) => (
        <div className="flex items-center gap-2">
          <Progress percent={row.scoreRate} showInfo={false} size="small" strokeColor={rateColor(row.scoreRate)} style={{ margin: 0, width: 94 }} />
          <span className="tabular-nums text-[11.5px]" style={{ color: rateColor(row.scoreRate, 'text') }}>{row.scoreRate}%</span>
        </div>
      ),
    },
    { title: '满分率', dataIndex: 'fullRate', width: 82, sorter: (a, b) => a.fullRate - b.fullRate, render: (value: number) => <span className="tabular-nums">{value}%</span> },
    { title: '零分率', dataIndex: 'zeroRate', width: 82, sorter: (a, b) => a.zeroRate - b.zeroRate, render: (value: number) => <span className="tabular-nums">{value}%</span> },
    {
      title: '未作答',
      width: 92,
      sorter: (a, b) => a.unanswered - b.unanswered,
      render: (_, row) => <span className="tabular-nums text-ui-secondary">{row.unanswered}</span>,
    },
    {
      title: '',
      width: 70,
      render: (_, row) => <Button size="small" type="link" onClick={() => setQuestionId(row.id)}>查看</Button>,
    },
  ];

  if (!meta) {
    return (
      <Page className="teacher-layout-analytics">
        <PageHeader title="学情看板" subtitle="从应考名单到逐题分析，优先定位讲评重点和需要关注的学生。" />
        {metaFailed ? (
          <EmptyState title="学情看板暂不可用" action={<Button onClick={() => setRefreshKey((key) => key + 1)}>重试</Button>} />
        ) : (
          <div className="grid gap-4">
            <Skeleton paragraph={{ rows: 2 }} />
            <Skeleton paragraph={{ rows: 6 }} />
          </div>
        )}
      </Page>
    );
  }

  if (!meta.exams.length) {
    return (
      <Page className="teacher-layout-analytics">
        <PageHeader
          title="学情看板"
          subtitle="先有一场已发布或已结束的考试，学生交卷并完成评分后，这里才会出现成绩与讲评建议。"
        />
        <EmptyState
          icon={<BarChartOutlined />}
          title="还没有可分析的考试"
          description="先从试卷库选择一份试卷创建考试，发布后学生作答，评分完成后即可查看本场学情。"
          action={<Button type="primary" onClick={() => navigate('/teacher')}>去考试管理</Button>}
        />
      </Page>
    );
  }

  const isFinal = Boolean(data && data.attendance.grading === 0 && data.attendance.inProgress === 0 && data.attendance.needsReview === 0);
  const hasGraded = Boolean(data && data.kpi.graded > 0);

  return (
    <Page className="teacher-layout-analytics">
      <PageHeader
        title="学情看板"
        subtitle="从应考名单到逐题分析，优先定位讲评重点和需要关注的学生。"
        extra={
          <>
            <Button icon={<FileTextOutlined />} disabled={!selectedExamId} onClick={() => selectedExamId && navigate(`/teacher/exam/${selectedExamId}`)}>
              考试详情
            </Button>
            <Button icon={<DownloadOutlined />} disabled={!canExport} onClick={exportCsv}>
              导出明细
            </Button>
          </>
        }
      />

      <div className="filter-bar mb-4" role="search" aria-label="学情筛选">
        <div className="filter-field" style={{ minWidth: 'min(100%, 300px)', flex: '1 1 320px' }}>
          <span className="filter-label">选择考试</span>
          <Select
            value={selectedExamId}
            onChange={changeExam}
            style={{ width: '100%' }}
            options={meta.exams.map((exam) => ({ value: exam.id, label: examOptionLabel(exam) }))}
          />
        </div>
        <div className="filter-field" style={{ minWidth: 'min(100%, 220px)', flex: '1 1 230px' }}>
          <span className="filter-label">班级（可多选）</span>
          <Select
            mode="multiple"
            allowClear
            value={classIds}
            onChange={changeClasses}
            maxTagCount="responsive"
            placeholder="全部班级"
            style={{ width: '100%' }}
            options={scopeClasses.map((item) => ({ value: item.id, label: `${item.name}（${item.expected} 人）` }))}
          />
        </div>
        <div className="filter-field" style={{ minWidth: 'min(100%, 240px)', flex: '1 1 250px' }}>
          <span className="filter-label">学生（可多选对比）</span>
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            value={studentIds}
            onChange={changeStudents}
            maxTagCount="responsive"
            placeholder={classIds.length ? '选择班级内的学生' : '全部学生'}
            style={{ width: '100%' }}
            options={studentGroups}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => setRefreshKey((value) => value + 1)}>
            刷新
          </Button>
          <Button type="text" onClick={clearFilters} disabled={!classIds.length && !studentIds.length}>
            清除筛选
          </Button>
        </div>
      </div>

      {!data && dataFailed && !loading ? (
        <EmptyState title="统计数据暂不可用" action={<Button onClick={() => setRefreshKey((key) => key + 1)}>重试</Button>} />
      ) : !data ? (
        <div className="grid gap-4">
          <Skeleton paragraph={{ rows: 2 }} />
          <Skeleton paragraph={{ rows: 8 }} />
        </div>
      ) : (
        <div className="content-reveal min-w-0" aria-busy={loading}>
          <div className="analytics-context">
            <div className="analytics-context-main">
              <ExamStatusTag status={data.exam.status} />
              <strong>{data.exam.title}</strong>
              {data.exam.paper ? (
                <span className="analytics-source">试卷来源：{data.exam.paper.title}（v{data.exam.paper.version}）</span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Pill>{scoreText(data.exam.totalScore)} 分</Pill>
              <Pill>{data.exam.durationMin} 分钟</Pill>
              <Pill>{formatDate(data.exam.startAt ?? data.exam.createdAt).slice(0, 10)}</Pill>
              {data.exam.resultsPublished
                ? <Pill tone="green">成绩已发布</Pill>
                : <Pill tone="amber">成绩未发布 · 仅教师可见</Pill>}
            </div>
          </div>

          <div className="attendance-strip" aria-label="作答与评分进度">
            <AttendanceSegment label="应考" value={data.attendance.expected} />
            <AttendanceSegment label="已交" value={data.attendance.submitted} />
            <AttendanceSegment label="已评" value={data.attendance.graded} />
            {data.attendance.inProgress > 0 ? (
              <AttendanceSegment label="作答中" value={data.attendance.inProgress} tone="warning" hint="学生仍在作答" onClick={() => goGrading('active')} />
            ) : null}
            {Math.max(0, data.attendance.grading - data.attendance.failed) > 0 ? (
              <AttendanceSegment label="待批改" value={data.attendance.grading - data.attendance.failed} tone="warning" hint="已交卷，评分流程尚未结束" onClick={() => goGrading()} />
            ) : null}
            {data.attendance.failed > 0 ? (
              <AttendanceSegment label="评分异常" value={data.attendance.failed} tone="danger" hint="自动评分失败，需要重新评分" onClick={() => goGrading('failed')} />
            ) : null}
            {data.attendance.needsReview > 0 ? (
              <AttendanceSegment label="待校准" value={data.attendance.needsReview} tone="warning" hint="属于已评答卷，仍有答案需要教师复核" onClick={() => goGrading('review')} />
            ) : null}
            <AttendanceSegment
              label="未交"
              value={data.attendance.unsubmitted}
              hint="未开始，或结束考试时未收卷"
              onClick={data.attendance.unsubmitted > 0 ? () => openStudents('unsubmitted') : undefined}
            />
            <div className="attendance-actions">
              <Button size="small" onClick={() => goGrading()}>去批改台</Button>
            </div>
          </div>

          {!isFinal ? (
            <Alert
              className="mb-4"
              type="warning"
              showIcon
              title="评分尚未完成，以下结论可能变化"
              description={`当前成绩统计只包含 ${data.kpi.graded} 份已评答卷${data.attendance.inProgress ? `，仍有 ${data.attendance.inProgress} 人作答中` : ''}${data.attendance.grading ? `，${data.attendance.grading} 份待批改` : ''}${data.attendance.needsReview ? `，${data.attendance.needsReview} 份待校准` : ''}。`}
              action={<Button size="small" onClick={() => goGrading()}>去批改台</Button>}
            />
          ) : null}

          <div className="teacher-kpi-grid mb-4">
            <StatCard
              label="已评人数"
              value={data.kpi.graded}
              suffix={`/ ${data.attendance.expected} 人`}
              icon={<TeamOutlined />}
              tone="blue"
              hint={`已交 ${data.attendance.submitted} 人 · 提交率 ${data.attendance.submitRate}% · 平均作答率 ${data.kpi.avgCompletionRate}%`}
            />
            <StatCard
              label="平均分"
              value={data.kpi.avg}
              suffix={`/ ${scoreText(data.exam.totalScore)}`}
              icon={<BarChartOutlined />}
              tone="teal"
              hint={`得分率 ${avgScoreRate}% · 最高 ${scoreText(data.kpi.max)} · 最低 ${scoreText(data.kpi.min)}`}
            />
            <StatCard
              label="及格率"
              value={data.kpi.passRate}
              suffix="%"
              icon={<CheckCircleOutlined />}
              tone="green"
              hint={`${passCount} 人达到 60%`}
            />
            <StatCard
              label="优秀率"
              value={data.kpi.excellentRate}
              suffix="%"
              icon={<StarOutlined />}
              tone="amber"
              hint={`${excellentCount} 人达到 85%`}
            />
          </div>

          {hasGraded ? (
            <>
              <div className="analytics-section-head">
                <div className="flex flex-wrap items-center gap-2">
                  <h2>本场结论</h2>
                  {data.exam.resultsPublished
                    ? <Pill tone="green">成绩已发布</Pill>
                    : <Pill tone="amber">成绩未发布</Pill>}
                  {isFinal ? null : <Pill tone="amber">评分未完成</Pill>}
                </div>
                <Button type="link" size="small" onClick={() => changeTab('questions', true)}>查看逐题分析</Button>
              </div>
              <div className="insight-strip mb-5">
                {insights.map((item) => (
                  <div className="insight-item" key={item.key}>
                    <span className="insight-icon">{item.icon}</span>
                    <span className="min-w-0 flex-1">{item.text}</span>
                    {item.action ? (
                      <Button type="link" size="small" className="insight-action" onClick={item.action.onClick}>
                        {item.action.label}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <Alert
              className="mb-4"
              type="info"
              showIcon
              title="还没有已评答卷"
              description="评分完成后，这里会生成成绩分布、讲评建议和逐题分析；下方的应考名单与未交名单已经可以查看。"
              action={data.attendance.unsubmitted > 0 ? (
                <Button size="small" onClick={() => openStudents('unsubmitted')}>查看未交</Button>
              ) : undefined}
            />
          )}

          <div ref={tabsAnchorRef} className="analytics-tabs-anchor" aria-hidden="true" />
          <Tabs
            activeKey={tab}
            onChange={(key) => changeTab(key as TabKey)}
            items={[
              {
                key: 'overview',
                label: '总览',
                children: hasGraded ? (
                  <div className="grid gap-4">
                    <div className="teacher-chart-pair">
                      <div className="teacher-chart-wide">
                        <Panel
                          title="成绩分布"
                          desc={`按卷面得分率分段统计 · 已评 ${data.kpi.graded} 人`}
                          extra={<Pill tone="gray">及格线 60%</Pill>}
                        >
                          <Chart option={distributionOption} height={290} ariaLabel="成绩分布柱状图" />
                        </Panel>
                      </div>
                      <div className="teacher-chart-narrow">
                        <Panel
                          title="历次考试趋势"
                          desc="最近 8 场已评考试的平均得分率变化。"
                          extra={<Pill tone="blue">{data.trend.length} 场</Pill>}
                        >
                          {data.trend.length ? (
                            <Chart option={trendOption} height={290} ariaLabel="历次考试平均得分率趋势" />
                          ) : (
                            <EmptyState title="暂无历史考试" description="再完成一场考试后即可看到趋势对比。" />
                          )}
                        </Panel>
                      </div>
                    </div>

                    <Panel
                      title="优先讲评"
                      desc="按得分率从低到高，最多展示 6 道题；点击查看题干、选项分布和班级差异。"
                      extra={<Button type="link" size="small" onClick={() => changeTab('questions', true)}>全部题目</Button>}
                    >
                      {weakQuestions.length ? (
                        <div className="weak-question-list">
                          {weakQuestions.map((question) => (
                            <div className="weak-question-item" key={question.id}>
                              <div className="weak-question-main">
                                <div className="flex flex-wrap items-center gap-2">
                                  <strong>第 {question.seq} 题</strong>
                                  <TypeTag type={question.type} />
                                  <span className="weak-question-section">{question.sectionTitle ?? '独立题目'}</span>
                                </div>
                                <div className="weak-question-progress">
                                  <Progress percent={question.scoreRate} showInfo={false} size="small" strokeColor={rateColor(question.scoreRate)} style={{ margin: 0, flex: 1 }} trailColor="var(--ui-background-muted)" />
                                  <span style={{ color: rateColor(question.scoreRate, 'text') }}>{question.scoreRate}%</span>
                                  <span className="weak-question-meta">未作答 {question.unanswered} 人</span>
                                </div>
                              </div>
                              <Button size="small" type="link" onClick={() => setQuestionId(question.id)}>查看</Button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <EmptyState title="还没有可讲评的题目" />
                      )}
                    </Panel>
                  </div>
                ) : (
                  <EmptyState title="评分完成后生成总览" description="当前还没有已评答卷。" />
                ),
              },
              {
                key: 'classes',
                label: '班级',
                children: hasGraded ? (
                  <div className="grid gap-4">
                    <div className="teacher-chart-pair">
                      <div className="teacher-chart-wide">
                        <Panel title="本场班级成绩" desc="平均分、最高分与最低分；平均分只基于已评学生。">
                          <Chart option={classScoreOption} height={320} ariaLabel="班级成绩对比图" />
                        </Panel>
                      </div>
                      <div className="teacher-chart-narrow">
                        <Panel title="及格率与优秀率" desc="按卷面 60% / 85% 计算。">
                          <Chart option={classRateOption} height={320} ariaLabel="班级及格率与优秀率对比图" />
                        </Panel>
                      </div>
                    </div>

                    <Panel title="班级分数段构成" desc="堆叠柱展示每个班级在各分数段的人数，便于观察尾部学生。">
                      <Chart option={classDistributionOption} height={300} ariaLabel="班级分数段堆叠图" />
                    </Panel>

                    <Panel
                      title="班级趋势"
                      desc="最近 8 场已评考试，按所选班级显示平均得分率；同一个班可以纵向追踪。"
                      extra={<Pill tone="blue">{data.classTrend.length} 个班级</Pill>}
                    >
                      {data.trend.length >= 2 && data.classTrend.some((item) => item.points.length > 0) ? (
                        <Chart option={classTrendOption} height={300} ariaLabel="跨考试班级平均得分率趋势" />
                      ) : (
                        <EmptyState title="暂无可追踪的班级趋势" description="至少完成两场有已评答卷的考试后，可查看班级纵向变化。" />
                      )}
                    </Panel>

                    <Panel title="班级明细" desc="按当前筛选统计；点击「只看此班」可将整页收敛到该班。" bodyClassName="ui-table-host">
                      <TableSurface>
                        <Table
                          rowKey="id"
                          size="middle"
                          columns={classColumns}
                          dataSource={data.classes}
                          pagination={false}
                          scroll={{ x: 900 }}
                        />
                      </TableSurface>
                    </Panel>
                  </div>
                ) : (
                  <div className="grid gap-4">
                    <Panel title="班级明细" desc="参与情况来自本场应考名单；成绩统计需要已评答卷。" bodyClassName="ui-table-host">
                      <TableSurface>
                        <Table
                          rowKey="id"
                          size="middle"
                          columns={classColumns}
                          dataSource={data.classes}
                          pagination={false}
                          scroll={{ x: 900 }}
                        />
                      </TableSurface>
                    </Panel>
                  </div>
                ),
              },
              {
                key: 'students',
                label: '学生',
                children: (
                  <div className="grid gap-4">
                    <Panel
                      title="学生名单"
                      desc="包含本场全部应考学生；未交、待批改、待校准和低于及格线的学生会优先显示。点击行查看画像。"
                      extra={<Text type="secondary" style={{ fontSize: 11.5 }}>共 {visibleStudents.length} 人</Text>}
                      bodyClassName="ui-table-host"
                    >
                      <TableSurface>
                        <div className="student-status-filter">
                          <Segmented
                            className="max-w-full overflow-x-auto"
                            value={studentView}
                            onChange={(value) => setStudentView(value as StudentView)}
                            options={STUDENT_VIEWS.map((item) => ({
                              ...item,
                              label: `${item.label} ${studentViewCounts[item.value]}`,
                            }))}
                          />
                          <span>需关注 = 未交、待批改、待校准或低于及格</span>
                        </div>
                        <Table
                          rowKey="studentId"
                          size="middle"
                          columns={studentColumns}
                          dataSource={visibleStudents}
                          pagination={{ pageSize: 10, showSizeChanger: false }}
                          scroll={{ x: 980 }}
                          onRow={(record) => ({
                            onClick: () => setProfileId(record.studentId),
                            style: { cursor: 'pointer' },
                          })}
                        />
                      </TableSurface>
                    </Panel>

                    {studentIds.length ? (
                      compareStudents.length ? (
                        <>
                          <Panel
                            title="学生总分对比"
                            desc={`按上方筛选的 ${compareStudents.length} 位已评学生展示${selectedGradedCount > compareStudents.length ? `（共选 ${selectedGradedCount} 位，仅展示前 8 位）` : ''}。`}
                            extra={<Pill tone="blue">已选 {studentIds.length} 人</Pill>}
                          >
                            <Chart option={studentScoreOption} height={300} ariaLabel="学生总分对比柱状图" />
                          </Panel>
                          <Panel
                            title="逐题得分对比"
                            desc="同一道题横向比较所选学生的得分；最多展示 8 位已评学生。"
                            extra={<Pill tone="gray">最多 8 人</Pill>}
                          >
                            <Chart option={studentQuestionOption} height={330} ariaLabel="学生逐题得分对比图" />
                          </Panel>
                        </>
                      ) : (
                        <Panel title="学生对比" desc="在上方筛选栏选择已评学生后，可对比总分与逐题得分。">
                          <EmptyState title="所选学生还没有已评答卷" description="请减少未评分学生，或等待评分完成后查看对比。" />
                        </Panel>
                      )
                    ) : (
                      <Panel title="学生对比" desc="在上方筛选栏选择学生后，可按总分和逐题得分对比。">
                        <EmptyState title="还没有选择对比学生" description="未选择学生时不生成对比图；请按班级或姓名勾选需要比较的学生。" />
                      </Panel>
                    )}
                  </div>
                ),
              },
              {
                key: 'questions',
                label: '题目',
                children: hasGraded ? (
                  <div className="grid gap-4">
                    <div className="teacher-chart-pair">
                      <div className="teacher-chart-wide">
                        <Panel title="题目得分率" desc="颜色越偏红表示得分率越低，优先安排讲评。">
                          <Chart option={questionRateOption} height={340} ariaLabel="逐题得分率条形图" />
                        </Panel>
                      </div>
                      <div className="teacher-chart-narrow">
                        <Panel title="题型得分率" desc="按题型汇总的平均得分率；用于观察题型表现，不等同于能力维度。">
                          {data.typeSummary.length ? (
                            <div className="type-rate-list">
                              {data.typeSummary.map((item) => (
                                <div className="type-rate-row" key={item.type}>
                                  <div>
                                    <strong>{item.label}</strong>
                                    <span>{scoreText(item.avgScore, 2)} / {scoreText(item.totalScore)} 分</span>
                                  </div>
                                  <Progress percent={item.rate} showInfo={false} size="small" strokeColor={rateColor(item.rate)} trailColor="var(--ui-background-muted)" />
                                  <b style={{ color: rateColor(item.rate, 'text') }}>{item.rate}%</b>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <EmptyState title="暂无题型数据" />
                          )}
                        </Panel>
                      </div>
                    </div>

                    <Panel title="大题得分" desc="按试卷的大题结构汇总；独立题目单独列出。" bodyClassName="ui-table-host">
                      <TableSurface>
                        <Table
                          rowKey={(row) => String(row.index ?? 'standalone')}
                          size="middle"
                          columns={[
                            { title: '大题', dataIndex: 'title', render: (value: string) => <span className="font-medium text-ui-primary">{value}</span> },
                            { title: '题数', dataIndex: 'questionCount', width: 76, render: (value: number) => <span className="tabular-nums">{value}</span> },
                            { title: '满分', dataIndex: 'totalScore', width: 80, render: (value: number) => scoreText(value) },
                            { title: '平均分', dataIndex: 'avgScore', width: 90, render: (value: number) => <span className="font-semibold tabular-nums">{scoreText(value)}</span> },
                            {
                              title: '得分率',
                              width: 190,
                              render: (_, row) => (
                                <div className="flex items-center gap-2">
                                  <Progress percent={row.scoreRate} showInfo={false} size="small" strokeColor={rateColor(row.scoreRate)} style={{ margin: 0, width: 100 }} trailColor="var(--ui-background-muted)" />
                                  <span className="tabular-nums text-[11.5px]" style={{ color: rateColor(row.scoreRate, 'text') }}>{row.scoreRate}%</span>
                                </div>
                              ),
                            },
                          ]}
                          dataSource={data.sectionSummary}
                          pagination={false}
                          scroll={{ x: 600 }}
                        />
                      </TableSurface>
                    </Panel>

                    <Panel title="题目明细" desc="按得分率默认从低到高；点击任意一行或「查看」可打开选项分布和班级差异。" bodyClassName="ui-table-host">
                      <TableSurface>
                        <Table
                          rowKey="id"
                          size="middle"
                          columns={questionColumns}
                          dataSource={data.questions}
                          pagination={false}
                          scroll={{ x: 920 }}
                          onRow={(record) => ({
                            onClick: () => setQuestionId(record.id),
                            style: { cursor: 'pointer' },
                          })}
                        />
                      </TableSurface>
                    </Panel>
                  </div>
                ) : (
                  <EmptyState title="评分完成后生成逐题分析" description="当前还没有已评答卷。" />
                ),
              },
            ]}
          />

          <div className="analytics-footnote">
            <span>统计口径：应考 / 已交 / 已评使用本场发布名单与提交状态；成绩、题目、班级均分只统计已评答卷。未交 = 未开始 + 未收卷；已交 = 待批改 + 已评；待校准是已评答卷中的复核标记。</span>
            <span>及格线 60% · 优秀线 85% · 更新于 {formatDate(data.generatedAt)}</span>
          </div>
        </div>
      )}

      <StudentProfileDrawer studentId={profileId} open={profileId != null} onClose={() => setProfileId(null)} />
      <QuestionAnalyticsDrawer
        question={selectedQuestion}
        questionIndex={selectedQuestionIndex}
        totalQuestions={data?.questions.length ?? 0}
        students={data?.students ?? []}
        gradedCount={data?.kpi.graded ?? 0}
        open={selectedQuestionIndex >= 0}
        onClose={() => setQuestionId(null)}
        onPrev={() => {
          const prev = data?.questions[selectedQuestionIndex - 1];
          if (prev) setQuestionId(prev.id);
        }}
        onNext={() => {
          const next = data?.questions[selectedQuestionIndex + 1];
          if (next) setQuestionId(next.id);
        }}
      />
    </Page>
  );
}
