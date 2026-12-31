// 恢复被 verify-probe.mjs 误删的 deepseek-flash。
//
// 说明：那个脚本原先挑「第一个含 deepseek 的探测名」来做导入测试，测完就删，
// 而那个名字正是用户已经导入好的模型。脚本已改成「只挑快照里不存在的新名字」，
// 这个脚本负责把已经造成的损失补回来。
//
// 用法：node restore-deepseek-flash.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:61795';

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
  return { status: res.status, ok: res.ok, json, text };
}

const channels = (await api('GET', '/ai-studio/channels')).json?.items ?? [];
const real = channels.find((c) => c.protocol !== 'mock' && c.baseUrl && !c.baseUrl.startsWith('mock:'));
if (!real) {
  console.error('没有可用的真实渠道，无法恢复');
  process.exit(1);
}

const models = (await api('GET', '/ai-studio/models?all=1')).json?.items ?? [];
const hit = models.find((m) => m.code === 'deepseek-flash');
if (hit) {
  console.log('deepseek-flash 已存在，无需恢复：' + JSON.stringify(hit));
  process.exit(0);
}

const res = await api('POST', '/ai-studio/models', {
  code: 'deepseek-flash',
  displayName: 'deepseek-flash',
  moduleCode: 'copy',
  kind: 'text',
  channelId: real.id,
  capabilities: {},
  creditCost: 0,
  creditUnit: 'per_call',
  enabled: true,
});
console.log('恢复 deepseek-flash：' + JSON.stringify(res.json));
const after = (await api('GET', '/ai-studio/models?all=1')).json?.items ?? [];
console.log('现有模型：' + after.map((m) => `${m.code}(${m.moduleCode}/${m.kind})`).join(', '));
if (!after.some((m) => m.code === 'deepseek-flash')) process.exit(1);
