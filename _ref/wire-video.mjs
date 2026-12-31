// 用 byKind.video 给同一渠道配上火山方舟形状的视频协议，并发一次真实视频生成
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

// 火山方舟（Volcengine ARK）形状的视频协议。只覆盖 video，不影响该渠道的文案走 OpenAI 形状。
const videoMapping = {
  createPath: '/v1/contents/generations/tasks',
  queryPath: '/v1/contents/generations/tasks/{id}',
  createHeaders: { 'Idempotency-Key': '{requestId}' },
  bodyTemplate: {
    model: '{model}',
    content: [{ type: 'text', text: '{prompt}' }],
  },
  jobIdPath: 'id',
  statusPath: 'status',
  resultPath: 'content',
};

const patch = await api('PATCH', `/api/admin/channels/${ch.id}`, { mapping: { byKind: { video: videoMapping } } }, token);
console.log(`配置 byKind.video → HTTP ${patch.status}`);

// 确认文案没被影响：deepseek-flash 仍应同步直出
console.log('\n=== 回归：文案仍走 OpenAI 形状 ===');
const c = await api('POST', '/api/generations', {
  moduleCode: 'copy', modelCode: 'deepseek-flash', prompt: '用一句话形容秋天的第一杯咖啡',
}, token);
console.log(`  HTTP ${c.status} 状态=${c.json?.task?.status} 内容=${(c.json?.task?.outputAssets?.[0]?.text ?? '').slice(0, 60)}`);

// ---------- 真实视频生成 ----------
console.log('\n=== 视频：seedance2.0 真实调用（方舟协议）===');
const before = await me();
const submit = await api('POST', '/api/generations', {
  moduleCode: 'video',
  modelCode: 'seedance2.0',
  prompt: '一只橘猫在草地上奔跑，阳光明媚，电影感镜头',
  params: { durationSec: 5, aspectRatio: '16:9', resolution: '720p' },
}, token);
console.log(`  提交 HTTP ${submit.status}  ${submit.json?.error ?? ''}`);
const task0 = submit.json?.task;
if (task0) console.log(`  任务状态=${task0.status}  id=${task0.id}`);

const vid = submit.json?.taskId;
let last = null;
if (vid) {
  for (let i = 0; i < 40; i++) {
    await sleep(6000);
    const t = (await api('GET', `/api/generations/${vid}`, undefined, token)).json?.task;
    if (!t) break;
    last = t;
    if (i % 3 === 0) console.log(`  ${(i + 1) * 6}s: status=${t.status} progress=${t.progress}`);
    if (['succeeded', 'failed', 'canceled'].includes(t.status)) break;
  }
  console.log(`  最终 status=${last?.status}`);
  if (last?.error) console.log(`  错误：${last.error}`);
  if (last?.outputAssets?.length) {
    console.log(`  ✅ 产物：`);
    for (const a of last.outputAssets) console.log(`     ${a.kind} ${a.url}`);
  }
  console.log(`  积分 ${before} → ${await me()}`);
}
