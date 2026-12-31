// 摸清视频接口的正确形状：报错说缺 Idempotency-Key 头。
// 试着带上这个头，并对比两条常见路径：
//   A) POST /v1/videos                      （OpenAI 风格，我们现在的默认路径）
//   B) POST /v1/contents/generations/tasks   （火山方舟风格）
// 只提交、不等待成片（提交成功就会返回任务 id）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
if (!KEY) { console.error('找不到密钥'); process.exit(1) }
const BASE = 'https://www.cxts.top/v1';
const MODEL = process.argv[2] ?? 'doubao-seedance-2-0-fast-260128';
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着，前方是几间低矮的房屋';

async function tryCall(label, url, body, headers = {}) {
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${KEY}`,
        'content-type': 'application/json',
        'Idempotency-Key': idem,
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    console.log(`\n[${label}] HTTP ${res.status} ${Date.now() - started}ms`);
    console.log('  idem: ' + idem);
    console.log('  body: ' + text.slice(0, 500));
    return { status: res.status, text };
  } catch (e) {
    console.log(`\n[${label}] FAIL ${e.message}`);
    return { status: 0, text: '' };
  }
}

console.log(`模型：${MODEL}`);

// A：当前代码走的路（/v1/videos），只是这次带上 Idempotency-Key
await tryCall('A /videos + idem', `${BASE}/videos`, {
  model: MODEL,
  prompt: PROMPT,
  size: '1280x720',
});

// B：火山方舟形状
await tryCall('B /contents/generations/tasks + idem', `${BASE}/contents/generations/tasks`, {
  model: MODEL,
  content: [{ type: 'text', text: PROMPT }],
});

// C：方舟形状 + 常见参数（比例/时长）
await tryCall('C 方舟形状 + 参数', `${BASE}/contents/generations/tasks`, {
  model: MODEL,
  content: [
    { type: 'text', text: `${PROMPT} --ratio 16:9 --resolution 720p --duration 5` },
  ],
});

// D：OpenAI /v1/videos/generations
await tryCall('D /videos/generations + idem', `${BASE}/videos/generations`, {
  model: MODEL,
  prompt: PROMPT,
});
