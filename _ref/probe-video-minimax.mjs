// MiniMax-H3 要求 resolution 是 768P / 2K（大写、区分大小写）。
// 试出能提交成功的组合，并确认轮询路径；若成功，这就是当前唯一可用的视频模型。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const HEAD = { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着，前方是几间低矮的房屋';

async function call(model, extra) {
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const res = await fetch(`${BASE}/videos`, {
    method: 'POST',
    headers: { ...HEAD, 'Idempotency-Key': idem },
    body: JSON.stringify({ model, prompt: PROMPT, ...extra }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, text, json };
}

const CASES = [
  ['resolution 768P', { seconds: '5', resolution: '768P' }],
  ['resolution 2K', { seconds: '5', resolution: '2K' }],
  ['resolution 768P + size', { seconds: '5', resolution: '768P', size: '1280x720' }],
];

for (const [label, extra] of CASES) {
  const r = await call('MiniMax-H3', extra);
  const id = r.json?.id ?? r.json?.task_id ?? r.json?.data?.id;
  console.log(`\n[MiniMax-H3 ${label}] HTTP ${r.status} ${r.text.slice(0, 300)}`);
  if (id) {
    console.log(`  提交成功，task id=${id}`);
    for (const p of [`/videos/${id}`, `/videos/${id}/content`]) {
      const r2 = await fetch(`${BASE}${p}`, { headers: HEAD, signal: AbortSignal.timeout(30_000) });
      console.log(`  GET ${p} → HTTP ${r2.status} ${(await r2.text()).slice(0, 240)}`);
    }
    break;
  }
}
