import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  App as AntApp,
  Button,
  Card,
  Checkbox,
  Drawer,
  Form,
  Input,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Typography,
  Upload,
} from 'antd';
import type { UploadFile } from 'antd';
import {
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  ReadOutlined,
  ReloadOutlined,
  SearchOutlined,
  TeamOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { api, del, patch } from '../../api';
import type { ResourceCategory, ResourceOverview, TeachingResource } from '../../../shared/types';
import { EmptyState, Page, PageHeader, Pill, type PillTone, StatCard } from '../../ui';
import { formatDate } from '../../format';

const { Paragraph } = Typography;

const CATEGORY_META: Record<ResourceCategory, { label: string; tone: PillTone; icon: React.ReactNode }> = {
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
  const [data, setData] = useState<ResourceOverview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);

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

  const filtered = useMemo(() => {
    const text = keyword.trim().toLocaleLowerCase();
    return (data?.resources ?? []).filter((resource) => {
      if (category !== 'all' && resource.category !== category) return false;
      if (!text) return true;
      return resource.title.toLocaleLowerCase().includes(text)
        || resource.fileName.toLocaleLowerCase().includes(text)
        || resource.description.toLocaleLowerCase().includes(text);
    });
  }, [data, category, keyword]);

  function changeCategory(next: ResourceCategory | 'all') {
    const nextParams = new URLSearchParams(params);
    if (next === 'all') nextParams.delete('category');
    else nextParams.set('category', next);
    setParams(nextParams, { replace: true });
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

  const resources = data?.resources ?? [];
  const examCount = resources.filter((item) => item.category === 'exam').length;
  const rosterCount = resources.filter((item) => item.category === 'roster').length;

  return (
    <Page className="teacher-layout-resources">
      <PageHeader
        eyebrow="Resource"
        title="教学资源"
        subtitle="把模板、样例和教研材料集中管理。点击资源查看说明与版本信息，需要时再明确下载。"
        extra={
          <>
            <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
            <Button type="primary" icon={<UploadOutlined />} onClick={openUpload}>上传资源</Button>
          </>
        }
      />

      <div className="teacher-kpi-grid mb-5">
        <StatCard label="资源总数" value={data?.total ?? 0} suffix="份" icon={<FolderOpenOutlined />} tone="blue" hint={`${data?.builtinCount ?? 0} 份内置模板`} />
        <StatCard label="试卷模板" value={examCount} suffix="份" icon={<FileTextOutlined />} tone="purple" hint="Word 出题格式" />
        <StatCard label="名册模板" value={rosterCount} suffix="份" icon={<TeamOutlined />} tone="teal" hint="班级 / 姓名 / 学号" />
        <StatCard label="累计下载" value={data?.totalDownloads ?? 0} suffix="次" icon={<DownloadOutlined />} tone="amber" hint="资源被明确下载的次数" />
      </div>

      <Card className="mb-4" styles={{ body: { padding: '12px 16px' } }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented
            className="max-w-full overflow-x-auto"
            value={category}
            onChange={(value) => changeCategory(value as ResourceCategory | 'all')}
            options={[
              { value: 'all', label: `全部 ${resources.length}` },
              ...CATEGORY_OPTIONS.map((option) => ({
                ...option,
                label: `${option.label} ${resources.filter((item) => item.category === option.value).length}`,
              })),
            ]}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Checkbox checked={includeInactive} onChange={(event) => setIncludeInactive(event.target.checked)}>
              显示已停用
            </Checkbox>
            <Input
              className="!w-full sm:!w-[250px]"
              allowClear
              prefix={<SearchOutlined className="text-ui-tertiary" />}
              placeholder="搜索资源名称或文件名"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
          </div>
        </div>
      </Card>

      {data === null ? (
        loadFailed ? <EmptyState title="教学资源暂不可用" action={<Button onClick={() => void load()}>重试</Button>} /> : <Skeleton paragraph={{ rows: 8 }} />
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<FolderOpenOutlined />}
            title={resources.length ? '没有匹配的资源' : '还没有教学资源'}
            description={resources.length ? '换个分类或关键词试试。' : '上传 Word、Excel、PDF 等材料，统一沉淀为可复用的教学资源。'}
            action={<Button type="primary" icon={<UploadOutlined />} onClick={openUpload}>上传资源</Button>}
          />
        </Card>
      ) : (
        <div className="resource-grid">
          {filtered.map((resource) => {
            const meta = CATEGORY_META[resource.category];
            return (
              <Card
                key={resource.id}
                hoverable
                className={`resource-card${resource.isActive ? '' : ' is-inactive'}`}
                onClick={() => { setSelected(resource); setDrawerOpen(true); }}
              >
                <div className="flex items-start gap-3">
                  <div className={`resource-icon pill-${meta.tone}`}>{fileIcon(resource)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 text-[14px] font-semibold leading-5 text-ui-primary [overflow-wrap:anywhere]">{resource.title}</div>
                      {!resource.isActive ? <Pill tone="gray">已停用</Pill> : null}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Pill tone={meta.tone}>{meta.label}</Pill>
                      <span className="text-[11px] text-ui-tertiary">{resource.fileExt} · {formatSize(resource.sizeBytes)}</span>
                    </div>
                    <p className="mt-2 line-clamp-2 text-[12px] leading-5 text-ui-secondary">{resource.description || '暂无说明'}</p>
                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-ui-line pt-2.5">
                      <span className="text-[11px] text-ui-tertiary">
                        {resource.builtin ? '系统内置' : resource.uploaderName ?? '教师上传'} · 下载 {resource.downloadCount}
                      </span>
                      <div className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
                        {resource.isActive ? (
                          <Button
                            size="small"
                            type="text"
                            icon={<DownloadOutlined />}
                            href={`/api/teacher/resources/${resource.id}/download`}
                            onClick={() => setTimeout(() => void load(), 800)}
                          >
                            下载
                          </Button>
                        ) : (
                          <Button size="small" type="text" onClick={() => void restoreResource(resource)}>恢复</Button>
                        )}
                        <Button size="small" type="text" onClick={() => { setSelected(resource); setDrawerOpen(true); }}>详情</Button>
                      </div>
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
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
                  <Pill tone={selected.builtin ? 'purple' : 'blue'}>{selected.builtin ? '内置模板' : '教师上传'}</Pill>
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
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selected.isActive ? (
                <Button
                  type="primary"
                  icon={<DownloadOutlined />}
                  href={`/api/teacher/resources/${selected.id}/download`}
                  onClick={() => setTimeout(() => void load(), 800)}
                >
                  下载资源
                </Button>
              ) : (
                <Button type="primary" onClick={() => void restoreResource(selected)}>恢复使用</Button>
              )}
              <Button icon={<EditOutlined />} onClick={() => openEdit(selected)}>编辑说明</Button>
              <Button danger icon={<DeleteOutlined />} onClick={() => removeResource(selected)}>
                {selected.builtin ? '停用' : '删除'}
              </Button>
            </div>

            <div className="text-[11.5px] leading-6 text-ui-tertiary">
              资源由教师共享。下载只会在你明确点击「下载」时开始，不会因为打开详情或切换分类而自动触发。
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
        title="编辑资源说明"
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
