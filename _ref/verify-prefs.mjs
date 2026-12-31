// 「记住上次选择」的验证：偏好必须存在 Host 上（不再依赖浏览器 localStorage）。
//
// 为什么改成 Host：localStorage 是「这台浏览器」的状态，隐私模式/被策略禁用/换浏览器就没了；
// 而且它解释不了「上次说了还是没记住」。现在 /prefs 存在插件数据里，客户端打卡时先读它。
//
// 用法：node verify-prefs.mjs [baseUrl]
import fs from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:64036';
const CLIENT = new URL('../ai-studio-dsh/client.js', import.meta.url);

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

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

const KEY = 'model:__verify__';
const VALUE = 'probe-model-中文';

// 基线：当前的偏好快照，结束时恢复，不污染用户的真实选择
const before = (await api('GET', '/ai-studio/prefs')).json?.items ?? {};

const write = await api('POST', '/ai-studio/prefs', { key: KEY, value: VALUE });
check('写入偏好成功', write.json?.ok === true, JSON.stringify(write.json));

const read = await api('GET', '/ai-studio/prefs');
check('读回偏好一致（含中文值）', read.json?.items?.[KEY] === VALUE, String(read.json?.items?.[KEY] ?? ''));

const all = Object.keys(read.json?.items ?? {});
check('偏好接口返回的是键值对象', Array.isArray(all), `${all.length} 条`);

const bad = await api('POST', '/ai-studio/prefs', { key: 'bad key !!! \n', value: 'x' });
check('非法键被拒绝', bad.status === 400, `HTTP ${bad.status}`);

const tooLong = await api('POST', '/ai-studio/prefs', { key: 'model:x', value: 'x'.repeat(600) });
check('超长值被拒绝', tooLong.status === 400, `HTTP ${tooLong.status}`);

const del = await api('POST', '/ai-studio/prefs', { key: KEY, value: '' });
const afterDel = await api('GET', '/ai-studio/prefs');
check('空值 = 删除这条偏好', del.json?.ok === true && !(KEY in (afterDel.json?.items ?? {})), '');

// 偏好在 KV 的全局对象里（表集合在创建单元时固定，后加的表读不回来——prefs 踩过）
const store = (await api('GET', '/ai-studio/_debug/store')).json;
check('偏好在 KV 全局对象里持久化', Array.isArray(store?.kvGlobal?.prefs),
  `kvGlobal.prefs=${Array.isArray(store?.kvGlobal?.prefs) ? store.kvGlobal.prefs.length + ' 条' : '不存在'}`);

// 前端接线
const src = fs.readFileSync(CLIENT, 'utf8');
check('客户端从 Host 读偏好', /apiRequest\('\/prefs'\)/.test(src), '');
check('客户端把偏好写回 Host', /apiRequest\('\/prefs', \{ method: 'POST'/.test(src), '');
check('模块加载等偏好到位后才拉（避免先按默认模块闪一下）', /if \(prefs === null\) return undefined/.test(src), '');
check('模型选择写入偏好', /prefSet\('model:' \+ moduleCode/.test(src), '');
check('模型加载优先用偏好', /prefGet\('model:' \+ moduleCode\)/.test(src), '');
check('分类与尺寸也走同一套偏好', /prefSet\('category:' \+ moduleCode/.test(src) && /prefGet\('size:' \+ moduleCode/.test(src), '');

// 恢复现场：把我动过的键还原（其它键本来就没动）
for (const [key, value] of Object.entries(before)) await api('POST', '/ai-studio/prefs', { key, value });
for (const key of Object.keys((await api('GET', '/ai-studio/prefs')).json?.items ?? {})) {
  if (!(key in before)) await api('POST', '/ai-studio/prefs', { key, value: '' });
}

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
