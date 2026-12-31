// 关键线索：seedance-fast 带上 size 后越过了 resolution 校验（直接到了价格校验）。
// 说明这个中转站用 size 表达分辨率。逐个模型试 size 组合，看能否提交成功。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const HEAD = { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着';

async function call(model, extra) {
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const res = await fetch(`${BASE}/videos`, {
    method: 'POST',
    headers: { ...HEAD, 'Idempotency-Key': idem },
    body: JSON.stringify({ model, prompt: PROMPT, ...extra }),
    signal: AbortSignal.timeout(45_000),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, text, json };
}

const CASES = [
  ['doubao-seedance-2-0-260128', { seconds: '5', size: '1280x720' }],
  ['doubao-seedance-2-0-mini-260615', { seconds: '5', size: '1280x720' }],
  ['wan3.0-video', { seconds: '5', size: '1280x720' }],
  ['MiniMax-H3', { seconds: '5', size: '1280x720' }],
];

for (const [model, extra] of CASES) {
  const r = await call(model, extra);
  const id = r.json?.id ?? r.json?.task_id ?? r.json?.data?.id;
  console.log(`\n[${model}] {seconds:'5', size:'1280x720'} → HTTP ${r.status}`);
  console.log('  ' + r.text.slice(0, 320));
  if (id) {
    console.log(`  拿到 task id=${id}，试轮询：`);
    for (const p of [`/videos/${id}`, `/videos/${id}/content`]) {
      const r2 = await fetch(`${BASE}${p}`, { headers: HEAD, signal: AbortSignal.timeout(30_000) });
      console.log(`    GET ${p} → HTTP ${r2.status} ${(await r2.text()).slice(0, 200)}`);
    }
  }
}
