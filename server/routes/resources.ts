import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { get, nowIso, run } from '../db.ts';
import { HttpError, audit, requireTeacher } from '../http.ts';
import { RESOURCE_DIR, listResources, readResource, type TeachingResourceRow } from '../resources.ts';

const CATEGORIES = ['exam', 'roster', 'sample', 'other'] as const;

function fieldValue(fields: Record<string, unknown>, key: string): string {
  const field = fields[key] as { value?: unknown } | { value?: unknown }[] | undefined;
  const item = Array.isArray(field) ? field.at(-1) : field;
  return typeof item?.value === 'string' ? item.value : '';
}

function extension(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

function mimeFor(fileName: string, fallback: string): string {
  const ext = extension(fileName);
  const map: Record<string, string> = {
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc': 'application/msword',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xls': 'application/vnd.ms-excel',
    '.csv': 'text/csv',
    '.pdf': 'application/pdf',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.zip': 'application/zip',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
  };
  return map[ext] ?? (fallback && fallback !== 'application/octet-stream' ? fallback : 'application/octet-stream');
}

function toResource(row: TeachingResourceRow & { uploader_name?: string | null }) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    description: row.description,
    fileName: row.file_name,
    fileExt: extension(row.file_name).replace('.', '').toUpperCase() || 'FILE',
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    builtin: row.storage_kind === 'builtin',
    downloadCount: row.download_count,
    isActive: Boolean(row.is_active),
    uploaderName: row.uploader_name ?? (row.storage_kind === 'builtin' ? '系统内置' : null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'resource';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

// 模板下载时使用与按钮一致的名称，避免文件落到“真实试卷样例”等旧标题。
const TEMPLATE_DOWNLOAD_NAMES: Record<string, string> = {
  'question-template': '试卷模板.docx',
  'paper-sample': '题目模板.docx',
  'paper-sample-answer': '答案模板.docx',
};

export async function resourceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/teacher/resources', async (req) => {
    requireTeacher(req);
    const includeInactive = (req.query as { includeInactive?: string }).includeInactive === '1';
    const resources = listResources(includeInactive).map(toResource);
    return {
      resources,
      total: resources.length,
      totalDownloads: resources.reduce((sum, item) => sum + item.downloadCount, 0),
      builtinCount: resources.filter((item) => item.builtin).length,
      uploadCount: resources.filter((item) => !item.builtin).length,
    };
  });

  app.post('/teacher/resources', async (req) => {
    const user = requireTeacher(req);
    if (!req.isMultipart()) throw new HttpError(400, '请上传资源文件');
    const data = await req.file();
    if (!data) throw new HttpError(400, '没有收到文件');
    if (!data.filename) throw new HttpError(400, '文件名不能为空');
    const buffer = await data.toBuffer();
    if (!buffer.length) throw new HttpError(400, '文件为空');
    if (buffer.length > 20 * 1024 * 1024) throw new HttpError(413, '单个资源不能超过 20MB');

    const fields = data.fields as Record<string, unknown>;
    const title = (fieldValue(fields, 'title') || path.basename(data.filename, path.extname(data.filename))).trim();
    if (!title) throw new HttpError(400, '请填写资源名称');
    if (title.length > 120) throw new HttpError(400, '资源名称不能超过 120 字');
    const description = fieldValue(fields, 'description').trim();
    if (description.length > 2000) throw new HttpError(400, '资源说明不能超过 2000 字');
    const categoryInput = fieldValue(fields, 'category');
    const category = (CATEGORIES as readonly string[]).includes(categoryInput) ? categoryInput : 'other';

    const ext = extension(data.filename);
    const storageName = `${Date.now()}-${randomBytes(8).toString('hex')}${ext}`;
    fs.writeFileSync(path.join(RESOURCE_DIR, storageName), buffer);
    const ts = nowIso();
    const result = run(
      `INSERT INTO teaching_resources
        (title, category, description, file_name, mime_type, size_bytes, storage_kind, builtin_key, storage_name, uploader_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'upload', NULL, ?, ?, ?, ?)`,
      title,
      category,
      description,
      data.filename,
      mimeFor(data.filename, data.mimetype),
      buffer.length,
      storageName,
      user.id,
      ts,
      ts,
    );
    audit(user.id, 'teaching_resource', result.lastInsertRowid, 'upload', null, { title, category, fileName: data.filename });
    const row = get<TeachingResourceRow & { uploader_name: string | null }>(
      `SELECT r.*, u.name AS uploader_name FROM teaching_resources r
       LEFT JOIN users u ON u.id = r.uploader_id WHERE r.id = ?`,
      result.lastInsertRowid,
    )!;
    return toResource(row);
  });

  app.patch('/teacher/resources/:id', async (req) => {
    const user = requireTeacher(req);
    const id = Number((req.params as { id: string }).id);
    const current = get<TeachingResourceRow>('SELECT * FROM teaching_resources WHERE id = ?', id);
    if (!current) throw new HttpError(404, '资源不存在');
    const body = z.object({
      title: z.string().trim().min(1).max(120).optional(),
      category: z.enum(CATEGORIES).optional(),
      description: z.string().trim().max(2000).optional(),
      isActive: z.boolean().optional(),
    }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, '资源信息不合法');
    const title = body.data.title ?? current.title;
    const category = body.data.category ?? current.category;
    const description = body.data.description ?? current.description;
    const isActive = body.data.isActive == null ? Boolean(current.is_active) : body.data.isActive;
    run(
      'UPDATE teaching_resources SET title = ?, category = ?, description = ?, is_active = ?, updated_at = ? WHERE id = ?',
      title,
      category,
      description,
      isActive ? 1 : 0,
      nowIso(),
      id,
    );
    audit(user.id, 'teaching_resource', id, 'update', { title: current.title, category: current.category }, { title, category, isActive });
    const row = get<TeachingResourceRow & { uploader_name: string | null }>(
      `SELECT r.*, u.name AS uploader_name FROM teaching_resources r
       LEFT JOIN users u ON u.id = r.uploader_id WHERE r.id = ?`,
      id,
    )!;
    return toResource(row);
  });

  app.delete('/teacher/resources/:id', async (req) => {
    const user = requireTeacher(req);
    const id = Number((req.params as { id: string }).id);
    const current = get<TeachingResourceRow>('SELECT * FROM teaching_resources WHERE id = ?', id);
    if (!current) throw new HttpError(404, '资源不存在');
    if (current.storage_kind === 'builtin') {
      run('UPDATE teaching_resources SET is_active = 0, updated_at = ? WHERE id = ?', nowIso(), id);
      audit(user.id, 'teaching_resource', id, 'deactivate', { isActive: Boolean(current.is_active) }, { isActive: false });
      return { ok: true, deactivated: true };
    }
    if (current.storage_name) {
      const file = path.join(RESOURCE_DIR, current.storage_name);
      if (file.startsWith(RESOURCE_DIR + path.sep) && fs.existsSync(file)) fs.rmSync(file);
    }
    run('DELETE FROM teaching_resources WHERE id = ?', id);
    audit(user.id, 'teaching_resource', id, 'delete', { title: current.title }, null);
    return { ok: true, deleted: true };
  });

  app.get('/teacher/resources/:id/download', async (req, reply) => {
    requireTeacher(req);
    const id = Number((req.params as { id: string }).id);
    const row = get<TeachingResourceRow>('SELECT * FROM teaching_resources WHERE id = ?', id);
    if (!row || !row.is_active) throw new HttpError(404, '资源不存在或已停用');
    let buffer: Buffer;
    try {
      buffer = readResource(row);
    } catch (error) {
      throw new HttpError(404, (error as Error).message);
    }
    run('UPDATE teaching_resources SET download_count = download_count + 1 WHERE id = ?', id);
    return reply
      .header('Content-Type', row.mime_type)
      .header('Content-Disposition', contentDisposition(row.file_name))
      .header('Content-Length', buffer.length)
      .send(buffer);
  });

  // 录入面板使用稳定的内置 key 下载模板，不依赖数据库自增 id。
  app.get('/teacher/resources/builtin/:key/download', async (req, reply) => {
    requireTeacher(req);
    const key = (req.params as { key: string }).key;
    const row = get<TeachingResourceRow>(
      "SELECT * FROM teaching_resources WHERE builtin_key = ? AND storage_kind = 'builtin'",
      key,
    );
    if (!row || !row.is_active) throw new HttpError(404, '资源不存在或已停用');
    let buffer: Buffer;
    try {
      buffer = readResource(row);
    } catch (error) {
      throw new HttpError(404, (error as Error).message);
    }
    run('UPDATE teaching_resources SET download_count = download_count + 1 WHERE id = ?', row.id);
    const fileName = TEMPLATE_DOWNLOAD_NAMES[key] ?? row.file_name;
    return reply
      .header('Content-Type', row.mime_type)
      .header('Content-Disposition', contentDisposition(fileName))
      .header('Content-Length', buffer.length)
      .send(buffer);
  });
}
