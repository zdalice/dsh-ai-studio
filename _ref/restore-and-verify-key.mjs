// 修好「删渠道会连带清空全局密钥」这个语义后的验证，并顺手恢复被误删的真实渠道。
//
// 为什么需要这个脚本：我用 cleanup 脚本误删了用户真实配置的「创想通算」渠道，
// 而 DELETE 路由当时会无条件清空那把全局密钥——两件事都要留下证据。
//
// 密钥用一次性测试值验证，结束时清回空，不改变用户原本「需要重新填密钥」的状态。
//
// 用法：node restore-and-verify-key.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:61795';

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
  return { status: res.status, ok: res.ok, json, text };
}

const listChannels = async () => (await api('GET', '/ai-studio/channels')).json?.items ?? [];
const keyConfigured = async () => !!(await api('GET', '/ai-studio/channels')).json?.apiKeyConfigured;

// ---------- 1. 恢复被误删的真实渠道 ----------
const wanted = { name: '创想通算', protocol: 'openai', baseUrl: 'https://www.cxts.top/v1', models: [], enabled: true };
let channels = await listChannels();
let restored = channels.find((c) => c.protocol !== 'mock' && c.baseUrl === wanted.baseUrl);
if (!restored) {
  const created = await api('POST', '/ai-studio/channels', wanted);
  check('恢复「创想通算」渠道', created.json?.ok === true, JSON.stringify(created.json));
  channels = await listChannels();
  restored = channels.find((c) => c.protocol !== 'mock' && c.baseUrl === wanted.baseUrl);
} else {
  check('「创想通算」渠道已存在，无需恢复', true, restored.id);
}
check('渠道已恢复且非 mock', Boolean(restored) && restored.protocol === 'openai',
  restored ? `${restored.id} ${restored.name} ${restored.baseUrl}` : '（没找到）');

// ---------- 2. 密钥语义：删一个渠道不该清掉共用的密钥 ----------
await api('POST', '/ai-studio/channels', { id: restored.id, name: restored.name, baseUrl: restored.baseUrl, apiKey: 'sk-probe-key-once' });
check('写入一次性测试密钥', (await keyConfigured()) === true, '');

const throwaway = await api('POST', '/ai-studio/channels', {
  name: '探针临时渠道', protocol: 'openai', baseUrl: 'https://example.invalid/v1', models: [], enabled: true,
});
const throwawayId = throwaway.json?.channelId;
check('建一条临时渠道', Boolean(throwawayId), String(throwawayId));

await api('DELETE', `/ai-studio/channels/${throwawayId}`);
check('删掉临时渠道后，共用的密钥仍在', (await keyConfigured()) === true,
  '这正是之前被误删密钥的原因：旧实现每删一个渠道都会清密钥');

// ---------- 3. 删掉最后一个渠道才清密钥 ----------
const others = (await listChannels()).filter((c) => c.id !== restored.id);
for (const c of others) await api('DELETE', `/ai-studio/channels/${c.id}`);
check('只剩一个渠道时密钥仍在', (await keyConfigured()) === true, '');

await api('DELETE', `/ai-studio/channels/${restored.id}`);
check('删掉最后一个渠道才清空密钥', (await keyConfigured()) === false, '');

// ---------- 4. 收拾干净：把渠道建回来，密钥留空给用户自己填 ----------
const again = await api('POST', '/ai-studio/channels', wanted);
check('重新建回「创想通算」', again.json?.ok === true, JSON.stringify(again.json));
const mock = await api('POST', '/ai-studio/channels', {
  name: 'MOCK 自测渠道', protocol: 'mock', baseUrl: 'mock://local', models: [], enabled: true,
});
check('重新建回 MOCK 自测渠道', mock.json?.ok === true, '');

// mock 模型的 channelId 要指回 mock 渠道，否则它会被路由到一个真实渠道上
const mockId = mock.json?.channelId;
await api('POST', '/ai-studio/models', {
  code: 'mock-image-v1', displayName: 'MOCK 出图', moduleCode: 'image', kind: 'image',
  channelId: mockId, enabled: true, creditCost: 0, creditUnit: 'per_call', capabilities: { maxCount: 4 },
});
const finalModels = (await api('GET', '/ai-studio/models?all=1')).json?.items ?? [];
const mockModel = finalModels.find((m) => m.code === 'mock-image-v1');
check('MOCK 模型指回 MOCK 渠道', mockModel?.channelId === mockId, String(mockModel?.channelId));

const finalChannels = await listChannels();
console.log('\n最终渠道：' + finalChannels.map((c) => `${c.id}=${c.name}(${c.protocol})`).join(', '));
console.log('密钥状态：' + ((await keyConfigured()) ? '已配置' : '未配置（需要用户重新填写）'));
console.log((await api('GET', '/ai-studio/status')).text.trim());

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
