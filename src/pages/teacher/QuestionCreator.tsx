import { useState } from 'react';
import { Alert, Button, Checkbox, Image, Input, InputNumber, Modal, Radio, Select, Upload } from 'antd';
import { DeleteOutlined, PictureOutlined, PlusOutlined } from '@ant-design/icons';
import type { AnswerSpec, CodeSpec, Option, QuestionTeacher, QuestionType } from '../../../shared/types';
import { post } from '../../api';
import { TypeTag } from '../../ui';
import { IMAGE_ACCEPT, uploadQuestionImage } from './image-upload';

const DEFAULT_OPTIONS: Option[] = [
  { key: 'A', text: '' },
  { key: 'B', text: '' },
  { key: 'C', text: '' },
  { key: 'D', text: '' },
];

const TYPE_OPTIONS: Array<{ value: QuestionType; label: string }> = [
  { value: 'single', label: '单选题' },
  { value: 'multiple', label: '多选题' },
  { value: 'truefalse', label: '判断题' },
  { value: 'fill', label: '填空题' },
  { value: 'short', label: '简答题' },
  { value: 'code', label: '代码题' },
];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br/>')}</p>`)
    .join('');
}

function isChoice(type: QuestionType): boolean {
  return type === 'single' || type === 'multiple';
}

export interface QuestionCreateDraft {
  type: QuestionType;
  stemHtml: string;
  score: number;
  options: Option[];
  answer: AnswerSpec;
  explanationHtml: string | null;
  codeSpec: CodeSpec | null;
  testCases: [];
  sectionIndex: null;
}

