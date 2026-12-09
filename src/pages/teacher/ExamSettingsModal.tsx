import { useEffect, useState } from 'react';
import { App as AntApp, DatePicker, Form, Input, InputNumber, Modal } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import type { ExamDetailTeacher } from '../../../shared/types';
import { patch } from '../../api';

interface SettingsValues {
  title: string;
  description?: string;
  durationMin: number;
  startAt?: Dayjs | null;
  endAt?: Dayjs | null;
}

export function ExamSettingsModal({
  exam,
  open,
  onCancel,
  onSaved,
}: {
  exam: ExamDetailTeacher;
  open: boolean;
  onCancel: () => void;
  onSaved: (exam: ExamDetailTeacher) => void;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<SettingsValues>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({
      title: exam.title,
      description: exam.description,
      durationMin: exam.durationMin,
      startAt: exam.startAt ? dayjs(exam.startAt) : null,
      endAt: exam.endAt ? dayjs(exam.endAt) : null,
    });
  }, [form, open, exam]);

  async function save() {
    let values: SettingsValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      const updated = await patch<ExamDetailTeacher>(`/api/teacher/exams/${exam.id}`, {
        title: values.title.trim(),
        description: values.description ?? '',
        durationMin: values.durationMin,
        startAt: values.startAt ? values.startAt.toISOString() : null,
        endAt: values.endAt ? values.endAt.toISOString() : null,
      });
      onSaved(updated);
      void message.success('考试信息已保存');
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title="考试设置"
      okText="保存"
      cancelText="取消"
      width={580}
      confirmLoading={saving}
      onOk={() => void save()}
      onCancel={onCancel}
      cancelButtonProps={{ disabled: saving }}
      closable={!saving}
      mask={{ closable: !saving }}
      keyboard={!saving}
      destroyOnHidden
    >
      <p className="mb-4 mt-0 text-[12.5px] leading-6 text-ui-secondary">
        标题、说明和考试时间都可以随时修改，保存后立即生效。
      </p>
      <Form form={form} layout="vertical" requiredMark={false} disabled={saving} className="exam-create-form">
        <Form.Item
          label="考试名称"
          name="title"
          rules={[
            { required: true, whitespace: true, message: '请填写考试名称' },
            { max: 120, message: '最多 120 字' },
          ]}
        >
          <Input placeholder="例如：高一信息科技 · 第一章单元测" maxLength={120} />
        </Form.Item>
        <Form.Item label="说明（可选）" name="description">
          <Input.TextArea rows={3} placeholder="考试范围、注意事项等，学生工作台可见" maxLength={2000} showCount />
        </Form.Item>
        <Form.Item
          label="考试时长（分钟）"
          name="durationMin"
          extra="每位学生开始作答后单独计时。"
          rules={[
            { required: true, message: '请填写考试时长' },
            { type: 'integer', min: 1, max: 600, message: '请输入 1–600 分钟之间的整数' },
          ]}
        >
          <InputNumber min={1} max={600} style={{ width: '100%' }} />
        </Form.Item>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Form.Item
            label="开始时间（可选）"
            name="startAt"
            extra="不设置则发布后学生可随时开始。"
          >
            <DatePicker
              showTime={{ format: 'HH:mm' }}
              format="YYYY-MM-DD HH:mm"
              placeholder="不限制开始时间"
              allowClear
              style={{ width: '100%' }}
            />
          </Form.Item>
          <Form.Item
            label="结束时间（可选）"
            name="endAt"
            dependencies={['startAt']}
            extra="到达后学生不能继续作答。"
            rules={[
              ({ getFieldValue }) => ({
                validator(_, value: Dayjs | null | undefined) {
                  const start = getFieldValue('startAt') as Dayjs | null | undefined;
                  if (value && start && !value.isAfter(start)) {
                    return Promise.reject(new Error('结束时间应晚于开始时间'));
                  }
                  return Promise.resolve();
                },
              }),
            ]}
          >
            <DatePicker
              showTime={{ format: 'HH:mm' }}
              format="YYYY-MM-DD HH:mm"
              placeholder="不限制结束时间"
              allowClear
              style={{ width: '100%' }}
            />
          </Form.Item>
        </div>
      </Form>
    </Modal>
  );
}
