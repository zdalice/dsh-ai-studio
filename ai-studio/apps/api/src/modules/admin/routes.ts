/**
 * 管理后台接口：分类树、尺寸预设、模块与平台设置的增删改查。
 *
 * 这一层是「后台可配置」的闭环 —— 有它，运营改分类和尺寸不必碰代码和数据库。
 * 所有写接口都要求管理员身份（requireAdmin）。
 */
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../db/client';
import { categories, modules, sizePresets } from '../../db/schema';
import { requireAdmin } from '../../lib/auth-guard';
import { listSettings, setSetting } from '../../lib/settings';

/* ------------------------------ 校验规则 ------------------------------ */

const codeRule = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9_]+$/, '标识只能包含小写字母、数字与下划线');

const slugRule = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/, 'slug 只能包含小写字母、数字与连字符');

const paramsRule = z
  .object({
    promptSuffix: z.string().max(500).optional(),
    negativePrompt: z.string().max(500).optional(),
    style: z.string().max(64).optional(),
    recommendedSize: z.string().max(64).optional(),
    recommendedModel: z.string().max(64).optional(),
  })
  .optional();

const createModuleBody = z.object({
  code: codeRule,
  name: z.string().min(1).max(32),
  icon: z.string().max(64).optional(),
  description: z.string().max(200).optional(),
  sort: z.number().int().optional(),
  enabled: z.boolean().optional(),
});

const updateModuleBody = createModuleBody.partial().omit({ code: true });

const createCategoryBody = z.object({
  moduleCode: codeRule,
  parentId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(64),
  slug: slugRule,
  icon: z.string().max(64).optional(),
  cover: z.string().max(500).optional(),
  description: z.string().max(200).optional(),
  promptTemplate: z.string().max(4000).optional(),
  params: paramsRule,
  sort: z.number().int().optional(),
  enabled: z.boolean().optional(),
});

const updateCategoryBody = createCategoryBody.partial().omit({ moduleCode: true });

const createSizeBody = z.object({
  moduleCode: codeRule,
  categoryId: z.string().uuid().nullable().optional(),
  label: z.string().min(1).max(64),
  aspectRatio: z.string().max(16).optional(),
  width: z.number().int().positive().max(10000).optional(),
  height: z.number().int().positive().max(10000).optional(),
  tier: z.string().max(32).optional(),
  durationSec: z.number().int().positive().max(600).optional(),
  isDefault: z.boolean().optional(),
  sort: z.number().int().optional(),
  enabled: z.boolean().optional(),
});

const updateSizeBody = createSizeBody.partial().omit({ moduleCode: true });

/* ------------------------------ 工具 ------------------------------ */

/** 收集某分类及其全部后代的 id（parent_id 是自引用，删除时必须一并清理） */
async function collectSubtreeIds(rootId: string): Promise<string[]> {
  const all = await db.select({ id: categories.id, parentId: categories.parentId }).from(categories);
  const childrenOf = new Map<string, string[]>();
  for (const row of all) {
    if (!row.parentId) continue;
    const list = childrenOf.get(row.parentId) ?? [];
    list.push(row.id);
    childrenOf.set(row.parentId, list);
  }
  const out: string[] = [];
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    out.push(id);
    for (const child of childrenOf.get(id) ?? []) stack.push(child);
  }
  return out;
}

interface AdminCategoryNode {
  id: string;
  moduleCode: string;
  parentId: string | null;
  name: string;
  slug: string;
  icon: string | null;
  cover: string | null;
  description: string | null;
  promptTemplate: string | null;
  params: unknown;
  sort: number;
  enabled: boolean;
  children: AdminCategoryNode[];
}

