import { useMemo } from 'react';
import { Button, Drawer, Progress } from 'antd';
import type { QuestionAnalytics, StudentAnalytics } from '../../../shared/types';
import { OptionImages, Pill, StatCard, TypeTag } from '../../ui';
import { formatAnswerSpec, scoreText, typeLabel } from '../../format';

const percent = (score: number, total: number) => (total > 0 ? Math.round((score / total) * 1000) / 10 : 0);

function ClassBreakdown({
  question,
  questionIndex,
  students,
}: {
  question: QuestionAnalytics;
  questionIndex: number;
  students: StudentAnalytics[];
}) {
  const rows = useMemo(() => {
    const map = new Map<string, { id: number | null; name: string; earned: number; count: number }>();
    for (const student of students) {
      const key = student.classId == null ? 'none' : String(student.classId);
      const entry = map.get(key) ?? { id: student.classId, name: student.className ?? '未分班', earned: 0, count: 0 };
      entry.earned += student.questionScores[questionIndex] ?? 0;
      entry.count += 1;
      map.set(key, entry);
    }
    return [...map.values()]
      .map((row) => ({ ...row, rate: percent(row.earned, question.score * row.count) }))
      .sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name, 'zh-CN'));
  }, [question, questionIndex, students]);

  if (!rows.length) return null;
  const spread = rows.length > 1 ? Math.round((rows[0].rate - rows[rows.length - 1].rate) * 10) / 10 : null;

  return (
    <section className="question-detail-section">
      <div className="question-detail-heading">
        <div>
          <h3>班级差异</h3>
          <p>同一道题在所选班级中的平均得分率；只统计已评学生。</p>
        </div>
        {spread != null ? <Pill tone={spread >= 20 ? 'red' : spread >= 10 ? 'amber' : 'gray'}>班间相差 {spread} 个百分点</Pill> : null}
      </div>
      <div className="question-class-list">
        {rows.map((row) => (
          <div className="question-class-row" key={row.id ?? 'none'}>
            <div className="question-class-name">
              <strong>{row.name}</strong>
              <span>{row.count} 人已评</span>
            </div>
            <Progress percent={row.rate} showInfo={false} size="small" strokeColor="var(--ui-action-primary)" trailColor="var(--ui-background-muted)" />
            <div className="question-class-value">
              <strong>{row.rate}%</strong>
              <span>{scoreText(row.earned / row.count, 2)} / {scoreText(question.score)}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function QuestionAnalyticsDrawer({
  question,
  questionIndex,
  totalQuestions,
  students,
  gradedCount,
  open,
  onClose,
  onPrev,
  onNext,
}: {
  question: QuestionAnalytics | null;
  questionIndex: number;
  totalQuestions: number;
  students: StudentAnalytics[];
  gradedCount: number;
  open: boolean;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const topWrong = useMemo(() => {
    if (!question?.optionStats) return null;
    return [...question.optionStats]
      .filter((option) => !option.correct && option.count > 0)
      .sort((a, b) => b.count - a.count)[0] ?? null;
  }, [question]);

  return (
    <Drawer
      open={open && Boolean(question)}
      onClose={onClose}
      width="min(760px, 100vw)"
      title={question ? `第 ${question.seq} 题 · ${typeLabel(question.type)}` : '题目分析'}
      destroyOnHidden
      styles={{ body: { padding: 'clamp(12px, 3vw, 20px)', background: 'var(--ui-surface-subtle)' } }}
      footer={question ? (
        <div className="question-detail-footer">
          <span>第 {question.seq} 题 · 共 {totalQuestions} 题</span>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!onPrev} onClick={onPrev}>上一题</Button>
            <Button disabled={!onNext} onClick={onNext}>下一题</Button>
          </div>
        </div>
      ) : null}
    >
      {question ? (
        <div className="content-reveal grid min-w-0 gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <TypeTag type={question.type} />
            <Pill tone="blue">满分 {scoreText(question.score)} 分</Pill>
            {question.sectionTitle ? <Pill tone="purple">{question.sectionTitle}</Pill> : null}
            <Pill>{gradedCount} 人已评</Pill>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="得分率" value={question.scoreRate} suffix="%" tone="blue" />
            <StatCard label="平均分" value={question.avgScore} suffix={`/ ${scoreText(question.score)}`} tone="teal" />
            <StatCard label="满分率" value={question.fullRate} suffix="%" tone="green" hint={`零分率 ${question.zeroRate}%`} />
            <StatCard label="未作答" value={question.unanswered} suffix={`/ ${gradedCount} 人`} tone={question.unanswered ? 'amber' : 'gray'} hint={`未答率 ${question.unansweredRate}%`} />
          </div>

          <section className="question-detail-section">
            <div className="question-detail-heading">
              <div>
                <h3>题目</h3>
                <p>题干与作答材料。</p>
              </div>
            </div>
            <div className="question-detail-stem stem prose-question" dangerouslySetInnerHTML={{ __html: question.stemHtml }} />
          </section>

          <section className="question-detail-section">
            <div className="question-detail-heading">
              <div>
                <h3>参考答案</h3>
                <p>来自本场考试的题目快照；试卷库后续修改不会改变它。</p>
              </div>
            </div>
            <div className="question-detail-answer">
              {question.answer ? formatAnswerSpec(question.answer, question.options) : '未提供参考答案'}
            </div>
            {question.explanationHtml ? (
              <div className="question-detail-explanation prose-question" dangerouslySetInnerHTML={{ __html: question.explanationHtml }} />
            ) : null}
          </section>

          {question.optionStats ? (
            <section className="question-detail-section">
              <div className="question-detail-heading">
                <div>
                  <h3>选项分布</h3>
                  <p>
                    {question.type === 'multiple'
                      ? '多选题可多选；选择占比按已评人数计算。'
                      : '选择占比按已评人数计算；绿色为正确选项。'}
                  </p>
                </div>
                {topWrong ? <Pill tone="amber">最多错选：{topWrong.key}（{topWrong.count} 人）</Pill> : null}
              </div>
              <div className="question-option-list">
                {question.optionStats.map((option) => (
                  <div key={option.key} className={`question-option-row${option.correct ? ' is-correct' : ''}`}>
                    <div className="question-option-top">
                      <div className="min-w-0">
                        <strong>{option.key}</strong>
                        <span>{option.text}</span>
                        <OptionImages className="mt-1" images={option.images} optionKey={option.key} />
                      </div>
                      <div className="flex flex-none items-center gap-2">
                        {option.correct ? <Pill tone="green">正确</Pill> : null}
                        {!option.correct && topWrong?.key === option.key ? <Pill tone="amber">最多错选</Pill> : null}
                        <span className="question-option-count">{option.count} 人 · {option.rate}%</span>
                      </div>
                    </div>
                    <Progress percent={option.rate} showInfo={false} size="small" strokeColor={option.correct ? 'var(--ui-status-success-accent)' : 'var(--ui-action-primary)'} trailColor="var(--ui-background-muted)" />
                  </div>
                ))}
                <div className="question-option-unanswered">
                  未作答 {question.unanswered} 人（{question.unansweredRate}%）
                </div>
              </div>
            </section>
          ) : (
            <section className="question-detail-section">
              <div className="question-detail-heading">
                <div>
                  <h3>作答分布</h3>
                  <p>该题型不按选项统计，请结合参考答案、学生得分与批改记录查看。</p>
                </div>
              </div>
            </section>
          )}

          <ClassBreakdown question={question} questionIndex={questionIndex} students={students} />
        </div>
      ) : null}
    </Drawer>
  );
}
