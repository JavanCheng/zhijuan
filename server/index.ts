import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import compress from '@fastify/compress';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { DATA_DIR, ROOT, get, seed } from './db.ts';
import { cookieSecret } from './auth.ts';
import { HttpError } from './http.ts';
import { authRoutes } from './routes/auth.ts';
import { AI_PAPER_MAX_BYTES, AI_PAPER_MAX_FILES } from '../shared/ai.ts';
import { adminRoutes } from './routes/admin.ts';
import { teacherRoutes } from './routes/teacher.ts';
import { studentRoutes } from './routes/student.ts';
import { analyticsRoutes } from './routes/analytics.ts';
import { classRoutes } from './routes/classes.ts';
import { paperRoutes } from './routes/papers.ts';
import { paperImportRoutes } from './routes/paper-import.ts';
import { resourceRoutes } from './routes/resources.ts';
import { mediaRoutes } from './routes/media.ts';
import { aiRoutes } from './routes/ai.ts';
import { aiImportRoutes } from './routes/ai-import.ts';
import { startGradingWorker } from './grading/worker.ts';
import { runtimeStatus } from './runner/run.ts';
import { seedTeachingResources } from './resources.ts';

seed();
seedTeachingResources();

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const DIST = path.join(ROOT, 'dist');

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL ?? 'info',
    redact: {
      paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
      censor: '[REDACTED]',
    },
  },
  bodyLimit: 55 * 1024 * 1024,
});

await app.register(cookie, { secret: cookieSecret() });
await app.register(multipart, { limits: { fileSize: AI_PAPER_MAX_BYTES, files: AI_PAPER_MAX_FILES } });
// 登录接口按 IP 限流；业务接口仍由各自的路由守卫保护。
await app.register(rateLimit, {
  global: false,
  hook: 'preHandler',
  // 按「IP + 接口 + 登录身份」计数：机房里所有学生共享出口 IP，不能让他们互相挤占额度。
  keyGenerator: (req) => {
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    const identity = typeof body.studentNo === 'string'
      ? body.studentNo
      : typeof body.username === 'string' ? body.username : '';
    return `${req.ip}:${req.url}:${identity}`;
  },
  errorResponseBuilder: (_req, context) => ({
    statusCode: 429,
    error: '请求过于频繁',
    message: `尝试过于频繁，请 ${Math.max(1, Math.ceil(context.ttl / 1000))} 秒后再试`,
  }),
});
await app.register(compress, { global: true, threshold: 1024, encodings: ['gzip', 'br'] });
await app.register(helmet, {
  // 暂时保留内联主题脚本与 antd 的内联样式；先启用其余安全头，CSP 后续单独收紧。
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'same-origin' },
});

app.setErrorHandler((error, req, reply) => {
  if (error instanceof HttpError) {
    return reply.code(error.status).send({ error: error.message });
  }
  const err = error as Error & { statusCode?: number };
  const status = err.statusCode;
  if (status === 413) return reply.code(413).send({ error: '上传内容过大' });
  if (status && status >= 400 && status < 500) {
    return reply.code(status).send({ error: err.message || '请求不合法' });
  }
  req.log.error({ err }, 'unhandled request error');
  return reply.code(500).send({ error: '服务器内部错误' });
});

// API 响应可能含姓名、成绩和配置，不允许浏览器/代理缓存；媒体文件仍走自己的 immutable 缓存。
app.addHook('onSend', async (req, reply, payload) => {
  if ((req.url === '/api' || req.url.startsWith('/api/')) && !req.url.startsWith('/api/media/')) {
    reply.header('cache-control', 'no-store');
  }
  return payload;
});

await app.register(authRoutes, { prefix: '/api' });
await app.register(adminRoutes, { prefix: '/api' });
await app.register(teacherRoutes, { prefix: '/api' });
await app.register(analyticsRoutes, { prefix: '/api' });
await app.register(classRoutes, { prefix: '/api' });
await app.register(paperRoutes, { prefix: '/api' });
await app.register(paperImportRoutes, { prefix: '/api' });
await app.register(resourceRoutes, { prefix: '/api' });
await app.register(mediaRoutes, { prefix: '/api' });
await app.register(aiRoutes, { prefix: '/api' });
await app.register(aiImportRoutes, { prefix: '/api' });
await app.register(studentRoutes, { prefix: '/api' });

app.get('/api/health', async () => {
  get('SELECT 1');
  return {
    ok: true,
    db: 'ok',
    time: new Date().toISOString(),
    runtime: runtimeStatus(),
  };
});

function isApiRequest(url: string): boolean {
  return url === '/api' || url.startsWith('/api/');
}

/** 只让真正的页面路由回退到 SPA；缺失的 .js/.css 不能返回 200 HTML。 */
function isSpaRequest(req: { url: string; method: string; headers: { accept?: string } }): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const pathname = req.url.split('?')[0] ?? req.url;
  if (path.extname(pathname)) return false;
  return (req.headers.accept ?? '').includes('text/html');
}

if (fs.existsSync(path.join(DIST, 'index.html'))) {
  await app.register(fastifyStatic, {
    root: DIST,
    prefix: '/',
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`) || filePath.includes(`${path.sep}fonts${path.sep}`)) {
        res.header('cache-control', 'public, max-age=31536000, immutable');
      } else if (filePath.endsWith(`${path.sep}index.html`)) {
        res.header('cache-control', 'no-cache');
      }
    },
  });
  app.setNotFoundHandler((req, reply) => {
    if (isApiRequest(req.url)) return reply.code(404).send({ error: '接口不存在' });
    if (!isSpaRequest(req)) return reply.code(404).send({ error: '资源不存在' });
    return reply.sendFile('index.html');
  });
} else {
  app.setNotFoundHandler((req, reply) => {
    if (isApiRequest(req.url)) return reply.code(404).send({ error: '接口不存在' });
    if (!isSpaRequest(req)) return reply.code(404).send({ error: '资源不存在' });
    return reply
      .code(200)
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .send('<h1>前端尚未构建</h1><p>请先执行 <code>pnpm build</code>，或在开发模式下访问 Vite 的 5173 端口。</p>');
  });
}

await app.listen({ port: PORT, host: HOST });

// 监听成功后再启动 worker，端口占用等启动失败时不会留下空转定时器。
const stopGradingWorker = startGradingWorker();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  stopGradingWorker();
  try {
    await app.close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

const lanUrls: string[] = [];
for (const list of Object.values(os.networkInterfaces())) {
  for (const net of list ?? []) {
    if (net.family === 'IPv4' && !net.internal) lanUrls.push(`http://${net.address}:${PORT}`);
  }
}

const runtime = runtimeStatus();
console.log('');
console.log('  智卷 · 在线测评系统（管理员工作台 + 教师工作台 + 学生工作台）');
console.log('  ────────────────────────────────');
console.log(`  本机访问   http://127.0.0.1:${PORT}`);
for (const url of lanUrls) console.log(`  局域网访问 ${url}`);
console.log(`  数据文件   ${path.join(DATA_DIR, 'app.db')}`);
console.log(`  代码运行时 ${runtime.python ? `Python ✓ (${runtime.pythonSource})` : '未配置 Python（代码题将无法评测）'}`);
console.log('  管理员     admin（首次登录后请立即修改默认密码；教师账号由管理员创建）');
console.log('  学生账号   由管理员导入名册后，学生用姓名 + 学号登录');
console.log('');
