/**
 * 模型网关：把"用户选的模型"翻译成"对某个上游渠道的一次 HTTP 调用"。
 *
 * 三种协议：
 * - openai：绝大多数第三方聚合/中转站兼容的形状（/v1/images/generations 等）
 * - gemini：Google 原生形状
 * - custom：连路径都自己配，适配完全不兼容的站点
 * - mock  ：内置离线渠道，不发网络请求，但同样走"提交→轮询→落盘"全流程，用于自测
 *
 * 关键设计：**同步与异步统一处理**。上游直接返回图片（同步）就当场出结果；
 * 返回任务 id（异步）就交给轮询器。调用方不需要区分。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config';
import type { ChannelMapping, InputAsset, ModelCapabilities, OutputAsset } from '../../db/schema';
import { httpJson, joinUrl } from './client';
import { asString, extractOutputs, firstByPaths, getByPath, interpolate } from './mapping';

export type GenerationKind = 'image' | 'text' | 'video';

/** 网关需要的渠道字段（与 provider_channels 表对应，故意只取用得到的列） */
export interface GatewayChannel {
  id: string;
  name: string;
  protocol: string;
  baseUrl: string;
  apiKey: string | null;
  mapping: ChannelMapping;
  timeoutMs: number;
}

export interface GatewaySubmitInput {
  channel: GatewayChannel;
  modelCode: string;
  kind: GenerationKind;
  prompt: string;
  negativePrompt?: string | null;
  params: Record<string, unknown>;
  inputAssets: InputAsset[];
  capabilities?: ModelCapabilities;
}

export interface GatewaySubmitResult {
  /** 有 jobId 表示异步任务；没有则表示上游已经同步返回了产物 */
  jobId?: string;
  outputs?: OutputAsset[];
  raw: unknown;
  requestUrl: string;
}

export interface GatewayQueryResult {
  state: 'pending' | 'running' | 'succeeded' | 'failed';
  progress?: number;
  outputs?: OutputAsset[];
  error?: string;
  raw: unknown;
}

/* ------------------------------------------------------------------ *
 * 默认字段路径 —— 覆盖常见聚合站的返回形状
 * ------------------------------------------------------------------ */

const JOB_ID_PATHS = [
  'id', 'task_id', 'taskId', 'job_id', 'jobId', 'request_id', 'requestId', 'prediction_id',
  'data.id', 'data.task_id', 'data.taskId', 'data.job_id', 'data.jobId', 'data.request_id',
  'output.task_id', 'result.task_id',
] as const;

const STATUS_PATHS = [
  'status', 'state', 'task_status', 'taskStatus',
  'data.status', 'data.state', 'data.task_status', 'data.taskStatus',
  'output.status', 'result.status',
] as const;

const RESULT_PATHS = [
  'data', 'data.images', 'data.output', 'data.outputs', 'data.result', 'data.results', 'data.data',
  'images', 'output', 'outputs', 'result', 'results', 'artifacts', 'videos', 'choices',
] as const;

const ERROR_PATHS = [
  'error', 'message', 'msg', 'detail', 'failure_reason', 'reason',
  'data.error', 'data.message', 'data.msg', 'data.detail', 'data.failure_reason',
  'output.error', 'result.error',
] as const;

const PROGRESS_PATHS = ['progress', 'percentage', 'percent', 'data.progress', 'data.percentage', 'output.progress'] as const;

const DEFAULT_SUCCESS = ['succeeded', 'success', 'completed', 'complete', 'done', 'finished', 'ok', 'ready', 'generated'];
const DEFAULT_FAILURE = ['failed', 'failure', 'error', 'canceled', 'cancelled', 'rejected', 'expired', 'timeout'];
const DEFAULT_PENDING = ['pending', 'queued', 'waiting', 'created', 'submitted', 'not_start'];
const DEFAULT_RUNNING = ['running', 'processing', 'in_progress', 'generating', 'inprogress'];

const norm = (v: string | undefined) => (v ?? '').trim().toLowerCase();

function matches(value: string | undefined, list: readonly string[]): boolean {
  const v = norm(value);
  if (!v) return false;
  return list.some((item) => norm(item) === v);
}

/* ------------------------------------------------------------------ *
 * 请求构造
 * ------------------------------------------------------------------ */

