// 中转站是从 size 里推断 resolution 的（1280x720 → 720p）。
// MiniMax-H3 只认 768P / 2K，所以要找哪个 size 会被它判成 768P。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const HEAD = { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着';

async function call(extra) {
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const res = await fetch(`${BASE}/videos`, {
    method: 'POST',
    headers: { ...HEAD, 'Idempotency-Key': idem },
    body: JSON.stringify({ model: 'MiniMax-H3', prompt: PROMPT, seconds: '5', ...extra }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, text, json };
}

for (const size of ['1024x768', '1366x768', '1280x768', '768x1024', '1024x1366', '2048x1152']) {
  const r = await call({ size });
  const id = r.json?.id ?? r.json?.task_id ?? r.json?.data?.id;
  const err = r.json?.error?.message ?? '';
  console.log(`[size ${size}] HTTP ${r.status} id=${id ?? '-'} ${err.slice(0, 160)}`);
  if (id) {
    console.log('  提交成功，轮询：');
    for (const p of [`/videos/${id}`, `/videos/${id}/content`]) {
      const r2 = await fetch(`${BASE}${p}`, { headers: HEAD, signal: AbortSignal.timeout(30_000) });
      console.log(`    GET ${p} → HTTP ${r2.status} ${(await r2.text()).slice(0, 200)}`);
    }
    break;
  }
}