/** 后台用的分类树：包含已禁用项，便于管理 */
async function loadAdminTree(moduleCode?: string): Promise<AdminCategoryNode[]> {
  const rows = await db
    .select()
    .from(categories)
    .where(moduleCode ? eq(categories.moduleCode, moduleCode) : undefined)
    .orderBy(asc(categories.sort), asc(categories.name));

  const nodes = new Map<string, AdminCategoryNode>();
  for (const row of rows) {
    nodes.set(row.id, {
      id: row.id,
      moduleCode: row.moduleCode,
      parentId: row.parentId,
      name: row.name,
      slug: row.slug,
      icon: row.icon,
      cover: row.cover,
      description: row.description,
      promptTemplate: row.promptTemplate,
      params: row.params,
      sort: row.sort,
      enabled: row.enabled,
      children: [],
    });
  }
  const roots: AdminCategoryNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

const notFound = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, what: string) =>
  reply.code(404).send({ error: `${what}不存在` });

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdmin);

  /* ------------------------------ 模块 ------------------------------ */

  app.get('/api/admin/modules', async () => {
    const rows = await db.select().from(modules).orderBy(asc(modules.sort), asc(modules.code));
    return { items: rows };
  });

  app.post('/api/admin/modules', async (request, reply) => {
    const parsed = createModuleBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const exists = await db.select({ code: modules.code }).from(modules).where(eq(modules.code, parsed.data.code)).limit(1);
    if (exists.length > 0) return reply.code(409).send({ error: '该模块标识已存在' });
    const inserted = await db.insert(modules).values(parsed.data).returning();
    return reply.code(201).send({ item: inserted[0] });
  });

  app.patch('/api/admin/modules/:code', async (request, reply) => {
    const { code } = request.params as { code: string };
    const parsed = updateModuleBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const updated = await db
      .update(modules)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(modules.code, code))
      .returning();
    if (updated.length === 0) return notFound(reply, '模块');
    return { item: updated[0] };
  });

  app.delete('/api/admin/modules/:code', async (request, reply) => {
    const { code } = request.params as { code: string };
    const removed = await db.delete(modules).where(eq(modules.code, code)).returning();
    if (removed.length === 0) return notFound(reply, '模块');
    return { ok: true };
  });

  /* ------------------------------ 分类 ------------------------------ */

  app.get('/api/admin/categories', async (request) => {
    const { module } = request.query as { module?: string };
    return { items: await loadAdminTree(module) };
  });

  app.post('/api/admin/categories', async (request, reply) => {
    const parsed = createCategoryBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const data = parsed.data;

    const mod = await db.select({ code: modules.code }).from(modules).where(eq(modules.code, data.moduleCode)).limit(1);
    if (mod.length === 0) return reply.code(400).send({ error: `模块 ${data.moduleCode} 不存在` });

    if (data.parentId) {
      const parent = await db
        .select({ id: categories.id, moduleCode: categories.moduleCode })
        .from(categories)
        .where(eq(categories.id, data.parentId))
        .limit(1);
      if (parent.length === 0) return reply.code(400).send({ error: '父分类不存在' });
      if (parent[0]!.moduleCode !== data.moduleCode) {
        return reply.code(400).send({ error: '父分类必须属于同一模块' });
      }
    }

    const dup = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.moduleCode, data.moduleCode), eq(categories.slug, data.slug)))
      .limit(1);
    if (dup.length > 0) return reply.code(409).send({ error: '该模块下 slug 已存在' });

    const inserted = await db
      .insert(categories)
      .values({
        moduleCode: data.moduleCode,
        parentId: data.parentId ?? null,
        name: data.name,
        slug: data.slug,
        icon: data.icon ?? null,
        cover: data.cover ?? null,
        description: data.description ?? null,
        promptTemplate: data.promptTemplate ?? null,
        params: data.params ?? {},
        sort: data.sort ?? 0,
        enabled: data.enabled ?? true,
      })
      .returning();
    return reply.code(201).send({ item: inserted[0] });
  });

  app.patch('/api/admin/categories/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateCategoryBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const data = parsed.data;

    const current = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
    const row = current[0];
    if (!row) return notFound(reply, '分类');

    // 不允许把分类挂到自己或自己的后代下，否则会形成环
    if (data.parentId) {
      if (data.parentId === id) return reply.code(400).send({ error: '不能把分类挂到自己下面' });
      const subtree = await collectSubtreeIds(id);
      if (subtree.includes(data.parentId)) {
        return reply.code(400).send({ error: '不能把分类挂到自己的子分类下面' });
      }
    }

    const updated = await db
      .update(categories)
      .set({
        ...(data.parentId !== undefined ? { parentId: data.parentId } : {}),
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.slug !== undefined ? { slug: data.slug } : {}),
        ...(data.icon !== undefined ? { icon: data.icon } : {}),
        ...(data.cover !== undefined ? { cover: data.cover } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.promptTemplate !== undefined ? { promptTemplate: data.promptTemplate } : {}),
        ...(data.params !== undefined ? { params: data.params } : {}),
        ...(data.sort !== undefined ? { sort: data.sort } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        updatedAt: new Date(),
      })
      .where(eq(categories.id, id))
      .returning();
    return { item: updated[0] };
  });

  app.delete('/api/admin/categories/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const exists = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, id)).limit(1);
    if (exists.length === 0) return notFound(reply, '分类');
    const ids = await collectSubtreeIds(id);
    await db.delete(categories).where(inArray(categories.id, ids));
    return { ok: true, deleted: ids.length };
  });

  /* ------------------------------ 尺寸预设 ------------------------------ */

  app.get('/api/admin/size-presets', async (request) => {
    const { module, categoryId } = request.query as { module?: string; categoryId?: string };
    const conditions = [];
    if (module) conditions.push(eq(sizePresets.moduleCode, module));
    if (categoryId) conditions.push(eq(sizePresets.categoryId, categoryId));
    const rows = await db
      .select()
      .from(sizePresets)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(sizePresets.moduleCode), asc(sizePresets.sort), asc(sizePresets.label));
    return { items: rows };
  });

  app.post('/api/admin/size-presets', async (request, reply) => {
    const parsed = createSizeBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const data = parsed.data;

    const mod = await db.select({ code: modules.code }).from(modules).where(eq(modules.code, data.moduleCode)).limit(1);
    if (mod.length === 0) return reply.code(400).send({ error: `模块 ${data.moduleCode} 不存在` });

    if (data.categoryId) {
      const cat = await db
        .select({ moduleCode: categories.moduleCode })
        .from(categories)
        .where(eq(categories.id, data.categoryId))
        .limit(1);
      if (cat.length === 0) return reply.code(400).send({ error: '分类不存在' });
      if (cat[0]!.moduleCode !== data.moduleCode) return reply.code(400).send({ error: '分类必须属于同一模块' });
    }

    // 同一范围内 label 唯一，避免前端出现重复项
    const scope = data.categoryId
      ? and(eq(sizePresets.moduleCode, data.moduleCode), eq(sizePresets.categoryId, data.categoryId), eq(sizePresets.label, data.label))
      : and(eq(sizePresets.moduleCode, data.moduleCode), isNull(sizePresets.categoryId), eq(sizePresets.label, data.label));
    const dup = await db.select({ id: sizePresets.id }).from(sizePresets).where(scope).limit(1);
    if (dup.length > 0) return reply.code(409).send({ error: '同一范围下已存在同名尺寸预设' });

    const inserted = await db
      .insert(sizePresets)
      .values({
        moduleCode: data.moduleCode,
        categoryId: data.categoryId ?? null,
        label: data.label,
        aspectRatio: data.aspectRatio ?? null,
        width: data.width ?? null,
        height: data.height ?? null,
        tier: data.tier ?? null,
        durationSec: data.durationSec ?? null,
        isDefault: data.isDefault ?? false,
        sort: data.sort ?? 0,
        enabled: data.enabled ?? true,
      })
      .returning();
    return reply.code(201).send({ item: inserted[0] });
  });

  app.patch('/api/admin/size-presets/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateSizeBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const data = parsed.data;

    const updated = await db
      .update(sizePresets)
      .set({
        ...(data.categoryId !== undefined ? { categoryId: data.categoryId } : {}),
        ...(data.label !== undefined ? { label: data.label } : {}),
        ...(data.aspectRatio !== undefined ? { aspectRatio: data.aspectRatio } : {}),
        ...(data.width !== undefined ? { width: data.width } : {}),
        ...(data.height !== undefined ? { height: data.height } : {}),
        ...(data.tier !== undefined ? { tier: data.tier } : {}),
        ...(data.durationSec !== undefined ? { durationSec: data.durationSec } : {}),
        ...(data.isDefault !== undefined ? { isDefault: data.isDefault } : {}),
        ...(data.sort !== undefined ? { sort: data.sort } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
      })
      .where(eq(sizePresets.id, id))
      .returning();
    if (updated.length === 0) return notFound(reply, '尺寸预设');
    return { item: updated[0] };
  });

  app.delete('/api/admin/size-presets/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const removed = await db.delete(sizePresets).where(eq(sizePresets.id, id)).returning();
    if (removed.length === 0) return notFound(reply, '尺寸预设');
    return { ok: true };
  });

  /* ------------------------------ 平台设置 ------------------------------ */

  app.get('/api/admin/settings', async () => ({ items: await listSettings() }));

  app.put('/api/admin/settings/:key', async (request, reply) => {
    const { key } = request.params as { key: string };
    const parsed = z.object({ value: z.unknown() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '缺少 value 字段' });
    await setSetting(key, parsed.data.value);
    return { ok: true };
  });
}
