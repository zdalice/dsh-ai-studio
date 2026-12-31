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
 *
 * 移植说明（TS → 纯 ESM JavaScript）：
 * 1. 原文件顶部 `import fs` / `import path` / `import { config }` 已删除；纯类型
 *    （GenerationKind / GatewayChannel / ... / ChannelProbeResult）内联为 JSDoc typedef。
 * 2. 唯一的行为改造在 mock 渠道的产物落点：原来的 `writeMockSvg` 会往
 *    `config.storageDir` 写 SVG 并返回 `publicBaseUrl` 下的静态链接，插件没有这套东西。
 *    现在保留一个只返回 SVG 字符串的 `buildMockSvg`，落点交给可注入的 `mockAssetSink`，
 *    默认编码成 data URL，因此不依赖任何文件系统也能工作。
 */
import crypto from 'node:crypto';
import { httpBinary, httpJson, joinUrl } from './client.js';
import { asString, extractOutputs, firstByPaths, getByPath, interpolate } from './mapping.js';

/** @typedef {'image'|'text'|'video'} GenerationKind */

/**
 * 产物资产。原先是从 `../../db/schema` 导入的 `OutputAsset` 类型，内联为 typedef。
 * @typedef {object} OutputAsset
 * @property {'image'|'video'|'text'} kind
 * @property {string} url
 * @property {number} [width]
 * @property {number} [height]
 * @property {number} [durationSec]
 * @property {string} [mimeType]
 * @property {string} [text] 文案类任务的纯文本结果
 */

/**
 * 输入素材引用。原先是从 `../../db/schema` 导入的 `InputAsset` 类型。
 * @typedef {object} InputAsset
 * @property {'image'|'video'|'audio'} kind
 * @property {string} url
 * @property {'reference'|'first_frame'|'last_frame'|'mask'} [role] 用途：参考图 / 首帧 / 尾帧 / 蒙版
 */

/**
 * 上游渠道的字段映射：用于适配各家第三方聚合/中转站的协议差异。
 * 原先是从 `../../db/schema` 导入的 `ChannelMapping` 类型。
 * @typedef {object} ChannelMapping
 * @property {string} [createPath] 创建任务的路径，默认按 protocol 推导，例如 /images/generations、/videos
 * 支持占位符：{model} {requestId} {prompt} {promptRaw} {seed} {width} {height} {size} {count} {duration}
 * 其中 `{prompt}` 已做 URL 编码（提示词要放进路径时用），`{promptRaw}` 是原文。
 * @property {'GET'|'POST'} [createMethod] 创建任务用的 HTTP 方法，默认 POST。
 * 有些免费上游是「GET 一个地址就把图吐出来」，这时配合 createPath 与 binaryOutput 用。
 * @property {boolean} [binaryOutput] 上游不返回 JSON，而是把产物本身当响应体（如 JPEG）。
 * 打开后不再解析响应体，直接把字节转成 data URL 交给 Host 落盘。
 * @property {boolean} [noAuth] 该渠道不需要密钥（免密钥的公共接口）。
 * 打开后即使凭证库里没有密钥也允许提交，并且不发送鉴权头。
 * @property {string} [queryPath] 查询任务状态的路径模板，支持 {id} 占位，例如 /videos/{id}
 * @property {string} [jobIdPath] 从上游响应中提取任务 id 的字段路径，例如 data.task_id
 * @property {string} [statusPath] 从上游响应中提取状态的字段路径
 * @property {string} [resultPath] 从上游响应中提取产物的字段路径（数组或字符串），例如 data.images
 * @property {string} [errorPath] 从上游响应中提取错误信息的字段路径
 * @property {string[]} [successValues] 上游表示"成功"的状态值集合
 * @property {string[]} [failureValues] 上游表示"失败"的状态值集合
 * @property {Record<string, unknown>} [extraBody] 额外的固定请求字段，直接合并进请求体
 * @property {Record<string, unknown>} [bodyTemplate] 完全自定义请求体结构，用于上游不是 OpenAI 形状的情况（如火山方舟的视频接口）。
 * 字符串值支持占位符：{model} {prompt} {negativePrompt} {width} {height}
 * {duration} {aspectRatio} {resolution} {count} {requestId}
 * 若某个字符串**整体**就是一个占位符，会保留其原始类型（数字仍是数字）。
 * @property {Record<string, string>} [createHeaders] 创建请求的额外/覆盖请求头（鉴权方式各异的站点用得上）
 * @property {Record<string, string>} [queryHeaders] 查询请求的额外/覆盖请求头
 * @property {{image?: ChannelMapping, text?: ChannelMapping, video?: ChannelMapping}} [byKind] 按产物类型覆盖上面的字段。
 *
 * 现实中很常见：同一家聚合站的**文案**是 OpenAI 形状、**视频**却是火山方舟等原生形状，
 * 但 baseUrl 与密钥完全相同。没有这个覆盖，用户就得为同一家站建两个渠道、把密钥贴两遍。
 */

