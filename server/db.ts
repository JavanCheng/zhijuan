import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from './password.ts';
import { reviewRequired } from './grading/review.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  grade TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  student_no TEXT,
  class_id INTEGER REFERENCES classes(id),
  phone TEXT,
  teacher_password_state TEXT CHECK (teacher_password_state IN ('default', 'custom')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'draft',
  duration_min INTEGER NOT NULL DEFAULT 60,
  start_at TEXT,
  end_at TEXT,
  results_published INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_audiences (
  exam_id INTEGER PRIMARY KEY REFERENCES exams(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('school', 'classes')),
  class_ids_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_participants (
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL,
  class_id INTEGER,
  class_name TEXT,
  PRIMARY KEY (exam_id, student_id)
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  stem_html TEXT NOT NULL,
  score REAL NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  answer_json TEXT,
  explanation_html TEXT,
  code_spec_json TEXT
);

CREATE TABLE IF NOT EXISTS test_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  stdin TEXT NOT NULL DEFAULT '',
  expected_stdout TEXT NOT NULL DEFAULT '',
  score REAL NOT NULL,
  visible INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'in_progress',
  auto_score REAL,
  final_score REAL,
  started_at TEXT NOT NULL,
  submitted_at TEXT,
  graded_at TEXT,
  UNIQUE (exam_id, student_id)
);

CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  raw_json TEXT,
  auto_score REAL,
  auto_detail_json TEXT,
  final_score REAL,
  comment TEXT,
  graded_at TEXT,
  UNIQUE (submission_id, question_id)
);

CREATE TABLE IF NOT EXISTS grading_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);

/* ── 试卷资产：试卷与考试解耦，考试只是试卷的一次使用 ───────────── */
CREATE TABLE IF NOT EXISTS papers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  grade TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  current_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  content_json TEXT NOT NULL,
  content_hash TEXT NOT NULL DEFAULT '',
  question_count INTEGER NOT NULL DEFAULT 0,
  total_score REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (paper_id, version)
);

CREATE TABLE IF NOT EXISTS paper_usages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  paper_version_id INTEGER NOT NULL REFERENCES paper_versions(id) ON DELETE CASCADE,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (exam_id)
);

/* ── 教学资源：模板、样例和教师上传的共享材料 ─────────────────── */
CREATE TABLE IF NOT EXISTS teaching_resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  description TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_kind TEXT NOT NULL DEFAULT 'upload' CHECK (storage_kind IN ('builtin', 'upload')),
  builtin_key TEXT,
  storage_name TEXT,
  uploader_id INTEGER REFERENCES users(id),
  download_count INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

