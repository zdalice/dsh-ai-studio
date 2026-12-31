// 用用户的「创想通算」渠道接通文案与视频，并各发一次真实生成请求
const BASE = 'http://127.0.0.1:3210';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: res.status, ok: res.ok, json, text };
}

const login = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' })).json;
const token = login.token ?? login.accessToken;
const me = async () => Number((await api('GET', '/api/auth/me', undefined, token)).json?.user?.credits);

const channels = (await api('GET', '/api/admin/channels', undefined, token)).json.items;
const ch = channels.find((c) => c.baseUrl.includes('cxts'));
if (!ch) { console.log('找不到创想通算渠道'); process.exit(1); }
console.log(`渠道：${ch.name} (${ch.id})\n`);

// 建模型预设（已存在则改绑并启用）
async function ensureModel(spec) {
  const create = await api('POST', '/api/admin/models', { ...spec, channelId: ch.id, enabled: true }, token);
  if (create.ok) { console.log(`  建好 ${spec.code}`); return; }
  if (create.status === 409) {
    const all = (await api('GET', '/api/admin/models', undefined, token)).json.items;
    const found = all.find((m) => m.code === spec.code);
    if (found) {
      const patch = await api('PATCH', `/api/admin/models/${found.id}`, {
        channelId: ch.id, enabled: true, creditCost: spec.creditCost,
      }, token);
      console.log(`  已存在 ${spec.code}，改绑并启用 → HTTP ${patch.status}`);
      return;
    }
  }
  console.log(`  建 ${spec.code} 失败：HTTP ${create.status} ${create.text.slice(0, 150)}`);
}

console.log('=== 建模型 ===');
await ensureModel({
  code: 'deepseek-flash', displayName: 'DeepSeek Flash（文案）',
  moduleCode: 'copy', kind: 'text', creditCost: 10, creditUnit: 'per_call',
  capabilities: {},
});
await ensureModel({
  code: 'seedance2.0', displayName: 'Seedance 2.0（视频）',
  moduleCode: 'video', kind: 'video', creditCost: 300, creditUnit: 'per_call',
  capabilities: { resolutions: ['720p', '1080p'], aspectRatios: ['16:9', '9:16'], durations: [5, 10], defaultDuration: 5 },
});

// ---------- 文案：真实调用 ----------
console.log('\n=== 文案：真实调用 deepseek-flash ===');
const before = await me();
const copySubmit = await api('POST', '/api/generations', {
  moduleCode: 'copy',
  modelCode: 'deepseek-flash',
  prompt: '为一款秋季新品燕麦拿铁写一句 20 字以内的朋友圈文案',
  params: { temperature: 0.7 },
}, token);
console.log(`  提交 HTTP ${copySubmit.status}`);
if (copySubmit.status !== 201) {
  console.log(`  错误：${copySubmit.json?.error}`);
  const t = copySubmit.json?.taskId;
  if (t) {
    const task = (await api('GET', `/api/generations/${t}`, undefined, token)).json?.task;
    console.log(`  任务状态=${task?.status} error=${task?.error}`);
  }
} else {
  const task = copySubmit.json.task;
  console.log(`  任务 ${task.id} 状态=${task.status}`);
  if (task.status === 'succeeded') {
    const out = task.outputAssets?.[0];
    console.log(`  ✅ 真实返回（${out?.text?.length ?? 0} 字）：`);
    console.log('  ----');
    console.log((out?.text ?? '').split('\n').map((l) => '  ' + l).join('\n'));
    console.log('  ----');
  } else {
    console.log(`  失败：${task.error}`);
  }
  console.log(`  积分 ${before} → ${await me()}`);
}

// ---------- 视频：真实调用 ----------
console.log('\n=== 视频：真实调用 seedance2.0 ===');
const beforeV = await me();
const vidSubmit = await api('POST', '/api/generations', {
  moduleCode: 'video',
  modelCode: 'seedance2.0',
  prompt: '一只橘猫在草地上奔跑，阳光明媚',
  params: { durationSec: 5, aspectRatio: '16:9' },
}, token);
console.log(`  提交 HTTP ${vidSubmit.status}  ${vidSubmit.json?.error ?? ''}`);
const vidId = vidSubmit.json?.taskId;
if (vidId) {
  let last = null;
  for (let i = 0; i < 20; i++) {
    await sleep(3000);
    const t = (await api('GET', `/api/generations/${vidId}`, undefined, token)).json?.task;
    if (!t) break;
    last = t;
    if (i % 2 === 0) console.log(`  ${(i + 1) * 3}s: status=${t.status} progress=${t.progress}`);
    if (['succeeded', 'failed', 'canceled'].includes(t.status)) break;
  }
  console.log(`  最终：status=${last?.status} error=${last?.error ?? '-'}`);
  console.log(`  积分 ${beforeV} → ${await me()}（失败应已返还）`);
  if (last?.status === 'running' || last?.status === 'pending') {
    console.log('  仍在进行中，稍后可再查。任务 id：' + vidId);
  }
  if (last?.outputAssets?.length) {
    console.log('  产物：' + last.outputAssets.map((a) => a.url).join(', '));
  }
}