/**
 * 模型能力描述：前端据此渲染参数面板。
 * 原先是从 `../../db/schema` 导入的 `ModelCapabilities` 类型。
 * @typedef {object} ModelCapabilities
 * @property {string[]} [sizes] 支持的尺寸，格式 "1024x1024"
 * @property {string[]} [aspectRatios] 支持的比例，格式 "16:9"
 * @property {string[]} [resolutions] 支持的分辨率档位，视频用，如 ["720p", "1080p"]
 * @property {string[]} [qualities] 支持的质量档位
 * @property {number[]} [durations] 视频时长档位（秒）
 * @property {number} [maxCount] 单次最多生成张数
 * @property {boolean} [supportsReference] 是否支持参考图
 * @property {boolean} [supportsMask] 是否支持蒙版（局部重绘）
 * @property {string} [defaultSize] 默认值
 * @property {string} [defaultAspectRatio] 默认比例
 * @property {string} [defaultResolution] 默认分辨率
 * @property {number} [defaultDuration] 默认时长
 */

/**
 * 网关需要的渠道字段（与 provider_channels 表对应，故意只取用得到的列）
 * @typedef {object} GatewayChannel
 * @property {string} id
 * @property {string} name
 * @property {string} protocol
 * @property {string} baseUrl
 * @property {string|null} apiKey
 * @property {ChannelMapping} mapping
 * @property {number} timeoutMs
 */

/**
 * @typedef {object} GatewaySubmitInput
 * @property {GatewayChannel} channel
 * @property {string} modelCode
 * @property {GenerationKind} kind
 * @property {string} prompt
 * @property {string|null} [negativePrompt]
 * @property {Record<string, unknown>} params
 * @property {InputAsset[]} inputAssets
 * @property {ModelCapabilities} [capabilities]
 */

/**
 * @typedef {object} GatewaySubmitResult
 * @property {string} [jobId] 有 jobId 表示异步任务；没有则表示上游已经同步返回了产物
 * @property {OutputAsset[]} [outputs]
 * @property {unknown} raw
 * @property {string} requestUrl
 */

/**
 * @typedef {object} GatewayQueryResult
 * @property {'pending'|'running'|'succeeded'|'failed'} state
 * @property {number} [progress]
 * @property {OutputAsset[]} [outputs]
 * @property {string} [error]
 * @property {unknown} raw
 */

/* ------------------------------------------------------------------ *
 * 默认字段路径 —— 覆盖常见聚合站的返回形状
 * ------------------------------------------------------------------ */

const JOB_ID_PATHS = [
  'id', 'task_id', 'taskId', 'job_id', 'jobId', 'request_id', 'requestId', 'prediction_id',
  'data.id', 'data.task_id', 'data.taskId', 'data.job_id', 'data.jobId', 'data.request_id',
  'output.task_id', 'result.task_id',
];

const STATUS_PATHS = [
  'status', 'state', 'task_status', 'taskStatus',
  'data.status', 'data.state', 'data.task_status', 'data.taskStatus',
  'output.status', 'result.status',
];

const RESULT_PATHS = [
  'data', 'data.images', 'data.output', 'data.outputs', 'data.result', 'data.results', 'data.data',
  'images', 'output', 'outputs', 'result', 'results', 'artifacts', 'videos', 'choices',
];

const ERROR_PATHS = [
  'error', 'message', 'msg', 'detail', 'failure_reason', 'reason',
  'data.error', 'data.message', 'data.msg', 'data.detail', 'data.failure_reason',
  'output.error', 'result.error',
];

const PROGRESS_PATHS = ['progress', 'percentage', 'percent', 'data.progress', 'data.percentage', 'output.progress'];

