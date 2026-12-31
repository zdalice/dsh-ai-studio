/**
 * 上游响应解析工具。
 *
 * 第三方聚合/中转站的协议差异极大：任务 id 可能在 `id`、`task_id`、`data.id`、
 * `output.task_id`；产物可能是字符串数组、对象数组、base64。这里把"差异"收敛成
 * 可配置的字段路径（ChannelMapping），代码本身不认识任何具体厂商。
 */

/**
 * 产物资产。原先是从 `../../db/schema` 导入的 `OutputAsset` 类型；
 * 机械移植到纯 ESM JavaScript 后内联为 JSDoc typedef，不再有 import。
 * @typedef {object} OutputAsset
 * @property {'image'|'video'|'text'} kind
 * @property {string} url
 * @property {number} [width]
 * @property {number} [height]
 * @property {number} [durationSec]
 * @property {string} [mimeType]
 * @property {string} [text]
 */

/** 按点路径取值，支持数组下标：`data.0.url`、`output.images.0` */
export function getByPath(input, path) {
  if (!path) return undefined;
  let cursor = input;
  for (const rawKey of path.split('.')) {
    if (cursor === null || cursor === undefined) return undefined;
    const key = rawKey.trim();
    if (key === '') continue;

    if (Array.isArray(cursor)) {
      // 数组只接受数字下标；非数字视为取第一个元素的该字段（容错，很多站点返回单元素数组）
      if (/^\d+$/.test(key)) {
        cursor = cursor[Number(key)];
        continue;
      }
      cursor = cursor[0];
      if (cursor === undefined) return undefined;
    }

    if (typeof cursor !== 'object') return undefined;
    cursor = cursor[key];
  }
  return cursor;
}

/** 依次尝试多个路径，返回第一个"有值"的结果 */
export function firstByPaths(input, paths) {
  for (const p of paths) {
    const v = getByPath(input, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

/** 模板插值：`/videos/{id}` + { id: 'abc' } → `/videos/abc` */
export function interpolate(template, vars) {
  return template.replace(/\{(\w+)\}/g, (whole, name) => vars[name] ?? whole);
}

/** 把一个未知值压成字符串（状态值、错误信息等） */
export function asString(value) {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') {
    const obj = value;
    for (const key of ['message', 'msg', 'error', 'detail', 'text', 'content']) {
      const inner = obj[key];
      if (typeof inner === 'string' && inner) return inner;
      if (inner !== undefined && inner !== null && typeof inner === 'object') {
        const nested = asString(inner);
        if (nested) return nested;
      }
    }
    try {
      return JSON.stringify(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const URL_KEYS = ['url', 'image_url', 'video_url', 'imageUrl', 'videoUrl', 'file_url', 'fileUrl', 'src', 'link', 'download_url'];
const TEXT_KEYS = ['text', 'content', 'caption', 'copy', 'answer'];

function looksLikeUrl(value) {
  return /^(https?:\/\/|data:|\/files\/)/i.test(value);
}

/**
 * extractOutputs 的选项。
 * @typedef {object} ExtractOptions
 * @property {'image'|'video'|'text'} kind 期望的产物类型
 * @property {boolean} [allowBase64] 上游返回 base64 时，落盘由调用方负责；这里先原样带出
 */

/**
 * 把上游产物归一为 OutputAsset[]。
 * 兼容：字符串 / 字符串数组 / {url} / {b64_json} / OpenAI chat 的 choices[0].message.content。
 * @param {unknown} value
 * @param {ExtractOptions} options
 * @returns {OutputAsset[]}
 */
export function extractOutputs(value, options) {
  const { kind } = options;
  const out = [];
  const seen = new Set();

  /** @param {OutputAsset} asset */
  const push = (asset) => {
    const key = `${asset.kind}:${asset.url || asset.text || ''}`;
    if (!asset.url && !asset.text) return;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(asset);
  };

  /** @param {unknown} node @param {number} depth */
  const walk = (node, depth) => {
    if (node === null || node === undefined || depth > 6) return;

    if (typeof node === 'string') {
      if (kind === 'text' && !looksLikeUrl(node)) {
        push({ kind: 'text', url: '', text: node });
        return;
      }
      if (looksLikeUrl(node)) push({ kind, url: node, mimeType: undefined });
      else if (kind === 'text') push({ kind: 'text', url: '', text: node });
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    if (typeof node === 'object') {
      const obj = node;

      // base64 直出（OpenAI 兼容的 b64_json）
      const b64 = obj.b64_json ?? obj.b64 ?? obj.base64;
      if (typeof b64 === 'string' && b64.length > 64) {
        push({ kind, url: `data:image/png;base64,${b64}`, mimeType: 'image/png' });
      }

      for (const key of URL_KEYS) {
        const v = obj[key];
        if (typeof v === 'string' && v) {
          push({
            kind,
            url: v,
            width: typeof obj.width === 'number' ? obj.width : undefined,
            height: typeof obj.height === 'number' ? obj.height : undefined,
            durationSec: typeof obj.duration === 'number' ? obj.duration : undefined,
          });
          break;
        }
      }

      if (kind === 'text') {
        // OpenAI chat: choices[0].message.content
        const choices = obj.choices;
        if (Array.isArray(choices) && choices.length > 0) {
          const msg = choices[0]?.message;
          const content = msg?.content;
          if (typeof content === 'string' && content) push({ kind: 'text', url: '', text: content });
        }
        for (const key of TEXT_KEYS) {
          const v = obj[key];
          if (typeof v === 'string' && v && !looksLikeUrl(v)) {
            push({ kind: 'text', url: '', text: v });
            break;
          }
        }
      }

      // 继续下钻常见容器字段，兼容嵌套结构。
      // message / delta 是为了 OpenAI chat 形状：choices[0].message.content
      for (const key of [
        'data', 'images', 'image', 'videos', 'video', 'output', 'outputs', 'result', 'results',
        'artifacts', 'files', 'items', 'message', 'delta', 'content',
      ]) {
        if (key in obj) walk(obj[key], depth + 1);
      }
    }
  };

  walk(value, 0);
  return out;
}
