import { buildApp } from './app';
import { config } from './config';
import { closeDb } from './db/client';
import { runMigrations } from './db/migrate';
import { startPoller } from './modules/generation/service';

async function main(): Promise<void> {
  // 启动即迁移：开发环境免去手动步骤；生产环境同样幂等安全。
  await runMigrations();

  const app = await buildApp();
  await app.listen({ port: config.port, host: config.host });
  app.log.info(`AI 创作台 API 已启动：http://${config.host}:${config.port}`);

  // 异步生成任务的轮询器。进程重启后靠 generation_tasks 里的 provider_job_id 继续跟进，
  // 所以这里不需要"恢复队列"，起来就开始扫。
  const poller = startPoller();
  app.log.info('生成任务轮询器已启动（扫描间隔 5s，单任务间隔由 generation.pollIntervalSec 控制）');

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`收到 ${signal}，正在关闭…`);
    poller.stop();
    await app.close().catch(() => undefined);
    await closeDb().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[api] 启动失败：', err);
  process.exit(1);
});
