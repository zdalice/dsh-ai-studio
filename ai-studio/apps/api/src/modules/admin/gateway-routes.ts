/**
 * 后台：模型渠道与模型配置。
 *
 * 安全约定：
 * - 写入时 apiKey 用 AES-256-GCM 加密（encryptSecret），数据库里看不到明文。
 * - 读取时**只回显末 4 位**，前端永远拿不到完整密钥。
 * - PATCH 时不传 apiKey 表示"保持不变"，传空字符串表示"清空"。
 */
import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client';
import { modelPresets, providerChannels } from '../../db/schema';
import { requireAdmin } from '../../lib/auth-guard';
import { decryptSecret, encryptSecret, maskSecret } from '../../lib/crypto';
import { probeChannel } from '../../modules/gateway/service';
import { pollOnce } from '../../modules/generation/service';

/** 渠道级映射字段。byKind 下每一项的形状与它相同，故抽出来复用 */
const mappingFields = {
  createPath: z.string().optional(),
  queryPath: z.string().optional(),
  jobIdPath: z.string().optional(),
  statusPath: z.string().optional(),
  resultPath: z.string().optional(),
  errorPath: z.string().optional(),
  successValues: z.array(z.string()).optional(),
  failureValues: z.array(z.string()).optional(),
  extraBody: z.record(z.string(), z.unknown()).optional(),
  bodyTemplate: z.record(z.string(), z.unknown()).optional(),
  createHeaders: z.record(z.string(), z.string()).optional(),
  queryHeaders: z.record(z.string(), z.string()).optional(),
};

const mappingOverrideSchema = z.object(mappingFields);

/** 刻意不带 default：patch 必须能区分"没传"和"传了空对象" */
const mappingShape = z.object({
  ...mappingFields,
  // 同一渠道下按产物类型覆盖：文案走 OpenAI 形状、视频走原生形状的站点需要它
  byKind: z
    .object({
      image: mappingOverrideSchema.optional(),
      text: mappingOverrideSchema.optional(),
      video: mappingOverrideSchema.optional(),
    })
    .optional(),
});

/**
 * 字段形状与默认值**分开定义**，这是刻意的。
 *
 * zod 的 `.partial()` 并不会阻止 `.default()` 对"未传字段"生效：`createSchema.partial()`
 * 解析 `{ remark: 'x' }` 时会给出 `mapping: {}`、`creditCost: 0`、`capabilities: {}`，
 * 于是路由里 `body.mapping !== undefined` 判定为真，把已有配置整个覆盖掉。
 * 我们实际踩过：一次"只改模型 code"的 PATCH 把模型单价清成了 0、能力清成了 {}，
 * 一次"只改备注"的 PATCH 把渠道的字段映射清空了。
 * 所以 patch 一律用这份**不含 default** 的形状。
 */
const channelFields = {
  name: z.string().min(1).max(100),
  protocol: z.enum(['openai', 'gemini', 'custom', 'mock']),
  baseUrl: z.string().min(1).max(500),
  apiKey: z.string().max(500).nullish(),
  models: z.array(z.string()),
  mapping: mappingShape,
  weight: z.number().int().min(1).max(1000),
  timeoutMs: z.number().int().min(5_000).max(3_600_000),
  enabled: z.boolean(),
  remark: z.string().max(500).nullish(),
};

const channelCreateSchema = z.object({
  ...channelFields,
  protocol: channelFields.protocol.default('openai'),
  models: channelFields.models.default([]),
  mapping: channelFields.mapping.default({}),
  weight: channelFields.weight.default(1),
  timeoutMs: channelFields.timeoutMs.default(300_000),
  enabled: channelFields.enabled.default(true),
});

const channelPatchSchema = z.object(channelFields).partial();

const modelFields = {
  code: z.string().min(1).max(120),
  displayName: z.string().min(1).max(120),
  moduleCode: z.string().min(1),
  kind: z.enum(['image', 'text', 'video']),
  channelId: z.string().uuid().nullish(),
  capabilities: z.record(z.string(), z.unknown()),
  creditCost: z.number().min(0).max(1_000_000),
  creditUnit: z.enum(['per_call', 'per_image', 'per_second', 'per_1k_token']),
  sort: z.number().int(),
  enabled: z.boolean(),
};

