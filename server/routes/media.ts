import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { IMAGE_MIME, MEDIA_DIR, MEDIA_NAME_RE } from '../media.ts';

export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  app.get('/media/:name', async (req, reply) => {
    const name = (req.params as { name: string }).name;
    if (!MEDIA_NAME_RE.test(name)) return reply.code(404).send({ error: '图片不存在' });
    const file = path.join(MEDIA_DIR, name);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: '图片不存在' });
    const ext = name.slice(name.lastIndexOf('.') + 1);
    return reply
      .header('cache-control', 'public, max-age=31536000, immutable')
      .type(IMAGE_MIME[ext] ?? 'application/octet-stream')
      .send(fs.createReadStream(file));
  });
}
