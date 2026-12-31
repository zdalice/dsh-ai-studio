// 「获取可用模型」功能验证：探测两条入口、失败语义、名字猜测、以及导入一个模型的完整链路。
// 用法：node verify-probe.mjs [baseUrl]
// 会真的打上游（用凭证库里那把全局密钥）；导入的探针模型在结束时删掉。
import fs from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:61795';
const CLIENT = new URL('../ai-studio-dsh/client.js', import.meta.url);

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

// ---------- 1. 先找到一个可用渠道 ----------
// 要挑「真正有模型列表」的对话网关：mock 没有模型列表；
// Pollinations 这类免密钥的图片站 /models 只返回一两个名字，还会限速 1 张/45 秒，
// 拿它当被测对象会把「探测功能好不好」和「免费站限没限速」混在一起。
const channels = ((await api('GET', '/ai-studio/channels')).json?.items ?? []);
const candidates = channels.filter((c) => c.protocol !== 'mock' && c.mapping?.noAuth !== true);
const real = candidates.find((c) => /cxts|openai/i.test(`${c.name} ${c.baseUrl} ${c.protocol}`)) ?? candidates[0];
check('存在一个真实上游渠道可用于探测', Boolean(real), real ? `${real.name} ${real.baseUrl}` : channels.map((c) => c.name).join(', '));

if (!real) {
  console.log('\n没有真实渠道，跳过探测相关断言');
  process.exit(1);
}

// ---------- 2. 按 channelId 探测（渠道行按钮走的路径） ----------
const byId = await api('POST', '/ai-studio/probe', { channelId: real.id });
check('按 channelId 探测返回 200 + ok', byId.status === 200 && byId.json?.ok === true, String(byId.json?.detail));
check('探测带回模型名列表', Array.isArray(byId.json?.models) && byId.json.models.length > 0,
  `${byId.json?.models?.length} 个：${(byId.json?.models ?? []).slice(0, 4).join(', ')}…`);

// ---------- 3. 按 baseUrl 探测（表单按钮走的路径，配置还没保存） ----------
const byUrl = await api('POST', '/ai-studio/probe', { baseUrl: real.baseUrl, protocol: real.protocol, name: 'draft' });
check('按未保存的 baseUrl 也能探测', byUrl.status === 200 && byUrl.json?.ok === true, String(byUrl.json?.detail));
check('两条入口拿到同一份模型列表',
  JSON.stringify(byId.json?.models ?? []) === JSON.stringify(byUrl.json?.models ?? []), '');

// ---------- 4. 失败语义 ----------
const bad = await api('POST', '/ai-studio/probe', { baseUrl: 'https://example.invalid/v1', protocol: 'openai' });
check('坏地址返回 200 + ok:false（不是 500）', bad.status === 200 && bad.json?.ok === false, String(bad.json?.detail));
check('坏地址给出可读原因', typeof bad.json?.detail === 'string' && bad.json.detail.length > 0, String(bad.json?.detail).slice(0, 80));

const none = await api('POST', '/ai-studio/probe', {});
check('既没 channelId 也没 baseUrl 时返回 400', none.status === 400, `HTTP ${none.status}`);

const ghost = await api('POST', '/ai-studio/probe', { channelId: 'ch-doesnotexist' });
check('渠道不存在时返回 404', ghost.status === 404, `HTTP ${ghost.status}`);

// ---------- 5. 名字猜测：直接跑 client.js 里那份实现，不复制一份 --------
const src = fs.readFileSync(CLIENT, 'utf8');
const fnMatch = /function guessModelMeta\(code\) \{([\s\S]*?)\n    \}/.exec(src);
check('能从 client.js 里取到 guessModelMeta', Boolean(fnMatch), '');
let guess = () => ({ moduleCode: '?', kind: '?' });
if (fnMatch) {
  // eslint-disable-next-line no-new-func
  guess = new Function('code', fnMatch[1]);
}
const cases = [
  ['deepseek-flash', 'copy', 'text'],
  ['zhipu/glm-5.3', 'copy', 'text'],
  ['kimi/kimi-k3', 'copy', 'text'],
  ['qwen3.8-max', 'copy', 'text'],
  ['MiniMax-H3', 'video', 'video'],
  ['seedance2.0', 'video', 'video'],
  ['flux-1.1-pro', 'image', 'image'],
  ['some-unknown-model', 'copy', 'text'],
];
let guessBad = [];
for (const [name, moduleCode, kind] of cases) {
  const hit = guess(name);
  if (hit.moduleCode !== moduleCode || hit.kind !== kind) {
    guessBad.push(`${name}→${hit.moduleCode}/${hit.kind}（期望 ${moduleCode}/${kind}）`);
  }
}
check('名字猜测符合预期（视频只在明确像视频时才猜）', guessBad.length === 0, guessBad.join('; '));

// ---------- 6. 导入链路：按面板的逻辑提交一个模型 ----------
//
// 只挑「还没导入过」的名字来测。
// 之前这里挑的是第一个含 deepseek 的名字，测完就删——而那个名字早就是用户
// 自己导入好的模型了，于是脚本把用户的模型删掉了。清理逻辑绝不能建立在
// 「这个名字是我建的」这个未经检查的假设上：先用快照证明它是新的。
const codesBefore = new Set(((await api('GET', '/ai-studio/models?all=1')).json?.items ?? []).map((m) => m.code));
const probeName = (byId.json?.models ?? []).find((name) => !codesBefore.has(name));

if (!probeName) {
  check('导入链路：所有探测到的名字都已在用，跳过（不改动用户已有模型）', true,
    `已有 ${codesBefore.size} 个模型，上游返回 ${(byId.json?.models ?? []).length} 个名字`);
} else {
  const meta = guess(probeName);
  const imported = await api('POST', '/ai-studio/models', {
    code: probeName,
    displayName: probeName,
    moduleCode: meta.moduleCode,
    kind: meta.kind,
    channelId: real.id,
    capabilities: {},
    creditCost: 0,
    creditUnit: 'per_call',
    enabled: true,
  });
  check('把探测到的模型导入成功', imported.json?.ok === true, `${probeName} → ${meta.moduleCode}/${meta.kind}`);

  const listed = (await api('GET', '/ai-studio/models?all=1')).json?.items ?? [];
  const importedRow = listed.find((m) => m.code === probeName);
  check('导入的模型带上了渠道 id（避免被兜底渠道抢走）', importedRow?.channelId === real.id, String(importedRow?.channelId));
  check('导入的模型类型与猜测一致', importedRow?.kind === meta.kind && importedRow?.moduleCode === meta.moduleCode,
    `${importedRow?.moduleCode}/${importedRow?.kind}`);

  // 面板用「已存在」来禁用重复导入，靠的就是这个 code 比对
  check('已导入的模型会被面板识别为已存在', listed.map((m) => m.code).includes(probeName), '');

  // 只删自己刚建的（probeName 本来就通过快照证明是新的）
  const cleaned = await api('DELETE', `/ai-studio/models/${encodeURIComponent(probeName)}`);
  check('探针模型已清理', cleaned.json?.ok === true
    && !(((await api('GET', '/ai-studio/models?all=1')).json?.items ?? []).some((m) => m.code === probeName)), '');

  // 收尾自检：用户原有模型一个都不能少
  const codesAfter = new Set(((await api('GET', '/ai-studio/models?all=1')).json?.items ?? []).map((m) => m.code));
  const missing = [...codesBefore].filter((code) => code !== probeName && !codesAfter.has(code));
  check('用户原有模型一个都没被删', missing.length === 0, missing.length ? `少了 ${missing.join(', ')}` : `${codesAfter.size} 个`);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
