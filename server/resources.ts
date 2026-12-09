import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ROOT, all, get, nowIso, run } from './db.ts';
import { buildRosterTemplate } from './import/students.ts';

export const RESOURCE_DIR = path.join(DATA_DIR, 'resources');
fs.mkdirSync(RESOURCE_DIR, { recursive: true });

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface BuiltinResource {
  key: string;
  title: string;
  category: 'exam' | 'roster' | 'sample' | 'other';
  description: string;
  fileName: string;
  mimeType: string;
  /** 仓库内模板路径；为 null 时按 key 动态生成 */
  templatePath: string | null;
}

const BUILTINS: BuiltinResource[] = [
  {
    key: 'question-template',
    title: '题目模板（Word）',
    category: 'exam',
    description: '按「【题型】」标记编写六种题型的 Word 题目模板。可先复制此文件，再替换题干、选项、答案与代码测试点。',
    fileName: '智卷-题目模板.docx',
    mimeType: DOCX,
    templatePath: 'templates/题目模板.docx',
  },
  {
    key: 'roster-template',
    title: '班级名册模板（Excel）',
    category: 'roster',
    description: '按「班级 / 姓名 / 学号」填写学生名册。支持 .xlsx / .xls / .csv；导入后学生即可用姓名 + 学号登录。',
    fileName: '智卷-班级名册模板.xlsx',
    mimeType: XLSX,
    templatePath: null,
  },
  {
    key: 'paper-sample',
    title: '真实试卷样例（Word）',
    category: 'sample',
    description: '一份真实排版的信息科技练习卷，用来说明「试卷 + 参考答案」两份 Word 的录入格式。',
    fileName: '真实试卷样例.docx',
    mimeType: DOCX,
    templatePath: 'templates/川沙中学信息技术综合练习卷(1)(1).docx',
  },
  {
    key: 'paper-sample-answer',
    title: '真实试卷参考答案样例（Word）',
    category: 'sample',
    description: '与真实试卷样例配套的参考答案。录入时可单独上传，系统会按题号与试卷对齐。',
    fileName: '真实试卷参考答案样例.docx',
    mimeType: DOCX,
    templatePath: 'templates/川沙中学信息技术综合练习卷(1)（参考答案）(1).docx',
  },
];

export interface TeachingResourceRow {
  id: number;
  title: string;
  category: string;
  description: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  storage_kind: 'builtin' | 'upload';
  builtin_key: string | null;
  storage_name: string | null;
  uploader_id: number | null;
  download_count: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

function builtinBufferFor(key: string): Buffer {
  const builtin = BUILTINS.find((item) => item.key === key);
  if (!builtin) throw new Error('内置资源定义不存在');
  if (!builtin.templatePath) return buildRosterTemplate();
  const file = path.join(ROOT, builtin.templatePath);
  if (!fs.existsSync(file)) throw new Error(`模板文件缺失：${builtin.templatePath}`);
  return fs.readFileSync(file);
}

function builtinBuffer(resource: TeachingResourceRow): Buffer {
  return builtinBufferFor(resource.builtin_key ?? '');
}

/** 首次启动时登记内置模板；删除只做停用，因此不会在下次启动时重新出现。 */
export function seedTeachingResources(): void {
  for (const builtin of BUILTINS) {
    if (get('SELECT id FROM teaching_resources WHERE builtin_key = ?', builtin.key)) continue;
    let size = 0;
    try {
      size = builtinBufferFor(builtin.key).length;
    } catch (error) {
      console.warn(`[resources] 跳过内置资源 ${builtin.title}：${(error as Error).message}`);
      continue;
    }
    const ts = nowIso();
    run(
      `INSERT INTO teaching_resources
        (title, category, description, file_name, mime_type, size_bytes, storage_kind, builtin_key, storage_name, uploader_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'builtin', ?, NULL, NULL, ?, ?)`,
      builtin.title,
      builtin.category,
      builtin.description,
      builtin.fileName,
      builtin.mimeType,
      size,
      builtin.key,
      ts,
      ts,
    );
  }
}

export function readResource(resource: TeachingResourceRow): Buffer {
  if (resource.storage_kind === 'builtin') return builtinBuffer(resource);
  if (!resource.storage_name) throw new Error('资源文件不存在');
  const file = path.join(RESOURCE_DIR, resource.storage_name);
  if (!fs.existsSync(file)) throw new Error('资源文件不存在');
  return fs.readFileSync(file);
}

export function listResources(includeInactive = false) {
  const rows = all<TeachingResourceRow & { uploader_name: string | null }>(
    `SELECT r.*, u.name AS uploader_name
     FROM teaching_resources r LEFT JOIN users u ON u.id = r.uploader_id
     ${includeInactive ? '' : 'WHERE r.is_active = 1'}
     ORDER BY r.is_active DESC,
      CASE r.category WHEN 'exam' THEN 0 WHEN 'roster' THEN 1 WHEN 'sample' THEN 2 ELSE 3 END,
      r.updated_at DESC, r.id ASC`,
  );
  return rows;
}