const modelCreateSchema = z.object({
  ...modelFields,
  capabilities: modelFields.capabilities.default({}),
  creditCost: modelFields.creditCost.default(0),
  creditUnit: modelFields.creditUnit.default('per_call'),
  sort: modelFields.sort.default(0),
  enabled: modelFields.enabled.default(true),
});

const modelPatchSchema = z.object(modelFields).partial();

/** 对外输出渠道时抹掉密文，只给掩码 */
function presentChannel(row: typeof providerChannels.$inferSelect) {
  let masked: string | null = null;
  let keyBroken = false;
  if (row.apiKeyEnc) {
    try {
      masked = maskSecret(decryptSecret(row.apiKeyEnc));
    } catch {
      masked = '（无法解密）';
      keyBroken = true;
    }
  }
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    apiKeyMasked: masked,
    keyBroken,
    models: row.models ?? [],
    mapping: row.mapping ?? {},
    weight: row.weight,
    timeoutMs: row.timeoutMs,
    enabled: row.enabled,
    remark: row.remark,
    createdAt: row.createdAt,
  };
}

function toChannelRow(channel: typeof providerChannels.$inferSelect) {
  let apiKey: string | null = null;
  if (channel.apiKeyEnc) {
    try {
      apiKey = decryptSecret(channel.apiKeyEnc);
    } catch {
      apiKey = null;
    }
  }
  return {
    id: channel.id,
    name: channel.name,
    protocol: channel.protocol,
    baseUrl: channel.baseUrl,
    apiKey,
    mapping: channel.mapping,
    timeoutMs: channel.timeoutMs,
  };
}

