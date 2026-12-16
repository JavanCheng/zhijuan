import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  App as AntApp,
  Button,
  Card,
  Checkbox,
  Drawer,
  Dropdown,
  Form,
  Input,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Table,
  Typography,
  Upload,
} from 'antd';
import type { MenuProps, TableProps, UploadFile } from 'antd';
import {
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  MoreOutlined,
  ReadOutlined,
  ReloadOutlined,
  SearchOutlined,
  TeamOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { api, del, patch } from '../../api';
import type { ResourceCategory, ResourceOverview, TeachingResource } from '../../../shared/types';
import { EmptyState, IconButton, Page, PageHeader, Pill, TableSurface, UiTooltip, type PillTone } from '../../ui';
import { formatDate } from '../../format';
import './resources.css';

const { Paragraph } = Typography;

const CATEGORY_META: Record<ResourceCategory, { label: string; tone: PillTone; icon: ReactNode }> = {
  exam: { label: '试卷模板', tone: 'blue', icon: <FileTextOutlined /> },
  roster: { label: '名册模板', tone: 'teal', icon: <TeamOutlined /> },
  sample: { label: '试卷样例', tone: 'purple', icon: <ReadOutlined /> },
  other: { label: '其他资源', tone: 'gray', icon: <FolderOpenOutlined /> },
};

const CATEGORY_OPTIONS = (Object.keys(CATEGORY_META) as ResourceCategory[]).map((value) => ({
  value,
  label: CATEGORY_META[value].label,
}));

function isCategory(value: string | null): value is ResourceCategory {
  return value === 'exam' || value === 'roster' || value === 'sample' || value === 'other';
}

function formatSize(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fileIcon(resource: TeachingResource) {
  if (resource.fileExt === 'XLS' || resource.fileExt === 'XLSX' || resource.fileExt === 'CSV') return <FileExcelOutlined />;
  if (resource.fileExt === 'PDF') return <FilePdfOutlined />;
  return <FileTextOutlined />;
}

export function TeacherResources() {
  const { message, modal } = AntApp.useApp();
  const [params, setParams] = useSearchParams();
  const rawCategory = params.get('category');
  const category: ResourceCategory | 'all' = isCategory(rawCategory) ? rawCategory : 'all';
  const keyword = params.get('q') ?? '';
  const includeInactive = params.get('inactive') === '1';
  const [data, setData] = useState<ResourceOverview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const [selected, setSelected] = useState<TeachingResource | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadFile, setUploadFile] = useState<UploadFile | null>(null);
  const [uploadForm] = Form.useForm<{ title: string; category: ResourceCategory; description?: string }>();

  const [editOpen, setEditOpen] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editForm] = Form.useForm<{ title: string; category: ResourceCategory; description?: string }>();

  const load = useCallback(async (isCurrent: () => boolean = () => true) => {
    try {
      const result = await api<ResourceOverview>(`/api/teacher/resources${includeInactive ? '?includeInactive=1' : ''}`);
      if (!isCurrent()) return;
      setData(result);
      setLoadFailed(false);
      setSelected((current) => current ? result.resources.find((item) => item.id === current.id) ?? null : null);
    } catch (err) {
      if (!isCurrent()) return;
      setLoadFailed(true);
      void message.error({ key: 'teacher-resources-load', content: err instanceof Error ? err.message : '加载失败' });
    }
  }, [message, includeInactive]);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  // 关闭「显示已停用」或刷新后，如果正在查看的资源已不在列表里，抽屉也随之关闭。
  useEffect(() => {
    if (drawerOpen && !selected) setDrawerOpen(false);
  }, [drawerOpen, selected]);

  const resources = useMemo(() => data?.resources ?? [], [data]);
  const filtered = useMemo(() => {
    const text = keyword.trim().toLocaleLowerCase();
    return resources.filter((resource) => {
      if (category !== 'all' && resource.category !== category) return false;
      if (!text) return true;
      return resource.title.toLocaleLowerCase().includes(text)
        || resource.fileName.toLocaleLowerCase().includes(text)
        || resource.description.toLocaleLowerCase().includes(text)
        || (resource.uploaderName ?? '').toLocaleLowerCase().includes(text);
    });
  }, [resources, category, keyword]);

  function updateParam(key: 'category' | 'q' | 'inactive', value: string) {
    const next = new URLSearchParams(params);
    const empty = !value || (key === 'category' && value === 'all') || (key === 'inactive' && value !== '1');
    if (empty) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  function clearFilters() {
    setParams(new URLSearchParams(), { replace: true });
  }

  function openDetail(resource: TeachingResource) {
    setSelected(resource);
    setDrawerOpen(true);
  }

  function openUpload() {
    uploadForm.resetFields();
    uploadForm.setFieldsValue({ category: category === 'all' ? 'exam' : category });
    setUploadFile(null);
    setUploadOpen(true);
  }

  async function submitUpload() {
    if (uploading) return;
    let values;
    try { values = await uploadForm.validateFields(); } catch { return; }
    if (!uploadFile?.originFileObj) {
      void message.warning('请选择要上传的文件');
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append('title', values.title.trim());
      form.append('category', values.category);
      form.append('description', (values.description ?? '').trim());
      form.append('file', uploadFile.originFileObj);
      await api<TeachingResource>('/api/teacher/resources', { method: 'POST', body: form });
      setUploadOpen(false);
      // 上传后回到对应分类，避免新资源被当前关键词或别的分类筛选隐藏。
      const next = new URLSearchParams(params);
      next.delete('q');
      next.set('category', values.category);
      setParams(next, { replace: true });
      void message.success('资源已上传');
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '上传失败');
    } finally {
      setUploading(false);
    }
  }

  function openEdit(resource: TeachingResource) {
    editForm.setFieldsValue({
      title: resource.title,
      category: resource.category,
      description: resource.description,
    });
    setSelected(resource);
    setEditOpen(true);
  }

  async function saveEdit() {
    if (!selected || savingEdit) return;
    let values;
    try { values = await editForm.validateFields(); } catch { return; }
    setSavingEdit(true);
    try {
      const updated = await patch<TeachingResource>(`/api/teacher/resources/${selected.id}`, {
        title: values.title.trim(),
        category: values.category,
        description: (values.description ?? '').trim(),
      });
      setSelected(updated);
      setEditOpen(false);
      void message.success('资源信息已更新');
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingEdit(false);
    }
  }

  function removeResource(resource: TeachingResource) {
    modal.confirm({
      title: resource.builtin ? '停用内置资源' : '删除资源',
      content: resource.builtin
        ? `停用后「${resource.title}」不再出现在资源列表，可勾选「显示已停用」后恢复。`
        : `确定删除「${resource.title}」吗？已上传的文件会一并删除。`,
      okText: resource.builtin ? '停用' : '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await del(`/api/teacher/resources/${resource.id}`);
          if (selected?.id === resource.id) {
            setSelected(null);
            setDrawerOpen(false);
          }
          void message.success(resource.builtin ? '已停用' : '已删除');
          await load();
        } catch (err) {
          void message.error(err instanceof Error ? err.message : '操作失败');
          throw err;
        }
      },
    });
  }

  async function restoreResource(resource: TeachingResource) {
    try {
      const updated = await patch<TeachingResource>(`/api/teacher/resources/${resource.id}`, { isActive: true });
      setSelected(updated);
      void message.success('资源已恢复');
      await load();
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '恢复失败');
    }
  }

  function handleRowAction(key: string, resource: TeachingResource) {
    if (key === 'detail') openDetail(resource);
    else if (key === 'edit') openEdit(resource);
    else if (key === 'remove') removeResource(resource);
    else if (key === 'restore') void restoreResource(resource);
  }

  function rowActionItems(resource: TeachingResource): NonNullable<MenuProps['items']> {
    const items: NonNullable<MenuProps['items']> = [
      { key: 'detail', icon: <EyeOutlined />, label: '查看详情' },
      { key: 'edit', icon: <EditOutlined />, label: '编辑信息' },
      { type: 'divider' },
    ];
    if (resource.isActive) {
      items.push({
        key: 'remove',
        icon: <DeleteOutlined />,
        label: resource.builtin ? '停用' : '删除',
        danger: true,
      });
    } else {
      items.push({ key: 'restore', icon: <ReloadOutlined />, label: '恢复使用' });
    }
    return items;
  }

  const columns: TableProps<TeachingResource>['columns'] = [
    {
      title: '资源',
      key: 'resource',
      width: 300,
      render: (_, resource) => {
        const meta = CATEGORY_META[resource.category];
        return (
          <div className="resource-cell">
            <div className={`resource-icon pill-${meta.tone}`}>{fileIcon(resource)}</div>
            <div className="resource-cell-copy">
              <div className="resource-title-row">
                <button
                  type="button"
                  className="resource-title-link"
                  aria-label={`查看「${resource.title}」的详情`}
                  onClick={() => openDetail(resource)}
                >
                  {resource.title}
                </button>
                {!resource.isActive ? <Pill tone="gray">已停用</Pill> : null}
              </div>
              <div className="resource-meta">
                <Pill tone={meta.tone}>{meta.label}</Pill>
                <span>{resource.builtin ? '系统内置' : `教师上传${resource.uploaderName ? ` · ${resource.uploaderName}` : ''}`}</span>
              </div>
              <p className="resource-desc line-clamp-2">{resource.description || '暂无说明'}</p>
            </div>
          </div>
        );
      },
    },
    {
      title: '文件',
      key: 'file',
      width: 132,
      render: (_, resource) => (
        <div className="resource-file">
          <UiTooltip title={resource.fileName}>
            <div className="resource-file-name">{resource.fileName}</div>
          </UiTooltip>
          <div className="resource-file-meta">{resource.fileExt} · {formatSize(resource.sizeBytes)}</div>
        </div>
      ),
    },
    {
      title: '下载',
      dataIndex: 'downloadCount',
      width: 70,
      render: (value: number) => (
        <span className="resource-downloads"><strong>{value}</strong> 次</span>
      ),
    },
    {
      title: '最近更新',
      dataIndex: 'updatedAt',
      width: 128,
      render: (value: string) => <span className="resource-updated">{formatDate(value)}</span>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 128,
      align: 'right',
      render: (_, resource) => (
        <div className="flex items-center justify-end gap-1">
          {resource.isActive ? (
            <Button
              size="small"
              type="text"
              icon={<DownloadOutlined />}
              href={`/api/teacher/resources/${resource.id}/download`}
              aria-label={`下载 ${resource.title}`}
              onClick={() => window.setTimeout(() => void load(), 800)}
            >
              下载
            </Button>
          ) : (
            <Button size="small" type="text" icon={<ReloadOutlined />} onClick={() => void restoreResource(resource)}>
              恢复
            </Button>
          )}
          <Dropdown
            trigger={['click']}
            menu={{
              items: rowActionItems(resource),
              onClick: ({ key }) => handleRowAction(key, resource),
            }}
          >
            <IconButton size="small" icon={<MoreOutlined />} label={`${resource.title} 更多操作`} />
          </Dropdown>
        </div>
      ),
    },
  ];

  const inactiveCount = resources.filter((item) => !item.isActive).length;

  return (
    <Page className="teacher-layout-resources">
      <PageHeader
        title="教学资源"
        subtitle="模板、样例与教研材料统一沉淀为可复用的教学资产；查看说明和文件，需要时再明确下载。"
        extra={
          <>
            <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
            <Button type="primary" icon={<UploadOutlined />} onClick={openUpload}>上传资源</Button>
          </>
        }
      />

      {data ? (
        <div className="mb-5">
          <Card styles={{ body: { padding: '16px 20px' } }}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <Segmented
                className="max-w-full overflow-x-auto"
                aria-label="资源分类"
                value={category}
                onChange={(value) => updateParam('category', value as ResourceCategory | 'all')}
                options={[
                  { value: 'all', label: `全部 ${resources.length}` },
                  ...CATEGORY_OPTIONS.map((option) => ({
                    ...option,
                    label: `${option.label} ${resources.filter((item) => item.category === option.value).length}`,
                  })),
                ]}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Checkbox
                  checked={includeInactive}
                  onChange={(event) => updateParam('inactive', event.target.checked ? '1' : '')}
                >
                  显示已停用
                </Checkbox>
                <Input
                  className="!w-full sm:!w-[260px]"
                  allowClear
                  prefix={<SearchOutlined className="text-ui-tertiary" aria-hidden />}
                  aria-label="搜索资源名称、文件名、说明或上传者"
                  placeholder="搜索资源、文件名或说明"
                  value={keyword}
                  onChange={(event) => updateParam('q', event.target.value)}
                />
              </div>
            </div>
            <div className="resource-overview">
              <span><strong>{data.total}</strong> 份资源</span>
              <span>内置 <strong>{data.builtinCount}</strong></span>
              <span>教师上传 <strong>{data.uploadCount}</strong></span>
              <span>累计下载 <strong>{data.totalDownloads}</strong> 次</span>
              {inactiveCount > 0 ? <span>已停用 <strong>{inactiveCount}</strong></span> : null}
              {filtered.length !== resources.length ? (
                <span className="resource-overview-current">当前筛出 <strong>{filtered.length}</strong> 份</span>
              ) : null}
            </div>
          </Card>
        </div>
      ) : null}

      {data === null ? (
        loadFailed ? <EmptyState title="教学资源暂不可用" action={<Button onClick={() => void load()}>重试</Button>} /> : <Skeleton paragraph={{ rows: 8 }} />
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<FolderOpenOutlined />}
            title={resources.length ? '没有匹配的资源' : '还没有教学资源'}
            description={resources.length ? '换个分类、关键词或筛选条件试试。' : '上传 Word、Excel、PDF 等材料，统一沉淀为可复用的教学资源。'}
            action={resources.length ? (
              <Button onClick={clearFilters}>清除筛选</Button>
            ) : (
              <Button type="primary" icon={<UploadOutlined />} onClick={openUpload}>上传资源</Button>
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
              scroll={{ x: 758 }}
              pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (total) => `共 ${total} 份资源` }}
            />
          </TableSurface>
        </Card>
      )}

      <Drawer
        open={drawerOpen}
        width="min(520px, 96vw)"
        title="资源详情"
        onClose={() => setDrawerOpen(false)}
        destroyOnHidden
      >
        {selected ? (
          <div className="grid gap-5">
            <div className="flex items-start gap-3">
              <div className={`resource-icon resource-icon-lg pill-${CATEGORY_META[selected.category].tone}`}>{fileIcon(selected)}</div>
              <div className="min-w-0">
                <h3 className="m-0 text-[17px] font-semibold leading-6 text-ui-primary [overflow-wrap:anywhere]">{selected.title}</h3>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Pill tone={CATEGORY_META[selected.category].tone}>{CATEGORY_META[selected.category].label}</Pill>
                  <Pill tone={selected.builtin ? 'purple' : 'blue'}>{selected.builtin ? '系统内置' : '教师上传'}</Pill>
                  {!selected.isActive ? <Pill tone="gray">已停用</Pill> : null}
                </div>
              </div>
            </div>

            <Paragraph className="!mb-0 whitespace-pre-wrap !text-[13px] !leading-6 !text-ui-secondary">
              {selected.description || '这份资源还没有填写说明。'}
            </Paragraph>

            <div className="rounded-2xl border border-ui-line bg-ui-subtle px-4 py-3">
              <div className="grid grid-cols-2 gap-3">
                <div><div className="text-[11px] text-ui-tertiary">文件</div><div className="text-[12.5px] text-ui-primary [overflow-wrap:anywhere]">{selected.fileName}</div></div>
                <div><div className="text-[11px] text-ui-tertiary">大小</div><div className="text-[12.5px] text-ui-primary">{formatSize(selected.sizeBytes)}</div></div>
                <div><div className="text-[11px] text-ui-tertiary">下载次数</div><div className="text-[12.5px] text-ui-primary">{selected.downloadCount}</div></div>
                <div><div className="text-[11px] text-ui-tertiary">最近更新</div><div className="text-[12.5px] text-ui-primary">{formatDate(selected.updatedAt)}</div></div>
                {!selected.builtin ? (
                  <div className="col-span-2"><div className="text-[11px] text-ui-tertiary">上传者</div><div className="text-[12.5px] text-ui-primary">{selected.uploaderName ?? '上传者已移除'}</div></div>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selected.isActive ? (
                <Button
                  type="primary"
                  icon={<DownloadOutlined />}
                  href={`/api/teacher/resources/${selected.id}/download`}
                  onClick={() => window.setTimeout(() => void load(), 800)}
                >
                  下载资源
                </Button>
              ) : (
                <Button type="primary" onClick={() => void restoreResource(selected)}>恢复使用</Button>
              )}
              <Button icon={<EditOutlined />} onClick={() => openEdit(selected)}>编辑信息</Button>
              <Button danger icon={<DeleteOutlined />} onClick={() => removeResource(selected)}>
                {selected.builtin ? '停用' : '删除'}
              </Button>
            </div>

            <div className="text-[11.5px] leading-6 text-ui-tertiary">
              教学资源在教师端共享。下载只会在你明确点击「下载」时开始，不会因为打开详情或切换分类而自动触发。
            </div>
          </div>
        ) : null}
      </Drawer>

      <Modal
        open={uploadOpen}
        title="上传教学资源"
        okText="上传"
        cancelText="取消"
        confirmLoading={uploading}
        onOk={() => void submitUpload()}
        onCancel={() => { if (!uploading) setUploadOpen(false); }}
        destroyOnHidden
      >
        <Form form={uploadForm} layout="vertical" requiredMark={false}>
          <Form.Item label="资源名称" name="title" rules={[{ required: true, whitespace: true, message: '请填写资源名称' }, { max: 120 }]}>
            <Input autoFocus placeholder="例如：信息科技期末复习提纲" />
          </Form.Item>
          <div className="grid gap-3 sm:grid-cols-2">
            <Form.Item label="分类" name="category" rules={[{ required: true, message: '请选择分类' }]}>
              <Select options={CATEGORY_OPTIONS} />
            </Form.Item>
            <Form.Item label="文件" required>
              <Upload
                accept=".docx,.doc,.xlsx,.xls,.csv,.pdf,.pptx,.png,.jpg,.jpeg,.zip,.md,.txt"
                maxCount={1}
                fileList={uploadFile ? [uploadFile] : []}
                beforeUpload={(file) => {
                  setUploadFile({
                    uid: file.uid,
                    name: file.name,
                    status: 'done',
                    size: file.size,
                    originFileObj: file,
                  });
                  if (!uploadForm.getFieldValue('title')) {
                    uploadForm.setFieldValue('title', file.name.replace(/\.[^.]+$/, ''));
                  }
                  return false;
                }}
                onRemove={() => setUploadFile(null)}
              >
                <Button icon={<UploadOutlined />}>选择文件</Button>
              </Upload>
            </Form.Item>
          </div>
          <Form.Item label="说明（可选）" name="description">
            <Input.TextArea rows={3} maxLength={2000} placeholder="这份资源适合什么场景、怎么使用" />
          </Form.Item>
          <div className="rounded-xl bg-ui-subtle px-3 py-2 text-[11.5px] leading-5 text-ui-secondary">
            支持 Word、Excel、CSV、PDF、PPT、图片和 ZIP，单个文件不超过 20MB。
          </div>
        </Form>
      </Modal>

      <Modal
        open={editOpen}
        title="编辑资源信息"
        okText="保存"
        cancelText="取消"
        confirmLoading={savingEdit}
        onOk={() => void saveEdit()}
        onCancel={() => { if (!savingEdit) setEditOpen(false); }}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical" requiredMark={false}>
          <Form.Item label="资源名称" name="title" rules={[{ required: true, whitespace: true, message: '请填写资源名称' }, { max: 120 }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item label="分类" name="category" rules={[{ required: true, message: '请选择分类' }]}>
            <Select options={CATEGORY_OPTIONS} />
          </Form.Item>
          <Form.Item label="说明" name="description">
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
        </Form>
      </Modal>
    </Page>
  );
}
