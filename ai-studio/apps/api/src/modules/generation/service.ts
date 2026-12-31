/**
 * 生成任务服务：提交、计费、轮询、落盘、返还。
 *
 * 一次生成的完整生命周期：
 *   pending ──提交上游──> running ──轮询到成功──> succeeded（结算）
 *      │                     │
 *      └──提交失败───────────┴──轮询到失败/超时──> failed（返还预扣积分）
 *
 * 之所以把"提交"做成同步、把"等待结果"做成异步：
 * 上游出图通常 5~60 秒，出视频几分钟。同步等会占满连接且刷新即丢，
 * 因此任务落库 + 前端轮询，刷新页面也能恢复（这也是参考站的做法）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, count, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { config } from '../../config';
import { db } from '../../db/client';
import {
  assets,
  categories,
  generationTasks,
  modelPresets,
  providerChannels,
  type InputAsset,
  type OutputAsset,
} from '../../db/schema';
import { decryptSecret } from '../../lib/crypto';
import { getSetting } from '../../lib/settings';
import { holdCredits, refundCredits, settleCredits, toAmount } from './credits';
import {
  probeChannel,
  queryGeneration,
  submitGeneration,
  type GatewayChannel,
  type GenerationKind,
} from '../gateway/service';

/** 单实例内的 worker 标识，用于租约字段排查 */
const WORKER_ID = `api-${process.pid}`;

export interface CreateTaskInput {
  userId: string;
  moduleCode: string;
  categoryId?: string | null;
  modelCode: string;
  prompt: string;
  negativePrompt?: string | null;
  params?: Record<string, unknown>;
  inputAssets?: InputAsset[];
}

export interface CreateTaskResult {
  ok: boolean;
  taskId?: string;
  status?: string;
  error?: string;
  creditCost?: string;
}

/* ------------------------------------------------------------------ *
 * 计费
 * ------------------------------------------------------------------ */

type ModelRow = typeof modelPresets.$inferSelect;

/** 按模型的计费单位算出本次消耗。amount 可能是张数、秒数或 token 数。 */
export function computeCreditCost(model: ModelRow, params: Record<string, unknown>): number {
  const unitPrice = Number(model.creditCost) || 0;
  if (unitPrice <= 0) return 0;

  const count = Math.max(1, Number(params.count) || 1);
  const duration = Math.max(1, Number(params.durationSec) || 1);
  const tokens = Math.max(0, Number(params.tokens) || 0);

  switch (model.creditUnit) {
    case 'per_image':
      return unitPrice * count;
    case 'per_second':
      return unitPrice * duration;
    case 'per_1k_token':
      // 生成前无法预知 token 数，按预估量预扣，出结果后如需精算可在结算处调整
      return unitPrice * Math.max(1, tokens / 1000);
    case 'per_call':
    default:
      return unitPrice;
  }
}

/* ------------------------------------------------------------------ *
 * 渠道选择
 * ------------------------------------------------------------------ */

function toGatewayChannel(row: typeof providerChannels.$inferSelect): GatewayChannel {
  let apiKey: string | null = null;
  if (row.apiKeyEnc) {
    try {
      apiKey = decryptSecret(row.apiKeyEnc);
    } catch {
      // 密钥解不开（例如 CREDENTIAL_KEY 换过）不致命，但要留下痕迹
      apiKey = null;
    }
  }
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    apiKey,
    mapping: row.mapping ?? {},
    timeoutMs: row.timeoutMs,
  };
}

/** 按权重随机挑一个渠道；权重相同的常见情况就是均匀分布 */
function pickWeighted<T extends { weight: number }>(candidates: T[]): T {
  const total = candidates.reduce((sum, c) => sum + Math.max(1, c.weight), 0);
  let roll = Math.random() * total;
  for (const c of candidates) {
    roll -= Math.max(1, c.weight);
    if (roll <= 0) return c;
  }
  return candidates[candidates.length - 1] as T;
}