const DEFAULT_SUCCESS = ['succeeded', 'success', 'completed', 'complete', 'done', 'finished', 'ok', 'ready', 'generated'];
const DEFAULT_FAILURE = ['failed', 'failure', 'error', 'canceled', 'cancelled', 'rejected', 'expired', 'timeout'];
const DEFAULT_PENDING = ['pending', 'queued', 'waiting', 'created', 'submitted', 'not_start'];
const DEFAULT_RUNNING = ['running', 'processing', 'in_progress', 'generating', 'inprogress'];

/** @param {string|undefined} v */
const norm = (v) => (v ?? '').trim().toLowerCase();

/**
 * @param {string|undefined} value
 * @param {readonly string[]} list
 * @returns {boolean}
 */
function matches(value, list) {
  const v = norm(value);
  if (!v) return false;
  return list.some((item) => norm(item) === v);
}

/* ------------------------------------------------------------------ *
 * 请求构造
 * ------------------------------------------------------------------ */

/**
 * @param {GatewayChannel} channel
 * @returns {Record<string, string>}
 */
function authHeaders(channel) {
  if (!channel.apiKey) return {};
  if (channel.protocol === 'gemini') return { 'x-goog-api-key': channel.apiKey };
  return { Authorization: `Bearer ${channel.apiKey}` };
}

/**
 * 从参数里挑出上游可能认识的尺寸字段
 * @param {Record<string, unknown>} params
 * @returns {string|undefined}
 */
function sizeOf(params) {
  const w = Number(params.width);
  const h = Number(params.height);
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return `${w}x${h}`;
  return undefined;
}

/** 响应头/请求头里是否已有某个名字（大小写不敏感） */
function hasHeader(headers, name) {
  const want = name.toLowerCase();
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === want);
}

/**
 * @param {GenerationKind} kind
 * @param {string} protocol
 * @returns {string}
 */
function defaultCreatePath(kind, protocol) {
  if (protocol === 'gemini') return '/v1beta/models/{model}:generateContent';
  if (kind === 'text') return '/v1/chat/completions';
  if (kind === 'video') return '/v1/videos';
  return '/v1/images/generations';
}

/**
 * @param {GenerationKind} kind
 * @param {string} protocol
 * @returns {string}
 */
function defaultQueryPath(kind, protocol) {
  if (protocol === 'gemini') return '/v1beta/models/{model}:generateContent';
  if (kind === 'video') return '/v1/videos/{id}';
  return `/v1/${kind === 'text' ? 'chat/completions' : 'images/generations'}/{id}`;
}

/** 若整个字符串就是一个占位符，保留原始类型；否则做普通字符串插值 */
const WHOLE_PLACEHOLDER = /^\{(\w+)\}$/;

/**
 * URL 模板可用的变量。
 *
 * 为什么要有 `prompt` 与 `promptRaw` 两个：有些上游把提示词放在**路径**里
 * （Pollinations 的 `/prompt/{提示词}`），路径段必须 URL 编码；
 * 而作为查询参数自己拼的时候又可能想用原文。两个都给，由模板决定用哪个。
 * `seed` 每次随机：否则同一个提示词会被上游缓存成同一张图。
 *
 * @param {any} input submitGeneration 的入参
 * @param {string} requestId
 * @returns {Record<string, string|number>}
 */
function buildUrlVars(input, requestId) {
  const params = input.params ?? {};
  return {
    model: input.modelCode,
    requestId,
    prompt: encodeURIComponent(String(input.prompt ?? '')),
    promptRaw: String(input.prompt ?? ''),
    seed: Math.floor(Math.random() * 1_000_000),
    width: Number.isFinite(Number(params.width)) ? Number(params.width) : '',
    height: Number.isFinite(Number(params.height)) ? Number(params.height) : '',
    size: sizeOf(params) ?? '',
    count: Number(params.count) || 1,
    duration: Number.isFinite(Number(params.durationSec)) ? Number(params.durationSec) : '',
  };
}

/**
 * @param {unknown} node
 * @param {Record<string, unknown>} vars
 * @returns {unknown}
 */
