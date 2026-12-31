/**
 * 极简 HTTP 客户端。只依赖 Node 内置 fetch，不引入 axios 之类的库。
 *
 * 之所以不用官方 SDK：第三方中转站往往只兼容 OpenAI 的"形状"，
 * 细节（路径、鉴权头、字段名）各家不同，用 SDK 反而更难适配。
 */

export interface HttpJsonOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  /** 直接给出的 JSON 请求体 */
  body?: unknown;
  /** 表单（multipart）请求体，与 body 互斥 */
  formData?: FormData;
  timeoutMs?: number;
  /** 幂等重试次数，默认 0；429/5xx/网络错误才重试 */
  retries?: number;
}

export interface HttpJsonResult {
  status: number;
  ok: boolean;
  /** 解析后的 JSON；解析失败为 undefined */
  json: unknown;
  /** 原始文本，用于错误排查 */
  text: string;
  /** 实际请求的 URL，便于把"打到了哪个地址"写进任务记录 */
  url: string;
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 拼接 baseUrl 与 path，避免出现 /v1/v1 这种重复 */
export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  let suffix = path.startsWith('/') ? path : `/${path}`;

  const baseHasV1 = /\/v\d+[a-z]*$/i.test(base);
  if (baseHasV1) {
    suffix = suffix.replace(/^\/v\d+[a-z]*/i, '');
  }
  if (!suffix.startsWith('/')) suffix = `/${suffix}`;
  return base + suffix;
}

export async function httpJson(url: string, options: HttpJsonOptions = {}): Promise<HttpJsonResult> {
  const { method = 'POST', headers = {}, body, formData, timeoutMs = 300_000, retries = 0 } = options;

  const finalHeaders: Record<string, string> = { Accept: 'application/json', ...headers };
  let payload: string | FormData | undefined;

  if (formData) {
    payload = formData; // 不要手写 Content-Type，fetch 会自动带 boundary
  } else if (body !== undefined) {
    finalHeaders['Content-Type'] ??= 'application/json';
    payload = JSON.stringify(body);
  }

  let lastError: unknown;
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

      let json: unknown;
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
      const name = (error as { name?: string })?.name;
      const isTimeout = name === 'TimeoutError' || name === 'AbortError';
      if (attempt >= retries) {
        const reason = isTimeout ? `请求超时（${timeoutMs}ms）` : (error as Error)?.message ?? '网络错误';
        throw new Error(`调用上游失败：${reason}（${url}）`);
      }
    }
  }

  throw new Error(`调用上游失败：${(lastError as Error)?.message ?? '未知错误'}（${url}）`);
}
