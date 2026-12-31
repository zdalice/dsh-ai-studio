// 打印渠道与模型的最终归属，便于人工核对（不显示任何密钥内容）。
const BASE = process.argv[2] ?? 'http://127.0.0.1:59346';

async function api(path) {
  const res = await fetch(`${BASE}${path}`);
  const text = await res.text();
  try { return JSON.parse(text); } catch { return undefined }
}

const channels = (await api('/ai-studio/channels'))?.items ?? [];
const models = (await api('/ai-studio/models?all=1'))?.items ?? [];
const byId = new Map(channels.map((c) => [c.id, c]));

console.log('渠道：');
for (const c of channels) {
  console.log(`  ${c.id}  ${c.name}`);
  console.log(`     协议=${c.protocol}  ${c.baseUrl}`);
  console.log(`     凭证引用=${c.credentialRef || '(全局 AI_STUDIO_UPSTREAM_API_KEY)'}  掩码=${c.apiKeyMasked || '(无)'}`);
}

console.log('\n模型归属：');
for (const c of channels) {
  const own = models.filter((m) => m.channelId === c.id);
  if (own.length === 0) continue;
  console.log(`  ${c.name}  (${own.length} 个)`);
  for (const m of own) console.log(`     ${m.code}  [${m.moduleCode}/${m.kind}]`);
}
const orphan = models.filter((m) => !byId.has(m.channelId));
if (orphan.length) {
  console.log('  （未指定渠道 / 自动路由）');
  for (const m of orphan) console.log(`     ${m.code}  [${m.moduleCode}/${m.kind}]`);
}