function authHeaders(channel: GatewayChannel): Record<string, string> {
  if (!channel.apiKey) return {};
  if (channel.protocol === 'gemini') return { 'x-goog-api-key': channel.apiKey };
  return { Authorization: `Bearer ${channel.apiKey}` };
}

/** 从参数里挑出上游可能认识的尺寸字段 */
function sizeOf(params: Record<string, unknown>): string | undefined {
  const w = Number(params.width);
  const h = Number(params.height);
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return `${w}x${h}`;
  return undefined;
}

function defaultCreatePath(kind: GenerationKind, protocol: string): string {
  if (protocol === 'gemini') return '/v1beta/models/{model}:generateContent';
  if (kind === 'text') return '/v1/chat/completions';
  if (kind === 'video') return '/v1/videos';
  return '/v1/images/generations';
}

function defaultQueryPath(kind: GenerationKind, protocol: string): string {
  if (protocol === 'gemini') return '/v1beta/models/{model}:generateContent';
  if (kind === 'video') return '/v1/videos/{id}';
  return `/v1/${kind === 'text' ? 'chat/completions' : 'images/generations'}/{id}`;
}

/** 若整个字符串就是一个占位符，保留原始类型；否则做普通字符串插值 */
const WHOLE_PLACEHOLDER = /^\{(\w+)\}$/;

function resolveTemplate(node: unknown, vars: Record<string, unknown>): unknown {
  if (typeof node === 'string') {
    const whole = WHOLE_PLACEHOLDER.exec(node.trim());
    if (whole) {
      const value = vars[whole[1] as string];
      return value === undefined || value === null ? undefined : value;
    }
    return node.replace(/\{(\w+)\}/g, (match, name: string) => {
      const value = vars[name];
      return value === undefined || value === null ? match : String(value);
    });
  }
  if (Array.isArray(node)) {
    return node.map((item) => resolveTemplate(item, vars)).filter((item) => item !== undefined);
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const resolved = resolveTemplate(value, vars);
      if (resolved !== undefined) out[key] = resolved;
    }
    return out;
  }
  return node;
}

/** 把 `{requestId}` 之类占位符替换进请求头，用于需要幂等键的上游 */
function resolveHeaders(headers: Record<string, string> | undefined, vars: Record<string, string>): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) out[key] = interpolate(value, vars);
  return out;
}

/** 构造"创建任务"的请求体。各家差异用 bodyTemplate / extraBody 兜底。 */
function buildCreateBody(input: GatewaySubmitInput, requestId: string): Record<string, unknown> {
  const { kind, prompt, modelCode, params, negativePrompt, inputAssets } = input;
  const mapping = effectiveMapping(input.channel, kind);

  const vars: Record<string, unknown> = {
    model: modelCode,
    prompt,
    negativePrompt: negativePrompt ?? '',
    width: params.width,
    height: params.height,
    duration: params.durationSec,
    durationSec: params.durationSec,
    aspectRatio: params.aspectRatio,
    resolution: params.resolution,
    quality: params.quality,
    count: params.count,
    requestId,
  };

  const body: Record<string, unknown> = { model: modelCode };

  if (kind === 'text') {
    const messages: Array<Record<string, unknown>> = [];
    if (params.systemPrompt) messages.push({ role: 'system', content: String(params.systemPrompt) });
    messages.push({ role: 'user', content: prompt });
    body.messages = messages;
    if (params.temperature !== undefined) body.temperature = Number(params.temperature);
    if (params.maxTokens !== undefined) body.max_tokens = Number(params.maxTokens);
  } else {
    body.prompt = prompt;
    if (negativePrompt) body.negative_prompt = negativePrompt;

    const size = sizeOf(params);
    if (size) body.size = size;
    if (params.aspectRatio) body.aspect_ratio = params.aspectRatio;
    if (params.resolution) body.resolution = params.resolution;
    if (params.durationSec !== undefined) body.duration = Number(params.durationSec);
    if (params.quality) body.quality = params.quality;
    if (kind === 'image') {
      const count = Math.max(1, Math.min(Number(params.count) || 1, input.capabilities?.maxCount ?? 4));
      body.n = count;
      body.response_format = 'url';
    }
  }

  // 参考图：以 URL 形式传给上游（支持图生图/图生视频的站点通用写法）
  if (inputAssets.length > 0) {
    const urls = inputAssets.map((a) => a.url);
    const firstFrame = inputAssets.find((a) => a.role === 'first_frame');
    if (kind === 'video' && firstFrame) {
      body.image = firstFrame.url;
      const last = inputAssets.find((a) => a.role === 'last_frame');
      if (last) body.tail_image = last.url;
    } else if (kind === 'image') {
      body.image = urls.length === 1 ? urls[0] : urls;
    } else {
      body.images = urls;
    }
  }

  // bodyTemplate 存在时完全接管请求体（上游不是 OpenAI 形状时用）
  if (mapping.bodyTemplate && Object.keys(mapping.bodyTemplate).length > 0) {
    return resolveTemplate(mapping.bodyTemplate, vars) as Record<string, unknown>;
  }

  return { ...body, ...(mapping.extraBody ?? {}) };
}

