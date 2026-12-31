// duration 传了数字却说「必填」——扫一遍可能的类型与字段名，找出这个中转站认的写法。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const MODEL = 'doubao-seedance-2-0-fast-260128';
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着';

const variants = [
  ['duration 字符串 "5"', { duration: '5' }],
  ['seconds: 5', { seconds: 5 }],
  ['duration_seconds: 5', { duration_seconds: 5 }],
  ['duration: 5 + size', { duration: 5, size: '1280x720' }],
  ['duration: "5" + size', { duration: '5', size: '1280x720' }],
  ['duration: 5 + width/height', { duration: 5, width: 1280, height: 720 }],
  ['prompt 里带 --duration 5', { duration: 5, prompt_suffix: true }],
  ['duration: 5 + resolution/aspect_ratio', { duration: 5, resolution: '720p', aspect_ratio: '16:9' }],
];

for (const [label, extra] of variants) {
  const body = { model: MODEL, prompt: PROMPT, ...extra };
  if (body.prompt_suffix) { body.prompt = `${PROMPT} --duration 5 --ratio 16:9`; delete body.prompt_suffix }
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  try {
    const res = await fetch(`${BASE}/videos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'Idempotency-Key': idem },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
    const text = await res.text();
    const brief = text.length > 220 ? text.slice(0, 220) + '…' : text;
    console.log(`[${label}] HTTP ${res.status} ${brief}`);
  } catch (e) {
    console.log(`[${label}] FAIL ${e.message}`);
  }
}
