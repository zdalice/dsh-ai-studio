// 线索：报错露出 Go 结构 soraVideoRequest，字段 seconds 是 **string**。
// 按 Sora 风格试 seconds:"4"/"8"/"12"，并看能否拿到任务 id。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const HEAD = { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const MODEL = process.argv[2] ?? 'doubao-seedance-2-0-fast-260128';
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着，前方是几间低矮的房屋';

const variants = [
  ['seconds:"4"', { seconds: '4' }],
  ['seconds:"5"', { seconds: '5' }],
  ['seconds:"8"', { seconds: '8' }],
  ['seconds:"5" + size 1280x720', { seconds: '5', size: '1280x720' }],
  ['seconds:"5" + size 720x1280', { seconds: '5', size: '720x1280' }],
];

for (const [label, extra] of variants) {
  const body = { model: MODEL, prompt: PROMPT, ...extra };
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  try {
    const res = await fetch(`${BASE}/videos`, {
      method: 'POST',
      headers: { ...HEAD, 'Idempotency-Key': idem },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text) } catch { json = undefined }
    const id = json?.id ?? json?.task_id ?? json?.data?.id;
    console.log(`[${label}] HTTP ${res.status} ${text.slice(0, 260)}`);
    if (id) {
      console.log(`  拿到 task id = ${id}`);
      for (const p of [`/videos/${id}`, `/videos/${id}/content`]) {
        const r2 = await fetch(`${BASE}${p}`, { headers: HEAD, signal: AbortSignal.timeout(30_000) });
        console.log(`  GET ${p} → HTTP ${r2.status} ${(await r2.text()).slice(0, 200)}`);
      }
      break;
    }
  } catch (e) {
    console.log(`[${label}] FAIL ${e.message}`);
  }
}
