import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  App as AntApp,
  Button,
  Card,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Space,
  Table,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  BookOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  FileAddOutlined,
  HistoryOutlined,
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
import { EmptyState, IconButton, Page, PageHeader, Pill, StatCard, ExamStatusTag, TableSurface } from '../../ui';
import { formatDate, scoreText } from '../../format';
import { TeacherPaperPreview } from './TeacherPaperPreview';

const { Text, Paragraph } = Typography;

interface PaperListResponse {
  papers: PaperListItem[];
  total: number;
  active: number;
  archived: number;
  versions: number;
  usages: number;
}

const STATUS_OPTIONS = [
  { label: '全部', value: 'all' },
  { label: '维护中', value: 'active' },
  { label: '已归档', value: 'archived' },
];

export function TeacherPapers() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const deepLinkPaper = params.get('paper');
  const { message, modal } = AntApp.useApp();
  const [data, setData] = useState<PaperListResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState<'all' | 'active' | 'archived'>('all');
  const [keyword, setKeyword] = useState('');

  const [selected, setSelected] = useState<PaperDetail | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  const [exams, setExams] = useState<ExamListItemTeacher[] | null>(null);
  const [createFor, setCreateFor] = useState<PaperListItem | null>(null);
  const [createForm] = Form.useForm<{ title: string; durationMin: number; description?: string }>();
  const [creatingExam, setCreatingExam] = useState(false);

  const [versionFor, setVersionFor] = useState<PaperDetail | null>(null);
  const [versionForm] = Form.useForm<{ examId: number; note?: string }>();
  const [savingVersion, setSavingVersion] = useState(false);

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveForm] = Form.useForm<{ examId: number; title?: string }>();
  const [archiving, setArchiving] = useState(false);

  const [editOpen, setEditOpen] = useState(false);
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
    if ((createFor || versionFor || archiveOpen) && exams === null) void loadExams();
  }, [createFor, versionFor, archiveOpen, exams, loadExams]);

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

  async function refreshDetail(id: number) {
    const detail = await api<PaperDetail>(`/api/teacher/papers/${id}`);
    setSelected(detail);
    await load();
  }

  const filtered = useMemo(() => {
    const text = keyword.trim().toLocaleLowerCase();
    return (data?.papers ?? []).filter((paper) => {
      if (status !== 'all' && paper.status !== status) return false;
      if (!text) return true;
      return paper.title.toLocaleLowerCase().includes(text)
        || paper.subject.toLocaleLowerCase().includes(text)
        || paper.grade.toLocaleLowerCase().includes(text)
        || paper.tags.some((tag) => tag.toLocaleLowerCase().includes(text));
    });
  }, [data, status, keyword]);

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
      void message.success('已从试卷资产创建未发布考试');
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
      await refreshDetail(versionFor.id);
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存版本失败');
    } finally {
      setSavingVersion(false);
    }
  }

  async function archiveFromExam() {
    if (archiving) return;
    let values;
    try { values = await archiveForm.validateFields(); } catch { return; }
    setArchiving(true);
    try {
      const result = await post<{ paperId: number; created: boolean }>('/api/teacher/papers/from-exam', {
        examId: values.examId,
        title: values.title?.trim() || undefined,
      });
      void message.success(result.created ? '已把这场考试沉淀为试卷资产' : '已追加到已有试卷资产');
      setArchiveOpen(false);
      await load();
      await openDetail(result.paperId);
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '归档失败');
    } finally {
      setArchiving(false);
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
    setEditOpen(true);
  }

  async function saveEdit() {
    if (!selected || savingEdit) return;
    let values;
    try { values = await editForm.validateFields(); } catch { return; }
    setSavingEdit(true);
    try {
      const detail = await patch<PaperDetail>(`/api/teacher/papers/${selected.id}`, {
        title: values.title.trim(),
        subject: (values.subject ?? '').trim(),
        grade: (values.grade ?? '').trim(),
        description: (values.description ?? '').trim(),
        tags: values.tags ?? [],
      });
      setSelected(detail);
      setEditOpen(false);
      void message.success('试卷信息已更新');
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingEdit(false);
    }
  }

  function changeStatus(paper: PaperListItem, next: 'active' | 'archived') {
    modal.confirm({
      title: next === 'archived' ? '归档试卷' : '恢复试卷',
      content: next === 'archived'
        ? `归档后「${paper.title}」不再出现在默认列表，已使用它的考试与成绩不受影响。`
        : `恢复后「${paper.title}」可以继续用于新建考试。`,
      okText: next === 'archived' ? '归档' : '恢复',
      cancelText: '取消',
      onOk: async () => {
        try {
          const detail = await patch<PaperDetail>(`/api/teacher/papers/${paper.id}`, { status: next });
          if (selected?.id === paper.id) setSelected(detail);
          void message.success(next === 'archived' ? '已归档' : '已恢复');
          await load();
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '操作失败');
          throw err;
        }
      },
    });
  }

  function removePaper(paper: PaperListItem) {
    modal.confirm({
      title: '删除试卷资产',
      content: `确定永久删除「${paper.title}」吗？只有从未被考试使用过的试卷才能删除。`,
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

  const columns: TableProps<PaperListItem>['columns'] = [
    {
      title: '试卷资产',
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
      title: '版本',
      width: 120,
      render: (_, paper) => (
        <div>
          <div className="font-medium text-ui-primary">v{paper.currentVersion}</div>
          <Text type="secondary" style={{ fontSize: 11 }}>共 {paper.versionCount} 个版本</Text>
        </div>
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
      title: '状态',
      width: 90,
      render: (_, paper) => paper.status === 'active' ? <Pill tone="green">维护中</Pill> : <Pill>已归档</Pill>,
    },
    {
      title: '操作',
      width: 160,
      render: (_, paper) => (
        <div className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
          <Button size="small" type="link" onClick={() => void openDetail(paper.id)}>查看</Button>
          <Button size="small" type="primary" disabled={paper.status !== 'active'} onClick={() => openCreateExam(paper)}>新建考试</Button>
          <IconButton size="small" label={`${paper.title} 更多操作`} icon={<MoreOutlined />} onClick={() => openDetail(paper.id)} />
        </div>
      ),
    },
  ];

  const examOptions = (exams ?? [])
    .filter((exam) => exam.questionCount > 0)
    .map((exam) => ({ value: exam.id, label: `${exam.title} · ${exam.questionCount} 题` }));

  return (
    <Page className="teacher-layout-papers">
      <PageHeader
        title="试卷库"
        subtitle="把试卷当作长期资产维护：版本、标签、使用记录与来源都可追溯；新建考试时直接复用历史试卷。"
        extra={
          <>
            <Button icon={<HistoryOutlined />} onClick={() => setArchiveOpen(true)} disabled={exams !== null && examOptions.length === 0}>
              从考试归档
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/teacher')}>
              新建考试
            </Button>
          </>
        }
      />

      <div className="teacher-kpi-grid mb-5">
        <StatCard label="试卷资产" value={data?.total ?? 0} suffix="份" icon={<BookOutlined />} tone="blue" hint={`${data?.active ?? 0} 份维护中`} />
        <StatCard label="版本总数" value={data?.versions ?? 0} suffix="个" icon={<HistoryOutlined />} tone="purple" hint="每次保存都可回溯" />
        <StatCard label="被考试使用" value={data?.usages ?? 0} suffix="次" icon={<FileAddOutlined />} tone="teal" hint="创建考试时固定版本" />
        <StatCard label="已归档" value={data?.archived ?? 0} suffix="份" icon={<BookOutlined />} tone={data?.archived ? 'amber' : 'gray'} hint="归档不影响历史成绩" />
      </div>

      <Card
        className="mb-4"
        styles={{ body: { padding: '12px 16px' } }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented
            className="max-w-full overflow-x-auto"
            value={status}
            onChange={(value) => setStatus(value as 'all' | 'active' | 'archived')}
            options={STATUS_OPTIONS.map((option) => ({
              ...option,
              label: `${option.label} ${(data?.papers ?? []).filter((paper) => option.value === 'all' || paper.status === option.value).length}`,
            }))}
          />
          <Input
            className="!w-full sm:!w-[260px]"
            allowClear
            prefix={<SearchOutlined className="text-ui-tertiary" />}
            placeholder="搜索试卷、学科或标签"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
      </Card>

      {data === null ? (
        loadFailed ? <EmptyState title="试卷库暂不可用" action={<Button onClick={() => void load()}>重试</Button>} /> : <Skeleton paragraph={{ rows: 8 }} />
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BookOutlined />}
            title={data.papers.length ? '没有匹配的试卷' : '试卷库还是空的'}
            description={
              data.papers.length
                ? '试试其他状态或关键词。'
                : '考试发布后，系统会自动把这份试卷沉淀为资产；也可以把已有考试手动归档进来。'
            }
            action={
              <>
                <Button icon={<HistoryOutlined />} onClick={() => setArchiveOpen(true)} disabled={exams !== null && examOptions.length === 0}>
                  从考试归档
                </Button>
                <Button type="primary" onClick={() => navigate('/teacher')}>去考试管理</Button>
              </>
            }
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
              pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (total) => `共 ${total} 份试卷资产` }}
              scroll={{ x: 940 }}
              onRow={(paper) => ({
                onClick: () => void openDetail(paper.id),
                style: { cursor: 'pointer' },
              })}
            />
          </TableSurface>
        </Card>
      )}

      <Drawer
        open={drawerOpen}
        width="min(760px, 96vw)"
        title={selected ? selected.title : '试卷资产'}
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
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {selected.status === 'active' ? <Pill tone="green">维护中</Pill> : <Pill>已归档</Pill>}
                {selected.subject ? <Pill tone="blue">{selected.subject}</Pill> : null}
                {selected.grade ? <Pill tone="teal">{selected.grade}</Pill> : null}
                {selected.tags.map((tag) => <Pill key={tag}>{tag}</Pill>)}
              </div>
              <Space size={4} wrap>
                <Button size="small" icon={<EyeOutlined />} onClick={() => setPreviewOpen(true)}>预览</Button>
                <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(selected)}>编辑</Button>
                <Button size="small" icon={<HistoryOutlined />} onClick={() => setVersionFor(selected)}>保存新版本</Button>
                {selected.status === 'active'
                  ? <Button size="small" onClick={() => changeStatus(selected, 'archived')}>归档</Button>
                  : <Button size="small" onClick={() => changeStatus(selected, 'active')}>恢复</Button>}
                <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removePaper(selected)}>删除</Button>
              </Space>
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
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="text-[13px] font-semibold text-ui-primary"><HistoryOutlined className="mr-1.5" />版本历史</div>
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setCreateFor(selected)} disabled={selected.status !== 'active'}>用此试卷新建考试</Button>
              </div>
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
          系统会把当前版本 v{createFor?.currentVersion} 复制到新考试；之后修改考试题目不会影响试卷资产。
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
        open={archiveOpen}
        title="把考试沉淀为试卷资产"
        okText="保存为资产"
        cancelText="取消"
        confirmLoading={archiving}
        onOk={() => void archiveFromExam()}
        onCancel={() => { if (!archiving) setArchiveOpen(false); }}
        destroyOnHidden
      >
        <div className="mb-4 text-[12px] leading-6 text-ui-secondary">
          考试发布后会自动沉淀为试卷资产。这里可以手动补充归档：选择一场考试，系统会按题号保存为试卷版本并记录使用关系。
        </div>
        <Form form={archiveForm} layout="vertical" requiredMark={false}>
          <Form.Item label="来源考试" name="examId" rules={[{ required: true, message: '请选择考试' }]}>
            <Select showSearch optionFilterProp="label" placeholder="选择一场考试" options={examOptions} />
          </Form.Item>
          <Form.Item label="资产名称（可选）" name="title">
            <Input maxLength={160} placeholder="留空则使用考试名称" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={editOpen}
        title="编辑试卷信息"
        okText="保存"
        cancelText="取消"
        confirmLoading={savingEdit}
        onOk={() => void saveEdit()}
        onCancel={() => { if (!savingEdit) setEditOpen(false); }}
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
