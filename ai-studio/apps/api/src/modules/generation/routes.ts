/**
 * 生成任务接口。
 *
 * 前端不"等结果"，而是提交后拿 taskId，然后轮询 GET /api/generations/:id。
 * 这样刷新页面、切换分类都不会丢任务。
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../../lib/auth-guard';
import { cancelTask, createTask, getTask, listAssets, listTasks } from './service';

const inputAssetSchema = z.object({
  kind: z.enum(['image', 'video', 'audio']),
  url: z.string().min(1),
  role: z.enum(['reference', 'first_frame', 'last_frame', 'mask']).optional(),
});

const createSchema = z.object({
  moduleCode: z.string().min(1),
  categoryId: z.string().uuid().nullish(),
  modelCode: z.string().min(1),
  prompt: z.string().min(1).max(5000),
  negativePrompt: z.string().max(2000).nullish(),
  params: z.record(z.string(), z.unknown()).optional(),
  inputAssets: z.array(inputAssetSchema).max(10).optional(),
});

export async function generationRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAuth);

  app.post('/api/generations', async (request, reply) => {
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '参数不合法', detail: parsed.error.issues });
    }

    const user = request.authUser!;
    const body = parsed.data;

    const result = await createTask({
      userId: user.id,
      moduleCode: body.moduleCode,
      categoryId: body.categoryId ?? null,
      modelCode: body.modelCode,
      prompt: body.prompt,
      negativePrompt: body.negativePrompt ?? null,
      params: body.params ?? {},
      inputAssets: body.inputAssets ?? [],
    });

    if (!result.ok) {
      // 402 表示余额不足，前端据此引导充值；其余按 400 处理
      const status = result.error?.includes('积分不足') ? 402 : 400;
      return reply.code(status).send({
        error: result.error ?? '提交失败',
        taskId: result.taskId,
      });
    }

    const task = result.taskId ? await getTask(user.id, result.taskId) : null;
    return reply.code(201).send({ ok: true, taskId: result.taskId, status: result.status, task });
  });

  app.get('/api/generations', async (request) => {
    const user = request.authUser!;
    const query = request.query as { module?: string; status?: string; limit?: string };
    const items = await listTasks({
      userId: user.id,
      moduleCode: query.module,
      status: query.status,
      limit: query.limit ? Number(query.limit) : undefined,
    });
    return { items };
  });

  app.get('/api/generations/:id', async (request, reply) => {
    const user = request.authUser!;
    const { id } = request.params as { id: string };
    const task = await getTask(user.id, id);
    if (!task) return reply.code(404).send({ error: '任务不存在' });
    return { task };
  });

  app.post('/api/generations/:id/cancel', async (request, reply) => {
    const user = request.authUser!;
    const { id } = request.params as { id: string };
    const result = await cancelTask(user.id, id);
    if (!result.ok) return reply.code(400).send({ error: result.error });
    return { ok: true };
  });

  /** 作品库：已落盘的历史产物 */
  app.get('/api/works', async (request) => {
    const user = request.authUser!;
    const query = request.query as { kind?: string; limit?: string };
    const items = await listAssets({
      userId: user.id,
      kind: query.kind,
      limit: query.limit ? Number(query.limit) : undefined,
    });
    return { items };
  });
}
