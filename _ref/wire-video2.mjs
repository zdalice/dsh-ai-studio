// 换成上游唯一支持的 seedance2.5，再发一次真实视频生成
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

const ch = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.baseUrl.includes('cxts'));
const models = (await api('GET', '/api/admin/models', undefined, token)).json.items;

// 把 seedance2.0 直接改成上游支持的 2.5
const old = models.find((m) => m.code === 'seedance2.0');
if (old) {
  const r = await api('PATCH', `/api/admin/models/${old.id}`, { code: 'seedance2.5', displayName: 'Seedance 2.5（视频）' }, token);
  console.log(`seedance2.0 → seedance2.5：HTTP ${r.status}`);
} else if (!models.some((m) => m.code === 'seedance2.5')) {
  const r = await api('POST', '/api/admin/models', {
    code: 'seedance2.5', displayName: 'Seedance 2.5（视频）', moduleCode: 'video', kind: 'video',
    channelId: ch.id, enabled: true, creditCost: 300, creditUnit: 'per_call',
    capabilities: { resolutions: ['720p', '1080p'], aspectRatios: ['16:9', '9:16'], durations: [5, 10], defaultDuration: 5 },
  }, token);
  console.log(`建 seedance2.5：HTTP ${r.status}`);
}

// 清掉探针模型，别留在模型列表里
for (const code of ['probe-image', 'probe-video']) {
  const m = models.find((x) => x.code === code);
  if (m) {
    const r = await api('DELETE', `/api/admin/models/${m.id}`, undefined, token);
    console.log(`删除探针模型 ${code}：HTTP ${r.status}`);
  }
}

// ---------- 真实视频生成 ----------
console.log('\n=== 视频：seedance2.5 真实调用 ===');
const before = await me();
const submit = await api('POST', '/api/generations', {
  moduleCode: 'video',
  modelCode: 'seedance2.5',
  prompt: '一只橘猫在草地上奔跑，阳光明媚，电影感镜头',
  params: { durationSec: 5, aspectRatio: '16:9', resolution: '720p' },
}, token);
console.log(`  提交 HTTP ${submit.status}  ${submit.json?.error ?? ''}`);
console.log(`  初始状态=${submit.json?.task?.status}  id=${submit.json?.taskId}`);

const vid = submit.json?.taskId;
let last = null;
if (vid) {
  for (let i = 0; i < 45; i++) {
    await sleep(6000);
    const t = (await api('GET', `/api/generations/${vid}`, undefined, token)).json?.task;
    if (!t) break;
    last = t;
    console.log(`  ${(i + 1) * 6}s: status=${t.status} progress=${t.progress}`);
    if (['succeeded', 'failed', 'canceled'].includes(t.status)) break;
  }
  console.log(`\n  最终 status=${last?.status}`);
  if (last?.error) console.log(`  错误：${last.error}`);
  if (last?.outputAssets?.length) {
    console.log('  ✅ 真实产物：');
    for (const a of last.outputAssets) console.log(`     ${a.kind}  ${a.url}`);
  }
  console.log(`  积分 ${before} → ${await me()}`);
}