function resolveTemplate(node, vars) {
  if (typeof node === 'string') {
    const whole = WHOLE_PLACEHOLDER.exec(node.trim());
    if (whole) {
      const value = vars[whole[1]];
      return value === undefined || value === null ? undefined : value;
    }
    return node.replace(/\{(\w+)\}/g, (match, name) => {
      const value = vars[name];
      return value === undefined || value === null ? match : String(value);
    });
  }
  if (Array.isArray(node)) {
    return node.map((item) => resolveTemplate(item, vars)).filter((item) => item !== undefined);
  }
  if (node && typeof node === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      const resolved = resolveTemplate(value, vars);
      if (resolved !== undefined) out[key] = resolved;
    }
    return out;
  }
  return node;
}

/**
 * 把 `{requestId}` 之类占位符替换进请求头，用于需要幂等键的上游
 * @param {Record<string, string>|undefined} headers
 * @param {Record<string, string>} vars
 * @returns {Record<string, string>}
 */
function resolveHeaders(headers, vars) {
  if (!headers) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, value] of Object.entries(headers)) out[key] = interpolate(value, vars);
  return out;
}

/**
 * 构造"创建任务"的请求体。各家差异用 bodyTemplate / extraBody 兜底。
 * @param {GatewaySubmitInput} input
 * @param {string} requestId
 * @returns {Record<string, unknown>}
 */
function buildCreateBody(input, requestId) {
  const { kind, prompt, modelCode, params, negativePrompt, inputAssets } = input;
  const mapping = effectiveMapping(input.channel, kind);

  /** @type {Record<string, unknown>} */
  const vars = {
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

  /** @type {Record<string, unknown>} */
  const body = { model: modelCode };

  if (kind === 'text') {
    /** @type {Array<Record<string, unknown>>} */
    const messages = [];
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
    if (kind === 'video') {
      /**
       * 视频时长要传两份：`duration` 数值 + `seconds` **字符串**。
       * 实测这个中转站的视频结构（Go 的 soraVideoRequest）里 `seconds` 是 string，
       * 传数字会被 400 拒绝（`cannot unmarshal number ... of type string`），
       * 而它校验时报的字段名却叫 duration——两个都给它，两边都满足。
       * 时长缺省 5 秒：上游要求必填（4~15 秒区间因模型而异）。
       */
      const seconds = Number.isFinite(Number(params.durationSec)) && Number(params.durationSec) > 0
        ? Math.round(Number(params.durationSec))
        : 5;
      body.duration = seconds;
      body.seconds = String(seconds);
    }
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
    return /** @type {Record<string, unknown>} */ (resolveTemplate(mapping.bodyTemplate, vars));
  }

  return { ...body, ...(mapping.extraBody ?? {}) };
}

/**
 * 取出对当前产物类型生效的映射。
 * 渠道级字段先铺底，再让 byKind[kind] 覆盖——这样同一渠道可以同时伺候
 * "文案走 OpenAI 形状、视频走火山方舟形状"这类组合。
 *
 * 注：源文件里它是模块内私有函数，这里按插件需要导出。
 * @param {GatewayChannel} channel
 * @param {GenerationKind} kind
 * @returns {ChannelMapping}
 */
export function effectiveMapping(channel, kind) {
  const base = channel.mapping ?? {};
  const override = base.byKind?.[kind];
  if (!override) return base;
  const { byKind: _ignored, ...rest } = base;
  return { ...rest, ...override };
}

/* ------------------------------------------------------------------ *
 * mock 渠道：离线自测用，不产生任何网络请求
 * ------------------------------------------------------------------ */

/**
 * @typedef {object} MockJob
 * @property {GenerationKind} kind
 * @property {number} readyAt
 * @property {string} prompt
 * @property {Record<string, unknown>} params
 */

/** @type {Map<string, MockJob>} */
const mockJobs = new Map();

/**
 * mock 渠道产物的落点。默认编码成 data URL，不依赖文件系统；
 * 插件在 Host 侧把它换成 DSH 附件，独立站则写本地文件再返回 /files/ 链接。
 * @type {((svg: string, meta: {jobId: string, prompt: string, params: Record<string, unknown>}) => Promise<{url: string, mimeType?: string}> | {url: string, mimeType?: string})|null}
 */
let mockAssetSink = null;

/**
 * 注入 mock 渠道产物的落点；传 null 恢复默认的 data URL 行为。
 * @param {typeof mockAssetSink} sink
 */
export function setMockAssetSink(sink) {
  mockAssetSink = sink;
}

/**
 * 生成一张可被浏览器直接渲染的 SVG，避免为自测引入图像编码库。
 *
 * 移植说明：源文件的 `writeMockSvg` 还会把 SVG 写进 `config.storageDir` 并返回
 * `${config.publicBaseUrl}/files/mock/${jobId}.svg`；插件没有存储目录与公网前缀，
 * 因此这里只返回 SVG 字符串，落点由 `mockAssetSink` 决定。
 * @param {string} jobId
 * @param {string} prompt
 * @param {Record<string, unknown>} params
 * @returns {string}
 */
function buildMockSvg(jobId, prompt, params) {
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

  return svg;
}

/**
 * @param {GatewaySubmitInput} input
 * @returns {GatewaySubmitResult}
 */
function mockSubmit(input) {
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
      `但内容本身没有经过任何模型推理。请在创作台的「设置」里把渠道换成真实的聚合站地址与密钥。`,
    ].join('\n');

    return {
      outputs: [{ kind: 'text', url: '', text }],
      raw: { mock: true, sync: true },
      requestUrl: 'mock://text',
    };
  }

  if (kind === 'video') {
    // 不伪造视频文件：明确报错，同时顺带验证"失败返还积分"这条路径
    throw new Error('MOCK 渠道不产出视频文件（不伪造结果）。请在创作台的「设置」里配置真实的视频渠道后重试。');
  }

  const jobId = `mock-${crypto.randomUUID()}`;
  mockJobs.set(jobId, { kind, readyAt: Date.now() + 2500, prompt, params });
  return { jobId, raw: { mock: true, task_id: jobId, status: 'pending' }, requestUrl: 'mock://image' };
}

