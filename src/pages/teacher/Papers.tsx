import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  App as AntApp,
  Button,
  Card,
  Dropdown,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Table,
  Typography,
} from 'antd';
import type { MenuProps, TableProps } from 'antd';
import {
  BookOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  EyeOutlined,
  FileTextOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { api, del, patch, post } from '../../api';
import type {
  PaperDetail,
  PaperListItem,
  PaperUsageLink,
} from '../../../shared/types';
import { EmptyState, Page, PageHeader, Pill, TableSurface } from '../../ui';
import { formatDate, scoreText } from '../../format';
import { TeacherPaperPreview } from './TeacherPaperPreview';

const { Text } = Typography;

interface PaperListResponse {
  papers: PaperListItem[];
  total: number;
}

type UsageFilter = 'all' | 'used' | 'unused';

const USAGE_OPTIONS: Array<{ label: string; value: UsageFilter }> = [
  { label: '全部', value: 'all' },
  { label: '已使用', value: 'used' },
  { label: '未使用', value: 'unused' },
];

export function TeacherPapers() {
  const navigate = useNavigate();
  const { message, modal } = AntApp.useApp();
  const [data, setData] = useState<PaperListResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [usage, setUsage] = useState<UsageFilter>('all');
  const [keyword, setKeyword] = useState('');

  const [preview, setPreview] = useState<PaperDetail | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const [createFor, setCreateFor] = useState<PaperListItem | null>(null);
  const [createForm] = Form.useForm<{ title: string; durationMin: number; description?: string }>();
  const [creatingExam, setCreatingExam] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm] = Form.useForm<{ title: string; subject?: string; grade?: string; description?: string; tags?: string[] }>();
  const [savingEdit, setSavingEdit] = useState(false);

  const load = useCallback(async (isCurrent: () => boolean = () => true) => {
    try {
      const result = await api<PaperListResponse>('/api/teacher/papers');
      if (!isCurrent()) return;
      setData(result);
      setLoadFailed(false);
    } catch (err) {
      if (!isCurrent()) return;
      setLoadFailed(true);
      void message.error({ key: 'teacher-papers-load', content: err instanceof Error ? err.message : '加载失败' });
    }
  }, [message]);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  async function previewPaper(id: number) {
    try {
      const detail = await api<PaperDetail>(`/api/teacher/papers/${id}`);
      setPreview(detail);
      setPreviewOpen(true);
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '加载试卷失败');
    }
  }

  const filtered = useMemo(() => {
    const text = keyword.trim().toLocaleLowerCase();
    return (data?.papers ?? []).filter((paper) => {
      if (usage === 'used' && paper.usageCount === 0) return false;
      if (usage === 'unused' && paper.usageCount > 0) return false;
      if (!text) return true;
      return paper.title.toLocaleLowerCase().includes(text)
        || paper.subject.toLocaleLowerCase().includes(text)
        || paper.grade.toLocaleLowerCase().includes(text)
        || paper.tags.some((tag) => tag.toLocaleLowerCase().includes(text));
    });
  }, [data, usage, keyword]);

  function openCreateExam(paper: PaperListItem) {
    setCreateFor(paper);
    createForm.setFieldsValue({ title: paper.title, durationMin: 60, description: paper.description });
  }

  async function createExam() {
    if (!createFor || creatingExam) return;
    let values;
    try { values = await createForm.validateFields(); } catch { return; }
    setCreatingExam(true);
    try {
      const result = await post<{ examId: number }>(`/api/teacher/papers/${createFor.id}/exams`, {
        title: values.title.trim(),
        durationMin: Number(values.durationMin),
        description: (values.description ?? '').trim(),
      });
      setCreateFor(null);
      void message.success('已用这份试卷创建未发布考试');
      navigate(`/teacher/exam/${result.examId}`);
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '创建考试失败');
    } finally {
      setCreatingExam(false);
    }
  }

  function openEdit(paper: PaperListItem) {
    editForm.setFieldsValue({
      title: paper.title,
      subject: paper.subject,
      grade: paper.grade,
      description: paper.description,
      tags: paper.tags,
    });
    setEditingId(paper.id);
  }

  async function saveEdit() {
    if (!editingId || savingEdit) return;
    let values;
    try { values = await editForm.validateFields(); } catch { return; }
    setSavingEdit(true);
    try {
      const detail = await patch<PaperDetail>(`/api/teacher/papers/${editingId}`, {
        title: values.title.trim(),
        subject: (values.subject ?? '').trim(),
        grade: (values.grade ?? '').trim(),
        description: (values.description ?? '').trim(),
        tags: values.tags ?? [],
      });
      if (preview?.id === editingId) setPreview(detail);
      setEditingId(null);
      void message.success('试卷信息已更新');
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingEdit(false);
    }
  }

  function removePaper(paper: PaperListItem) {
    modal.confirm({
      title: '删除试卷',
      content: paper.usageCount
        ? `「${paper.title}」已被 ${paper.usageCount} 场考试使用。删除后，历史考试与成绩不受影响，但这份试卷及其版本、使用记录不可恢复。`
        : `确定永久删除「${paper.title}」吗？这份试卷及其版本记录会一并删除。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await del(`/api/teacher/papers/${paper.id}`);
          if (preview?.id === paper.id) {
            setPreview(null);
            setPreviewOpen(false);
          }
          void message.success('已删除');
          await load();
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '删除失败');
          throw err;
        }
      },
    });
  }

  function handlePaperAction(key: string, paper: PaperListItem) {
    if (key === 'preview') void previewPaper(paper.id);
    else if (key === 'edit-content') navigate(`/teacher/papers/${paper.id}/edit`);
    else if (key === 'edit-info') openEdit(paper);
    else if (key === 'create') openCreateExam(paper);
    else if (key === 'delete') removePaper(paper);
  }

  function openUsage(usageLink: PaperUsageLink) {
    navigate(`/teacher/exam/${usageLink.examId}`);
  }

  const columns: TableProps<PaperListItem>['columns'] = [
    {
      title: '试卷',
      dataIndex: 'title',
      width: 300,
      render: (_, paper) => (
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-ui-primary [overflow-wrap:anywhere]">{paper.title}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {paper.subject ? <Pill tone="blue">{paper.subject}</Pill> : null}
            {paper.grade ? <Pill tone="teal">{paper.grade}</Pill> : null}
            {paper.tags.slice(0, 3).map((tag) => <Pill key={tag}>{tag}</Pill>)}
            {paper.tags.length > 3 ? <Text type="secondary">+{paper.tags.length - 3}</Text> : null}
          </div>
        </div>
      ),
    },
    {
      title: '内容',
      width: 120,
      render: (_, paper) => (
        <span className="text-ui-secondary">{paper.questionCount} 题 · {scoreText(paper.totalScore)} 分</span>
      ),
    },
    {
      title: '使用考试',
      render: (_, paper) => {
        if (!paper.usageCount) return <Text type="secondary">未使用</Text>;
        const latest = paper.usages[0];
        return (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {latest ? (
              <Button
                type="link"
                size="small"
                className="!h-auto !max-w-full !justify-start !whitespace-normal !px-0 text-left [overflow-wrap:anywhere]"
                onClick={() => openUsage(latest)}
              >
                {latest.examTitle}
              </Button>
            ) : null}
            {paper.usageCount > 1 ? (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: paper.usages.map((item) => ({ key: String(item.examId), label: item.examTitle })),
                  onClick: ({ key }) => {
                    const target = paper.usages.find((item) => String(item.examId) === key);
                    if (target) openUsage(target);
                  },
                }}
              >
                <Button type="link" size="small" className="!px-0" icon={<DownOutlined />} iconPosition="end">
                  {paper.usageCount} 场考试
                </Button>
              </Dropdown>
            ) : (
              <Text type="secondary" style={{ fontSize: 11 }}>1 场考试</Text>
            )}
          </div>
        );
      },
    },
    {
      title: '最近使用',
      width: 150,
      render: (_, paper) => <Text type="secondary" style={{ fontSize: 11.5 }}>{formatDate(paper.lastUsedAt)}</Text>,
    },
    {
      title: '操作',
      width: 80,
      align: 'right',
      render: (_, paper) => {
        const items: MenuProps['items'] = [
          { key: 'preview', icon: <EyeOutlined />, label: '预览' },
          { key: 'edit-content', icon: <EditOutlined />, label: '编辑试卷' },
          { key: 'edit-info', icon: <FileTextOutlined />, label: '编辑信息' },
          { type: 'divider' },
          { key: 'create', icon: <PlusOutlined />, label: '新建考试' },
          { type: 'divider' },
          { key: 'delete', icon: <DeleteOutlined />, label: '删除', danger: true },
        ];
        return (
          <Dropdown
            trigger={['click']}
            menu={{
              items,
              onClick: ({ key }) => handlePaperAction(key, paper),
            }}
          >
            <Button type="link" size="small" icon={<DownOutlined />} iconPosition="end" className="!px-0">
              操作
            </Button>
          </Dropdown>
        );
      },
    },
  ];

  return (
    <Page className="teacher-layout-papers max-w-[1260px]">
      <PageHeader
        title="试卷库"
        subtitle="考试发布后会自动进入试卷库；可预览、编辑内容，或直接用历史试卷新建考试。"
      />

      {data ? (
        <div className="mb-5">
          <Card styles={{ body: { padding: '16px 20px' } }}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <Segmented<UsageFilter>
                className="max-w-full overflow-x-auto"
                aria-label="试卷使用情况"
                value={usage}
                onChange={setUsage}
                options={USAGE_OPTIONS.map((option) => ({
                  ...option,
                  label: `${option.label} ${(data.papers ?? []).filter((paper) => (
                    option.value === 'all'
                    || (option.value === 'used' && paper.usageCount > 0)
                    || (option.value === 'unused' && paper.usageCount === 0)
                  )).length}`,
                }))}
              />
              <Input
                className="!w-full sm:!w-[260px]"
                allowClear
                prefix={<SearchOutlined className="text-ui-tertiary" aria-hidden />}
                aria-label="搜索试卷、学科、年级或标签"
                placeholder="搜索试卷、学科或标签"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </div>
          </Card>
        </div>
      ) : null}

      {data === null ? (
        loadFailed ? <EmptyState title="试卷库暂不可用" action={<Button onClick={() => void load()}>重试</Button>} /> : <Skeleton paragraph={{ rows: 8 }} />
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BookOutlined />}
            title={data.papers.length ? '没有匹配的试卷' : '试卷库还是空的'}
            description={
              data.papers.length
                ? '试试其他使用情况或关键词。'
                : '考试发布后，系统会自动把试卷收进这里。'
            }
            action={data.papers.length ? (
              keyword || usage !== 'all'
                ? (
                  <Button onClick={() => {
                    setKeyword('');
                    setUsage('all');
                  }}>清除筛选</Button>
                )
                : undefined
            ) : (
              <Button type="primary" onClick={() => navigate('/teacher')}>去考试管理</Button>
            )}
          />
        </Card>
      ) : (
        <Card styles={{ body: { padding: 0 } }}>
          <TableSurface>
            <Table
              rowKey="id"
              size="middle"
              columns={columns}
              dataSource={filtered}
              tableLayout="fixed"
              pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (total) => `共 ${total} 份试卷` }}
              scroll={{ x: 780 }}
            />
          </TableSurface>
        </Card>
      )}

      <Modal
        open={!!createFor}
        title={`从「${createFor?.title ?? ''}」新建考试`}
        okText="创建考试"
        cancelText="取消"
        confirmLoading={creatingExam}
        onOk={() => void createExam()}
        onCancel={() => { if (!creatingExam) setCreateFor(null); }}
        destroyOnHidden
      >
        <div className="mb-4 text-[12px] leading-6 text-ui-secondary">
          系统会把当前版本 v{createFor?.currentVersion} 复制到新考试；之后修改考试题目不会影响试卷库中的这份试卷。
        </div>
        <Form form={createForm} layout="vertical" requiredMark={false}>
          <Form.Item label="考试名称" name="title" rules={[{ required: true, whitespace: true, message: '请填写考试名称' }, { max: 120 }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item label="考试时长（分钟）" name="durationMin" rules={[{ required: true, message: '请填写考试时长' }]}>
            <InputNumber min={1} max={600} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item label="考试说明（可选）" name="description">
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={editingId !== null}
        title="编辑试卷信息"
        okText="保存"
        cancelText="取消"
        confirmLoading={savingEdit}
        onOk={() => void saveEdit()}
        onCancel={() => { if (!savingEdit) setEditingId(null); }}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical" requiredMark={false}>
          <Form.Item label="名称" name="title" rules={[{ required: true, whitespace: true, message: '请填写名称' }, { max: 160 }]}>
            <Input autoFocus />
          </Form.Item>
          <div className="grid gap-3 sm:grid-cols-2">
            <Form.Item label="学科" name="subject"><Input maxLength={40} placeholder="例如：信息科技" /></Form.Item>
            <Form.Item label="年级" name="grade"><Input maxLength={40} placeholder="例如：高一" /></Form.Item>
          </div>
          <Form.Item label="标签" name="tags"><Select mode="tags" maxTagCount={6} placeholder="回车添加标签，例如：期中、算法" tokenSeparators={[',', '，']} /></Form.Item>
          <Form.Item label="说明" name="description"><Input.TextArea rows={3} maxLength={2000} /></Form.Item>
        </Form>
      </Modal>

      <Modal
        open={previewOpen}
        title="试卷预览"
        width={1080}
        footer={null}
        onCancel={() => setPreviewOpen(false)}
        styles={{ body: { maxHeight: '74vh', overflowY: 'auto' } }}
      >
        {preview ? (
          <TeacherPaperPreview
            exam={{
              title: preview.title,
              description: preview.description,
              questions: preview.questions,
              sections: preview.sections,
              totalScore: preview.totalScore,
            }}
          />
        ) : null}
      </Modal>
    </Page>
  );
}