async function resolveChannel(model: ModelRow): Promise<typeof providerChannels.$inferSelect> {
  if (model.channelId) {
    const rows = await db
      .select()
      .from(providerChannels)
      .where(and(eq(providerChannels.id, model.channelId), eq(providerChannels.enabled, true)))
      .limit(1);
    if (rows[0]) return rows[0];
    throw new Error(`模型「${model.displayName}」绑定的渠道已停用或不存在，请在后台检查。`);
  }

  const all = await db.select().from(providerChannels).where(eq(providerChannels.enabled, true));
  const exact = all.filter((c) => (c.models ?? []).includes(model.code));
  if (exact.length > 0) return pickWeighted(exact);

  // 没写模型列表的渠道视为"通吃"，方便只配一个中转站时免去逐个登记模型名
  const catchAll = all.filter((c) => (c.models ?? []).length === 0);
  if (catchAll.length === 1) return catchAll[0] as typeof providerChannels.$inferSelect;

  throw new Error(
    `找不到可用渠道来运行模型「${model.code}」。请在后台新增渠道，或把 ${model.code} 加入某个渠道的模型列表。`,
  );
}

/* ------------------------------------------------------------------ *
 * 参数校验
 * ------------------------------------------------------------------ */

interface ValidationContext {
  sizeStep: number;
  minPixels: number;
  maxPixels: number;
  maxSide: number;
  minSide: number;
  maxCount: number;
  maxReference: number;
}

async function loadValidationContext(): Promise<ValidationContext> {
  const num = async (key: string, fallback: number) => {
    const v = await getSetting<number>(key, fallback);
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  return {
    sizeStep: await num('image.sizeStep', 16),
    minPixels: await num('image.minPixels', 655_360),
    maxPixels: await num('image.maxPixels', 8_294_400),
    maxSide: await num('image.maxSide', 3840),
    minSide: await num('image.minSide', 16),
    maxCount: await num('generation.maxCount', 4),
    maxReference: await num('generation.maxReferenceImages', 6),
  };
}

/** 校验并归一化输出尺寸。返回错误信息表示不合法。 */
export function validateImageSize(
  width: number,
  height: number,
  ctx: ValidationContext,
): { ok: true } | { ok: false; error: string } {
  const { sizeStep, minPixels, maxPixels, maxSide, minSide } = ctx;

  for (const [label, value] of [['宽', width], ['高', height]] as const) {
    if (!Number.isInteger(value) || value < minSide || value > maxSide) {
      return { ok: false, error: `${label}必须是 ${minSide}~${maxSide} 之间的整数` };
    }
    if (value % sizeStep !== 0) {
      return { ok: false, error: `${label}必须是 ${sizeStep} 的整数倍（当前 ${value}）` };
    }
  }

  const pixels = width * height;
  if (pixels < minPixels || pixels > maxPixels) {
    return {
      ok: false,
      error: `像素总数需在 ${minPixels.toLocaleString()} ~ ${maxPixels.toLocaleString()} 之间（当前 ${pixels.toLocaleString()}）`,
    };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * 产物落盘
 * ------------------------------------------------------------------ */

const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;

function extFromContentType(ct: string | null, fallback: string): string {
  if (!ct) return fallback;
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
  };
  const base = ct.split(';')[0]?.trim().toLowerCase() ?? '';
  return map[base] ?? fallback;
}

/**
 * 把上游产物转存到本地 /files/。
 *
 * 为什么必须做：中转站返回的 URL 往往几小时~几天就失效，
 * 直接存远端链接会导致用户"昨天的作品"变成裂图。
 * 下载失败时保留原链接（降级但可用），不因此判定任务失败。
 */
async function localizeAsset(asset: OutputAsset, taskId: string, index: number): Promise<OutputAsset> {
  if (!asset.url) return asset;

  const dir = path.join(config.storageDir, 'out', taskId);
  fs.mkdirSync(dir, { recursive: true });

  // data:image/png;base64,....
  if (asset.url.startsWith('data:')) {
    const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(asset.url);
    if (!match) return asset;
    const mime = match[1] ?? 'image/png';
    const isBase64 = Boolean(match[2]);
    const payload = match[3] ?? '';
    const buffer = isBase64 ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload), 'utf8');
    const ext = extFromContentType(mime, 'png');
    const file = path.join(dir, `${index}.${ext}`);
    fs.writeFileSync(file, buffer);
    return {
      ...asset,
      url: `${config.publicBaseUrl}/files/out/${taskId}/${index}.${ext}`,
      mimeType: asset.mimeType ?? mime,
    };
  }

  if (!/^https?:\/\//i.test(asset.url)) return asset; // 已经是本地相对路径

  try {
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) return asset;

    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > MAX_DOWNLOAD_BYTES) return asset;

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > MAX_DOWNLOAD_BYTES) return asset;

    const fallbackExt = asset.kind === 'video' ? 'mp4' : 'png';
    const ext = extFromContentType(response.headers.get('content-type'), fallbackExt);
    const file = path.join(dir, `${index}.${ext}`);
    fs.writeFileSync(file, buffer);

    return {
      ...asset,
      url: `${config.publicBaseUrl}/files/out/${taskId}/${index}.${ext}`,
      mimeType: response.headers.get('content-type') ?? asset.mimeType,
    };
  } catch {
    return asset; // 下载失败就保留远端链接
  }
}

