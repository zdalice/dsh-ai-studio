import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '../../db/client';
import { categories, modelPresets, modules, sizePresets, type CategoryParams, type ModelCapabilities } from '../../db/schema';

export interface SizePresetDto {
  id: string;
  label: string;
  aspectRatio: string | null;
  width: number | null;
  height: number | null;
  tier: string | null;
  durationSec: number | null;
  isDefault: boolean;
  sort: number;
  /** true 表示模块级通用预设（不属于某个具体分类） */
  moduleLevel: boolean;
}

export interface CategoryNode {
  id: string;
  moduleCode: string;
  parentId: string | null;
  name: string;
  slug: string;
  icon: string | null;
  cover: string | null;
  description: string | null;
  promptTemplate: string | null;
  params: CategoryParams;
  sort: number;
  /** 仅属于该分类的尺寸预设 */
  sizes: SizePresetDto[];
  children: CategoryNode[];
}

export interface ModuleDto {
  code: string;
  name: string;
  icon: string | null;
  description: string | null;
  sort: number;
}

const toSizeDto = (row: typeof sizePresets.$inferSelect): SizePresetDto => ({
  id: row.id,
  label: row.label,
  aspectRatio: row.aspectRatio,
  width: row.width,
  height: row.height,
  tier: row.tier,
  durationSec: row.durationSec,
  isDefault: row.isDefault,
  sort: row.sort,
  moduleLevel: row.categoryId === null,
});

export async function listModules(): Promise<ModuleDto[]> {
  const rows = await db
    .select({
      code: modules.code,
      name: modules.name,
      icon: modules.icon,
      description: modules.description,
      sort: modules.sort,
    })
    .from(modules)
    .where(eq(modules.enabled, true))
    .orderBy(asc(modules.sort), asc(modules.code));
  return rows;
}

/**
 * 返回某模块的完整分类树 + 尺寸预设。
 * 一次性查询后在内存组树，避免 N+1。
 */
export async function getCategoryTree(moduleCode: string): Promise<CategoryNode[]> {
  const [categoryRows, sizeRows] = await Promise.all([
    db
      .select()
      .from(categories)
      .where(and(eq(categories.moduleCode, moduleCode), eq(categories.enabled, true)))
      .orderBy(asc(categories.sort), asc(categories.name)),
    db
      .select()
      .from(sizePresets)
      .where(and(eq(sizePresets.moduleCode, moduleCode), eq(sizePresets.enabled, true)))
      .orderBy(asc(sizePresets.sort), asc(sizePresets.label)),
  ]);

  const sizesByCategory = new Map<string, SizePresetDto[]>();
  for (const row of sizeRows) {
    if (!row.categoryId) continue;
    const list = sizesByCategory.get(row.categoryId) ?? [];
    list.push(toSizeDto(row));
    sizesByCategory.set(row.categoryId, list);
  }

  const nodes = new Map<string, CategoryNode>();
  for (const row of categoryRows) {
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
      params: row.params ?? {},
      sort: row.sort,
      sizes: sizesByCategory.get(row.id) ?? [],
      children: [],
    });
  }

  const roots: CategoryNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

/**
 * 某分类下可用的尺寸：该分类专属预设，加上模块级通用预设。
 */
export async function listSizesForScope(
  moduleCode: string,
  categoryId?: string,
): Promise<{ sizes: SizePresetDto[]; moduleSizes: SizePresetDto[] }> {
  const conditions = [eq(sizePresets.moduleCode, moduleCode), eq(sizePresets.enabled, true)];

  const scopeCondition = categoryId
    ? or(isNull(sizePresets.categoryId), eq(sizePresets.categoryId, categoryId))
    : isNull(sizePresets.categoryId);

  const rows = await db
    .select()
    .from(sizePresets)
    .where(and(...conditions, scopeCondition))
    .orderBy(asc(sizePresets.sort), asc(sizePresets.label));

  const all = rows.map(toSizeDto);
  return {
    sizes: all.filter((s) => !s.moduleLevel),
    moduleSizes: all.filter((s) => s.moduleLevel),
  };
}

