import assert from 'node:assert/strict';
import test from 'node:test';
import { gradeObjective, isAnswered, normalizeOutput } from '../shared/grading.ts';
import type { GradableQuestion } from '../shared/grading.ts';

const single: GradableQuestion = {
  id: 1,
  seq: 1,
  type: 'single',
  score: 5,
  answer: { kind: 'choice', keys: ['B'] },
};

test('单选：精确匹配得满分，错误选项不得分', () => {
  assert.equal(gradeObjective(single, { key: 'b' }).score, 5);
  assert.equal(gradeObjective(single, { key: 'A' }).score, 0);
});

test('多选：漏选按配置扣分，选到错误选项记 0 分', () => {
  const question: GradableQuestion = {
    id: 2,
    seq: 2,
    type: 'multiple',
    score: 10,
    answer: { kind: 'choice', keys: ['A', 'B', 'C'], missedDeduct: 2 },
  };
  assert.equal(gradeObjective(question, { keys: ['A', 'B'] }).score, 8);
  assert.equal(gradeObjective(question, { keys: ['A', 'D'] }).score, 0);
});

test('填空：支持全角/空白归一化与逐空分值', () => {
  const question: GradableQuestion = {
    id: 3,
    seq: 3,
    type: 'fill',
    score: 10,
    answer: { kind: 'fill', blanks: [['事件', 'event'], ['x']], blankScores: [4, 6] },
  };
  assert.equal(gradeObjective(question, { blanks: [' 事件 ', 'X'] }).score, 10);
  assert.equal(gradeObjective(question, { blanks: ['事件', ''] }).score, 4);
});

test('填空：主观空进入待复核，不把 AI 初评前的 0 分当作最终分', () => {
  const question: GradableQuestion = {
    id: 4,
    seq: 4,
    type: 'fill',
    score: 10,
    answer: { kind: 'fill', blanks: [['参考答案']], manualBlanks: [true] },
  };
  const result = gradeObjective(question, { blanks: ['自己的表述'] });
  assert.equal(result.score, 0);
  assert.equal(result.detail.needsManual, true);
});

test('未作答与空答案被统一识别', () => {
  assert.equal(isAnswered(null), false);
  assert.equal(isAnswered({ blanks: ['', '  '] }), false);
  assert.equal(isAnswered({ text: '有内容' }), true);
});

test('代码输出比较忽略行尾空白和末尾空行', () => {
  assert.equal(normalizeOutput('a  \r\nb\n\n'), normalizeOutput('a\nb'));
});
