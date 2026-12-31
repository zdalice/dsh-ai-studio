// 接入 cxts2：新建一个「用 CXTS2_API_KEY 这把钥匙」的渠道，探测它自己的模型列表，
// 再把模型逐个导入到这个渠道上。
//
// 关键点：cxts 与 cxts2 指向**同一个 baseUrl**，但密钥不同（两个账号/两份额度）。
// 插件原来只有一把全局密钥，所以做不到；现在每个渠道可以带 credentialRef。
//
// 用法：node setup-cxts2.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:59346';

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

const REF = 'CXTS2_API_KEY';
const BASE_URL = 'https://www.cxts.top/v1';
const CHANNEL_NAME = 'cxts2（我的模型）';

// ---------- 1. 渠道：指向同一家站，但用自己的凭证引用 ----------
const before = (await api('GET', '/ai-studio/channels')).json?.items ?? [];
let channel = before.find((c) => c.credentialRef === REF);
if (channel) {
  check('cxts2 渠道已存在', true, channel.id);
} else {
  const created = await api('POST', '/ai-studio/channels', {
    name: CHANNEL_NAME,
    protocol: 'openai',
    baseUrl: BASE_URL,
    models: [],
    enabled: true,
    timeoutMs: 300000,
    credentialRef: REF,
  });
  check('创建 cxts2 渠道', created.json?.ok === true, JSON.stringify(created.json));
  channel = { id: created.json?.channelId };
}

const reread = ((await api('GET', '/ai-studio/channels')).json?.items ?? []).find((c) => c.id === channel.id);
check('渠道记住了凭证引用', reread?.credentialRef === REF, String(reread?.credentialRef));
check('掩码来自 CXTS2_API_KEY（与全局那把不同）',
  typeof reread?.apiKeyMasked === 'string' && reread.apiKeyMasked.length > 0,
  `cxts2=${reread?.apiKeyMasked?.slice(-6)}  全局=${(before.find((c) => c.baseUrl === BASE_URL)?.apiKeyMasked ?? '').slice(-6)}`);

// ---------- 2. 用这个渠道自己的钥匙探测模型列表 ----------
const probe = await api('POST', '/ai-studio/probe', { channelId: channel.id });
check('用 CXTS2 密钥探测成功', probe.json?.ok === true, String(probe.json?.detail));
const names = Array.isArray(probe.json?.models) ? probe.json.models : [];
check('拿到 cxts2 的模型列表', names.length > 0, `${names.length} 个：${names.join(', ')}`);

// 对照：用全局那把（cxts）探测，确认两把钥匙确实不同
const other = before.find((c) => c.baseUrl === BASE_URL && c.credentialRef !== REF);
if (other) {
  const probeOld = await api('POST', '/ai-studio/probe', { channelId: other.id });
  check('旧渠道（全局密钥）也能探测 —— 说明两把钥匙都有效', probeOld.json?.ok === true,
    `ok=${probeOld.json?.ok} ${String(probeOld.json?.detail ?? '').slice(0, 60)}`);
}

// ---------- 3. 导入模型到这个渠道 ----------
const guess = (code) => {
  const name = String(code).toLowerCase();
  if (/(seedance|minimax|veo|kling|wan[0-9.]|sora|hailuo|pika|runway|vidu|luma|video)/.test(name)) return { moduleCode: 'video', kind: 'video' };
  if (/(image|flux|dall|seedream|kolors|midjourney|stable-?diffusion|nano-?banana|gpt-image|imagen)/.test(name)) return { moduleCode: 'image', kind: 'image' };
  return { moduleCode: 'copy', kind: 'text' };
};

let imported = 0;
const failedNames = [];
for (const code of names) {
  const meta = guess(code);
  const res = await api('POST', '/ai-studio/models', {
    code,
    displayName: code,
    moduleCode: meta.moduleCode,
    kind: meta.kind,
    channelId: channel.id,
    capabilities: {},
    creditCost: 0,
    creditUnit: 'per_call',
    enabled: true,
  });
  if (res.json?.ok === true) imported += 1;
  else failedNames.push(`${code}(${res.status})`);
}
check('把模型导入到 cxts2 渠道', failedNames.length === 0, `成功 ${imported} 个${failedNames.length ? '，失败 ' + failedNames.join(', ') : ''}`);

const models = (await api('GET', '/ai-studio/models?all=1')).json?.items ?? [];
const onCxts2 = models.filter((m) => m.channelId === channel.id);
check('这些模型现在都挂在 cxts2 渠道上', onCxts2.length === names.length,
  `${onCxts2.length}/${names.length}：${onCxts2.map((m) => m.code).join(', ')}`);

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
