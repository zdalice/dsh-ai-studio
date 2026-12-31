// 清理验证脚本留下的重复 MOCK 渠道。
//
// 重要：这个脚本**只允许动 protocol === 'mock' 的渠道**。
// 早先的版本会「保留被模型引用的那个、删掉其余」，结果把用户真实配置的
// 上游渠道（创想通算）当成多余项删掉了——验证脚本的清理逻辑绝不能碰到
// 用户自己建的渠道，哪怕多留几条 mock 也不能删错一条真的。
//
// 用法：node cleanup-plugin-state.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:61795';

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
  return { status: res.status, json, text };
}

const channels = ((await api('GET', '/ai-studio/channels')).json?.items ?? []).slice();
const models = ((await api('GET', '/ai-studio/models?all=1')).json?.items ?? []).slice();
console.log('channels:', channels.map((c) => `${c.id}=${c.name}(${c.protocol})`).join(', '));
console.log('models  :', models.map((m) => `${m.code}->${m.channelId ?? '-'}`).join(', '));

const mocks = channels.filter((c) => c.protocol === 'mock');
const nonMock = channels.filter((c) => c.protocol !== 'mock');
console.log(`mock ${mocks.length} 条，非 mock ${nonMock.length} 条（非 mock 一律不碰）`);

// 被模型引用的 mock 必须留；其余 mock 才是验证脚本的残留
const referenced = new Set(models.map((m) => m.channelId).filter(Boolean));
let keepMock = mocks.find((c) => referenced.has(c.id)) ?? mocks[0];
if (!keepMock) keepMock = mocks.find((c) => (c.models ?? []).length === 0);

for (const c of mocks) {
  if (keepMock && c.id === keepMock.id) continue;
  const del = await api('DELETE', `/ai-studio/channels/${c.id}`);
  console.log(`delete mock ${c.id} (${c.name}) -> ${del.status} ${del.text.trim()}`);
}

const after = (await api('GET', '/ai-studio/channels')).json?.items ?? [];
const stillMock = after.filter((c) => c.protocol === 'mock').length;
const stillReal = after.filter((c) => c.protocol !== 'mock').length;
console.log('kept    :', after.map((c) => `${c.id}=${c.name}`).join(', '));
console.log((await api('GET', '/ai-studio/status')).text.trim());

// 非 mock 渠道一条都不该少
if (stillReal !== nonMock.length) {
  console.error(`FAIL: 非 mock 渠道从 ${nonMock.length} 变成 ${stillReal}`);
  process.exit(1);
}
if (stillMock > 1) {
  console.error(`FAIL: 还剩 ${stillMock} 条 mock`);
  process.exit(1);
}
console.log('OK');
