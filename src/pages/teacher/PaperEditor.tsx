import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Alert, App as AntApp, Button, Card, Space, Spin } from 'antd';
import { ArrowLeftOutlined, PlusOutlined } from '@ant-design/icons';
import { api, put } from '../../api';
import type {
  ImportResult,
  PaperDetail,
  QuestionSection,
  QuestionTeacher,
} from '../../../shared/types';
import { EmptyState, Page, PageHeader, Pill } from '../../ui';
import { scoreText } from '../../format';
import { PaperImportFlow } from './PaperImportFlow';
import { PaperQuestionTable } from './PaperQuestionTable';
import { paperContentPayload, questionNeedsManual, questionsFromImport } from './paper-content';
import { QuestionCreator, type QuestionCreateDraft } from './QuestionCreator';
import { QuestionEditor } from './QuestionEditor';
import './paper-workspace.css';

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
  const [importExpanded, setImportExpanded] = useState(false);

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

  function applyImport(result: ImportResult) {
    setQuestions(questionsFromImport(result));
    setSections(result.sections);
    setDirty(true);
    void message.success(`已载入 ${result.counts.total} 道题，保存修改后生效`);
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
      const result = await put<{ ok: true; changed: boolean; paper: PaperDetail }>(`/api/teacher/papers/${paper.id}/content`, paperContentPayload(questions, sections));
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

      <div className="grid gap-4">
        <Alert
          type="info"
          showIcon
          title="试卷库修改不影响已有考试"
          description="这里保存只更新试卷库的当前内容；已经创建或发布的考试仍使用各自创建时选定的版本。"
        />

        <Card
          className={`question-entry-card${importExpanded ? '' : ' is-collapsed'}`}
          title="题目录入"
          extra={(
            <Button size="small" onClick={() => setImportExpanded((value) => !value)}>
              {importExpanded ? '收起' : '录入或替换题目'}
            </Button>
          )}
          styles={importExpanded ? undefined : { body: { display: 'none' } }}
        >
          {importExpanded ? (
            <PaperImportFlow
              hasQuestions={questions.length > 0}
              onImported={applyImport}
              onManual={() => setCreatingQuestion(true)}
              onAiSettings={() => navigate('/teacher/ai')}
            />
          ) : null}
        </Card>

        <Card
          title="题目列表"
          extra={<Button icon={<PlusOutlined />} onClick={() => setCreatingQuestion(true)}>新增题目</Button>}
          styles={{ body: { padding: 0 } }}
        >
          <PaperQuestionTable
            questions={questions}
            sections={sections}
            onEdit={setEditingQuestion}
            onRemove={removeQuestion}
            removeDisabled={questions.length <= 1}
          />
        </Card>
      </div>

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