/** 落盘 + 写入 assets 表，供"作品库"使用 */
async function persistOutputs(
  task: typeof generationTasks.$inferSelect,
  outputs: OutputAsset[],
): Promise<OutputAsset[]> {
  const localized: OutputAsset[] = [];
  for (let i = 0; i < outputs.length; i++) {
    localized.push(await localizeAsset(outputs[i] as OutputAsset, task.id, i));
  }

  for (const asset of localized) {
    await db.insert(assets).values({
      userId: task.userId,
      taskId: task.id,
      kind: asset.kind,
      source: 'generated',
      url: asset.url,
      storageKey: asset.url.includes('/files/') ? asset.url.split('/files/')[1] : null,
      mimeType: asset.mimeType ?? null,
      width: asset.width ?? null,
      height: asset.height ?? null,
      durationSec: asset.durationSec ?? null,
      meta: asset.text ? { text: asset.text } : {},
    });
  }
  return localized;
}

/* ------------------------------------------------------------------ *
 * 任务创建与提交
 * ------------------------------------------------------------------ */

export async function createTask(input: CreateTaskInput): Promise<CreateTaskResult> {
  const { userId, moduleCode, categoryId, modelCode, prompt } = input;

  if (!prompt || !prompt.trim()) return { ok: false, error: '创作描述不能为空' };

  // 并发上限：防止一个账号刷满上游配额（也避免用户误连点造成重复扣费）
  const maxConcurrent = await getSetting<number>('generation.maxConcurrentPerUser', 3);
  if (maxConcurrent > 0) {
    const active = await db
      .select({ n: count() })
      .from(generationTasks)
      .where(and(eq(generationTasks.userId, userId), inArray(generationTasks.status, ['pending', 'running'])));
    const activeCount = Number(active[0]?.n ?? 0);
    if (activeCount >= maxConcurrent) {
      return { ok: false, error: `同时进行的生成任务不能超过 ${maxConcurrent} 个，请等待现有任务完成后再试。` };
    }
  }

  const modelRows = await db
    .select()
    .from(modelPresets)
    .where(and(eq(modelPresets.code, modelCode), eq(modelPresets.enabled, true)))
    .limit(1);
  const model = modelRows[0];
  if (!model) return { ok: false, error: `模型「${modelCode}」不存在或未启用` };
  if (model.moduleCode !== moduleCode) {
    return { ok: false, error: `模型「${model.displayName}」不属于模块「${moduleCode}」` };
  }

  const kind = model.kind as GenerationKind;

  // 分类校验 + 提示词模板套用
  let finalPrompt = prompt.trim();
  if (categoryId) {
    const catRows = await db.select().from(categories).where(eq(categories.id, categoryId)).limit(1);
    const category = catRows[0];
    if (!category) return { ok: false, error: '分类不存在' };
    if (category.moduleCode !== moduleCode) return { ok: false, error: '分类与模块不匹配' };

    if (category.promptTemplate) {
      finalPrompt = category.promptTemplate.includes('{input}')
        ? category.promptTemplate.replace('{input}', finalPrompt)
        : `${finalPrompt}${category.promptTemplate}`;
    }
    const suffix = category.params?.promptSuffix;
    if (suffix) finalPrompt += suffix;
  }

  const params: Record<string, unknown> = { ...(input.params ?? {}) };
  const ctx = await loadValidationContext();

  if (kind === 'image') {
    const width = Number(params.width);
    const height = Number(params.height);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      const check = validateImageSize(width, height, ctx);
      if (!check.ok) return { ok: false, error: check.error };
    } else {
      params.width = 1024;
      params.height = 1024;
    }
    const count = Math.max(1, Math.min(Number(params.count) || 1, ctx.maxCount));
    params.count = count;
  }

  const inputAssets = input.inputAssets ?? [];
  if (inputAssets.length > ctx.maxReference) {
    return { ok: false, error: `参考图最多 ${ctx.maxReference} 张` };
  }

  const creditCost = computeCreditCost(model, params);

  // 先落任务（pending），再预扣积分 —— 顺序反过来的话，扣分成功但落库失败就会凭空少钱
  const taskId = crypto.randomUUID();
  await db.insert(generationTasks).values({
    id: taskId,
    userId,
    moduleCode,
    kind,
    categoryId: categoryId ?? null,
    modelCode: model.code,
    status: 'pending',
    prompt: finalPrompt,
    negativePrompt: input.negativePrompt ?? null,
    params,
    inputAssets,
    creditCost: toAmount(creditCost),
    creditState: 'none',
  });

  const hold = await holdCredits({
    userId,
    amount: creditCost,
    refType: 'generation_task',
    refId: taskId,
    remark: `提交「${model.displayName}」`,
  });

  if (!hold.ok) {
    await db
      .update(generationTasks)
      .set({ status: 'failed', error: hold.error ?? '积分不足', finishedAt: new Date(), updatedAt: new Date() })
      .where(eq(generationTasks.id, taskId));
    return { ok: false, taskId, error: hold.error ?? '积分不足', creditCost: toAmount(creditCost) };
  }

  await db
    .update(generationTasks)
    .set({ creditState: creditCost > 0 ? 'held' : 'none', updatedAt: new Date() })
    .where(eq(generationTasks.id, taskId));

  // 同步提交上游：拿到 jobId 就转为异步等待，拿到产物就直接完成
  let channel;
  try {
    channel = await resolveChannel(model);
  } catch (error) {
    await failTask(taskId, userId, creditCost, (error as Error).message);
    return { ok: false, taskId, error: (error as Error).message, creditCost: toAmount(creditCost) };
  }

  await db
    .update(generationTasks)
    .set({ channelId: channel.id, status: 'running', startedAt: new Date(), updatedAt: new Date() })
    .where(eq(generationTasks.id, taskId));

  const gatewayChannel = toGatewayChannel(channel);

  try {
    const submitted = await submitGeneration({
      channel: gatewayChannel,
      modelCode: model.code,
      kind,
      prompt: finalPrompt,
      negativePrompt: input.negativePrompt ?? null,
      params,
      inputAssets,
      capabilities: model.capabilities ?? {},
    });

    if (submitted.jobId) {
      await db
        .update(generationTasks)
        .set({
          providerJobId: submitted.jobId,
          providerRaw: submitted.raw as Record<string, unknown>,
          lastPolledAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(generationTasks.id, taskId));
      return { ok: true, taskId, status: 'running', creditCost: toAmount(creditCost) };
    }

    // 同步直出
    const taskRow = (await db.select().from(generationTasks).where(eq(generationTasks.id, taskId)).limit(1))[0];
    if (!taskRow) return { ok: false, taskId, error: '任务记录丢失' };

    const localized = await persistOutputs(taskRow, submitted.outputs ?? []);
    await db
      .update(generationTasks)
      .set({
        status: 'succeeded',
        progress: 100,
        outputAssets: localized,
        providerRaw: submitted.raw as Record<string, unknown>,
        // 必须把 held 改成 settled：否则任务明明成功，界面还显示"已预扣"，
        // 对账时也无法区分"已扣款待确认"和"已确认消费"。
        creditState: creditCost > 0 ? 'settled' : 'none',
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(generationTasks.id, taskId));

    await settleCredits({
      userId,
      amount: creditCost,
      refType: 'generation_task',
      refId: taskId,
      remark: '生成成功',
    });

    return { ok: true, taskId, status: 'succeeded', creditCost: toAmount(creditCost) };
  } catch (error) {
    const message = (error as Error).message;
    await failTask(taskId, userId, creditCost, message);
    return { ok: false, taskId, error: message, creditCost: toAmount(creditCost) };
  }
}

/** 统一失败处理：改状态 + 返还积分。creditState 保证只返还一次。 */
export async function failTask(taskId: string, userId: string, creditCost: number, message: string): Promise<void> {
  const rows = await db.select().from(generationTasks).where(eq(generationTasks.id, taskId)).limit(1);
  const task = rows[0];
  if (!task) return;
  if (task.status === 'succeeded' || task.creditState === 'refunded') return;

  await db
    .update(generationTasks)
    .set({
      status: 'failed',
      error: message.slice(0, 2000),
      creditState: task.creditState === 'held' ? 'refunded' : task.creditState,
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(generationTasks.id, taskId));

  if (task.creditState === 'held' && creditCost > 0) {
    await refundCredits({
      userId,
      amount: creditCost,
      refType: 'generation_task',
      refId: taskId,
      remark: `生成失败返还：${message.slice(0, 100)}`,
    });
  }
}

/* ------------------------------------------------------------------ *
 * 轮询
 * ------------------------------------------------------------------ */

export interface PollOutcome {
  processed: number;
  succeeded: number;
  failed: number;
}

/** 认领一个任务：靠 lease_version 条件更新，多实例下只有一个能成功 */
async function claimTask(id: string, version: number): Promise<boolean> {
  const claimed = await db
    .update(generationTasks)
    .set({
      leaseVersion: sql`${generationTasks.leaseVersion} + 1`,
      lockedAt: new Date(),
      lockedBy: WORKER_ID,
      updatedAt: new Date(),
    })
    .where(and(eq(generationTasks.id, id), eq(generationTasks.leaseVersion, version)))
    .returning();
  return claimed.length > 0;
}

async function pollOne(task: typeof generationTasks.$inferSelect): Promise<'succeeded' | 'failed' | 'pending' | 'skipped'> {
  if (!(await claimTask(task.id, task.leaseVersion))) return 'skipped';
  if (!task.providerJobId || !task.channelId) return 'skipped';

  const channelRows = await db.select().from(providerChannels).where(eq(providerChannels.id, task.channelId)).limit(1);
  const channel = channelRows[0];
  if (!channel) {
    await failTask(task.id, task.userId, Number(task.creditCost), '渠道已被删除，任务无法继续');
    return 'failed';
  }

  // 超时保护：上游卡住不回状态时，不能让任务永远 running。
  // 取「渠道超时」与「全局上限」中更小的那个，这样两者都是有效配置而不是摆设。
  const globalTimeoutMs = (await getSetting<number>('generation.taskTimeoutSec', 900)) * 1000;
  const effectiveTimeoutMs = Math.min(channel.timeoutMs, globalTimeoutMs);
  const startedAt = task.startedAt ?? task.createdAt;
  const elapsed = Date.now() - new Date(startedAt).getTime();
  if (elapsed > effectiveTimeoutMs) {
    await failTask(
      task.id,
      task.userId,
      Number(task.creditCost),
      `任务超时（超过 ${Math.round(effectiveTimeoutMs / 1000)} 秒未完成）`,
    );
    return 'failed';
  }

  try {
    const result = await queryGeneration({
      channel: toGatewayChannel(channel),
      kind: task.kind as GenerationKind,
      modelCode: task.modelCode,
      jobId: task.providerJobId,
      params: task.params ?? {},
      inputAssets: task.inputAssets ?? [],
    });

    if (result.state === 'succeeded') {
      const localized = await persistOutputs(task, result.outputs ?? []);
      await db
        .update(generationTasks)
        .set({
          status: 'succeeded',
          progress: 100,
          outputAssets: localized,
          providerRaw: result.raw as Record<string, unknown>,
          creditState: Number(task.creditCost) > 0 ? 'settled' : 'none',
          lastPolledAt: new Date(),
          finishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(generationTasks.id, task.id));

      await settleCredits({
        userId: task.userId,
        amount: Number(task.creditCost),
        refType: 'generation_task',
        refId: task.id,
        remark: '生成成功',
      });
      return 'succeeded';
    }

    if (result.state === 'failed') {
      await failTask(task.id, task.userId, Number(task.creditCost), result.error ?? '上游任务失败');
      return 'failed';
    }

    await db
      .update(generationTasks)
      .set({
        status: 'running',
        progress: result.progress ?? task.progress,
        providerRaw: result.raw as Record<string, unknown>,
        lastPolledAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(generationTasks.id, task.id));
    return 'pending';
  } catch (error) {
    // 单次查询失败不算任务失败（网络抖动），只记时间，下轮再试；超时保护会兜底
    await db
      .update(generationTasks)
      .set({ lastPolledAt: new Date(), providerRaw: { lastError: (error as Error).message }, updatedAt: new Date() })
      .where(eq(generationTasks.id, task.id));
    return 'pending';
  }
}

/** 扫一轮待处理任务 */
export async function pollOnce(limit = 20): Promise<PollOutcome> {
  const intervalSec = await getSetting<number>('generation.pollIntervalSec', 15);
  const dueBefore = new Date(Date.now() - intervalSec * 1000);

  const pending = await db
    .select()
    .from(generationTasks)
    .where(
      and(
        inArray(generationTasks.status, ['pending', 'running']),
        or(isNull(generationTasks.lastPolledAt), lt(generationTasks.lastPolledAt, dueBefore)),
      ),
    )
    .orderBy(generationTasks.createdAt)
    .limit(limit);

  const outcome: PollOutcome = { processed: 0, succeeded: 0, failed: 0 };
  for (const task of pending) {
    if (!task.providerJobId) {
      // 提交阶段崩了（进程重启），没有上游 id 就无从恢复
      if (Date.now() - new Date(task.createdAt).getTime() > 60_000) {
        await failTask(task.id, task.userId, Number(task.creditCost), '任务提交中断，未获得上游任务号');
        outcome.failed++;
      }
      continue;
    }
    const state = await pollOne(task);
    if (state === 'skipped') continue;
    outcome.processed++;
    if (state === 'succeeded') outcome.succeeded++;
    if (state === 'failed') outcome.failed++;
  }
  return outcome;
}

interface PollerHandle {
  stop: () => void;
  /** 立即跑一轮（自测与后台手动触发用） */
  runOnce: () => Promise<PollOutcome>;
}

let poller: PollerHandle | null = null;

export function startPoller(): PollerHandle {
  if (poller) return poller;

  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let running = false;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await pollOnce();
    } catch {
      // 轮询异常不能拖垮进程
    } finally {
      running = false;
    }
  };

  const intervalMs = 5000; // 扫描频率；单个任务实际被查询的间隔由 pollIntervalSec 控制
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  void tick();

  poller = {
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
      poller = null;
    },
    runOnce: () => pollOnce(),
  };
  return poller;
}

/* ------------------------------------------------------------------ *
 * 查询
 * ------------------------------------------------------------------ */

export interface TaskView {
  id: string;
  moduleCode: string;
  kind: string;
  categoryId: string | null;
  modelCode: string;
  status: string;
  progress: number;
  prompt: string | null;
  negativePrompt: string | null;
  params: Record<string, unknown>;
  inputAssets: InputAsset[];
  outputAssets: OutputAsset[];
  error: string | null;
  creditCost: string;
  creditState: string;
  createdAt: string;
  finishedAt: string | null;
}

function toView(row: typeof generationTasks.$inferSelect): TaskView {
  return {
    id: row.id,
    moduleCode: row.moduleCode,
    kind: row.kind,
    categoryId: row.categoryId,
    modelCode: row.modelCode,
    status: row.status,
    progress: row.progress,
    prompt: row.prompt,
    negativePrompt: row.negativePrompt,
    params: row.params ?? {},
    inputAssets: row.inputAssets ?? [],
    outputAssets: row.outputAssets ?? [],
    error: row.error,
    creditCost: row.creditCost,
    creditState: row.creditState,
    createdAt: new Date(row.createdAt).toISOString(),
    finishedAt: row.finishedAt ? new Date(row.finishedAt).toISOString() : null,
  };
}

export async function listTasks(args: {
  userId: string;
  moduleCode?: string;
  status?: string;
  limit?: number;
}): Promise<TaskView[]> {
  const conditions = [eq(generationTasks.userId, args.userId)];
  if (args.moduleCode) conditions.push(eq(generationTasks.moduleCode, args.moduleCode));
  if (args.status) conditions.push(eq(generationTasks.status, args.status));

  const rows = await db
    .select()
    .from(generationTasks)
    .where(and(...conditions))
    .orderBy(desc(generationTasks.createdAt))
    .limit(Math.min(args.limit ?? 30, 100));

  return rows.map(toView);
}

export async function getTask(userId: string, taskId: string): Promise<TaskView | null> {
  const rows = await db
    .select()
    .from(generationTasks)
    .where(and(eq(generationTasks.id, taskId), eq(generationTasks.userId, userId)))
    .limit(1);
  return rows[0] ? toView(rows[0]) : null;
}

export async function listAssets(args: { userId: string; kind?: string; limit?: number }) {
  const conditions = [eq(assets.userId, args.userId)];
  if (args.kind) conditions.push(eq(assets.kind, args.kind));

  return db
    .select()
    .from(assets)
    .where(and(...conditions))
    .orderBy(desc(assets.createdAt))
    .limit(Math.min(args.limit ?? 40, 100));
}

export async function cancelTask(userId: string, taskId: string): Promise<{ ok: boolean; error?: string }> {
  const rows = await db
    .select()
    .from(generationTasks)
    .where(and(eq(generationTasks.id, taskId), eq(generationTasks.userId, userId)))
    .limit(1);
  const task = rows[0];
  if (!task) return { ok: false, error: '任务不存在' };
  if (task.status === 'succeeded') return { ok: false, error: '任务已完成，无法取消' };
  if (task.status === 'failed' || task.status === 'canceled') return { ok: true };

  await db
    .update(generationTasks)
    .set({ status: 'canceled', finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(generationTasks.id, taskId));

  // 取消也返还：用户没拿到东西就不该扣分
  if (task.creditState === 'held' && Number(task.creditCost) > 0) {
    await db
      .update(generationTasks)
      .set({ creditState: 'refunded', updatedAt: new Date() })
      .where(eq(generationTasks.id, taskId));
    await refundCredits({
      userId,
      amount: Number(task.creditCost),
      refType: 'generation_task',
      refId: taskId,
      remark: '用户取消任务返还',
    });
  }

  return { ok: true };
}

export { probeChannel };
