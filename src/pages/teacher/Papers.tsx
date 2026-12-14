import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  App as AntApp,
  Button,
  Card,
  Drawer,
  Dropdown,
  Empty,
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
  EditOutlined,
  EyeOutlined,
  FileAddOutlined,
  HistoryOutlined,
  InfoCircleOutlined,
  MoreOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { api, del, patch, post } from '../../api';
import type {
  ExamListItemTeacher,
  PaperDetail,
  PaperListItem,
  PaperVersionMeta,
  PaperUsageItem,
} from '../../../shared/types';
import { EmptyState, Page, PageHeader, Pill, ExamStatusTag, TableSurface } from '../../ui';
import { formatDate, scoreText } from '../../format';
import { TeacherPaperPreview } from './TeacherPaperPreview';

const { Text, Paragraph } = Typography;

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
  const [params, setParams] = useSearchParams();
  const deepLinkPaper = params.get('paper');
  const { message, modal } = AntApp.useApp();
  const [data, setData] = useState<PaperListResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [usage, setUsage] = useState<UsageFilter>('all');
  const [keyword, setKeyword] = useState('');

  const [selected, setSelected] = useState<PaperDetail | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  const [exams, setExams] = useState<ExamListItemTeacher[] | null>(null);
  const [createFor, setCreateFor] = useState<PaperListItem | null>(null);
  const [createForm] = Form.useForm<{ title: string; durationMin: number; description?: string }>();
  const [creatingExam, setCreatingExam] = useState(false);

  const [versionFor, setVersionFor] = useState<PaperListItem | null>(null);
  const [versionForm] = Form.useForm<{ examId: number; note?: string }>();
  const [savingVersion, setSavingVersion] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm] = Form.useForm<{ title: string; subject?: string; grade?: string; description?: string; tags?: string[] }>();
  const [savingEdit, setSavingEdit] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);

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

  const loadExams = useCallback(async () => {
    try {
      const list = await api<ExamListItemTeacher[]>('/api/teacher/exams');
      setExams(list);
    } catch {
      setExams([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    if (versionFor && exams === null) void loadExams();
  }, [versionFor, exams, loadExams]);

  const openDetail = useCallback(async (id: number) => {
    setDrawerOpen(true);
    setDetailLoading(true);
    try {
      const detail = await api<PaperDetail>(`/api/teacher/papers/${id}`);
      setSelected(detail);
    } catch (err) {
      setDrawerOpen(false);
      void message.error(err instanceof Error ? err.message : '加载试卷失败');
    } finally {
      setDetailLoading(false);
    }
  }, [message]);

  useEffect(() => {
    if (!data || !deepLinkPaper) return;
    const paperId = Number(deepLinkPaper);
    if (!Number.isInteger(paperId) || selected?.id === paperId) return;
    void openDetail(paperId);
  }, [data, deepLinkPaper, openDetail, selected?.id]);

  async function previewPaper(id: number) {
    try {
      const detail = await api<PaperDetail>(`/api/teacher/papers/${id}`);
      setSelected(detail);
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
      setDrawerOpen(false);
      void message.success('已用这份试卷创建未发布考试');
      navigate(`/teacher/exam/${result.examId}`);
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '创建考试失败');
    } finally {
      setCreatingExam(false);
    }
  }

  async function saveVersion() {
    if (!versionFor || savingVersion) return;
    let values;
    try { values = await versionForm.validateFields(); } catch { return; }
    setSavingVersion(true);
    try {
      const result = await post<{ changed: boolean; version: number }>(`/api/teacher/papers/${versionFor.id}/versions`, {
        examId: values.examId,
        note: (values.note ?? '').trim(),
      });
      void message.success(result.changed ? `已保存为 v${result.version}` : '内容与当前版本一致，未新增版本');
      setVersionFor(null);
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存版本失败');
    } finally {
      setSavingVersion(false);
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
      if (selected?.id === editingId) setSelected(detail);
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
          if (selected?.id === paper.id) {
            setSelected(null);
            setDrawerOpen(false);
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
    if (key === 'detail') void openDetail(paper.id);
    else if (key === 'preview') void previewPaper(paper.id);
    else if (key === 'edit') openEdit(paper);
    else if (key === 'create') openCreateExam(paper);
    else if (key === 'version') setVersionFor(paper);
    else if (key === 'delete') removePaper(paper);
  }

  const columns: TableProps<PaperListItem>['columns'] = [
    {
      title: '试卷',
      dataIndex: 'title',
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
      width: 140,
      render: (_, paper) => (
        <span className="text-ui-secondary">{paper.questionCount} 题 · {scoreText(paper.totalScore)} 分</span>
      ),
    },
    {
      title: '使用',
      width: 130,
      render: (_, paper) => (
        <div>
          <div className="text-ui-primary">{paper.usageCount} 场考试</div>
          <Text type="secondary" style={{ fontSize: 11 }}>{paper.studentCount} 人次作答</Text>
        </div>
      ),
    },
    {
      title: '最近使用',
      width: 140,
      render: (_, paper) => <Text type="secondary" style={{ fontSize: 11.5 }}>{formatDate(paper.lastUsedAt)}</Text>,
    },
    {
      title: '操作',
      width: 96,
      render: (_, paper) => {
        const items: MenuProps['items'] = [
          { key: 'detail', icon: <InfoCircleOutlined />, label: '查看详情' },
          { key: 'preview', icon: <EyeOutlined />, label: '预览试卷' },
          { key: 'edit', icon: <EditOutlined />, label: '编辑信息' },
          { type: 'divider' },
          { key: 'create', icon: <PlusOutlined />, label: '用此试卷新建考试' },
          { key: 'version', icon: <HistoryOutlined />, label: '保存新版本' },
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
            <Button size="small" icon={<MoreOutlined />} aria-label={`${paper.title} 操作`}>操作</Button>
          </Dropdown>
        );
      },
    },
  ];

  const examOptions = (exams ?? [])
    .filter((exam) => exam.questionCount > 0)
    .map((exam) => ({ value: exam.id, label: `${exam.title} · ${exam.questionCount} 题` }));

  return (
    <Page className="teacher-layout-papers max-w-[1260px]">
      <PageHeader
        title="试卷库"
        subtitle="考试发布后会自动进入试卷库；可预览内容、维护信息，或直接用历史试卷新建考试。"
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/teacher')}>
            新建考试
          </Button>
        }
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
              pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (total) => `共 ${total} 份试卷` }}
              scroll={{ x: 780 }}
            />
          </TableSurface>
        </Card>
      )}

      <Drawer
        open={drawerOpen}
        width="min(760px, 96vw)"
        title={selected ? selected.title : '试卷'}
        onClose={() => {
          setDrawerOpen(false);
          setSelected(null);
          if (deepLinkPaper) {
            const next = new URLSearchParams(params);
            next.delete('paper');
            setParams(next, { replace: true });
          }
        }}
        destroyOnHidden
      >
        {detailLoading && !selected ? <Skeleton paragraph={{ rows: 10 }} /> : selected ? (
          <div className="grid gap-5">
            <div className="flex flex-wrap items-center gap-2">
              {selected.subject ? <Pill tone="blue">{selected.subject}</Pill> : null}
              {selected.grade ? <Pill tone="teal">{selected.grade}</Pill> : null}
              {selected.tags.map((tag) => <Pill key={tag}>{tag}</Pill>)}
            </div>

            <div className="rounded-2xl border border-ui-line bg-ui-subtle px-4 py-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div><div className="text-[11px] text-ui-tertiary">题量</div><div className="text-[18px] font-semibold text-ui-primary">{selected.questionCount}</div></div>
                <div><div className="text-[11px] text-ui-tertiary">满分</div><div className="text-[18px] font-semibold text-ui-primary">{scoreText(selected.totalScore)}</div></div>
                <div><div className="text-[11px] text-ui-tertiary">当前版本</div><div className="text-[18px] font-semibold text-ui-primary">v{selected.currentVersion}</div></div>
                <div><div className="text-[11px] text-ui-tertiary">使用</div><div className="text-[18px] font-semibold text-ui-primary">{selected.usageCount} 场</div></div>
              </div>
            </div>

            {selected.description ? (
              <div>
                <div className="mb-1 text-[12px] font-semibold text-ui-primary">说明</div>
                <Paragraph className="!mb-0 whitespace-pre-wrap !text-[13px] !text-ui-secondary">{selected.description}</Paragraph>
              </div>
            ) : null}

            <div>
              <div className="mb-2 text-[13px] font-semibold text-ui-primary"><HistoryOutlined className="mr-1.5" />版本历史</div>
              <Table<PaperVersionMeta>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={selected.versions}
                columns={[
                  { title: '版本', dataIndex: 'version', width: 72, render: (value: number) => <span className="font-medium">v{value}</span> },
                  { title: '说明', dataIndex: 'note', render: (value: string) => <span className="text-[12px] text-ui-secondary">{value || '—'}</span> },
                  { title: '题量', dataIndex: 'questionCount', width: 70 },
                  { title: '满分', dataIndex: 'totalScore', width: 70, render: (value: number) => scoreText(value) },
                  { title: '保存时间', dataIndex: 'createdAt', width: 140, render: (value: string) => <Text type="secondary" style={{ fontSize: 11.5 }}>{formatDate(value)}</Text> },
                ]}
              />
            </div>

            <div>
              <div className="mb-2 text-[13px] font-semibold text-ui-primary"><FileAddOutlined className="mr-1.5" />使用记录</div>
              {selected.usages.length ? (
                <Table<PaperUsageItem>
                  rowKey="examId"
                  size="small"
                  pagination={false}
                  dataSource={selected.usages}
                  columns={[
                    {
                      title: '考试', dataIndex: 'examTitle',
                      render: (value: string, usage) => (
                        <button type="button" className="text-left font-medium text-[var(--ui-action-primary)] [overflow-wrap:anywhere]" onClick={() => navigate(`/teacher/exam/${usage.examId}`)}>
                          {value}
                        </button>
                      ),
                    },
                    { title: '状态', dataIndex: 'examStatus', width: 94, render: (value: PaperUsageItem['examStatus']) => <ExamStatusTag status={value} /> },
                    { title: '使用版本', dataIndex: 'version', width: 88, render: (value: number) => `v${value}` },
                    { title: '作答', dataIndex: 'studentCount', width: 74, render: (value: number) => `${value} 人` },
                    { title: '时间', dataIndex: 'createdAt', width: 140, render: (value: string) => <Text type="secondary" style={{ fontSize: 11.5 }}>{formatDate(value)}</Text> },
                  ]}
                />
              ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有用于考试" />}
            </div>
          </div>
        ) : <Empty description="试卷不存在" />}
      </Drawer>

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
        open={!!versionFor}
        title={`为「${versionFor?.title ?? ''}」保存新版本`}
        okText="保存版本"
        cancelText="取消"
        confirmLoading={savingVersion}
        onOk={() => void saveVersion()}
        onCancel={() => { if (!savingVersion) setVersionFor(null); }}
        destroyOnHidden
      >
        <div className="mb-4 text-[12px] leading-6 text-ui-secondary">
          选择一场已有考试作为内容来源。内容与当前版本一致时不会重复创建版本。
        </div>
        <Form form={versionForm} layout="vertical" requiredMark={false}>
          <Form.Item label="来源考试" name="examId" rules={[{ required: true, message: '请选择考试' }]}>
            <Select showSearch optionFilterProp="label" placeholder="选择一场考试" options={examOptions} />
          </Form.Item>
          <Form.Item label="版本说明（可选）" name="note">
            <Input maxLength={200} placeholder="例如：期中测评修订版" />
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
        {selected ? (
          <TeacherPaperPreview
            exam={{
              title: selected.title,
              description: selected.description,
              questions: selected.questions,
              sections: selected.sections,
              totalScore: selected.totalScore,
            }}
          />
        ) : null}
      </Modal>
    </Page>
  );
}