export interface PublicModel {
  code: string;
  displayName: string;
  kind: string;
  capabilities: ModelCapabilities;
  creditCost: string;
  creditUnit: string;
}

/**
 * 对用户可见的模型列表（只返回已启用的）。
 * 前端据此渲染模型选择与参数面板；没有任何已启用模型时，创作页应禁用生成按钮。
 */
export async function listPublicModels(moduleCode?: string): Promise<PublicModel[]> {
  const condition = moduleCode
    ? and(eq(modelPresets.enabled, true), eq(modelPresets.moduleCode, moduleCode))
    : eq(modelPresets.enabled, true);

  return db
    .select({
      code: modelPresets.code,
      displayName: modelPresets.displayName,
      kind: modelPresets.kind,
      capabilities: modelPresets.capabilities,
      creditCost: modelPresets.creditCost,
      creditUnit: modelPresets.creditUnit,
    })
    .from(modelPresets)
    .where(condition)
    .orderBy(asc(modelPresets.sort), asc(modelPresets.code));
}

export interface CategoryDetail {
  category: {
    id: string;
    moduleCode: string;
    name: string;
    slug: string;
    description: string | null;
    promptTemplate: string | null;
    params: CategoryParams;
  };
  /** 从根到当前分类的面包屑，便于创作页显示「一级 / 二级」位置 */
  breadcrumb: Array<{ id: string; name: string; slug: string }>;
  module: { code: string; name: string; description: string | null };
  /** 该分类可用尺寸：分类专属在前，模块级通用在后 */
  sizes: SizePresetDto[];
}

export async function getCategoryDetail(id: string): Promise<CategoryDetail | null> {
  const rows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  const cat = rows[0];
  if (!cat) return null;

  const modRows = await db.select().from(modules).where(eq(modules.code, cat.moduleCode)).limit(1);
  const mod = modRows[0];
  if (!mod) return null;

  // 面包屑：只在同一模块内向上回溯，避免跨模块串数据
  const siblings = await db
    .select({ id: categories.id, parentId: categories.parentId, name: categories.name, slug: categories.slug })
    .from(categories)
    .where(eq(categories.moduleCode, cat.moduleCode));
  const byId = new Map(siblings.map((s) => [s.id, s]));
  const breadcrumb: Array<{ id: string; name: string; slug: string }> = [];
  let cursor = byId.get(cat.id);
  while (cursor) {
    breadcrumb.unshift({ id: cursor.id, name: cursor.name, slug: cursor.slug });
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }

  const { sizes, moduleSizes } = await listSizesForScope(cat.moduleCode, cat.id);

  return {
    category: {
      id: cat.id,
      moduleCode: cat.moduleCode,
      name: cat.name,
      slug: cat.slug,
      description: cat.description,
      promptTemplate: cat.promptTemplate,
      params: cat.params ?? {},
    },
    breadcrumb,
    module: { code: mod.code, name: mod.name, description: mod.description },
    sizes: [...sizes, ...moduleSizes],
  };
}

/** 校验分类是否属于该模块（创建任务时用） */export async function assertCategoryInModule(categoryId: string, moduleCode: string): Promise<void> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.moduleCode, moduleCode)))
    .limit(1);
  if (rows.length === 0) throw new Error(`分类 ${categoryId} 不属于模块 ${moduleCode}`);
}

export async function assertModulesExist(codes: string[]): Promise<void> {
  if (codes.length === 0) return;
  const rows = await db.select({ code: modules.code }).from(modules).where(inArray(modules.code, codes));
  const found = new Set(rows.map((r) => r.code));
  const missing = codes.filter((c) => !found.has(c));
  if (missing.length > 0) throw new Error(`模块不存在：${missing.join(', ')}`);
}