/**
 * 源文件中本函数是同步的（直接写盘拿路径）；产物落点改成可注入之后必须 await，
 * 因此这里变为 async，由 `queryGeneration` await。
 * @param {string} jobId
 * @returns {Promise<GatewayQueryResult>}
 */
async function mockQuery(jobId) {
  const job = mockJobs.get(jobId);
  if (!job) {
    return { state: 'failed', error: `MOCK 任务 ${jobId} 不存在（进程重启后内存态会丢失）`, raw: { mock: true } };
  }
  if (Date.now() < job.readyAt) {
    const total = 2500;
    const left = job.readyAt - Date.now();
    return { state: 'running', progress: Math.max(5, Math.round((1 - left / total) * 90)), raw: { mock: true, status: 'running' } };
  }

  const svg = buildMockSvg(jobId, job.prompt, job.params);
  mockJobs.delete(jobId);

  /** @type {string} */
  let url;
  let mimeType = 'image/svg+xml';
  if (mockAssetSink) {
    const asset = await mockAssetSink(svg, { jobId, prompt: job.prompt, params: job.params });
    url = asset.url;
    mimeType = asset.mimeType ?? 'image/svg+xml';
  } else {
    url = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  }

  return {
    state: 'succeeded',
    progress: 100,
    outputs: [
      {
        kind: 'image',
        url,
        width: Number(job.params.width) || undefined,
        height: Number(job.params.height) || undefined,
        mimeType,
      },
    ],
    raw: { mock: true, status: 'succeeded', url },
  };
}

/* ------------------------------------------------------------------ *
 * 对外接口
 * ------------------------------------------------------------------ */

/**
 * @param {GatewaySubmitInput} input
 * @returns {Promise<GatewaySubmitResult>}
 */
