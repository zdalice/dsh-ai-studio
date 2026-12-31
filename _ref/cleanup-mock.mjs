// 清理：把多轮自测产生的重复 mock 渠道收敛为一个，并把自测模型重新绑定过去。
const BASE = 'http://127.0.0.1:3210';

const login = await (await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'admin12345' }),
})).json();
const token = login.token ?? login.accessToken;
const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

const channels = (await (await fetch(`${BASE}/api/admin/channels`, { headers: H })).json()).items;
const models = (await (await fetch(`${BASE}/api/admin/models`, { headers: H })).json()).items;

const mockModels = models.filter((m) => m.code.startsWith('mock-'));
const mockChannels = channels.filter((c) => c.protocol === 'mock');
console.log(`mock 渠道 ${mockChannels.length} 个，自测模型 ${mockModels.length} 个`);

// 保留被自测模型引用的那个；都没有就保留最早创建的
const referenced = new Set(mockModels.map((m) => m.channelId).filter(Boolean));
let keep = mockChannels.find((c) => referenced.has(c.id)) ?? mockChannels[0];
if (!keep) {
  console.log('没有 mock 渠道，无需清理（下次 seed 会自动创建）');
  process.exit(0);
}

for (const c of mockChannels) {
  if (c.id === keep.id) continue;
  const res = await fetch(`${BASE}/api/admin/channels/${c.id}`, { method: 'DELETE', headers: H });
  console.log(`删除重复渠道 ${c.name} (${c.id}) → HTTP ${res.status}`);
}

// 把所有自测模型重新绑到保留的那个渠道
for (const m of mockModels) {
  if (m.channelId === keep.id) continue;
  const res = await fetch(`${BASE}/api/admin/models/${m.id}`, {
    method: 'PATCH',
    headers: H,
    body: JSON.stringify({ channelId: keep.id, enabled: true }),
  });
  console.log(`重绑模型 ${m.code} → HTTP ${res.status}`);
}

// 最终状态
const finalChannels = (await (await fetch(`${BASE}/api/admin/channels`, { headers: H })).json()).items;
const finalModels = (await (await fetch(`${BASE}/api/admin/models`, { headers: H })).json()).items;
console.log('\n=== 最终渠道 ===');
for (const c of finalChannels) {
  console.log(`  ${c.name} | ${c.protocol} | ${c.baseUrl} | 启用=${c.enabled} | key=${c.apiKeyMasked ?? '无'}`);
}
console.log('=== 启用中的模型 ===');
for (const m of finalModels.filter((x) => x.enabled)) {
  console.log(`  ${m.code} | ${m.displayName} | ${m.moduleCode}/${m.kind} | ${m.creditCost} 积分/${m.creditUnit} | 渠道=${m.channelId ? m.channelId.slice(0, 8) : '自动'}`);
}
