import assert from 'node:assert/strict';
import test from 'node:test';
import { examDeadline } from '../shared/exam-time.ts';

test('考试截止时间取时长与考试结束时间中更早者', () => {
  const started = '2026-01-01T00:00:00.000Z';
  assert.equal(examDeadline(started, 60, '2026-01-01T02:00:00.000Z'), '2026-01-01T01:00:00.000Z');
  assert.equal(examDeadline(started, 120, '2026-01-01T01:00:00.000Z'), '2026-01-01T01:00:00.000Z');
  assert.equal(examDeadline(started, 90, null), '2026-01-01T01:30:00.000Z');
});