export async function submitGeneration(input) {
  const { channel, kind, modelCode, params } = input;

  if (channel.protocol === 'mock') return mockSubmit(input);

  const mapping = effectiveMapping(channel, kind);
  const template = mapping.createPath ?? defaultCreatePath(kind, channel.protocol);
  // 每次请求一个全新的幂等键：有些上游（如火山方舟）强制要求，且必须逐次不同，
  // 否则第二次生成会被上游当成重复请求直接返回上一次的任务。
  const requestId = crypto.randomUUID();
  const method = String(mapping.createMethod ?? 'POST').toUpperCase();
  const url = joinUrl(channel.baseUrl, interpolate(template, buildUrlVars(input, requestId)));
  const body = buildCreateBody(input, requestId);
  const headers = { ...authHeaders(channel), ...resolveHeaders(mapping.createHeaders, { requestId }) };

  /**
   * 视频必须先带上 `Idempotency-Key`。
   *
   * 实测：这个中转站的 `/v1/videos` 会直接回 400
   * `idempotency_key_required`「缺少 Idempotency-Key 请求头 (8-128 字符)」；
   * 它同时也是「重试复用同一个键才算同一次请求」的凭据——所以用本次请求固定的
   * `requestId`（同一请求里的重试会复用，不同提交之间不会）。
   * 渠道 mapping 里显式给了同名头就以 mapping 为准（大小写不敏感地判断）。
   */
  if (kind === 'video' && !hasHeader(headers, 'idempotency-key')) {
    headers['Idempotency-Key'] = requestId;
  }

  /**
   * `binaryOutput`：上游不返回 JSON，而是**把产物本身当响应体**（GET 一个地址就出图）。
   * 例：Pollinations 的 `GET /prompt/{提示词}` 直接回 JPEG。
   * 这种响应不能走 httpJson（text() 会把图片字节按 UTF-8 解码毁掉），
   * 也不能把 URL 当产物交给 Host 去下载——那个地址每访问一次就再生成一张
   * （免费档还会因此多扣一次配额）。所以这里就地转成 data URL，
   * 复用 Host 既有的 data URL 落盘路径。
   */
  if (mapping.binaryOutput) {
    const binary = await httpBinary(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : body,
      timeoutMs: channel.timeoutMs,
      // 只对 5xx/429 重试（免费档的“容量已满”就是 503）；
      // 402/限额类错误重试没有意义，立刻把上游原话带回去更有用
      retries: 2,
    });

    if (!binary.ok) {
      const detail = asString(firstByPaths(binary.json, ERROR_PATHS)) ?? binary.text.slice(0, 300) ?? '';
      throw new Error(`上游返回 HTTP ${binary.status}${detail ? `：${detail}` : ''}`);
    }

    const mime = String(binary.contentType).split(';')[0].trim();
    if (!/^(image|video)\//i.test(mime)) {
      throw new Error(
        `上游没有返回图片或视频（content-type=${mime || '空'}，${binary.bytes.length} 字节）`
        + `：${binary.text.slice(0, 300) || '响应体不是文本，无法展示'}`,
      );
    }

    return {
      outputs: [{ kind, url: `data:${mime};base64,${binary.bytes.toString('base64')}`, mimeType: mime }],
      raw: { binary: true, mime, bytes: binary.bytes.length },
      requestUrl: url,
    };
  }

  const result = await httpJson(url, {
    method,
    headers,
    body: method === 'GET' ? undefined : body,
    timeoutMs: channel.timeoutMs,
    retries: 1,
  });

  if (!result.ok) {
    const detail = asString(firstByPaths(result.json, ERROR_PATHS)) ?? result.text.slice(0, 400) ?? '';
    throw new Error(`上游返回 HTTP ${result.status}${detail ? `：${detail}` : ''}`);
  }

  /**
   * 有些中转站用 **HTTP 200 + error 体** 表示业务失败
   * （例：`{"error":{"code":"video_price_basis_inconsistent","message":"…"}}`）。
   * 不在这里识别的话，后面会落到「既没任务 id 也没产物」的兜底分支，
   * 用户看到的就是一大段 JSON，而不是上游那句能读懂的原因。
   */
  const embeddedError = result.json && typeof result.json === 'object' ? result.json.error : undefined;
  if (embeddedError && typeof embeddedError === 'object'
    && (embeddedError.message || embeddedError.code)) {
    const code = embeddedError.code ? `[${embeddedError.code}] ` : '';
    const message = asString(embeddedError) ?? result.text.slice(0, 300);
    throw new Error(`上游拒绝了这次请求：${code}${message}`);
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

  /**
   * 文案走的是同步的 /v1/chat/completions：拿不到正文就是**失败**，
   * 绝不能把 chat 响应里的 `id`（chatcmpl-xxx / 一串 hex）当成异步任务号。
   *
   * 踩过的坑：推理型模型把 token 预算全花在思维链上时，`choices[0].message.content`
   * 是空串、正文在 `reasoning_content` 里、`finish_reason=length`。这时产物提取为空，
   * 代码就顺手拿了顶层 `id` 当任务号，于是轮询去 GET `/v1/chat/completions/{id}`，
   * 一路 404，最后用户只看到一句莫名其妙的「Invalid URL」。
   *
   * 例外：渠道 mapping 里显式配了 `jobIdPath` 时照旧（存在异步文案的上游，得留口子）。
   */
  if (kind === 'text' && !mapping.jobIdPath) {
    throw new Error(describeEmptyText(result.json, result.text));
  }

  const jobId = asString(firstByPaths(result.json, mapping.jobIdPath ? [mapping.jobIdPath] : JOB_ID_PATHS));
  if (jobId) return { jobId, raw: result.json, requestUrl: url };

  // 既没命中约定的产物路径、也没有任务号：整体扫描一次兜底
  const fallback = extractOutputs(result.json, { kind });
  if (fallback.length > 0) return { outputs: fallback, raw: result.json, requestUrl: url };

  throw new Error(`上游既未返回任务 id 也未返回产物，原始响应：${result.text.slice(0, 400)}`);
}

