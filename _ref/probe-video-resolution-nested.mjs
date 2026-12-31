// 顶层 resolution 不被读取（不带 size 时仍报「必填」）。试嵌套位置与其他字段名。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const HEAD = { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着，前方是几间低矮的房屋';

const VARIANTS = [
  ['params.resolution', { params: { resolution: '768P' } }],
  ['metadata.resolution', { metadata: { resolution: '768P' } }],
  ['video.resolution', { video: { resolution: '768P' } }],
  ['quality:768P', { quality: '768P' }],
  ['resolution+seconds 字符串', { resolution: '768P', seconds: '6' }],
];

for (const [label, extra] of VARIANTS) {
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const res = await fetch(`${BASE}/videos`, {
    method: 'POST',
    headers: { ...HEAD, 'Idempotency-Key': idem },
    body: JSON.stringify({ model: 'MiniMax-H3', prompt: PROMPT, seconds: '5', ...extra }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text) } catch { json = undefined }
  const id = json?.id ?? json?.task_id ?? json?.data?.id;
  console.log(`[${label}] HTTP ${res.status} id=${id ?? '-'} ${String(json?.error?.message ?? text).slice(0, 170)}`);
  if (id) { console.log('  ✅ 提交成功'); break }
}