/**
 * 取出对当前产物类型生效的映射。
 * 渠道级字段先铺底，再让 byKind[kind] 覆盖——这样同一渠道可以同时伺候
 * "文案走 OpenAI 形状、视频走火山方舟形状"这类组合。
 */
function effectiveMapping(channel: GatewayChannel, kind: GenerationKind): ChannelMapping {
  const base = channel.mapping ?? {};
  const override = base.byKind?.[kind];
  if (!override) return base;
  const { byKind: _ignored, ...rest } = base;
  return { ...rest, ...override };
}

/* ------------------------------------------------------------------ *
 * mock 渠道：离线自测用，不产生任何网络请求
 * ------------------------------------------------------------------ */

interface MockJob {
  kind: GenerationKind;
  readyAt: number;
  prompt: string;
  params: Record<string, unknown>;
}

const mockJobs = new Map<string, MockJob>();

/** 生成一张可被浏览器直接渲染的 SVG，避免为自测引入图像编码库 */
function writeMockSvg(jobId: string, prompt: string, params: Record<string, unknown>): string {
  const dir = path.join(config.storageDir, 'mock');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${jobId}.svg`);

  const w = Number(params.width) || 1024;
  const h = Number(params.height) || 1024;
  const hue = crypto.createHash('md5').update(jobId).digest()[0] ?? 200;
  const text = prompt.slice(0, 40).replace(/[<>&]/g, '');
  const fontSize = Math.max(14, Math.round(Math.min(w, h) / 22));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="hsl(${hue},70%,62%)"/>
    <stop offset="100%" stop-color="hsl(${(hue + 60) % 360},70%,42%)"/>
  </linearGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <text x="50%" y="46%" text-anchor="middle" fill="#fff" font-family="sans-serif"
        font-size="${fontSize}" font-weight="600">MOCK 渠道</text>
  <text x="50%" y="46%" dy="${fontSize * 1.6}" text-anchor="middle" fill="#ffffffdd"
        font-family="sans-serif" font-size="${fontSize * 0.62}">${text}</text>
  <text x="50%" y="${h - fontSize}" text-anchor="middle" fill="#ffffffaa"
        font-family="monospace" font-size="${fontSize * 0.5}">${w}×${h} · ${jobId}</text>
</svg>`;

  fs.writeFileSync(file, svg, 'utf8');
  return `${config.publicBaseUrl}/files/mock/${jobId}.svg`;
}

function mockSubmit(input: GatewaySubmitInput): GatewaySubmitResult {
  const { kind, prompt, params } = input;

  if (kind === 'text') {
    // 文案走同步返回，便于验证"同步直出"这条路径
    const style = String(params.style ?? '通用');
    const text = [
      `【MOCK 渠道 · 未调用真实模型】`,
      ``,
      `主题：${prompt}`,
      `风格：${style}`,
      ``,
      `这是内置自测渠道生成的占位文案。它证明「提交 → 计费 → 落库 → 展示」整条链路可用，`,
      `但内容本身没有经过任何模型推理。请在后台把渠道换成真实的聚合站地址与密钥。`,
    ].join('\n');

    return {
      outputs: [{ kind: 'text', url: '', text }],
      raw: { mock: true, sync: true },
      requestUrl: 'mock://text',
    };
  }

  if (kind === 'video') {
    // 不伪造视频文件：明确报错，同时顺带验证"失败返还积分"这条路径
    throw new Error('MOCK 渠道不产出视频文件（不伪造结果）。请在后台配置真实的视频渠道后重试。');
  }

  const jobId = `mock-${crypto.randomUUID()}`;
  mockJobs.set(jobId, { kind, readyAt: Date.now() + 2500, prompt, params });
  return { jobId, raw: { mock: true, task_id: jobId, status: 'pending' }, requestUrl: 'mock://image' };
}

