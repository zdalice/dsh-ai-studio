// 实证：PATCH 只传一个字段时，未传字段是否被静默重置为默认值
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
const snapshot = (c) => ({
  protocol: c.protocol, models: c.models, weight: c.weight, timeoutMs: c.timeoutMs,
  enabled: c.enabled, remark: c.remark, mappingKeys: Object.keys(c.mapping ?? {}),
});

console.log('PATCH 前：', JSON.stringify(snapshot(ch), null, 2));

// 只改备注，其它什么都不传
const r = await api('PATCH', `/api/admin/channels/${ch.id}`, { remark: '仅改备注的测试' }, token);
console.log(`\nPATCH {remark} → HTTP ${r.status}`);

const after = (await api('GET', '/api/admin/channels', undefined, token)).json.items.find((c) => c.id === ch.id);
console.log('PATCH 后：', JSON.stringify(snapshot(after), null, 2));

const before = snapshot(ch), now = snapshot(after);
const changed = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(now[k]));
console.log(`\n被意外改动的字段：${changed.length ? changed.join(', ') : '（无）'}`);
if (changed.includes('mappingKeys')) {
  console.log('⚠️ 字段映射被清空 —— byKind.video 配置已丢失');
}
