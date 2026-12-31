// 收尾：删除 MiniMax-H3 探针模型，停用跑不通的 seedance2.5，并打印最终可用状态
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

const models = (await api('GET', '/api/admin/models', undefined, token)).json.items;

for (const m of models) {
  if (m.code === 'MiniMax-H3') {
    const r = await api('DELETE', `/api/admin/models/${m.id}`, undefined, token);
    console.log(`删除探针模型 MiniMax-H3 → HTTP ${r.status}`);
  }
  if (m.code === 'seedance2.5' && m.enabled) {
    const r = await api('PATCH', `/api/admin/models/${m.id}`, { enabled: false }, token);
    console.log(`停用 seedance2.5（缺草稿接口，暂时跑不通）→ HTTP ${r.status}`);
  }
}

console.log('\n=== 最终渠道 ===');
for (const c of (await api('GET', '/api/admin/channels', undefined, token)).json.items) {
  console.log(`  ${c.name} | ${c.protocol} | ${c.baseUrl} | 启用=${c.enabled} | key=${c.apiKeyMasked ?? '无'}`);
}

console.log('\n=== 最终模型（按模块）===');
const all = (await api('GET', '/api/admin/models', undefined, token)).json.items;
for (const mod of ['image', 'copy', 'video']) {
  const list = all.filter((m) => m.moduleCode === mod);
  const on = list.filter((m) => m.enabled);
  console.log(`  [${mod}] 共 ${list.length} 个，启用 ${on.length} 个`);
  for (const m of list) {
    console.log(`     ${m.enabled ? '✅' : '⬜'} ${m.code.padEnd(20)} ${m.displayName}  ${m.creditCost}/${m.creditUnit}`);
  }
}

console.log('\n=== 各模块公开可用模型（前端据此决定能否生成）===');
for (const mod of ['image', 'copy', 'video']) {
  const pub = (await api('GET', `/api/models?module=${mod}`)).json;
  const items = pub.items ?? pub.models ?? [];
  console.log(`  ${mod}: ${items.length} 个 ${items.length ? '→ ' + items.map((x) => x.code).join(', ') : '（不可生成）'}`);
}