function mockQuery(jobId: string): GatewayQueryResult {
  const job = mockJobs.get(jobId);
  if (!job) {
    return { state: 'failed', error: `MOCK 任务 ${jobId} 不存在（进程重启后内存态会丢失）`, raw: { mock: true } };
  }
  if (Date.now() < job.readyAt) {
    const total = 2500;
    const left = job.readyAt - Date.now();
    return { state: 'running', progress: Math.max(5, Math.round((1 - left / total) * 90)), raw: { mock: true, status: 'running' } };
  }

  const url = writeMockSvg(jobId, job.prompt, job.params);
  mockJobs.delete(jobId);
  return {
    state: 'succeeded',
    progress: 100,
    outputs: [
      {
        kind: 'image',
        url,
        width: Number(job.params.width) || undefined,
        height: Number(job.params.height) || undefined,
        mimeType: 'image/svg+xml',
      },
    ],
    raw: { mock: true, status: 'succeeded', url },
  };
}

/* ------------------------------------------------------------------ *
 * 对外接口
 * ------------------------------------------------------------------ */

export async function submitGeneration(input: GatewaySubmitInput): Promise<GatewaySubmitResult> {
  const { channel, kind, modelCode, params } = input;

  if (channel.protocol === 'mock') return mockSubmit(input);

  const mapping = effectiveMapping(channel, kind);
  const template = mapping.createPath ?? defaultCreatePath(kind, channel.protocol);
  // 每次请求一个全新的幂等键：有些上游（如火山方舟）强制要求，且必须逐次不同，
  // 否则第二次生成会被上游当成重复请求直接返回上一次的任务。
  const requestId = crypto.randomUUID();
  const url = joinUrl(channel.baseUrl, interpolate(template, { model: modelCode, requestId }));
  const body = buildCreateBody(input, requestId);

  const result = await httpJson(url, {
    method: 'POST',
    headers: { ...authHeaders(channel), ...resolveHeaders(mapping.createHeaders, { requestId }) },
    body,
    timeoutMs: channel.timeoutMs,
    retries: 1,
  });

  if (!result.ok) {
    const detail = asString(firstByPaths(result.json, ERROR_PATHS)) ?? result.text.slice(0, 400) ?? '';
    throw new Error(`上游返回 HTTP ${result.status}${detail ? `：${detail}` : ''}`);
  }

  /**
   * 判定同步还是异步，顺序很关键：
   * **必须先找产物**。OpenAI 的 chat 响应带 `id`（chatcmpl-xxx），图片响应也常带 `id`，
   * 若先看 id 就会把已经出好的结果误判成异步任务，任务会卡在 running 直到超时。
   * 只有在"没找到任何产物"时，才把 id 当作上游任务号。
   */
  const picked = mapping.resultPath
    ? getByPath(result.json, mapping.resultPath)
    : firstByPaths(result.json, RESULT_PATHS);

  if (picked !== undefined) {
    const outputs = extractOutputs(picked, { kind });
    if (outputs.length > 0) return { outputs, raw: result.json, requestUrl: url };
  }

  const jobId = asString(firstByPaths(result.json, mapping.jobIdPath ? [mapping.jobIdPath] : JOB_ID_PATHS));
  if (jobId) return { jobId, raw: result.json, requestUrl: url };

  // 既没命中约定的产物路径、也没有任务号：整体扫描一次兜底
  const fallback = extractOutputs(result.json, { kind });
  if (fallback.length > 0) return { outputs: fallback, raw: result.json, requestUrl: url };

  throw new Error(`上游既未返回任务 id 也未返回产物，原始响应：${result.text.slice(0, 400)}`);
}

