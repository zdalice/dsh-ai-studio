// 完整形状验证：/v1/videos + Idempotency-Key + duration，然后按返回的 id 轮询。
// 只验证「能提交、能查到状态」，不等到成片（视频要几分钟）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const headers = { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };

const MODELS = ['doubao-seedance-2-0-fast-260128', 'MiniMax-H3', 'wan3.0-video'];
const PROMPT = '很厚的积雪，一个男人在雪地里艰难的走着，前方是几间低矮的房屋';

async function post(model, extra) {
  const idem = `probe-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const body = { model, prompt: PROMPT, ...extra };
  const res = await fetch(`${BASE}/videos`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': idem },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json, text, idem, body };
}

for (const model of MODELS) {
  console.log(`\n=== ${model} ===`);
  // 先只给 duration，看还缺什么
  let r = await post(model, { duration: 5 });
  console.log(`  body=${JSON.stringify(r.body)}`);
  console.log(`  HTTP ${r.status} ${r.text.slice(0, 300)}`);

  // 再补上尺寸
  if (r.status !== 200) {
    r = await post(model, { duration: 5, size: '1280x720' });
    console.log(`  +size: HTTP ${r.status} ${r.text.slice(0, 300)}`);
  }

  const id = r.json?.id ?? r.json?.task_id ?? r.json?.data?.id;
  if (!id) { console.log('  （没拿到任务 id，跳过轮询）'); continue }
  console.log(`  task id=${id}`);

  // 轮询路径试探
  for (const p of [`/videos/${id}`, `/videos/${id}/content`, `/videos/generations/${id}`]) {
    const res = await fetch(`${BASE}${p}`, { headers, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    console.log(`  GET ${p} → HTTP ${res.status} ${text.slice(0, 220)}`);
  }
}
