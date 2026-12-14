import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Checkbox,
  Modal,
  Spin,
  Space,
  Steps,
  Tooltip,
} from 'antd';
import {
  ArrowLeftOutlined,
  BarChartOutlined,
  DeleteOutlined,
  RollbackOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { api, del, post } from '../../api';
import type { ExamDetailTeacher } from '../../../shared/types';
import { EmptyState, ExamStatusTag, Page, PageHeader, Pill } from '../../ui';
import { TeacherPaperPreview } from './TeacherPaperPreview';
import { ExamSettingsModal } from './ExamSettingsModal';
import { PaperQuestionTable } from './PaperQuestionTable';
import './paper-workspace.css';
import { formatDate, scoreText } from '../../format';

function examWindowText(exam: { startAt: string | null; endAt: string | null }): string {
  if (exam.startAt && exam.endAt) return `${formatDate(exam.startAt)} 至 ${formatDate(exam.endAt)}`;
  if (exam.startAt) return `${formatDate(exam.startAt)} 开始`;
  if (exam.endAt) return `${formatDate(exam.endAt)} 截止`;
  return '未限定开放时间';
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
  const [runtimeAvailable, setRuntimeAvailable] = useState<boolean | null>(null);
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
        : `删除后学生将无法看到这场考试，且不可恢复。${exam.paper ? '试卷库中的试卷会保留。' : ''}`,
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
      content: `撤回后考试回到未发布状态，学生将无法看到。${exam.paper ? '试卷库中的试卷会保留。' : ''}`,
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
              <Button icon={<BarChartOutlined />} onClick={() => navigate(`/teacher/analytics?examId=${exam.id}`)}>
                学情分析
              </Button>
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
  const selectableClasses = classes?.filter((item) => item.activeCount > 0) ?? [];
  const selectedStudentCount = classes?.filter((item) => classIds.includes(item.id)).reduce((total, item) => total + item.activeCount, 0) ?? 0;
  const allClassesSelected = selectableClasses.length > 0 && selectableClasses.every((item) => classIds.includes(item.id));
  const someClassesSelected = classIds.length > 0 && !allClassesSelected;
  let stepCurrent = 0;
  if (hasQuestions) stepCurrent = 1;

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
              { title: '试卷内容', description: `${exam.questionCount} 题` },
              { title: '发布考试', description: '学生开始作答' },
              { title: '批改与校准', description: `${exam.progress.submitted} 份已交卷` },
              { title: '成绩发布', description: exam.resultsPublished ? '已发布' : '待发布' },
            ]}
          />
        </Card>

        {exam.paper ? (
          <Alert
            type="info"
            showIcon
            title={`试卷来源：${exam.paper.title}（v${exam.paper.version}）`}
            description="题目内容由试卷库统一管理；后续修改试卷库不会改变本场考试。"
          />
        ) : null}

        {hasQuestions ? (
          <Card
            className="question-list-card"
            title="题目列表"
            extra={(
              <Space size={8} wrap>
                {exam.sections.length ? <Pill>{exam.sections.length} 道大题</Pill> : null}
                <Pill>{exam.questions.length} 题</Pill>
                <Pill>合计 {scoreText(exam.totalScore)} 分</Pill>
              </Space>
            )}
            styles={{ body: { padding: 0 } }}
          >
            <PaperQuestionTable questions={exam.questions} sections={exam.sections} />
          </Card>
        ) : (
          <Card>
            <EmptyState
              title="这张考试还没有试卷内容"
              description="新考试需要从试卷库选择一份试卷创建。"
              action={<Button type="primary" onClick={() => navigate('/teacher/papers')}>去试卷库</Button>}
            />
          </Card>
        )}
      </div>

      <ExamSettingsModal
        exam={exam}
        open={settingsOpen}
        onCancel={() => setSettingsOpen(false)}
        onSaved={(updated) => { setExam(updated); setSettingsOpen(false); }}
      />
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