export async function adminGatewayRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdmin);

  /* ---------------- 渠道 ---------------- */

  app.get('/api/admin/channels', async () => {
    const rows = await db.select().from(providerChannels).orderBy(desc(providerChannels.createdAt));
    return { items: rows.map(presentChannel) };
  });

  app.post('/api/admin/channels', async (request, reply) => {
    const parsed = channelCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法', detail: parsed.error.issues });

    const body = parsed.data;
    const inserted = await db
      .insert(providerChannels)
      .values({
        name: body.name,
        protocol: body.protocol,
        baseUrl: body.baseUrl,
        apiKeyEnc: body.apiKey ? encryptSecret(body.apiKey) : null,
        models: body.models,
        mapping: body.mapping,
        weight: body.weight,
        timeoutMs: body.timeoutMs,
        enabled: body.enabled,
        remark: body.remark ?? null,
      })
      .returning();

    return reply.code(201).send({ ok: true, channel: inserted[0] ? presentChannel(inserted[0]) : null });
  });

  app.patch('/api/admin/channels/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = channelPatchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法', detail: parsed.error.issues });

    const rows = await db.select().from(providerChannels).where(eq(providerChannels.id, id)).limit(1);
    if (!rows[0]) return reply.code(404).send({ error: '渠道不存在' });

    const body = parsed.data;
    const patch: Record<string, unknown> = { updatedAt: new Date() };

    if (body.name !== undefined) patch.name = body.name;
    if (body.protocol !== undefined) patch.protocol = body.protocol;
    if (body.baseUrl !== undefined) patch.baseUrl = body.baseUrl;
    if (body.models !== undefined) patch.models = body.models;
    if (body.mapping !== undefined) patch.mapping = body.mapping;
    if (body.weight !== undefined) patch.weight = body.weight;
    if (body.timeoutMs !== undefined) patch.timeoutMs = body.timeoutMs;
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (body.remark !== undefined) patch.remark = body.remark;

    // apiKey 语义：undefined = 不动；'' = 清空；其他 = 重新加密
    if (body.apiKey !== undefined) {
      patch.apiKeyEnc = body.apiKey ? encryptSecret(body.apiKey) : null;
    }

    const updated = await db.update(providerChannels).set(patch).where(eq(providerChannels.id, id)).returning();
    return { ok: true, channel: updated[0] ? presentChannel(updated[0]) : null };
  });

  app.delete('/api/admin/channels/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const deleted = await db.delete(providerChannels).where(eq(providerChannels.id, id)).returning();
    if (deleted.length === 0) return reply.code(404).send({ error: '渠道不存在' });
    return { ok: true, deleted: deleted.length };
  });

  /**
   * 测连通性：只打上游 /v1/models，不产生任何生成费用。
   * 同时把上游的模型名列表带回来，供「模型管理」照着选。
   */
  app.post('/api/admin/channels/:id/test', async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await db.select().from(providerChannels).where(eq(providerChannels.id, id)).limit(1);
    const row = rows[0];
    if (!row) return reply.code(404).send({ error: '渠道不存在' });

    const result = await probeChannel(toChannelRow(row));
    return { ok: result.ok, detail: result.detail, models: result.models };
  });

  /** 单独拉取上游模型列表，便于前端「一键填入模型列表」 */
  app.get('/api/admin/channels/:id/models', async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await db.select().from(providerChannels).where(eq(providerChannels.id, id)).limit(1);
    const row = rows[0];
    if (!row) return reply.code(404).send({ error: '渠道不存在' });

    const result = await probeChannel(toChannelRow(row));
    return { ok: result.ok, detail: result.detail, models: result.models };
  });

  /* ---------------- 模型 ---------------- */

  app.get('/api/admin/models', async () => {
    const rows = await db.select().from(modelPresets).orderBy(modelPresets.sort, modelPresets.displayName);
    return { items: rows };
  });

  app.post('/api/admin/models', async (request, reply) => {
    const parsed = modelCreateSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法', detail: parsed.error.issues });

    const body = parsed.data;
    const existing = await db.select({ id: modelPresets.id }).from(modelPresets).where(eq(modelPresets.code, body.code)).limit(1);
    if (existing[0]) return reply.code(409).send({ error: `模型 code「${body.code}」已存在` });

    const inserted = await db
      .insert(modelPresets)
      .values({
        code: body.code,
        displayName: body.displayName,
        moduleCode: body.moduleCode,
        kind: body.kind,
        channelId: body.channelId ?? null,
        capabilities: body.capabilities,
        creditCost: body.creditCost.toFixed(4),
        creditUnit: body.creditUnit,
        sort: body.sort,
        enabled: body.enabled,
      })
      .returning();

    return reply.code(201).send({ ok: true, model: inserted[0] });
  });

  app.patch('/api/admin/models/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = modelPatchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法', detail: parsed.error.issues });

    const body = parsed.data;
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (body.code !== undefined) patch.code = body.code;
    if (body.displayName !== undefined) patch.displayName = body.displayName;
    if (body.moduleCode !== undefined) patch.moduleCode = body.moduleCode;
    if (body.kind !== undefined) patch.kind = body.kind;
    if (body.channelId !== undefined) patch.channelId = body.channelId ?? null;
    if (body.capabilities !== undefined) patch.capabilities = body.capabilities;
    if (body.creditCost !== undefined) patch.creditCost = body.creditCost.toFixed(4);
    if (body.creditUnit !== undefined) patch.creditUnit = body.creditUnit;
    if (body.sort !== undefined) patch.sort = body.sort;
    if (body.enabled !== undefined) patch.enabled = body.enabled;

    const updated = await db.update(modelPresets).set(patch).where(eq(modelPresets.id, id)).returning();
    if (updated.length === 0) return reply.code(404).send({ error: '模型不存在' });
    return { ok: true, model: updated[0] };
  });

  app.delete('/api/admin/models/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const deleted = await db.delete(modelPresets).where(eq(modelPresets.id, id)).returning();
    if (deleted.length === 0) return reply.code(404).send({ error: '模型不存在' });
    return { ok: true, deleted: deleted.length };
  });

  /* ---------------- 轮询器 ---------------- */

  /** 手动触发一轮轮询。定时轮询已在跑，这个接口用于自测和排障。 */
  app.post('/api/admin/poller/run', async () => {
    const outcome = await pollOnce();
    return { ok: true, outcome };
  });
}
