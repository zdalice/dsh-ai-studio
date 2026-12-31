// 用 MiniMax-H3 走普通文生视频（它不是 seedance2.5 那套「草稿→成片」流程）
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
  let json; try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: res.status, ok: res.ok, json, text };
}
const login = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' })).json;
const token = login.token ?? login.accessToken;
const me = async () => Number((await api('GET', '/api/auth/me', undefined, token)).json?.user?.credits);

const ch = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.baseUrl.includes('cxts'));

// 建 MiniMax-H3 模型预设
const models = (await api('GET', '/api/admin/models', undefined, token)).json.items;
let mm = models.find((m) => m.code === 'MiniMax-H3');
if (!mm) {
  const r = await api('POST', '/api/admin/models', {
    code: 'MiniMax-H3', displayName: 'MiniMax H3（视频）', moduleCode: 'video', kind: 'video',
    channelId: ch.id, enabled: true, creditCost: 300, creditUnit: 'per_call',
    capabilities: { resolutions: ['720p', '1080p'], aspectRatios: ['16:9', '9:16'], durations: [6, 10], defaultDuration: 6 },
  }, token);
  console.log(`建 MiniMax-H3 → HTTP ${r.status}`);
} else {
  console.log('MiniMax-H3 已存在');
}

// 配置视频协议（方舟形状）
await api('PATCH', `/api/admin/channels/${ch.id}`, {
  mapping: {
    byKind: {
      video: {
        createPath: '/v1/contents/generations/tasks',
        queryPath: '/v1/contents/generations/tasks/{id}',
        createHeaders: { 'Idempotency-Key': '{requestId}' },
        bodyTemplate: { model: '{model}', content: [{ type: 'text', text: '{prompt}' }] },
        jobIdPath: 'id',
        statusPath: 'status',
        resultPath: 'content',
      },
    },
  },
}, token);

console.log('\n=== MiniMax-H3 真实视频生成 ===');
const before = await me();
const submit = await api('POST', '/api/generations', {
  moduleCode: 'video', modelCode: 'MiniMax-H3',
  prompt: '一只橘猫在草地上奔跑，阳光明媚，电影感镜头',
  params: { durationSec: 6, aspectRatio: '16:9', resolution: '720p' },
}, token);
console.log(`提交 HTTP ${submit.status}  ${submit.json?.error ?? ''}`);
console.log(`初始状态=${submit.json?.task?.status}  任务=${submit.json?.taskId}`);

const vid = submit.json?.taskId;
let last = null;
if (vid) {
  for (let i = 0; i < 50; i++) {
    await sleep(6000);
    const t = (await api('GET', `/api/generations/${vid}`, undefined, token)).json?.task;
    if (!t) break;
    last = t;
    console.log(`  ${(i + 1) * 6}s: status=${t.status} progress=${t.progress}`);
    if (['succeeded', 'failed', 'canceled'].includes(t.status)) break;
  }
  console.log(`\n最终 status=${last?.status}`);
  if (last?.error) console.log(`错误：${last.error}`);
  if (last?.outputAssets?.length) {
    console.log('✅ 真实产物：');
    for (const a of last.outputAssets) console.log(`   ${a.kind}  ${a.url}`);
  }
  console.log(`积分 ${before} → ${await me()}`);
}
