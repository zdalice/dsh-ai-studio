// 修正 seedance2.5 的计费单价，并打印完整字段便于核对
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
const sd = models.find((m) => m.code.startsWith('seedance'));
console.log('修正前：', JSON.stringify({
  code: sd.code, displayName: sd.displayName, creditCost: sd.creditCost,
  creditUnit: sd.creditUnit, enabled: sd.enabled, channelId: sd.channelId,
  capabilities: sd.capabilities,
}, null, 2));

if (Number(sd.creditCost) === 0) {
  const r = await api('PATCH', `/api/admin/models/${sd.id}`, {
    creditCost: 300,
    creditUnit: 'per_call',
    capabilities: { resolutions: ['720p', '1080p'], aspectRatios: ['16:9', '9:16'], durations: [5, 10], defaultDuration: 5 },
    displayName: 'Seedance 2.5（视频）',
  }, token);
  console.log(`\n改为 300 积分/次 → HTTP ${r.status}`);
  console.log('修正后 creditCost =', r.json?.model?.creditCost);
}

// 顺带核对：这条计费是否被真正读取（生成任务里的 creditCost 字段）
const generations = (await api('GET', '/api/generations?limit=5', undefined, token)).json.items;
console.log('\n最近任务：');
for (const g of generations.slice(0, 5)) {
  console.log(`  ${g.moduleCode}/${g.modelCode}  status=${g.status}  扣费=${g.creditCost}  creditState=${g.creditState}`);
}
