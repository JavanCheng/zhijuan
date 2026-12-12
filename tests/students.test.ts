import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRosterTemplate, parseRosterWorkbook } from '../server/import/students.ts';

test('内置名册模板可解析出 6 名示例学生', () => {
  const result = parseRosterWorkbook(buildRosterTemplate());
  assert.deepEqual(result.errors, []);
  assert.equal(result.rows.length, 6);
  assert.equal(result.rows[0]?.className, '高一(1)班');
  assert.equal(result.rows[0]?.studentNo, '20250001');
});

test('CSV 名册支持中文字段并阻断重复学号', () => {
  const csv = Buffer.from('班级,姓名,学号\n高一(1)班,张三,20250001\n高一(1)班,李四,20250001\n', 'utf8');
  const result = parseRosterWorkbook(csv);
  assert.equal(result.rows.length, 1);
  assert.ok(result.errors.some((issue) => issue.message.includes('重复')));
});

test('缺少表头时按班级、姓名、学号列顺序解析并给出警告', () => {
  const csv = Buffer.from('高一(2)班,王五,20250002\n', 'utf8');
  const result = parseRosterWorkbook(csv);
  assert.equal(result.errors.length, 0);
  assert.equal(result.rows[0]?.name, '王五');
  assert.ok(result.warnings.length > 0);
});