/**
 * @param {{
 *   channel: GatewayChannel,
 *   kind: GenerationKind,
 *   modelCode: string,
 *   jobId: string,
 *   params: Record<string, unknown>,
 *   inputAssets?: InputAsset[],
 * }} args
 * @returns {Promise<GatewayQueryResult>}
 */
export async function queryGeneration(args) {
  const { channel, kind, modelCode, jobId } = args;

  if (channel.protocol === 'mock') return await mockQuery(jobId);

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
  /** @type {number|undefined} */
  let progress;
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

/**
 * 文案调用拿到空正文时，给一句能直接照做的解释。
 * 最常见的成因：模型是推理型，token 预算全花在思维链上——
 * `content` 为空、`reasoning_content` 一长串、`finish_reason=length`。
 *
 * @param {unknown} json
 * @param {string} [text] 原始响应文本，用于「连 choices 都没有」时兜底展示
 * @returns {string}
 */
function describeEmptyText(json, text) {
  const obj = json && typeof json === 'object' ? /** @type {Record<string, any>} */ (json) : null;
  const choices = obj && Array.isArray(obj.choices) ? obj.choices : null;
  const first = choices && choices.length > 0 ? choices[0] : null;

  if (!first) {
    return `上游返回了空文案：响应里没有 choices 字段，可能这个模型不支持 /v1/chat/completions。`
      + `原始响应：${String(text ?? '').slice(0, 300)}`;
  }

  const finish = asString(first.finish_reason);
  const reasoning = first.message && typeof first.message.reasoning_content === 'string'
    ? first.message.reasoning_content
    : '';
  const usage = obj && obj.usage && typeof obj.usage === 'object' ? obj.usage : null;
  const completionTokens = usage && Number(usage.completion_tokens) > 0 ? Number(usage.completion_tokens) : 0;

  const facts = ['上游返回了空文案'];
  if (finish) facts.push(`finish_reason=${finish}`);
  if (completionTokens) facts.push(`输出 ${completionTokens} token`);
  if (reasoning) facts.push('模型的推理内容（reasoning_content）有内容，但正文（content）是空的');

  const advice = finish === 'length'
    ? 'token 预算可能在推理阶段就用完了：把「尺寸」换成「标准」或「长文」以放宽上限，或换一个非推理模型，再试一次。'
    : '换一个模型，或把「尺寸」换成「标准」/「长文」放宽上限后再试。';

  return `${facts.join('；')}。${advice}`;
}

/**
 * @typedef {object} ChannelProbeResult
 * @property {boolean} ok
 * @property {string} detail
 * @property {string[]} models 上游 /v1/models 返回的模型名列表。
 * 后台据此让用户"照着选"，避免手打模型名打错——模型 code 必须与上游逐字一致，
 * 填错时上游通常只回一句很模糊的报错，排查成本很高。
 */

/**
 * 供后台"测试连接"用：验证 baseUrl 可达与鉴权是否通过，并带回可选模型列表
 * @param {GatewayChannel} channel
 * @returns {Promise<ChannelProbeResult>}
 */
export async function probeChannel(channel) {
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
            typeof item === 'string' ? item : (/** @type {any} */ (item)?.id),
          )
          .filter((id) => typeof id === 'string' && id.length > 0)
      : [];

    return {
      ok: true,
      detail: models.length ? `连接成功，上游返回 ${models.length} 个模型。` : '连接成功，但上游未返回模型列表。',
      models,
    };
  } catch (error) {
    return { ok: false, detail: /** @type {Error} */ (error).message, models: [] };
  }
}
