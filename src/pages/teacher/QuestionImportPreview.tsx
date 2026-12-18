import { useEffect, useState } from 'react';
import { Alert, Button, Modal, Space } from 'antd';
import { DownOutlined, RightOutlined } from '@ant-design/icons';
import type { ImportResult, ParsedQuestion } from '../../../shared/types';
import { formatAnswerSpec } from '../../format';
import { OptionImages, Pill, SectionMaterial, TypeTag } from '../../ui';

function previewAnswerSummary(question: ParsedQuestion): string {
  if (question.type === 'code') return `代码题 · ${question.testCases.length} 个测试点`;
  const answer = formatAnswerSpec(question.answer, question.options).replace(/\n/g, ' · ');
  const compact = answer.length > 90 ? `${answer.slice(0, 90)}…` : answer;
  return `${question.options.length ? `${question.options.length} 个选项 · ` : ''}答案：${compact}`;
}

function previewHasDetails(question: ParsedQuestion): boolean {
  if (question.options.length || question.type === 'code' || Boolean(question.explanationHtml)) return true;
  return formatAnswerSpec(question.answer, question.options).replace(/\n/g, ' · ').length > 90;
}

function previewDetailsHint(question: ParsedQuestion): string {
  const parts: string[] = [];
  if (question.options.length) parts.push('选项');
  if (question.type === 'code') parts.push('代码与测试点');
  if (question.explanationHtml) parts.push('解析');
  return parts.length ? `点击展开${parts.join('、')}` : '点击展开完整答案';
}

