// A) 删除全部 mock 渠道与 mock 模型
// B) 零风险探测视频入口：用不存在的模型名，路径存在与否可辨，但绝不会真的发起渲染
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

/* ---------------- A. 清理 mock ---------------- */
console.log('=== A. 清理 mock ===');
for (const c of (await api('GET', '/api/admin/channels', undefined, token)).json.items) {
  if (c.protocol === 'mock' || c.name.includes('MOCK')) {
    const r = await api('DELETE', `/api/admin/channels/${c.id}`, undefined, token);
    console.log(`  删除渠道「${c.name}」(${c.protocol}) → HTTP ${r.status}`);
  }
}
for (const m of (await api('GET', '/api/admin/models', undefined, token)).json.items) {
  if (m.code.startsWith('mock-')) {
    const r = await api('DELETE', `/api/admin/models/${m.id}`, undefined, token);
    console.log(`  删除模型 ${m.code} → HTTP ${r.status}`);
  }
}

/* ---------------- B. 零风险探测视频入口 ---------------- */
console.log('\n=== B. 视频入口探测（用不存在的模型名，不可能真发起渲染）===');
const ch = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.baseUrl.includes('cxts'));

// 需要一个 code 是假名的模型预设，上游才会回"模型不存在"
const ghost = 'zzz-no-such-model-zzz';
if (!(await api('GET', '/api/admin/models', undefined, token)).json.items.some((m) => m.code === ghost)) {
  await api('POST', '/api/admin/models', {
    code: ghost, displayName: '幽灵探针', moduleCode: 'video', kind: 'video',
    channelId: ch.id, enabled: true, creditCost: 0, creditUnit: 'per_call', capabilities: {},
  }, token);
}

const savedMapping = ch.mapping;
const candidates = [
  '/v1/contents/generations/tasks',
  '/v1/video/generations',
  '/v1/videos',
  '/v1/videos/generations',
  '/v1/video/create',
  '/v1/generations/tasks',
  '/v1/video/tasks',
  '/v1/contents/generations',
  '/v1/contents/generations/drafts',
  '/v1/tasks',
];

const exists = [];
for (const p of candidates) {
  await api('PATCH', `/api/admin/channels/${ch.id}`, {
    mapping: {
      byKind: {
        video: {
          createPath: p,
          createHeaders: { 'Idempotency-Key': '{requestId}' },
          bodyTemplate: { model: '{model}', content: [{ type: 'text', text: '{prompt}' }] },
        },
      },
    },
  }, token);

  const r = await api('POST', '/api/generations', {
    moduleCode: 'video', modelCode: ghost, prompt: 'probe', params: { durationSec: 5 },
  }, token);
  const err = r.json?.error ?? r.json?.task?.error ?? '';

  if (/Invalid URL/i.test(err)) {
    console.log(`  ${p.padEnd(36)} ✗ 不存在`);
  } else {
    console.log(`  ${p.padEnd(36)} ✅ 存在 → ${err.slice(0, 130)}`);
    exists.push({ path: p, err });
  }
  await sleep(400);
}

// 还原渠道映射与幽灵模型
await api('PATCH', `/api/admin/channels/${ch.id}`, { mapping: savedMapping ?? {} }, token);
const ghostModel = (await api('GET', '/api/admin/models', undefined, token)).json.items.find((m) => m.code === ghost);
if (ghostModel) await api('DELETE', `/api/admin/models/${ghostModel.id}`, undefined, token);
console.log('\n已还原渠道映射并删除幽灵探针模型。');
