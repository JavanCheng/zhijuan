import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import type { ExamDetailTeacher, ExamProgress, PaperDetail } from '../shared/types.ts';

// pnpm exec tsx scripts/exam-lifecycle-check.ts
const dataDir = await mkdtemp(join(tmpdir(), 'zhijuan-lifecycle-'));
process.env.DATA_DIR = dataDir;
const { db, run, nowIso } = await import('../server/db.ts');
const { cookieSecret, hashPassword } = await import('../server/auth.ts');
const { HttpError } = await import('../server/http.ts');
const { authRoutes } = await import('../server/routes/auth.ts');
const { teacherRoutes } = await import('../server/routes/teacher.ts');
const { studentRoutes } = await import('../server/routes/student.ts');
const { paperRoutes } = await import('../server/routes/papers.ts');
const { paperImportRoutes } = await import('../server/routes/paper-import.ts');
const app = Fastify();

try {
  await app.register(cookie, { secret: cookieSecret() });
  await app.register(multipart);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    return reply.send(err);
  });
  await app.register(authRoutes, { prefix: '/api' });
  await app.register(teacherRoutes, { prefix: '/api' });
  await app.register(studentRoutes, { prefix: '/api' });
  await app.register(paperRoutes, { prefix: '/api' });
  await app.register(paperImportRoutes, { prefix: '/api' });
  const stamp = nowIso();
  const add = (sql: string, ...args: (string | number)[]) => run(sql, ...args).lastInsertRowid;
  const classA = add('INSERT INTO classes (name, created_at) VALUES (?, ?)', '回归甲班', stamp);
  const classB = add('INSERT INTO classes (name, created_at) VALUES (?, ?)', '回归乙班', stamp);
  const teacherPhone = '13855550101';
  const teacher = add("INSERT INTO users (username, name, password_hash, role, phone, created_at) VALUES (?, '教师', ?, 'teacher', ?, ?)", teacherPhone, hashPassword(teacherPhone), teacherPhone, stamp);
  const student = (no: string, classId: number, active = 1) => add("INSERT INTO users (username, name, password_hash, role, class_id, student_no, is_active, created_at) VALUES (?, ?, '', 'student', ?, ?, ?, ?)", no, no, classId, no, active, stamp);
  const a1 = student('a1', classA);
  student('a2', classA);
  student('a3', classA);
  student('a0-disabled', classA, 0);
  student('b1', classB);

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, sid: string | null, status: number, payload?: Record<string, unknown>) => {
    const response = await app.inject({ method, url: `/api${url}`, cookies: sid ? { sid } : undefined, payload });
    assert.equal(response.statusCode, status, `${method} ${url}: ${response.body}`);
    return response;
  };
  const login = async (role: 'teacher' | 'student', payload: Record<string, unknown>) => (await call('POST', `/auth/${role}/login`, null, 200, payload)).cookies[0].value;
  const teacherSid = await login('teacher', { username: teacherPhone, password: teacherPhone });
  const a1Sid = await login('student', { name: 'a1', studentNo: 'a1' });
  const a2Sid = await login('student', { name: 'a2', studentNo: 'a2' });
  const a3Sid = await login('student', { name: 'a3', studentNo: 'a3' });
  const b1Sid = await login('student', { name: 'b1', studentNo: 'b1' });
  const create = (title: string) => {
    // Fixture points and answers are inserted directly to isolate lifecycle from Word parsing.
    const id = add('INSERT INTO exams (title, teacher_id, created_at) VALUES (?, ?, ?)', title, teacher, stamp);
    const questionId = add("INSERT INTO questions (exam_id, seq, type, stem_html, score, answer_json, needs_manual) VALUES (?, 1, 'short', '<p>说明理由</p>', 4, ?, 1)", id, JSON.stringify({ kind: 'short', rubric: '' }));
    return { id, questionId, tool: `/teacher/exams/${id}`, student: `/student/exams/${id}` };
  };
  const first = create('定向发卷');
  const progress = async () => (await call('GET', first.tool, teacherSid, 200)).json<ExamDetailTeacher>().progress;
  const initial = await progress();
  assert.equal(initial.expected, null);
  await call('POST', `${first.tool}/publish`, teacherSid, 400, {});
  const published = (await call('POST', `${first.tool}/publish`, teacherSid, 200, { audience: { type: 'classes', classIds: [classA] } })).json();
  assert.deepEqual(published.audience, { type: 'classes', classIds: [classA], studentCount: 3 });
  const expected = async (partial: Partial<ExamProgress>) => {
    const current = await progress();
    for (const [key, value] of Object.entries(partial)) assert.equal(current[key as keyof ExamProgress], value, key);
  };
  await expected({ expected: 3, notStarted: 3, inProgress: 0, submitted: 0 });
  const roster = (await call('GET', `${first.tool}/roster`, teacherSid, 200)).json<Array<{ studentNo: string; status: string }>>();
  assert.equal(roster.length, 3, '应考名单应包含已发布但未开始的学生');
  assert.ok(roster.every((row) => row.status === 'not_started'));
  // A transfer after publication must neither remove an eligible student nor add a new one.
  run('UPDATE users SET class_id = ? WHERE id = ?', classB, a1);
  run("UPDATE users SET class_id = ? WHERE student_no = 'b1'", classA);
  const listOf = async (sid: string) => (await call('GET', '/student/exams', sid, 200)).json<Array<{ id: number; submission?: { score: number | null } }>>();
  assert.ok((await listOf(a1Sid)).some((exam) => exam.id === first.id));
  assert.ok(!(await listOf(b1Sid)).some((exam) => exam.id === first.id));
  await call('GET', first.student, b1Sid, 404);
  const open = async (url: string, sid: string) => (await call('GET', url, sid, 200)).json<{ submission: { id: number } }>().submission.id;
  const started = await open(first.student, a1Sid);
  const submitted = await open(first.student, a2Sid);
  await expected({ notStarted: 1, inProgress: 2, submitted: 0 });
  const rosterStarted = (await call('GET', `${first.tool}/roster`, teacherSid, 200)).json<Array<{ studentNo: string; status: string }>>();
  assert.equal(rosterStarted.find((row) => row.studentNo === 'a1')?.status, 'in_progress');
  assert.equal(rosterStarted.find((row) => row.studentNo === 'a2')?.status, 'in_progress');
  assert.equal(rosterStarted.find((row) => row.studentNo === 'a3')?.status, 'not_started');
  const save = (id: number, sid: string, questionId: number) => call('PUT', `/student/submissions/${id}/draft`, sid, 200, { answers: { [questionId]: { text: '回归测试答案' } } });
  await save(started, a1Sid, first.questionId);
  await save(submitted, a2Sid, first.questionId);
  await call('POST', `/student/submissions/${submitted}/submit`, a2Sid, 200);
  await expected({ notStarted: 1, inProgress: 1, submitted: 1, grading: 1 });
  const release = (status: number) => call('POST', `${first.tool}/publish-results`, teacherSid, status, { published: true });
  await release(409);
  await call('POST', `${first.tool}/close`, teacherSid, 409, {});
  const collected = (await call('POST', `${first.tool}/close`, teacherSid, 200, { action: 'collect' })).json();
  assert.equal(collected.collected, 1);
  assert.equal(collected.discarded, 0);
  await expected({ notStarted: 1, inProgress: 0, submitted: 2, grading: 2 });
  await release(409);
  assert.equal((await call('GET', `/student/submissions/${started}`, a1Sid, 200)).json().questions.length, 0);
  // No worker runs in this inject harness. Complete scores deterministically so the gate can be tested at every stage.
  run("UPDATE grading_tasks SET status = 'failed' WHERE submission_id = ?", started);
  await expected({ failed: 1, grading: 1 });
  await release(409);
  run("UPDATE grading_tasks SET status = 'done' WHERE submission_id IN (?, ?)", started, submitted);
  run("UPDATE submissions SET status = 'graded', auto_score = 0 WHERE id IN (?, ?)", started, submitted);
  run('UPDATE answers SET auto_score = 0 WHERE submission_id IN (?, ?)', started, submitted);
  await expected({ needsReview: 2, finalized: 0 });
  assert.equal((await listOf(a1Sid)).find((exam) => exam.id === first.id)?.submission?.score, null);
  await release(409);
  const confirm = await call('POST', `${first.tool}/confirm-auto`, teacherSid, 200);
  assert.equal(confirm.json().changed, 0, '批量确认不得跳过人工题');
  for (const id of [started, submitted]) {
    const answerId = db.prepare('SELECT id FROM answers WHERE submission_id = ?').get(id)?.id;
    await call('PATCH', `/teacher/answers/${answerId}`, teacherSid, 200, { finalScore: 3 });
  }
  await expected({ needsReview: 0, finalized: 2 });
  await release(200);
  assert.equal((await listOf(a1Sid)).find((exam) => exam.id === first.id)?.submission?.score, 3);
  const result = (await call('GET', `/student/submissions/${started}`, a1Sid, 200)).json();
  assert.equal(result.resultsPublished, true);
  assert.equal(result.score, 3);
  await call('GET', `/student/submissions/${started}`, b1Sid, 403);

  const second = create('不收草稿');
  await call('POST', `${second.tool}/publish`, teacherSid, 200, { audience: { type: 'classes', classIds: [classA] } });
  const discardedId = await open(second.student, a3Sid);
  await save(discardedId, a3Sid, second.questionId);
  const discarded = (await call('POST', `${second.tool}/close`, teacherSid, 200, { action: 'discard' })).json();
  assert.equal(discarded.collected, 0);
  assert.equal(discarded.discarded, 1);
  const secondProgress = (await call('GET', second.tool, teacherSid, 200)).json<ExamDetailTeacher>().progress;
  assert.equal(secondProgress.submitted, 0);
  assert.equal(secondProgress.inProgress, 0);
  await call('POST', `/student/submissions/${discardedId}/submit`, a3Sid, 409);
  await call('POST', `${second.tool}/publish-results`, teacherSid, 409, { published: true });
  await call('POST', `${second.tool}/withdraw`, teacherSid, 409);

  // 未发布时随时改标题、说明和考试时间；发布后无人作答可撤回，撤回后重新开放编辑。
  const third = create('可撤回考试');
  const startAt = '2027-01-01T01:00:00.000Z';
  const endAt = '2027-01-01T02:30:00.000Z';
  const edited = (await call('PATCH', third.tool, teacherSid, 200, {
    title: '撤回后改名',
    description: '新的考试说明',
    durationMin: 45,
    startAt,
    endAt,
  })).json<ExamDetailTeacher>();
  assert.equal(edited.title, '撤回后改名');
  assert.equal(edited.description, '新的考试说明');
  assert.equal(edited.durationMin, 45);
  assert.equal(edited.startAt, startAt);
  assert.equal(edited.endAt, endAt);
  await call('PATCH', third.tool, teacherSid, 400, { startAt: endAt, endAt: startAt });
  await call('POST', `${third.tool}/publish`, teacherSid, 200, { audience: { type: 'classes', classIds: [classA] } });
  await call('POST', `${third.tool}/publish`, teacherSid, 409, { audience: { type: 'classes', classIds: [classA] } });
  await call('POST', `${third.tool}/withdraw`, teacherSid, 200);
  const withdrawn = (await call('GET', third.tool, teacherSid, 200)).json<ExamDetailTeacher>();
  assert.equal(withdrawn.status, 'draft');
  assert.equal(withdrawn.audience, null);
  assert.ok(!(await listOf(a1Sid)).some((exam) => exam.id === third.id));
  await call('PATCH', third.tool, teacherSid, 200, { title: '撤回后继续编辑', startAt: null, endAt: null });
  await call('POST', `${third.tool}/publish`, teacherSid, 200, { audience: { type: 'classes', classIds: [classA] } });

  // 已发布考试可直接删除；有答卷时也允许，答卷与评分任务随考试级联清理。
  const fourth = create('删除进行中考试');
  await call('POST', `${fourth.tool}/publish`, teacherSid, 200, { audience: { type: 'classes', classIds: [classA] } });
  const fourthSubmission = await open(fourth.student, a2Sid);
  await save(fourthSubmission, a2Sid, fourth.questionId);
  await call('POST', `/student/submissions/${fourthSubmission}/submit`, a2Sid, 200);
  await call('POST', `${fourth.tool}/withdraw`, teacherSid, 409);
  await call('DELETE', third.tool, teacherSid, 200);
  await call('GET', third.tool, teacherSid, 404);
  await call('DELETE', fourth.tool, teacherSid, 200);
  await call('GET', fourth.tool, teacherSid, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM submissions WHERE exam_id = ?').get(fourth.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM grading_tasks WHERE submission_id = ?').get(fourthSubmission).c, 0);
  assert.ok(!(await listOf(a2Sid)).some((exam) => exam.id === fourth.id));

  // 服务端时长不是只依赖前端倒计时：超过开始时间 + 时长 + 60 秒宽限后，保存、提交、重新取卷都应拒绝。
  const fifth = create('超时试卷');
  await call('PATCH', fifth.tool, teacherSid, 200, { durationMin: 1 });
  await call('POST', `${fifth.tool}/publish`, teacherSid, 200, { audience: { type: 'classes', classIds: [classA] } });
  const lateSubmission = await open(fifth.student, a2Sid);
  run('UPDATE submissions SET started_at = ? WHERE id = ?', new Date(Date.now() - 3 * 60_000).toISOString(), lateSubmission);
  await call('GET', fifth.student, a2Sid, 409);
  await call('PUT', `/student/submissions/${lateSubmission}/draft`, a2Sid, 409, { answers: { [fifth.questionId]: { text: '迟交' } } });
  await call('POST', `/student/submissions/${lateSubmission}/submit`, a2Sid, 409);
  await call('DELETE', fifth.tool, teacherSid, 200);
  const listed = (await call('GET', '/teacher/exams', teacherSid, 200)).json<Array<{ id: number; progress: ExamProgress }>>();
  assert.ok(listed.some((exam) => exam.id === first.id));
  assert.ok(listed.every((exam) => exam.progress && typeof exam.progress.submitted === 'number'));

  // 试卷库不再维护状态；被考试使用的试卷也可直接删除，历史考试与成绩保留。
  const firstPaper = (await call('GET', first.tool, teacherSid, 200)).json<ExamDetailTeacher>().paper;
  assert.ok(firstPaper, '发布后应自动沉淀试卷');
  const papersBefore = (await call('GET', '/teacher/papers', teacherSid, 200)).json<{ papers: Array<{ id: number; usageCount: number; usages: Array<{ examId: number; examTitle: string }> }>; total: number }>();
  const target = papersBefore.papers.find((paper) => paper.id === firstPaper.id);
  assert.ok(target && target.usageCount === 1, '应记录这场考试的使用关系');
  assert.deepEqual(target.usages.map((usage) => usage.examId), [first.id], '列表应能关联到使用它的考试');

  // 在试卷库编辑内容会追加试卷版本；已发布考试仍固定使用发布时的快照。
  const paperDetail = (await call('GET', `/teacher/papers/${firstPaper.id}`, teacherSid, 200)).json<PaperDetail>();
  const editedPaper = (await call('PUT', `/teacher/papers/${firstPaper.id}/content`, teacherSid, 200, {
    questions: paperDetail.questions.map((question, index) => index === 0
      ? { ...question, stemHtml: `${question.stemHtml}<p>试卷库编辑标记</p>` }
      : question),
    sections: paperDetail.sections,
  })).json<{ changed: boolean; version: number; paper: PaperDetail }>();
  assert.equal(editedPaper.changed, true);
  assert.equal(editedPaper.version, paperDetail.currentVersion + 1);
  assert.ok(editedPaper.paper.questions[0].stemHtml.includes('试卷库编辑标记'));
  const publishedExamAfterEdit = (await call('GET', first.tool, teacherSid, 200)).json<ExamDetailTeacher>();
  assert.equal(publishedExamAfterEdit.paper?.version, 1, '已发布考试仍应指向发布时的试卷版本');
  assert.ok(!publishedExamAfterEdit.questions[0].stemHtml.includes('试卷库编辑标记'));
  assert.equal((await call('GET', `/teacher/papers/${firstPaper.id}`, teacherSid, 200)).json<PaperDetail>().usages[0].version, 1);

  await call('PATCH', `/teacher/papers/${firstPaper.id}`, teacherSid, 400, { status: 'archived' });
  await call('DELETE', `/teacher/papers/${firstPaper.id}`, teacherSid, 200);
  const papersAfter = (await call('GET', '/teacher/papers', teacherSid, 200)).json<{ papers: Array<{ id: number }> }>();
  assert.ok(!papersAfter.papers.some((paper) => paper.id === firstPaper.id));
  assert.equal((await call('GET', first.tool, teacherSid, 200)).json<ExamDetailTeacher>().paper, null);
  assert.equal((await call('GET', `/student/submissions/${started}`, a1Sid, 200)).json().score, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM paper_versions WHERE paper_id = ?').get(firstPaper.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM paper_usages WHERE paper_id = ?').get(firstPaper.id).c, 0);

  // 试卷库新增：示例 Word 解析只返回预览，保存后才生成试卷与版本。
  const samplePreview = (await call('POST', '/teacher/papers/import', teacherSid, 200, { sample: true })).json<{
    counts: { total: number };
    questions: unknown[];
    sections: unknown[];
  }>();
  assert.equal(samplePreview.counts.total, 6);
  const createdPaper = (await call('POST', '/teacher/papers', teacherSid, 200, {
    title: '试卷库新增回归',
    subject: '信息科技',
    grade: '高一',
    tags: ['回归'],
    questions: samplePreview.questions,
    sections: samplePreview.sections,
  })).json<{ paperId: number; version: number; paper: PaperDetail }>();
  assert.equal(createdPaper.version, 1);
  assert.equal(createdPaper.paper.questions.length, 6);
  assert.ok((await call('GET', '/teacher/papers', teacherSid, 200)).json<{ papers: Array<{ id: number }> }>().papers.some((paper) => paper.id === createdPaper.paperId));

  console.log('考试闭环 API 回归通过：完整应考名单、定向发卷、转班后名单固定、未交卷、收卷与不收草稿、评分异常、人工复核、成绩发布、撤回发布、服务端时长、试卷新增、编辑、删除考试与试卷。');

} finally {
  await app.close();
  db.close();
  await rm(dataDir, { recursive: true, force: true });
}
