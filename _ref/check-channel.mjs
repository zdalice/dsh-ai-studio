// 检查用户刚配置的渠道是否真的可用
const BASE = 'http://127.0.0.1:3210';

const login = await (await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'admin12345' }),
})).json();
const token = login.token ?? login.accessToken;
const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

const channels = (await (await fetch(`${BASE}/api/admin/channels`, { headers: H })).json()).items;
console.log('=== 当前渠道 ===');
for (const c of channels) {
  console.log(`  ${c.name} | ${c.protocol} | ${c.baseUrl} | 启用=${c.enabled} | key=${c.apiKeyMasked ?? '无'} | 模型列表=${c.models.length ? c.models.join(',') : '(空=通吃)'}`);
}

const target = channels.find((c) => c.name.includes('创想') || c.baseUrl.includes('cxts'));
if (!target) {
  console.log('\n未找到「创想通算」渠道 —— 弹窗里的「保存」可能还没点。');
  process.exit(0);
}

console.log(`\n=== 测试连接：${target.name} (${target.baseUrl}) ===`);
const res = await fetch(`${BASE}/api/admin/channels/${target.id}/test`, { method: 'POST', headers: H });
const j = await res.json();
console.log(`  ok=${j.ok}`);
console.log(`  detail=${j.detail}`);

// 顺带看看模型绑定情况：这才是能否出图的关键
const models = (await (await fetch(`${BASE}/api/admin/models`, { headers: H })).json()).items;
console.log('\n=== 模型绑定情况 ===');
for (const m of models) {
  const ch = channels.find((c) => c.id === m.channelId);
  console.log(`  ${m.code.padEnd(18)} 启用=${String(m.enabled).padEnd(5)} 渠道=${ch ? ch.name : '(自动路由)'}  单价=${m.creditCost}/${m.creditUnit}`);
}