function PreviewQuestionDetails({ question }: { question: ParsedQuestion }) {
  const correctKeys = question.answer.kind === 'choice' ? new Set(question.answer.keys) : null;
  return (
    <div className="question-preview-details">
      {question.options.length ? (
        <div>
          <div className="question-preview-label">选项</div>
          <div className="question-preview-options">
            {question.options.map((option) => {
              const correct = correctKeys?.has(option.key) ?? false;
              return (
                <div key={option.key} className={`question-preview-option${correct ? ' is-correct' : ''}`}>
                  <span className="question-preview-option-key">{option.key}</span>
                  <div className="question-preview-option-body">
                    {option.text ? <span className="question-preview-option-text">{option.text}</span> : null}
                    <OptionImages images={option.images} optionKey={option.key} />
                  </div>
                  {correct ? <span className="question-preview-option-mark">正确答案</span> : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {question.type === 'code' && question.codeSpec ? (
        <div>
          <div className="question-preview-label">代码题</div>
          <div className="question-preview-answer">
            语言：{question.codeSpec.languages.join(', ') || 'python'}
          </div>
          {question.codeSpec.starterCode ? (
            <pre className="question-preview-code">{question.codeSpec.starterCode}</pre>
          ) : null}
        </div>
      ) : null}

      <div>
        <div className="question-preview-label">答案</div>
        <div className="question-preview-answer">{formatAnswerSpec(question.answer, question.options)}</div>
      </div>

      {question.explanationHtml ? (
        <div>
          <div className="question-preview-label">解析</div>
          <div className="prose-question question-preview-explanation" dangerouslySetInnerHTML={{ __html: question.explanationHtml }} />
        </div>
      ) : null}

      {question.type === 'code' && question.testCases.length ? (
        <div>
          <div className="question-preview-label">测试点</div>
          <div className="grid gap-2">
            {question.testCases.map((testCase, index) => (
              <div key={index} className="question-preview-test">
                <div className="question-preview-test-head">
                  测试点 {index + 1} · {testCase.score} 分 · {testCase.visible ? '公开' : '隐藏'}
                </div>
                <div className="question-preview-test-body">
                  <span>输入</span>
                  <pre>{testCase.stdin || '（空）'}</pre>
                  <span>输出</span>
                  <pre>{testCase.expectedStdout}</pre>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function QuestionImportPreview({
  open,
  result,
  hasQuestions,
  confirmText,
  loading = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  result: ImportResult | null;
  hasQuestions: boolean;
  confirmText?: string;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [expandedPreview, setExpandedPreview] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    setExpandedPreview(new Set());
  }, [result]);

  const errorCount = result?.counts.errors ?? 0;
  const previewQuestions = result?.questions ?? [];
  const reviewQuestions = previewQuestions.filter((question) => question.needsManual).length;
  const missingAnswers = previewQuestions.filter((question) => !question.needsManual && question.type !== 'code' && question.answer.kind === 'none').length;
  const problemQuestions = previewQuestions.filter((question) => question.issues.length > 0);
  const expandablePreviewQuestions = previewQuestions.filter(previewHasDetails);
  const allPreviewExpanded = expandablePreviewQuestions.length > 0
    && expandablePreviewQuestions.every((question) => expandedPreview.has(question.seq));

  function togglePreviewQuestion(seq: number) {
    setExpandedPreview((current) => {
      const next = new Set(current);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  }

  function toggleAllPreview() {
    setExpandedPreview(allPreviewExpanded
      ? new Set()
      : new Set(expandablePreviewQuestions.map((question) => question.seq)));
  }

  const sectionFirstSeq = new Map<number, number>();
  for (const question of result?.questions ?? []) {
    if (question.sectionIndex != null && !sectionFirstSeq.has(question.sectionIndex)) {
      sectionFirstSeq.set(question.sectionIndex, question.seq);
    }
  }

  return (
    <Modal
      open={open}
      width={860}
      title="解析预览"
      onCancel={onCancel}
      destroyOnHidden
      styles={{ body: { maxHeight: '60vh', overflowY: 'auto' } }}
      footer={[
        <Button key="cancel" onClick={onCancel}>取消</Button>,
        <Button key="ok" type="primary" loading={loading} disabled={errorCount > 0 || !previewQuestions.length} onClick={onConfirm}>
          {errorCount > 0 ? '请先修正文件中的错误' : confirmText ?? (hasQuestions ? '替换现有题目' : '确认录入')}
        </Button>,
      ]}
    >
      {result ? (
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <Space size={8} wrap>
              {result.sections.length ? <Pill tone="purple">{result.sections.length} 道大题</Pill> : null}
              <Pill tone="blue">{result.counts.total} 题</Pill>
              <Pill tone="green">总分 {result.counts.totalScore} 分</Pill>
              {result.counts.errors > 0 ? <Pill tone="red">{result.counts.errors} 个错误</Pill> : null}
              {result.counts.warnings > 0 ? <Pill tone="amber">{result.counts.warnings} 个警告</Pill> : null}
            </Space>
            {expandablePreviewQuestions.length ? (
              <Button size="small" type="link" className="!px-0" onClick={toggleAllPreview}>
                {allPreviewExpanded ? '收起全部' : '展开全部'}
              </Button>
            ) : null}
          </div>

          {reviewQuestions > 0 || missingAnswers > 0 ? (
            <Space size={8} wrap className="mb-3">
              {reviewQuestions ? <Pill tone="amber">{reviewQuestions} 题需人工复核</Pill> : null}
              {missingAnswers ? <Pill tone="amber">{missingAnswers} 题缺少自动评分答案</Pill> : null}
            </Space>
          ) : null}
          {hasQuestions ? <Alert className="mb-3" type="warning" showIcon title="确认后会替换现有全部题目" /> : null}
          {problemQuestions.length ? (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-ui-secondary">定位问题题目：</span>
              {problemQuestions.map((question) => (
                <Button key={question.seq} size="small" type="link" onClick={() => {
                  setExpandedPreview((current) => {
                    const next = new Set(current);
                    next.add(question.seq);
                    return next;
                  });
                  const target = document.getElementById(`import-preview-q-${question.seq}`);
                  target?.scrollIntoView({ block: 'nearest' });
                  target?.focus({ preventScroll: true });
                }}>第 {question.seq} 题</Button>
              ))}
            </div>
          ) : null}
          {result.notes.length ? (
            <Alert
              type="info"
              showIcon
              className="question-preview-notes"
              title="解析说明"
              description={(
                <ul className="question-preview-note-list">
                  {result.notes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}
                </ul>
              )}
            />
          ) : null}

          <div className="pr-1">
            {result.questions.map((question) => {
              const hardError = question.issues.some((issue) => issue.level === 'error');
              const section = question.sectionIndex != null ? result.sections[question.sectionIndex] : undefined;
              const showSection = Boolean(section) && sectionFirstSeq.get(question.sectionIndex!) === question.seq;
              const hasDetails = previewHasDetails(question);
              const expanded = hasDetails && expandedPreview.has(question.seq);
              return (
                <div key={question.seq}>
                  {showSection && section ? <SectionMaterial section={section} defaultOpen={/<img\b/i.test(section.html)} /> : null}
                  <div
                    id={`import-preview-q-${question.seq}`}
                    role={hasDetails ? 'button' : undefined}
                    tabIndex={hasDetails ? 0 : undefined}
                    aria-expanded={hasDetails ? expanded : undefined}
                    onClick={hasDetails ? (event) => {
                      const selection = window.getSelection();
                      if (selection?.toString() && selection.anchorNode && event.currentTarget.contains(selection.anchorNode)) return;
                      togglePreviewQuestion(question.seq);
                    } : undefined}
                    onKeyDown={hasDetails ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        togglePreviewQuestion(question.seq);
                      }
                    } : undefined}
                    className={`question-preview-card mb-3 rounded-xl border p-3.5 ${hardError ? 'is-error border-[var(--ui-status-danger-accent)] bg-[var(--ui-status-danger-bg)]' : 'border-ui-line'}${expanded ? ' is-expanded' : ''}${hasDetails ? '' : ' is-static'}`}
                  >
                    <div className="flex items-start gap-2.5">
                      {hasDetails ? (
                        <span className="question-preview-caret" aria-hidden>
                          {expanded ? <DownOutlined /> : <RightOutlined />}
                        </span>
                      ) : <span className="question-preview-caret is-placeholder" aria-hidden />}
                      <div className="min-w-0 flex-1">
                        <Space size={8} wrap className="mb-2">
                          <Pill>第 {question.seq} 题</Pill>
                          {section ? <Pill>{section.title}</Pill> : null}
                          <TypeTag type={question.type} />
                          <Pill>{question.score} 分</Pill>
                          {question.needsManual ? <Pill tone="amber">需人工复核</Pill> : null}
                          {question.type === 'code' ? <Pill>{question.testCases.length} 个测试点</Pill> : null}
                        </Space>
                        <div className="prose-question paper-import-stem" dangerouslySetInnerHTML={{ __html: question.stemHtml }} />
                        <div className="question-preview-summary">
                          <span>{previewAnswerSummary(question)}</span>
                          {hasDetails ? (
                            <span className="question-preview-hint">
                              {expanded ? '点击收起' : previewDetailsHint(question)}
                            </span>
                          ) : null}
                        </div>
                        {expanded ? <PreviewQuestionDetails question={question} /> : null}
                        {question.issues.length ? (
                          <Space direction="vertical" size={4} className="mt-2">
                            {question.issues.map((issue, index) => (
                              <Pill key={index} tone={issue.level === 'error' ? 'red' : 'amber'}>
                                {issue.level === 'error' ? '错误' : '提示'}：{issue.message}
                              </Pill>
                            ))}
                          </Space>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
