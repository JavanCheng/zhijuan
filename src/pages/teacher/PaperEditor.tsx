import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Image,
  Space,
  Spin,
  Table,
} from 'antd';
import type { TableProps } from 'antd';
import { ArrowLeftOutlined, PlusOutlined } from '@ant-design/icons';
import { api, put } from '../../api';
import type {
  PaperDetail,
  QuestionSection,
  QuestionTeacher,
} from '../../../shared/types';
import { EmptyState, Page, PageHeader, Pill, SectionTag, TableSurface, TypeTag } from '../../ui';
import { imageSources, scoreText, stripHtml } from '../../format';
import { QuestionCreator, type QuestionCreateDraft } from './QuestionCreator';
import { QuestionEditor } from './QuestionEditor';
import './paper-workspace.css';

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

function questionNeedsManual(question: QuestionCreateDraft): boolean {
  if (question.type === 'short' || question.type === 'code') return true;
  return question.answer.kind === 'fill' && Boolean(question.answer.manualBlanks?.some(Boolean));
}

export function TeacherPaperEditor() {
  const { id } = useParams();
  const paperId = Number(id);
  const navigate = useNavigate();
  const { message, modal } = AntApp.useApp();
  const [paper, setPaper] = useState<PaperDetail | null>(null);
  const [questions, setQuestions] = useState<QuestionTeacher[]>([]);
  const [sections, setSections] = useState<QuestionSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionTeacher | null>(null);
  const [creatingQuestion, setCreatingQuestion] = useState(false);

  const load = useCallback(async () => {
    if (!Number.isInteger(paperId) || paperId <= 0) {
      setLoadFailed(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const detail = await api<PaperDetail>(`/api/teacher/papers/${paperId}`);
      setPaper(detail);
      setQuestions(detail.questions);
      setSections(detail.sections);
      setDirty(false);
      setLoadFailed(false);
    } catch (err) {
      setLoadFailed(true);
      void message.error(err instanceof Error ? err.message : '加载试卷失败');
    } finally {
      setLoading(false);
    }
  }, [message, paperId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const totalScore = useMemo(
    () => questions.reduce((sum, question) => sum + question.score, 0),
    [questions],
  );

  function goBack() {
    if (!dirty) {
      navigate('/teacher/papers');
      return;
    }
    modal.confirm({
      title: '放弃未保存的修改？',
      content: '返回试卷库后，本次修改不会保存。',
      okText: '放弃修改',
      cancelText: '继续编辑',
      onOk: () => navigate('/teacher/papers'),
    });
  }

  function updateQuestion(question: QuestionTeacher) {
    setQuestions((current) => current.map((item) => item.id === question.id ? question : item));
    setDirty(true);
  }

  function removeQuestion(question: QuestionTeacher) {
    if (questions.length <= 1) {
      void message.warning('试卷至少需要保留一道题');
      return;
    }
    modal.confirm({
      title: `删除第 ${question.seq} 题`,
      content: '删除后题号会自动重排；点击「保存修改」后才会写入试卷库。',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => {
        setQuestions((current) => current
          .filter((item) => item.id !== question.id)
          .map((item, index) => ({ ...item, seq: index + 1 })));
        setDirty(true);
      },
    });
  }

  async function createQuestion(question: QuestionCreateDraft): Promise<QuestionTeacher> {
    const next: QuestionTeacher = {
      ...question,
      id: Math.max(0, ...questions.map((item) => item.id)) + 1,
      seq: questions.length + 1,
      testCases: [],
      needsManual: questionNeedsManual(question),
    };
    setQuestions((current) => [...current, next]);
    setDirty(true);
    return next;
  }

  async function save() {
    if (!paper || !dirty || saving) return;
    setSaving(true);
    try {
      const result = await put<{ ok: true; changed: boolean; paper: PaperDetail }>(`/api/teacher/papers/${paper.id}/content`, {
        questions: questions.map((question) => ({
          type: question.type,
          stemHtml: question.stemHtml,
          score: question.score,
          options: question.options,
          answer: question.answer,
          explanationHtml: question.explanationHtml,
          codeSpec: question.codeSpec,
          testCases: question.testCases.map((testCase) => ({
            stdin: testCase.stdin,
            expectedStdout: testCase.expectedStdout,
            score: testCase.score,
            visible: testCase.visible,
          })),
          sectionIndex: question.sectionIndex,
          needsManual: question.needsManual,
        })),
        sections,
      });
      setPaper(result.paper);
      setQuestions(result.paper.questions);
      setSections(result.paper.sections);
      setDirty(false);
      void message.success(result.changed ? '试卷内容已保存，已发布考试不受影响' : '内容没有变化');
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存试卷失败');
    } finally {
      setSaving(false);
    }
  }

  if (!paper) {
    if (loading) return <Page><Spin /></Page>;
    return (
      <Page>
        <EmptyState
          title="试卷暂不可用"
          description={loadFailed ? '试卷可能已被删除，或加载失败。' : undefined}
          action={<Button onClick={() => navigate('/teacher/papers')}>返回试卷库</Button>}
        />
      </Page>
    );
  }

  const columns: TableProps<QuestionTeacher>['columns'] = [
    { title: '题号', dataIndex: 'seq', width: 58, align: 'center' },
    ...(sections.length ? [{
      title: '大题',
      width: 116,
      render: (_: unknown, question: QuestionTeacher) => {
        const section = question.sectionIndex != null ? sections[question.sectionIndex] : undefined;
        return section ? <SectionTag section={section} /> : <span className="text-[12px] text-ui-tertiary">—</span>;
      },
    }] : []),
    { title: '题型', dataIndex: 'type', width: 84, render: (_, question) => <TypeTag type={question.type} /> },
    {
      title: '题干',
      dataIndex: 'stemHtml',
      render: (_, question) => {
        const images = imageSources(question.stemHtml);
        const text = stripHtml(question.stemHtml).slice(0, 130);
        return (
          <div className="paper-stem-cell">
            <div className="paper-stem-summary">
              {text || (images.length ? '（图片题）' : '')}
              {images.length ? <Pill tone="blue">{images.length} 张图片</Pill> : null}
            </div>
            {images.length ? (
              <div className="paper-stem-thumbs">
                {images.slice(0, 3).map((src, index) => (
                  <Image key={`${src}-${index}`} src={src} alt={`第 ${question.seq} 题图片 ${index + 1}`} width={56} height={42} className="paper-stem-thumb" preview />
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
      render: (_, question) => <span className="question-answer-cell">{answerCellText(question)}</span>,
    },
    {
      title: '分值',
      width: 86,
      render: (_, question) => <span className="text-ui-primary">{scoreText(question.score)}</span>,
    },
    {
      title: '操作',
      width: 116,
      align: 'right',
      render: (_, question) => (
        <Space size={2}>
          <Button type="link" size="small" onClick={() => setEditingQuestion(question)}>编辑</Button>
          <Button type="link" size="small" danger disabled={questions.length <= 1} onClick={() => removeQuestion(question)}>删除</Button>
        </Space>
      ),
    },
  ];

  return (
    <Page className="teacher-paper-workspace">
      <PageHeader
        back={
          <Button type="link" icon={<ArrowLeftOutlined />} className="!px-0" onClick={goBack}>
            返回试卷库
          </Button>
        }
        eyebrow="编辑试卷"
        title={paper.title}
        subtitle={
          <Space size={10} wrap>
            <span>{questions.length} 题 · 合计 {scoreText(totalScore)} 分</span>
            {dirty ? <Pill tone="amber">有未保存的修改</Pill> : null}
          </Space>
        }
        extra={<Button type="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>保存修改</Button>}
      />

      <Alert
        className="mb-4"
        type="info"
        showIcon
        title="已发布考试固定使用发布时的试卷快照"
        description="这里保存只更新试卷库的当前内容；已经发布或用于其他考试的试卷不会随之改变。"
      />

      <Card
        title="题目列表"
        extra={<Button icon={<PlusOutlined />} onClick={() => setCreatingQuestion(true)}>新增题目</Button>}
        styles={{ body: { padding: 0 } }}
      >
        <TableSurface>
          <Table
            rowKey="id"
            size="middle"
            columns={columns}
            dataSource={questions}
            pagination={false}
            scroll={{ x: sections.length ? 960 : 840 }}
          />
        </TableSurface>
      </Card>

      {editingQuestion ? (
        <QuestionEditor
          key={editingQuestion.id}
          question={editingQuestion}
          onCancel={() => setEditingQuestion(null)}
          onSave={async (draft) => {
            const next = { ...editingQuestion, ...draft };
            updateQuestion(next);
            return next;
          }}
          onSaved={() => {
            setEditingQuestion(null);
            void message.success('题目已更新，保存修改后生效');
          }}
        />
      ) : null}
      {creatingQuestion ? (
        <QuestionCreator
          onCancel={() => setCreatingQuestion(false)}
          onCreate={createQuestion}
          onCreated={() => {
            setCreatingQuestion(false);
            void message.success('题目已添加，保存修改后生效');
          }}
        />
      ) : null}
    </Page>
  );
}