export async function queryGeneration(args: {
  channel: GatewayChannel;
  kind: GenerationKind;
  modelCode: string;
  jobId: string;
  params: Record<string, unknown>;
  inputAssets?: InputAsset[];
}): Promise<GatewayQueryResult> {
  const { channel, kind, modelCode, jobId } = args;

  if (channel.protocol === 'mock') return mockQuery(jobId);

  const mapping = effectiveMapping(channel, kind);
  const template = mapping.queryPath ?? defaultQueryPath(kind, channel.protocol);
  const url = joinUrl(channel.baseUrl, interpolate(template, { id: jobId, model: modelCode }));

  const result = await httpJson(url, {
    method: 'GET',
    headers: { ...authHeaders(channel), ...resolveHeaders(mapping.queryHeaders, { requestId: crypto.randomUUID() }) },
    timeoutMs: Math.min(channel.timeoutMs, 60_000),
    retries: 1,
  });

  if (!result.ok) {
    const detail = asString(firstByPaths(result.json, ERROR_PATHS)) ?? result.text.slice(0, 300) ?? '';
    return { state: 'failed', error: `查询上游失败 HTTP ${result.status}${detail ? `：${detail}` : ''}`, raw: result.json };
  }

  const rawStatus = asString(firstByPaths(result.json, mapping.statusPath ? [mapping.statusPath] : STATUS_PATHS));
  const success = mapping.successValues ?? DEFAULT_SUCCESS;
  const failure = mapping.failureValues ?? DEFAULT_FAILURE;

  if (matches(rawStatus, failure)) {
    const detail = asString(firstByPaths(result.json, mapping.errorPath ? [mapping.errorPath] : ERROR_PATHS));
    return { state: 'failed', error: detail ?? `上游任务失败（status=${rawStatus ?? '未知'}）`, raw: result.json };
  }

  const progressRaw = Number(getByPath(result.json, PROGRESS_PATHS[0]) ?? firstByPaths(result.json, PROGRESS_PATHS));
  let progress: number | undefined;
  if (Number.isFinite(progressRaw)) {
    progress = progressRaw <= 1 && progressRaw > 0 ? Math.round(progressRaw * 100) : Math.round(progressRaw);
    progress = Math.max(0, Math.min(100, progress));
  }

  const picked = mapping.resultPath ? getByPath(result.json, mapping.resultPath) : firstByPaths(result.json, RESULT_PATHS);
  const outputs = extractOutputs(picked ?? result.json, { kind });
  const hasOutputs = outputs.length > 0;

  if (matches(rawStatus, success) || (!rawStatus && hasOutputs)) {
    if (!hasOutputs) {
      return { state: 'failed', error: '上游标记成功但未返回可用产物', raw: result.json };
    }
    return { state: 'succeeded', progress: 100, outputs, raw: result.json };
  }

  // 状态未知但有产物，按成功处理（不少中转站不回状态字段）
  if (hasOutputs && !matches(rawStatus, DEFAULT_PENDING) && !matches(rawStatus, DEFAULT_RUNNING)) {
    return { state: 'succeeded', progress: 100, outputs, raw: result.json };
  }

  const running = matches(rawStatus, DEFAULT_RUNNING) || (progress ?? 0) > 0;
  return { state: running ? 'running' : 'pending', progress, raw: result.json };
}

export interface ChannelProbeResult {
  ok: boolean;
  detail: string;
  /**
   * 上游 /v1/models 返回的模型名列表。
   * 后台据此让用户"照着选"，避免手打模型名打错——模型 code 必须与上游逐字一致，
   * 填错时上游通常只回一句很模糊的报错，排查成本很高。
   */
  models: string[];
}

/** 供后台"测试连接"用：验证 baseUrl 可达与鉴权是否通过，并带回可选模型列表 */
export async function probeChannel(channel: GatewayChannel): Promise<ChannelProbeResult> {
  if (channel.protocol === 'mock') {
    return { ok: true, detail: 'MOCK 渠道无需网络，可直接用于自测。', models: [] };
  }
  const url = joinUrl(channel.baseUrl, '/v1/models');
  try {
    const result = await httpJson(url, {
      method: 'GET',
      headers: authHeaders(channel),
      timeoutMs: 15_000,
    });

    if (!result.ok) {
      return {
        ok: false,
        detail: `HTTP ${result.status}：${asString(firstByPaths(result.json, ERROR_PATHS)) ?? result.text.slice(0, 200)}`,
        models: [],
      };
    }

    const raw = getByPath(result.json, 'data');
    const models = Array.isArray(raw)
      ? raw
          .map((item) =>
            typeof item === 'string' ? item : ((item as Record<string, unknown>)?.id as unknown),
          )
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];

    return {
      ok: true,
      detail: models.length ? `连接成功，上游返回 ${models.length} 个模型。` : '连接成功，但上游未返回模型列表。',
      models,
    };
  } catch (error) {
    return { ok: false, detail: (error as Error).message, models: [] };
  }
}
