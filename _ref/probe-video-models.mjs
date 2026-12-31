// 其余视频模型是否也被「价格清单缺失」挡住？逐个探它们要求的字段。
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
  return { status: res.status, text };
}

for (const model of ['MiniMax-H3', 'wan3.0-video', 'doubao-seedance-2-0-260128', 'doubao-seedance-2-0-mini-260615']) {
  console.log(`\n=== ${model} ===`);
  let r = await call(model, { seconds: '5' });
  console.log(`  {seconds:'5'} → HTTP ${r.status} ${r.text.slice(0, 260)}`);

  // 从报错里猜 resolution 的允许值，补上再试一次
  const m = /resolution 必填（[^）]*）/.exec(r.text);
  if (m) {
    const allowed = (/\b(\d{3,4}p)\b/g.exec(r.text) ? r.text.match(/\b(\d{3,4}p)\b/g) : null) ?? [];
    const pick = allowed.includes('720p') ? '720p' : allowed[0];
    if (pick) {
      r = await call(model, { seconds: '5', resolution: pick });
      console.log(`  +resolution=${pick} → HTTP ${r.status} ${r.text.slice(0, 300)}`);
    }
  }
}
