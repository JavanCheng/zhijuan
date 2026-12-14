import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { App as AntApp, Button, Card, Form, Input, Select } from 'antd';
import { ArrowLeftOutlined, PlusOutlined } from '@ant-design/icons';
import { post } from '../../api';
import type { ImportResult, PaperDetail, QuestionSection, QuestionTeacher } from '../../../shared/types';
import { Page, PageHeader } from '../../ui';
import { PaperImportFlow } from './PaperImportFlow';
import { PaperQuestionTable } from './PaperQuestionTable';
import { paperContentPayload, questionNeedsManual, questionsFromImport } from './paper-content';
import { QuestionCreator, type QuestionCreateDraft } from './QuestionCreator';
import { QuestionEditor } from './QuestionEditor';
import './paper-workspace.css';

interface PaperForm {
  title: string;
  subject?: string;
  grade?: string;
  tags?: string[];
  description?: string;
}

export function TeacherPaperNew() {
  const navigate = useNavigate();
  const { message, modal } = AntApp.useApp();
  const [form] = Form.useForm<PaperForm>();
  const [questions, setQuestions] = useState<QuestionTeacher[]>([]);
  const [sections, setSections] = useState<QuestionSection[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionTeacher | null>(null);
  const [creatingQuestion, setCreatingQuestion] = useState(false);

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
      title: '放弃未保存的试卷？',
      content: '返回试卷库后，本次填写的内容不会保存。',
      okText: '放弃',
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
      content: '删除后题号会自动重排；保存试卷后才会写入试卷库。',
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

  function applyImport(result: ImportResult) {
    setQuestions(questionsFromImport(result));
    setSections(result.sections);
    setDirty(true);
    if (!String(form.getFieldValue('title') ?? '').trim() && result.title) {
      form.setFieldValue('title', result.title);
    }
    void message.success(`已载入 ${result.counts.total} 道题，请核对后保存试卷`);
  }

  async function save() {
    if (saving) return;
    let values;
    try { values = await form.validateFields(); } catch { return; }
    if (!questions.length) {
      void message.warning('请先录入或新增至少一道题');
      return;
    }
    setSaving(true);
    try {
      await post<{ ok: true; paper: PaperDetail }>('/api/teacher/papers', {
        title: values.title.trim(),
        subject: (values.subject ?? '').trim(),
        grade: (values.grade ?? '').trim(),
        description: (values.description ?? '').trim(),
        tags: values.tags ?? [],
        ...paperContentPayload(questions, sections),
      });
      void message.success('试卷已创建');
      navigate('/teacher/papers');
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存试卷失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Page className="teacher-paper-workspace">
      <PageHeader
        back={
          <Button type="link" icon={<ArrowLeftOutlined />} className="!px-0" onClick={goBack}>
            返回试卷库
          </Button>
        }
        eyebrow="试卷库"
        title="新增试卷"
        subtitle={questions.length
          ? `${questions.length} 题 · 合计 ${totalScore} 分`
          : '录入 Word、AI 解析或手动填写题目，保存后即可在考试管理中选用。'}
        extra={<Button type="primary" loading={saving} onClick={() => void save()}>保存试卷</Button>}
      />

      <div className="grid gap-4">
        <Card title="试卷信息">
          <Form
            form={form}
            layout="vertical"
            requiredMark={false}
            onValuesChange={() => setDirty(true)}
          >
            <Form.Item
              label="试卷名称"
              name="title"
              rules={[{ required: true, whitespace: true, message: '请填写试卷名称' }, { max: 160, message: '最多 160 字' }]}
            >
              <Input autoFocus placeholder="例如：高一信息科技 · 第一章单元测" />
            </Form.Item>
            <div className="grid gap-3 sm:grid-cols-2">
              <Form.Item label="学科" name="subject"><Input maxLength={40} placeholder="例如：信息科技" /></Form.Item>
              <Form.Item label="年级" name="grade"><Input maxLength={40} placeholder="例如：高一" /></Form.Item>
            </div>
            <Form.Item label="标签" name="tags">
              <Select mode="tags" maxTagCount={6} placeholder="回车添加标签，例如：期中、算法" tokenSeparators={[',', '，']} />
            </Form.Item>
            <Form.Item label="说明" name="description" className="!mb-0">
              <Input.TextArea rows={3} maxLength={2000} placeholder="试卷内容、适用场景等备注" />
            </Form.Item>
          </Form>
        </Card>

        <Card className="question-entry-card" title="题目录入">
          <PaperImportFlow
            hasQuestions={questions.length > 0}
            onImported={applyImport}
            onManual={() => setCreatingQuestion(true)}
            onAiSettings={() => navigate('/teacher/ai')}
          />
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
            emptyText="还没有题目，从上方选择一种录入方式，或手动新增"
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
            void message.success('题目已更新，保存试卷后生效');
          }}
        />
      ) : null}
      {creatingQuestion ? (
        <QuestionCreator
          onCancel={() => setCreatingQuestion(false)}
          onCreate={createQuestion}
          onCreated={() => {
            setCreatingQuestion(false);
            void message.success('题目已添加，保存试卷后生效');
          }}
        />
      ) : null}
    </Page>
  );
}
