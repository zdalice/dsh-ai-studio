/**
 * 极简 HTTP 客户端。只依赖 Node 内置 fetch，不引入 axios 之类的库。
 *
 * 之所以不用官方 SDK：第三方中转站往往只兼容 OpenAI 的"形状"，
 * 细节（路径、鉴权头、字段名）各家不同，用 SDK 反而更难适配。
 *
 * 移植说明：原 TS 文件里的 `HttpJsonOptions` / `HttpJsonResult` 是纯类型，已内联为
 * JSDoc typedef；`path` 只是 `joinUrl` 的形参名，并没有用到 node:path，因此不引入任何 import。
 */

/**
 * httpJson 的选项。
 * @typedef {object} HttpJsonOptions
 * @property {'GET'|'POST'|'PUT'|'PATCH'|'DELETE'} [method]
 * @property {Record<string, string>} [headers]
 * @property {unknown} [body] 直接给出的 JSON 请求体
 * @property {FormData} [formData] 表单（multipart）请求体，与 body 互斥
 * @property {number} [timeoutMs]
 * @property {number} [retries] 幂等重试次数，默认 0；429/5xx/网络错误才重试
 */

/**
 * httpJson 的返回值。
 * @typedef {object} HttpJsonResult
 * @property {number} status
 * @property {boolean} ok
 * @property {unknown} json 解析后的 JSON；解析失败为 undefined
 * @property {string} text 原始文本，用于错误排查
 * @property {string} url 实际请求的 URL，便于把"打到了哪个地址"写进任务记录
 */

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 拼接 baseUrl 与 path，避免出现 /v1/v1 这种重复 */
export function joinUrl(baseUrl, path) {
  const base = baseUrl.replace(/\/+$/, '');
  let suffix = path.startsWith('/') ? path : `/${path}`;

  const baseHasV1 = /\/v\d+[a-z]*$/i.test(base);
  if (baseHasV1) {
    suffix = suffix.replace(/^\/v\d+[a-z]*/i, '');
  }
  if (!suffix.startsWith('/')) suffix = `/${suffix}`;
  return base + suffix;
}

/**
 * @param {string} url
 * @param {HttpJsonOptions} [options]
 * @returns {Promise<HttpJsonResult>}
 */
export async function httpJson(url, options = {}) {
  const { method = 'POST', headers = {}, body, formData, timeoutMs = 300_000, retries = 0 } = options;

  const finalHeaders = { Accept: 'application/json', ...headers };
  let payload;

  if (formData) {
    payload = formData; // 不要手写 Content-Type，fetch 会自动带 boundary
  } else if (body !== undefined) {
    finalHeaders['Content-Type'] ??= 'application/json';
    payload = JSON.stringify(body);
  }

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(Math.min(1000 * 2 ** (attempt - 1), 8000));
    try {
      const response = await fetch(url, {
        method,
        headers: finalHeaders,
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();

      let json;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined; // 上游返回了非 JSON（例如网关 HTML 错误页）
        }
      }

      if (!response.ok && retries > 0 && attempt < retries && RETRYABLE_STATUS.has(response.status)) {
        lastError = new Error(`上游返回 ${response.status}`);
        continue;
      }

      return { status: response.status, ok: response.ok, json, text, url };
    } catch (error) {
      lastError = error;
      const name = error?.name;
      const isTimeout = name === 'TimeoutError' || name === 'AbortError';
      if (attempt >= retries) {
        const reason = isTimeout ? `请求超时（${timeoutMs}ms）` : error?.message ?? '网络错误';
        throw new Error(`调用上游失败：${reason}（${url}）`);
      }
    }
  }

  throw new Error(`调用上游失败：${lastError?.message ?? '未知错误'}（${url}）`);
}

/**
 * httpBinary 的返回值。
 * @typedef {object} HttpBinaryResult
 * @property {number} status
 * @property {boolean} ok
 * @property {string} contentType
 * @property {Buffer} bytes 原始字节（图片/视频就是产物本身）
 * @property {string} text 只有文本类响应才有内容；二进制响应对应空串
 * @property {unknown} json 响应是 JSON 时解析出的对象，便于复用上游的报错字段
 * @property {string} url
 */

/**
 * 直接拿字节的请求。给「GET 一个地址就把图吐出来」这类上游用
 * （例：Pollinations 的 `GET /prompt/{提示词}` 返回 JPEG 本身）。
 *
 * 为什么不复用 httpJson：它 `response.text()` 会把二进制按 UTF-8 解码，
 * 图片字节经这一趟就毁了。这里用 arrayBuffer 原样保留。
 *
 * @param {string} url
 * @param {HttpJsonOptions} [options]
 * @returns {Promise<HttpBinaryResult>}
 */
export async function httpBinary(url, options = {}) {
  const { method = 'GET', headers = {}, body, timeoutMs = 300_000, retries = 0 } = options;

  const finalHeaders = { Accept: 'image/*,video/*,application/json;q=0.8,*/*;q=0.5', ...headers };
  let payload;
  if (body !== undefined) {
    finalHeaders['Content-Type'] ??= 'application/json';
    payload = JSON.stringify(body);
  }

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(Math.min(1000 * 2 ** (attempt - 1), 8000));
    try {
      const response = await fetch(url, {
        method,
        headers: finalHeaders,
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const contentType = response.headers.get('content-type') ?? '';
      // 文本类响应才值得转成字符串：报错信息（JSON/HTML）在这里，
      // 而图片/视频转字符串只会得到一堆乱码，还可能白占内存
      const isTextual = contentType === '' || /^(application\/(json|problem\+json)|text\/)/i.test(contentType);
      const buffer = Buffer.from(await response.arrayBuffer());
      const text = isTextual ? buffer.toString('utf8') : '';

      let json;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
      }

      if (!response.ok && retries > 0 && attempt < retries && RETRYABLE_STATUS.has(response.status)) {
        lastError = new Error(`上游返回 ${response.status}`);
        continue;
      }

      return { status: response.status, ok: response.ok, contentType, bytes: buffer, text, json, url };
    } catch (error) {
      lastError = error;
      const name = error?.name;
      const isTimeout = name === 'TimeoutError' || name === 'AbortError';
      if (attempt >= retries) {
        const reason = isTimeout ? `请求超时（${timeoutMs}ms）` : error?.message ?? '网络错误';
        throw new Error(`调用上游失败：${reason}（${url}）`);
      }
    }
  }

  throw new Error(`调用上游失败：${lastError?.message ?? '未知错误'}（${url}）`);
}
