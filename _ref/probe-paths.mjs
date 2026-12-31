// 1) 重试真实文案调用（验证同步/异步判据修复）
// 2) 用零成本探针模型探测上游真实支持的 video / image 路径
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

// ---------- 1. 文案真实调用 ----------
console.log('=== 1. 文案：deepseek-flash 真实调用 ===');
const before = await me();
const submit = await api('POST', '/api/generations', {
  moduleCode: 'copy',
  modelCode: 'deepseek-flash',
  prompt: '为一款秋季新品燕麦拿铁写一句 20 字以内的朋友圈文案',
  params: { temperature: 0.7 },
}, token);
const task = submit.json?.task;
console.log(`  提交 HTTP ${submit.status}  状态=${task?.status}`);
if (task?.status === 'succeeded') {
  console.log(`  ✅ 同步直出成功，耗时即返回。真实内容：`);
  console.log('  ----------');
  console.log((task.outputAssets?.[0]?.text ?? '(空)').split('\n').map((l) => '  ' + l).join('\n'));
  console.log('  ----------');
  console.log(`  积分 ${before} → ${await me()}（扣 10）`);
} else if (task?.status === 'running' || task?.status === 'pending') {
  console.log('  仍是异步，等待轮询…');
  for (let i = 0; i < 10; i++) {
    await sleep(4000);
    const t = (await api('GET', `/api/generations/${task.id}`, undefined, token)).json?.task;
    if (t && ['succeeded', 'failed'].includes(t.status)) {
      console.log(`  最终 status=${t.status}`);
      if (t.outputAssets?.[0]?.text) console.log('  内容：' + t.outputAssets[0].text.slice(0, 300));
      if (t.error) console.log('  错误：' + t.error);
      break;
    }
  }
} else {
  console.log(`  ❌ 失败：${task?.error ?? submit.json?.error}`);
}

// ---------- 2. 探针模型 ----------
console.log('\n=== 2. 路径探测（零成本探针模型）===');
const allModels = (await api('GET', '/api/admin/models', undefined, token)).json.items;
for (const spec of [
  { code: 'probe-image', displayName: '路径探针(图)', moduleCode: 'image', kind: 'image' },
  { code: 'probe-video', displayName: '路径探针(视频)', moduleCode: 'video', kind: 'video' },
]) {
  if (allModels.some((m) => m.code === spec.code)) continue;
  await api('POST', '/api/admin/models', {
    ...spec, channelId: ch.id, enabled: true, creditCost: 0, creditUnit: 'per_call', capabilities: {},
  }, token);
}

const probeVideo = [
  '/v1/video/generations',
  '/v1/videos/generations',
  '/v1/video/create',
  '/v1/tasks',
  '/v1/contents/generations/tasks',
  '/v2/videos/generations',
  '/v1/videos/create',
];
const probeImage = [
  '/v1/images/generations',
  '/v1/image/generations',
  '/v1/images/create',
];

async function tryPath(pathTemplate, moduleCode, modelCode) {
  await api('PATCH', `/api/admin/channels/${ch.id}`, { mapping: { createPath: pathTemplate } }, token);
  const r = await api('POST', '/api/generations', {
    moduleCode, modelCode,
    prompt: 'probe',
    params: moduleCode === 'video' ? { durationSec: 5 } : { width: 1024, height: 1024, count: 1 },
  }, token);
  const err = r.json?.error ?? r.json?.task?.error ?? '';
  const taskId = r.json?.taskId;
  let status = r.json?.task?.status ?? '';
  if (taskId && (status === 'running' || status === 'pending')) {
    // 能提交成功说明路径与参数都对上了
    return { verdict: '✅ 可用（已提交，任务 ' + taskId.slice(0, 8) + '）', err: '' };
  }
  if (/Invalid URL|404/.test(err)) return { verdict: '✗ 路径不存在', err };
  if (/HTTP 4\d\d/.test(err)) return { verdict: '? 路径存在但请求被拒', err };
  return { verdict: '? 其他', err };
}

console.log('--- 视频路径 ---');
for (const p of probeVideo) {
  const r = await tryPath(p, 'video', 'probe-video');
  console.log(`  ${p.padEnd(34)} ${r.verdict}${r.err ? '  ← ' + r.err.slice(0, 110) : ''}`);
}

console.log('--- 图片路径 ---');
for (const p of probeImage) {
  const r = await tryPath(p, 'image', 'probe-image');
  console.log(`  ${p.padEnd(34)} ${r.verdict}${r.err ? '  ← ' + r.err.slice(0, 110) : ''}`);
}

// 还原渠道映射，别留下探测痕迹
await api('PATCH', `/api/admin/channels/${ch.id}`, { mapping: {} }, token);
console.log('\n已还原渠道字段映射为空（即使用默认路径）。');
