// 探测「草稿」入口：找到第一个不是 404 Invalid URL 的路径就停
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

const ch = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.baseUrl.includes('cxts'));

const body = { model: '{model}', content: [{ type: 'text', text: '{prompt}' }] };

const candidates = [
  '/v1/contents/generations/drafts',
  '/v1/contents/generations/draft',
  '/v1/contents/generations',
  '/v1/video/drafts',
  '/v1/drafts',
  '/v1/contents/generations/tasks/drafts',
];

for (const p of candidates) {
  await api('PATCH', `/api/admin/channels/${ch.id}`, {
    mapping: {
      byKind: {
        video: {
          createPath: p,
          createHeaders: { 'Idempotency-Key': '{requestId}' },
          bodyTemplate: body,
        },
      },
    },
  }, token);

  const r = await api('POST', '/api/generations', {
    moduleCode: 'video', modelCode: 'seedance2.5',
    prompt: '一只橘猫在草地上奔跑', params: { durationSec: 5 },
  }, token);

  const err = r.json?.error ?? r.json?.task?.error ?? '';
  const submitted = r.status === 201 && ['running', 'pending'].includes(r.json?.task?.status);

  if (submitted) {
    console.log(`  ${p.padEnd(42)} ✅ 可提交！任务 ${r.json.taskId}`);
    break;
  }
  if (/Invalid URL|404/.test(err)) {
    console.log(`  ${p.padEnd(42)} ✗ 不存在`);
  } else {
    console.log(`  ${p.padEnd(42)} ? 存在 → ${err.slice(0, 150)}`);
  }
  await sleep(500);
}

// 还原成已知正确的成片入口，避免留下半配置状态
await api('PATCH', `/api/admin/channels/${ch.id}`, {
  mapping: {
    byKind: {
      video: {
        createPath: '/v1/contents/generations/tasks',
        queryPath: '/v1/contents/generations/tasks/{id}',
        createHeaders: { 'Idempotency-Key': '{requestId}' },
        bodyTemplate: body,
        jobIdPath: 'id',
        statusPath: 'status',
        resultPath: 'content',
      },
    },
  },
}, token);
console.log('\n已还原为成片入口配置。');
