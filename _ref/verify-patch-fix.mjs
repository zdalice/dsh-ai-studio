// 1) 复现测试：PATCH 只改备注，确认 mapping 不再被清空
// 2) 恢复被上一个 bug 清掉的 byKind.video 映射
const BASE = 'http://127.0.0.1:3210';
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

const ch = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.baseUrl.includes('cxts'));

// --- 恢复视频映射（火山方舟形状） ---
const videoMapping = {
  createPath: '/v1/contents/generations/tasks',
  queryPath: '/v1/contents/generations/tasks/{id}',
  createHeaders: { 'Idempotency-Key': '{requestId}' },
  bodyTemplate: { model: '{model}', content: [{ type: 'text', text: '{prompt}' }] },
  jobIdPath: 'id',
  statusPath: 'status',
  resultPath: 'content',
};
await api('PATCH', `/api/admin/channels/${ch.id}`, { mapping: { byKind: { video: videoMapping } } }, token);
console.log('已恢复 byKind.video 映射');

// --- 复现测试 ---
const snap = (c) => ({ protocol: c.protocol, models: c.models, weight: c.weight, enabled: c.enabled, mappingKeys: Object.keys(c.mapping ?? {}) });

const before = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.id === ch.id);
console.log('\n改备注前：', JSON.stringify(snap(before)));

await api('PATCH', `/api/admin/channels/${ch.id}`, { remark: '仅改备注的测试（第二次）' }, token);

const after = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.id === ch.id);
console.log('改备注后：', JSON.stringify(snap(after)));

const b = snap(before), a = snap(after);
const changed = Object.keys(b).filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]));
console.log(`\n被改动的字段：${changed.join(', ') || '（无）'}`);
console.log(changed.length === 1 && changed[0] === 'mappingKeys' ? '' : '');
if (JSON.stringify(a.mappingKeys) === JSON.stringify(b.mappingKeys)) {
  console.log('✅ 修复生效：字段映射不再被静默清空');
} else {
  console.log('❌ 仍在清空映射');
}

// --- 模型侧同样测一遍 ---
const models = (await api('GET', '/api/admin/models', undefined, token)).json.items;
const sd = models.find((m) => m.code.startsWith('seedance'));
console.log(`\nseedance 改前：单价=${sd.creditCost} 能力=${JSON.stringify(sd.capabilities)}`);
await api('PATCH', `/api/admin/models/${sd.id}`, { displayName: 'Seedance 2.5（视频）' }, token);
const sd2 = (await api('GET', '/api/admin/models', undefined, token)).json.items.find((m) => m.id === sd.id);
console.log(`seedance 改后：单价=${sd2.creditCost} 能力=${JSON.stringify(sd2.capabilities)}`);
console.log(Number(sd2.creditCost) === 300 ? '✅ 只改 displayName 不再把单价清零' : '❌ 单价仍被重置');
