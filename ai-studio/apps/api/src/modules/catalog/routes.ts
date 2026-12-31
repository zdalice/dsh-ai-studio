import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getCategoryDetail, getCategoryTree, listModules, listPublicModels, listSizesForScope } from './service';

const treeQuery = z.object({
  module: z.string().min(1, '缺少 module 参数'),
});

const sizeQuery = z.object({
  module: z.string().min(1, '缺少 module 参数'),
  categoryId: z.string().uuid().optional(),
});

/**
 * 分类与尺寸的**读取**接口 —— 前端完全靠这些接口渲染，
 * 因此后台新增分类/尺寸后无需改前端代码、无需发版。
 */
export async function catalogRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/modules', async () => {
    return { items: await listModules() };
  });

  app.get('/api/catalog/tree', async (request, reply) => {
    const parsed = treeQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: '参数错误', issues: parsed.error.issues });
    }
    const tree = await getCategoryTree(parsed.data.module);
    return { module: parsed.data.module, items: tree };
  });

  app.get('/api/catalog/sizes', async (request, reply) => {
    const parsed = sizeQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: '参数错误', issues: parsed.error.issues });
    }
    const result = await listSizesForScope(parsed.data.module, parsed.data.categoryId);
    return result;
  });

  /** 分类详情：创作页据此渲染标题、面包屑与可用尺寸 */
  app.get('/api/catalog/category/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const detail = await getCategoryDetail(id);
    if (!detail) return reply.code(404).send({ error: '分类不存在或已下线' });
    return detail;
  });

  /** 已启用的模型列表。为空表示后台还没启用任何模型，前端应禁用生成。 */
  app.get('/api/models', async (request) => {
    const { module } = request.query as { module?: string };
    return { items: await listPublicModels(module) };
  });
}
