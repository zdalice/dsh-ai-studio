import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { config } from './config';
import { dbDriver } from './db/client';
import { adminRoutes } from './modules/admin/routes';
import { adminGatewayRoutes } from './modules/admin/gateway-routes';
import { authRoutes } from './modules/auth/routes';
import { catalogRoutes } from './modules/catalog/routes';
import { generationRoutes } from './modules/generation/routes';
import { uploadRoutes } from './modules/uploads/routes';

/** 前端构建产物目录（apps/web/dist）。存在则由本服务直接托管，实现单端口部署。 */
const WEB_DIST = path.resolve(config.pkgRoot, '..', 'web', 'dist');
const hasWebBuild = fs.existsSync(path.join(WEB_DIST, 'index.html'));

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.isProd ? 'info' : 'info' },
    bodyLimit: 32 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: config.corsOrigins,
    credentials: true,
  });

  /**
   * 允许"声明了 application/json 却没有请求体"的 POST。
   * 很多前端（axios 默认行为）会在无参数的 POST 上带 Content-Type: application/json，
   * Fastify 默认直接返回 400 FST_ERR_CTP_EMPTY_JSON_BODY，对调用方很不友好。
   */
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (raw === '') return done(null, undefined);
    try {
      done(null, JSON.parse(raw));
    } catch (error) {
      const err = error as FastifyError;
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  // 生成的图片/视频等资源通过 /files/ 暴露
  fs.mkdirSync(config.storageDir, { recursive: true });
  await app.register(fastifyStatic, {
    root: config.storageDir,
    prefix: '/files/',
  });

  // 前端静态资源（第二个 static 注册需要关掉 decorateReply，否则 sendFile 会重复装饰）
  if (hasWebBuild) {
    await app.register(fastifyStatic, {
      root: WEB_DIST,
      prefix: '/',
      decorateReply: false,
      index: ['index.html'],
    });
    app.log.info(`已托管前端产物：${WEB_DIST}`);
  }

  app.get('/api/health', async () => ({
    ok: true,
    db: dbDriver,
    env: config.nodeEnv,
    webBuild: hasWebBuild,
    uptimeSec: Math.round(process.uptime()),
  }));

  // 公开读取：分类与尺寸（前端据此渲染，无需登录）
  await app.register(catalogRoutes);
  // 认证
  await app.register(authRoutes);
  // 生成任务与作品库（需登录）
  await app.register(generationRoutes);
  // 素材上传（需登录）
  await app.register(uploadRoutes);
  // 管理后台（插件内统一挂 requireAdmin）
  await app.register(adminRoutes);
  // 管理后台：模型渠道与模型（插件内统一挂 requireAdmin）
  await app.register(adminGatewayRoutes);

  app.setNotFoundHandler((request, reply) => {
    // 接口一律返回 JSON 404
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Not Found', path: request.url });
    }
    // 其余路径交给前端路由（history 模式刷新任意页面都能正常打开）。
    // 必须显式传 WEB_DIST：sendFile 这个装饰器绑定的是第一个 static 注册的根目录（存储目录）。
    if (hasWebBuild) return reply.sendFile('index.html', WEB_DIST);
    return reply.code(404).send({ error: 'Not Found', path: request.url });
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    request.log.error(error);
    reply.code(error.statusCode ?? 500).send({ error: error.message });
  });

  return app;
}
