// 评估「图生图」可行性：上游到底支持哪条路。
// 需要直接打上游，所以从 DSH 凭证库里读 CXTS2_API_KEY —— 只在本进程内存里用，绝不打印。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CRED = path.join(os.homedir(), '.dsh', '.credentials.yaml');
const raw = fs.readFileSync(CRED, 'utf8');
// refs 段里是 YAML 映射（`  CXTS2_API_KEY: sk-...`），两种写法都兼容
const m = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw);
if (!m) { console.error('找不到 CXTS2_API_KEY'); process.exit(1) }
const KEY = m[1];
const BASE = 'https://www.cxts.top/v1';

const auth = { Authorization: `Bearer ${KEY}` };
const jget = async (url, init) => {
  const res = await fetch(url, init);
  const type = res.headers.get('content-type') ?? '';
  const buf = Buffer.from(await res.arrayBuffer());
  let json;
  try { json = JSON.parse(buf.toString('utf8')) } catch { json = undefined }
  return { status: res.status, type, bytes: buf.length, json, text: buf.toString('utf8').slice(0, 500) };
};

// 1x1 透明 PNG，用作参考图
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

console.log('== 1. 文生图 /v1/images/generations（qwen-image-3.0）==');
try {
  const r = await jget(`${BASE}/images/generations`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen-image-3.0', prompt: 'a red apple on a wooden table', n: 1 }),
    signal: AbortSignal.timeout(120_000),
  });
  console.log(`  HTTP ${r.status} ${r.type} ${r.bytes}B`);
  console.log('  body: ' + JSON.stringify(r.json ?? r.text).slice(0, 600));
} catch (e) { console.log('  FAIL ' + e.message) }

console.log('\n== 2. 图生图 /v1/images/edits（multipart）==');
try {
  const form = new FormData();
  form.append('model', 'qwen-image-3.0');
  form.append('prompt', 'make it a watercolor painting');
  form.append('image', new Blob([PNG_1PX], { type: 'image/png' }), 'ref.png');
  const r = await jget(`${BASE}/images/edits`, {
    method: 'POST',
    headers: auth,
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  console.log(`  HTTP ${r.status} ${r.type} ${r.bytes}B`);
  console.log('  body: ' + JSON.stringify(r.json ?? r.text).slice(0, 600));
} catch (e) { console.log('  FAIL ' + e.message) }

console.log('\n== 3. 图生图：generations 里带 image（URL 形式，OpenAI 兼容站常见扩展）==');
try {
  const r = await jget(`${BASE}/images/generations`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen-image-3.0',
      prompt: 'make it a watercolor painting',
      image: 'https://image.pollinations.ai/prompt/a%20red%20apple?width=512&height=512',
      n: 1,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  console.log(`  HTTP ${r.status} ${r.type} ${r.bytes}B`);
  console.log('  body: ' + JSON.stringify(r.json ?? r.text).slice(0, 600));
} catch (e) { console.log('  FAIL ' + e.message) }

console.log('\n== 4. Pollinations 的图生图入口（image= 参数）==');
try {
  const ref = 'https://image.pollinations.ai/prompt/a%20red%20apple?width=256&height=256';
  const r = await jget(`https://image.pollinations.ai/prompt/${encodeURIComponent('watercolor painting of this')}?model=flux&image=${encodeURIComponent(ref)}&width=512&height=512`, {
    method: 'GET',
    signal: AbortSignal.timeout(120_000),
  });
  console.log(`  HTTP ${r.status} ${r.type} ${r.bytes}B`);
  if (!/^image\//.test(r.type)) console.log('  body: ' + (r.text ?? '').slice(0, 300));
} catch (e) { console.log('  FAIL ' + e.message) }