/* ── 教师 AI 配置：每家教师自己的模型服务，API Key 加密保存 ───── */
CREATE TABLE IF NOT EXISTS teacher_ai_configs (
  teacher_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'custom',
  protocol TEXT NOT NULL DEFAULT 'openai',
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  api_key_cipher TEXT NOT NULL,
  api_key_hint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_test_at TEXT,
  last_test_ok INTEGER,
  last_test_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_questions_exam ON questions(exam_id, seq);
CREATE INDEX IF NOT EXISTS idx_answers_submission ON answers(submission_id);
CREATE INDEX IF NOT EXISTS idx_submissions_exam ON submissions(exam_id);
CREATE INDEX IF NOT EXISTS idx_exams_teacher ON exams(teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_grading_tasks_submission ON grading_tasks(submission_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_entity_action ON audit_logs(entity, action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_role_active_class ON users(role, is_active, class_id);
CREATE INDEX IF NOT EXISTS idx_papers_teacher ON papers(teacher_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_paper_versions_paper ON paper_versions(paper_id, version);
CREATE INDEX IF NOT EXISTS idx_paper_usages_paper ON paper_usages(paper_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resources_builtin ON teaching_resources(builtin_key) WHERE builtin_key IS NOT NULL;
`);

type Param = string | number | null;

// 老库升级：大题分组与人工评分标记是后来新增的列
ensureColumn('exams', 'sections_json', "sections_json TEXT NOT NULL DEFAULT '[]'");
ensureColumn('questions', 'section_index', 'section_index INTEGER');
ensureColumn('questions', 'needs_manual', 'needs_manual INTEGER NOT NULL DEFAULT 0');
// 教师用手机号作为登录账号（管理员在后台创建教师时录入）
ensureColumn('users', 'phone', 'phone TEXT');
// NULL deliberately means unknown; historical hashes are not classified or replaced.
ensureColumn('users', 'teacher_password_state', "teacher_password_state TEXT CHECK (teacher_password_state IN ('default', 'custom'))");
// AI 配置新增协议类型；旧配置默认按 OpenAI 兼容协议处理
ensureColumn('teacher_ai_configs', 'protocol', "protocol TEXT NOT NULL DEFAULT 'openai'");
/**
 * 一次性数据迁移。只执行一次，避免每次启动都扫描/改写历史答卷。
 * 以后需要修历史数据时，递增 DATA_MIGRATION_VERSION 并追加新的迁移分支。
 */
const DATA_MIGRATION_VERSION = 2;

function runOneTimeDataMigrations(): void {
  const version = get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0;
  if (version >= DATA_MIGRATION_VERSION) return;
  tx(() => {
    if (version < 1) {
      // 自动分默认确认：升级后不再提供「确认全部自动分」按钮。
      // 只处理无需复核的题；尚未由 AI 初评定分的主观题、AI 初评失败、代码题未满分等仍保留人工处理。
      run(
        `UPDATE answers SET final_score = auto_score, graded_at = COALESCE(graded_at, ?)
         WHERE id IN (
           SELECT a.id FROM answers a JOIN questions q ON q.id = a.question_id
           WHERE a.final_score IS NULL AND a.auto_score IS NOT NULL AND NOT (${reviewRequired})
         )`,
        new Date().toISOString(),
      );
      run(
        `UPDATE submissions SET final_score = COALESCE(
           (SELECT SUM(COALESCE(a.final_score, a.auto_score, 0)) FROM answers a WHERE a.submission_id = submissions.id), 0
         )
         WHERE final_score IS NULL AND status = 'graded'`,
      );
      // 术语统一：早期试卷版本说明里的“导入”改为“录入”
      run("UPDATE paper_versions SET note = '从 Word 录入' WHERE note = '从 Word 导入'");
      run("UPDATE paper_versions SET note = '从考试归档' WHERE note = '从考试导入'");
      // 术语统一：内置试卷样例中未被教师改过的说明也改为“录入”
      run(
        'UPDATE teaching_resources SET description = ? WHERE builtin_key = ? AND description = ?',
        '一份真实排版的信息科技练习卷，用来说明「试卷 + 参考答案」两份 Word 的录入格式。',
        'paper-sample',
        '一份真实排版的信息科技练习卷，用来说明「试卷 + 参考答案」两份 Word 的导入格式。',
      );
      run(
        'UPDATE teaching_resources SET description = ? WHERE builtin_key = ? AND description = ?',
        '与真实试卷样例配套的参考答案。录入时可单独上传，系统会按题号与试卷对齐。',
        'paper-sample-answer',
        '与真实试卷样例配套的参考答案。导入时可单独上传，系统会按题号与试卷对齐。',
      );
    }
    if (version < 2) {
      // 试卷不再有归档 / 维护状态。删除遗留状态列后，历史归档试卷直接回到正常列表。
      const hasStatus = all<{ name: string }>('PRAGMA table_info(papers)').some((column) => column.name === 'status');
      if (hasStatus) {
        run('DROP INDEX IF EXISTS idx_papers_teacher');
        run('ALTER TABLE papers DROP COLUMN status');
      }
      run('DROP INDEX IF EXISTS idx_papers_teacher');
      run('CREATE INDEX IF NOT EXISTS idx_papers_teacher ON papers(teacher_id, updated_at)');
    }
    db.exec(`PRAGMA user_version = ${DATA_MIGRATION_VERSION}`);
  });
}

runOneTimeDataMigrations();

export function all<T = Record<string, unknown>>(sql: string, ...params: Param[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

export function get<T = Record<string, unknown>>(sql: string, ...params: Param[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function run(sql: string, ...params: Param[]): { changes: number; lastInsertRowid: number } {
  const res = db.prepare(sql).run(...params) as { changes: number | bigint; lastInsertRowid: number | bigint };
  return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
}

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const nowIso = () => new Date().toISOString();

/**
 * 仅用于识别并清理旧版本自动灌入的演示数据。
 * 新版本不再写入任何演示班级或学生：名册只由管理员导入或手动维护。
 */
const DEMO_CLASS_NAMES = ['高一(1)班', '高一(2)班', '高一(3)班'];
const DEMO_STUDENT_NAMES = [
  '李子涵', '王梓萱', '张浩宇', '刘欣怡', '陈思远', '杨雨桐',
  '赵明轩', '黄语晨', '周书航', '吴静怡', '徐嘉懿', '孙铭泽',
  '马若彤', '朱一诺', '胡佳琪', '郭子墨', '何雨欣', '高梓豪',
  '林诗涵', '罗逸辰', '郑清越', '谢子涵', '韩思齐', '曹嘉宁',
  '许文博', '邓雅雯', '冯绍辉', '曾令仪', '彭宇轩', '蒋雨薇',
  '蔡子昂', '潘安琪', '田睿哲', '董欣妍', '苏浩然', '卢佳怡',
];

/** 老库升级：补齐后来新增的列（SQLite 不支持 ADD COLUMN IF NOT EXISTS）。 */
function ensureColumn(table: string, column: string, definition: string): void {
  const cols = all<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!cols.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  }
}

/** 只准备班级/名册相关的列与索引，绝不自动创建班级或学生。 */
function ensureRosterSchema(): void {
  ensureColumn('users', 'class_id', 'class_id INTEGER REFERENCES classes(id)');
  ensureColumn('users', 'is_active', 'is_active INTEGER NOT NULL DEFAULT 1');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_class ON users(class_id)');

  const duplicate = get<{ student_no: string }>(
    `SELECT student_no FROM users
     WHERE role = 'student' AND student_no IS NOT NULL AND student_no <> ''
     GROUP BY student_no HAVING COUNT(*) > 1 LIMIT 1`,
  );
  if (!duplicate) {
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_student_no ON users(student_no) WHERE role = 'student' AND student_no IS NOT NULL AND student_no <> ''",
    );
  } else {
    console.warn(`[db] 学号重复，暂未创建唯一索引：${duplicate.student_no}`);
  }

  const phoneDuplicate = get<{ phone: string }>(
    `SELECT phone FROM users
     WHERE role = 'teacher' AND phone IS NOT NULL AND phone <> ''
     GROUP BY phone HAVING COUNT(*) > 1 LIMIT 1`,
  );
  if (!phoneDuplicate) {
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_teacher_phone ON users(phone) WHERE role = 'teacher' AND phone IS NOT NULL AND phone <> ''",
    );
  } else {
    console.warn(`[db] 教师手机号重复，暂未创建唯一索引：${phoneDuplicate.phone}`);
  }
}

/** 默认管理员账号。管理员与教师是两个独立角色，管理员不参与出卷/阅卷。 */
export const DEFAULT_ADMIN = { username: 'admin', password: 'yby19980523', name: 'Admin' } as const;

/** 旧版本的默认密码，仅用于判断要不要升级成新的默认密码。 */
const LEGACY_ADMIN_PASSWORD = '123456';

interface AdminRow {
  id: number;
  username: string;
  name: string;
  role: string;
  password_hash: string;
}

function insertAdmin(): void {
  run(
    'INSERT INTO users (username, password_hash, name, role, student_no, class_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    DEFAULT_ADMIN.username,
    hashPassword(DEFAULT_ADMIN.password),
    DEFAULT_ADMIN.name,
    'admin',
    null,
    null,
    nowIso(),
  );
}

/**
 * 老版本的 admin 实际是「教师」，历史考试也挂在他名下。
 * 升级时把历史考试交给一个教师账号（密码沿用旧密码），再把 admin 升级为独立管理员。
 */
function ensureLegacyTeacherFor(admin: AdminRow): number {
  const existing = get<{ id: number }>(
    "SELECT id FROM users WHERE username = 'teacher' AND role = 'teacher' AND id <> ?",
    admin.id,
  );
  if (existing) return existing.id;

  const taken = get<{ id: number }>('SELECT id FROM users WHERE username = ? AND id <> ?', 'teacher', admin.id);
  const username = taken || admin.username === 'teacher' ? `teacher_${admin.id}` : 'teacher';
  const inserted = run(
    'INSERT INTO users (username, password_hash, name, role, student_no, class_id, phone, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    username,
    admin.password_hash,
    admin.name,
    'teacher',
    null,
    null,
    null,
    nowIso(),
  );
  return inserted.lastInsertRowid;
}

function promoteLegacyAdmin(admin: AdminRow): void {
  const ownedExams =
    get<{ c: number }>('SELECT COUNT(*) AS c FROM exams WHERE teacher_id = ?', admin.id)?.c ?? 0;
  if (ownedExams > 0) {
    const teacherId = ensureLegacyTeacherFor(admin);
    run('UPDATE exams SET teacher_id = ? WHERE teacher_id = ?', teacherId, admin.id);
    console.log(`[db] 已将管理员名下的 ${ownedExams} 场考试转移给教师账号`);
  }

  const nextHash = verifyPassword(LEGACY_ADMIN_PASSWORD, admin.password_hash)
    ? hashPassword(DEFAULT_ADMIN.password)
    : admin.password_hash;
  run(
    "UPDATE users SET username = ?, role = 'admin', name = ?, password_hash = ? WHERE id = ?",
    DEFAULT_ADMIN.username,
    DEFAULT_ADMIN.name,
    nextHash,
    admin.id,
  );
}

export function ensureDefaultAdmin(): void {
  const admin = get<AdminRow>(
    'SELECT id, username, name, role, password_hash FROM users WHERE username = ?',
    DEFAULT_ADMIN.username,
  );

  if (!admin) {
    const legacy = get<AdminRow>(
      "SELECT id, username, name, role, password_hash FROM users WHERE username = 'teacher' AND role = 'teacher'",
    );
    if (legacy) {
      promoteLegacyAdmin(legacy);
      return;
    }
    insertAdmin();
    return;
  }

  if (admin.role !== 'admin') {
    promoteLegacyAdmin(admin);
    return;
  }

  // 防御：管理员角色不应持有考试，发现历史遗留就转给教师账号。
  const orphanedExams =
    get<{ c: number }>('SELECT COUNT(*) AS c FROM exams WHERE teacher_id = ?', admin.id)?.c ?? 0;
  if (orphanedExams > 0) {
    const teacherId = ensureLegacyTeacherFor(admin);
    run('UPDATE exams SET teacher_id = ? WHERE teacher_id = ?', teacherId, admin.id);
    console.log(`[db] 已将管理员名下的 ${orphanedExams} 场考试转移给教师账号`);
  }

  // 已经是独立管理员：仍把旧默认密码升级为新默认密码；管理员自己改过的密码保持不动。
  if (verifyPassword(LEGACY_ADMIN_PASSWORD, admin.password_hash)) {
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(DEFAULT_ADMIN.password), admin.id);
  }
}

/**
 * 旧版本首次启动会写入 3 个班 + 36 名演示学生；这些数据会让用户误以为班级是写死的。
 * 仅在「完全没有考试/提交、学生与班级恰好是那套演示数据」时清理，绝不碰真实名册。
 */
function cleanupLegacyDemoSeed(): void {
  const examCount = get<{ c: number }>('SELECT COUNT(*) AS c FROM exams')?.c ?? 0;
  const submissionCount = get<{ c: number }>('SELECT COUNT(*) AS c FROM submissions')?.c ?? 0;
  if (examCount > 0 || submissionCount > 0) return;

  const classes = all<{ id: number; name: string }>('SELECT id, name FROM classes ORDER BY id');
  if (classes.length !== DEMO_CLASS_NAMES.length || !classes.every((row, i) => row.name === DEMO_CLASS_NAMES[i])) return;

  const demoClassIds = new Set(classes.map((row) => row.id));
  const students = all<{ id: number; username: string; name: string; student_no: string | null; class_id: number | null }>(
    "SELECT id, username, name, student_no, class_id FROM users WHERE role = 'student' ORDER BY student_no",
  );
  if (students.length !== DEMO_STUDENT_NAMES.length) return;
  const isPristineDemo = students.every((student, index) =>
    student.name === DEMO_STUDENT_NAMES[index]
    && student.student_no === String(20250301 + index)
    && student.username === `s${String(index + 1).padStart(2, '0')}`
    && student.class_id != null
    && demoClassIds.has(student.class_id),
  );
  if (!isPristineDemo) return;

  tx(() => {
    for (const student of students) run('DELETE FROM users WHERE id = ?', student.id);
    for (const item of classes) run('DELETE FROM classes WHERE id = ?', item.id);
  });
  console.log('[db] 已清理旧版内置的演示班级与演示学生；请由管理员通过「班级与学生 → 导入名单」维护真实名册');
}

export function seed(): void {
  ensureRosterSchema();
  ensureDefaultAdmin();
  cleanupLegacyDemoSeed();
}