export function QuestionCreator({
  examId,
  onCancel,
  onCreated,
  onCreate,
}: {
  examId?: number;
  onCancel: () => void;
  onCreated: (question: QuestionTeacher) => void;
  /** 外部编辑器可自行创建；不提供时提交到考试题目接口。 */
  onCreate?: (draft: QuestionCreateDraft) => Promise<QuestionTeacher>;
}) {
  const [type, setType] = useState<QuestionType>('single');
  const [score, setScore] = useState<number | null>(5);
  const [stem, setStem] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [options, setOptions] = useState<Option[]>(DEFAULT_OPTIONS);
  const [correctKeys, setCorrectKeys] = useState<string[]>([]);
  const [truth, setTruth] = useState(true);
  const [blanks, setBlanks] = useState<string[]>(['']);
  const [reference, setReference] = useState('');
  const [language, setLanguage] = useState('python');
  const [starterCode, setStarterCode] = useState('');
  const [explanation, setExplanation] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  function changeType(next: QuestionType) {
    setType(next);
    setError('');
    if (isChoice(next) && options.length < 2) setOptions(DEFAULT_OPTIONS);
    if (!isChoice(next)) setCorrectKeys([]);
    else if (next === 'single') setCorrectKeys((current) => current.slice(0, 1));
  }

  function updateOption(index: number, text: string) {
    setOptions((current) => current.map((option, i) => (i === index ? { ...option, text } : option)));
  }

  function removeOption(index: number) {
    if (options.length <= 2) return;
    const next = options.filter((_, i) => i !== index).map((option, i) => ({ ...option, key: String.fromCharCode(65 + i) }));
    setOptions(next);
    // 选项字母会重排，旧答案不能安全沿用，要求重新勾选。
    setCorrectKeys([]);
  }

  function addOption() {
    if (options.length >= 8) return;
    setOptions((current) => [...current, { key: String.fromCharCode(65 + current.length), text: '' }]);
  }

  function toggleCorrect(key: string, checked: boolean) {
    if (type === 'single') {
      setCorrectKeys([key]);
      return;
    }
    setCorrectKeys((current) => checked ? [...new Set([...current, key])] : current.filter((item) => item !== key));
  }

  async function addImage(file: File) {
    setError('');
    setUploadingImage(true);
    try {
      const url = await uploadQuestionImage(file);
      setImages((current) => [...current, url]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '图片上传失败，请重试。');
    } finally {
      setUploadingImage(false);
    }
  }

  async function submit() {
    if (saving) return;
    setError('');
    if (!stem.trim() && !images.length) { setError('请填写题干或上传图片。'); return; }
    if (score == null || score <= 0) { setError('请填写大于 0 的分值。'); return; }

    let answer: AnswerSpec = { kind: 'none' };
    let payloadOptions: Option[] = [];
    let codeSpec: { languages: string[]; starterCode: string; timeLimitMs: number; memoryLimitMb: number } | null = null;

    if (isChoice(type)) {
      const cleaned = options.map((option) => ({ ...option, text: option.text.trim() }));
      if (cleaned.some((option) => !option.text)) { setError('请填写全部选项内容。'); return; }
      if (!correctKeys.length) { setError('请勾选参考答案。'); return; }
      answer = { kind: 'choice', keys: correctKeys };
      payloadOptions = cleaned;
    } else if (type === 'truefalse') {
      answer = { kind: 'bool', value: truth };
    } else if (type === 'fill') {
      const parsed = blanks.map((blank) => blank.split(/[/|｜]/).map((item) => item.trim()).filter(Boolean));
      if (parsed.some((blank) => !blank.length)) { setError('请填写每个空的参考答案。'); return; }
      answer = { kind: 'fill', blanks: parsed };
    } else if (type === 'short') {
      answer = reference.trim() ? { kind: 'reference', text: reference.trim() } : { kind: 'none' };
    } else if (type === 'code') {
      answer = reference.trim() ? { kind: 'reference', text: reference.trim() } : { kind: 'none' };
      codeSpec = { languages: [language], starterCode, timeLimitMs: 2000, memoryLimitMb: 256 };
    }

    setSaving(true);
    try {
      const draft: QuestionCreateDraft = {
        type,
        stemHtml: `${textToHtml(stem)}${images.map((url) => `<p><img src="${escapeHtml(url)}" alt="题目图片" /></p>`).join('')}`,
        score,
        options: payloadOptions,
        answer,
        explanationHtml: explanation.trim() ? textToHtml(explanation) : null,
        codeSpec,
        testCases: [],
        sectionIndex: null,
      };
      const question = onCreate
        ? await onCreate(draft)
        : (await post<{ ok: true; question: QuestionTeacher }>(`/api/teacher/exams/${examId}/questions`, draft)).question;
      onCreated(question);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增题目失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      width={760}
      title="新增题目"
      okText="添加到试卷"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void submit()}
      onCancel={() => { if (!saving) onCancel(); }}
      mask={{ closable: !saving }}
      keyboard={!saving}
      destroyOnHidden
      styles={{ body: { maxHeight: '66vh', overflowY: 'auto', paddingInlineEnd: 6 } }}
    >
      <div className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_130px]">
          <label className="grid gap-1.5">
            <span className="text-[12.5px] font-medium text-ui-primary">题型</span>
            <Select value={type} onChange={changeType} options={TYPE_OPTIONS} />
          </label>
          <label className="grid gap-1.5">
            <span className="text-[12.5px] font-medium text-ui-primary">分值</span>
            <InputNumber min={0.5} max={200} step={1} value={score} onChange={setScore} style={{ width: '100%' }} />
          </label>
        </div>

        <label className="grid gap-1.5">
          <span className="flex items-center gap-2 text-[12.5px] font-medium text-ui-primary">
            题干
            <TypeTag type={type} />
          </span>
          <Input.TextArea rows={4} value={stem} onChange={(event) => setStem(event.target.value)} placeholder="输入题目内容；换行会保留。" />
        </label>

        <div className="grid gap-2">
          <div className="paper-image-bar">
            <Upload
              accept={IMAGE_ACCEPT}
              showUploadList={false}
              beforeUpload={(file) => {
                void addImage(file);
                return Upload.LIST_IGNORE;
              }}
            >
              <Button size="small" icon={<PictureOutlined />} loading={uploadingImage}>上传图片</Button>
            </Upload>
            <span className="text-[11.5px] text-ui-tertiary">图片会显示在题干下方；支持 PNG / JPG / GIF / WebP，单张不超过 10MB。</span>
          </div>
          {images.length ? (
            <div className="paper-image-list">
              {images.map((url, index) => (
                <div className="paper-image-item" key={`${url}-${index}`}>
                  <Image src={url} alt={`题干图片 ${index + 1}`} width={92} height={68} preview />
                  <Button
                    className="paper-image-remove"
                    size="small"
                    type="primary"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={`删除图片 ${index + 1}`}
                    onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
                  />
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {isChoice(type) ? (
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-ui-primary">选项与参考答案</span>
              <Button size="small" type="text" icon={<PlusOutlined />} disabled={options.length >= 8} onClick={addOption}>添加选项</Button>
            </div>
            <div className="grid gap-2">
              {options.map((option, index) => (
                <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-2" key={option.key}>
                  {type === 'single' ? (
                    <Radio aria-label={`将 ${option.key} 设为参考答案`} checked={correctKeys[0] === option.key} onChange={() => toggleCorrect(option.key, true)} />
                  ) : (
                    <Checkbox aria-label={`将 ${option.key} 设为参考答案`} checked={correctKeys.includes(option.key)} onChange={(event) => toggleCorrect(option.key, event.target.checked)} />
                  )}
                  <span className="w-5 text-[12.5px] font-semibold text-ui-secondary">{option.key}</span>
                  <Input value={option.text} onChange={(event) => updateOption(index, event.target.value)} placeholder={`选项 ${option.key}`} />
                  <Button size="small" type="text" danger disabled={options.length <= 2} icon={<DeleteOutlined />} aria-label={`删除选项 ${option.key}`} onClick={() => removeOption(index)} />
                </div>
              ))}
            </div>
            <div className="text-[11.5px] text-ui-tertiary">
              {type === 'single' ? '勾选一个正确答案。' : '勾选所有正确答案；全对才得分。'}
            </div>
          </div>
        ) : null}

        {type === 'truefalse' ? (
          <div className="grid gap-2">
            <span className="text-[12.5px] font-medium text-ui-primary">参考答案</span>
            <Radio.Group value={truth} onChange={(event) => setTruth(event.target.value)} options={[{ value: true, label: '正确' }, { value: false, label: '错误' }]} />
          </div>
        ) : null}

        {type === 'fill' ? (
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-ui-primary">各空参考答案</span>
              <Button size="small" type="text" icon={<PlusOutlined />} onClick={() => setBlanks((current) => [...current, ''])}>添加一个空</Button>
            </div>
            {blanks.map((blank, index) => (
              <div className="grid grid-cols-[54px_minmax(0,1fr)_auto] items-center gap-2" key={index}>
                <span className="text-[12px] text-ui-secondary">第 {index + 1} 空</span>
                <Input value={blank} onChange={(event) => setBlanks((current) => current.map((item, i) => i === index ? event.target.value : item))} placeholder="多个可接受答案用 / 分隔" />
                <Button size="small" type="text" danger disabled={blanks.length <= 1} icon={<DeleteOutlined />} aria-label={`删除第 ${index + 1} 空`} onClick={() => setBlanks((current) => current.filter((_, i) => i !== index))} />
              </div>
            ))}
          </div>
        ) : null}

        {type === 'short' ? (
          <label className="grid gap-1.5">
            <span className="text-[12.5px] font-medium text-ui-primary">参考答案（可选）</span>
            <Input.TextArea rows={4} value={reference} onChange={(event) => setReference(event.target.value)} placeholder="教师评分时可见；学生端发布成绩后可见。" />
          </label>
        ) : null}

        {type === 'code' ? (
          <div className="grid gap-3">
            <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
              <label className="grid gap-1.5">
                <span className="text-[12.5px] font-medium text-ui-primary">语言</span>
                <Select value={language} onChange={setLanguage} options={[{ value: 'python', label: 'Python 3' }, { value: 'javascript', label: 'JavaScript' }]} />
              </label>
              <label className="grid gap-1.5">
                <span className="text-[12.5px] font-medium text-ui-primary">起始代码（可选）</span>
                <Input.TextArea rows={3} className="font-mono" value={starterCode} onChange={(event) => setStarterCode(event.target.value)} placeholder="学生打开代码题时看到的初始代码" />
              </label>
            </div>
            <label className="grid gap-1.5">
              <span className="text-[12.5px] font-medium text-ui-primary">参考代码（可选）</span>
              <Input.TextArea rows={4} className="font-mono" value={reference} onChange={(event) => setReference(event.target.value)} />
            </label>
            <div className="rounded-lg bg-ui-subtle px-3 py-2 text-[11.5px] leading-5 text-ui-secondary">
              手动新增的代码题暂时没有测试点，会标记为「需人工复核」。需要自动评测时，可在录入的试卷中保留测试点。
            </div>
          </div>
        ) : null}

        <label className="grid gap-1.5">
          <span className="text-[12.5px] font-medium text-ui-primary">答案解析（可选）</span>
          <Input.TextArea rows={3} value={explanation} onChange={(event) => setExplanation(event.target.value)} placeholder="发布成绩后学生可见" />
        </label>

        {error ? <Alert type="error" showIcon title={error} /> : null}
      </div>
    </Modal>
  );
}
