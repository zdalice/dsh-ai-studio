// 恢复 2026-12-14 重启时被半截快照盖掉的数据：
//   · 丢失的 2 条渠道（MOCK 自测、Pollinations 免费生图）
//   · 用户导入的模型（从 cxts2 上游重新拉全量并导入）
// 并核对 mock-image-v1 / sana 是否指回对应渠道。
//
// 用法：node recover-20261214.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:55434';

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
  return { status: res.status, json, text };
}

const listChannels = async () => (await api('GET', '/ai-studio/channels')).json?.items ?? [];
const listModels = async () => (await api('GET', '/ai-studio/models?all=1')).json?.items ?? [];

let channels = await listChannels();

// ---------- 1. MOCK 自测渠道 ----------
let mock = channels.find((c) => c.protocol === 'mock');
if (!mock) {
  const created = await api('POST', '/ai-studio/channels', {
    name: 'MOCK 自测渠道', protocol: 'mock', baseUrl: 'mock://local', models: [], enabled: true,
  });
  check('恢复 MOCK 自测渠道', created.json?.ok === true, JSON.stringify(created.json));
  mock = { id: created.json?.channelId };
} else {
  check('MOCK 自测渠道已存在', true, mock.id);
}

// ---------- 2. Pollinations 免费生图 ----------
let poll = (await listChannels()).find((c) => c.baseUrl === 'https://image.pollinations.ai');
if (!poll) {
  const created = await api('POST', '/ai-studio/channels', {
    name: 'Pollinations 免费生图（提示词请用英文）',
    protocol: 'custom',
    baseUrl: 'https://image.pollinations.ai',
    models: [],
    enabled: true,
    timeoutMs: 180000,
    mapping: {
      noAuth: true,
      byKind: {
        image: {
          createMethod: 'GET',
          createPath: '/prompt/{prompt}?model={model}&width={width}&height={height}&nologo=true&seed={seed}',
          binaryOutput: true,
        },
      },
    },
  });
  check('恢复 Pollinations 渠道', created.json?.ok === true, JSON.stringify(created.json));
  poll = { id: created.json?.channelId };
} else {
  check('Pollinations 渠道已存在', true, poll.id);
}

// ---------- 3. 把 mock / sana 指回各自渠道 ----------
const models0 = await listModels();
const mockModel = models0.find((m) => m.code === 'mock-image-v1');
if (mockModel) {
  const fixed = await api('POST', '/ai-studio/models', {
    code: 'mock-image-v1', displayName: 'MOCK 出图', moduleCode: 'image', kind: 'image',
    channelId: mock.id, enabled: true, creditCost: 0, creditUnit: 'per_call', capabilities: { maxCount: 4 },
  });
  check('mock-image-v1 指回 MOCK 渠道', fixed.json?.ok === true, mock.id);
}

const sanaModel = models0.find((m) => m.code === 'sana');
if (sanaModel) {
  const fixed = await api('POST', '/ai-studio/models', {
    code: 'sana', displayName: '免费出图 · Pollinations', moduleCode: 'image', kind: 'image',
    channelId: poll.id, enabled: true, creditCost: 0, creditUnit: '免费', capabilities: { maxCount: 1 },
  });
  check('sana 指回 Pollinations 渠道', fixed.json?.ok === true, poll.id);
}

// ---------- 4. 从 cxts2 重新导入全部模型 ----------
const cxts2 = (await listChannels()).find((c) => c.protocol !== 'mock' && c.baseUrl && c.baseUrl.includes('cxts.top'));
check('找到 cxts2 渠道', Boolean(cxts2), cxts2 ? `${cxts2.id} ${cxts2.name}` : '（无）');

let names = [];
if (cxts2) {
  const probe = await api('POST', '/ai-studio/probe', { channelId: cxts2.id });
  names = Array.isArray(probe.json?.models) ? probe.json.models : [];
  check('从上游拿到模型列表', probe.json?.ok === true && names.length > 0, `${names.length} 个`);
}

const guess = (code) => {
  const n = String(code).toLowerCase();
  if (/(seedance|minimax|veo|kling|wan[0-9.]|sora|hailuo|pika|runway|vidu|luma|video)/.test(n)) return { moduleCode: 'video', kind: 'video' };
  if (/(image|flux|dall|seedream|kolors|midjourney|stable-?diffusion|nano-?banana|gpt-image|imagen)/.test(n)) return { moduleCode: 'image', kind: 'image' };
  return { moduleCode: 'copy', kind: 'text' };
};

let imported = 0;
const failed = [];
for (const code of names) {
  const meta = guess(code);
  const res = await api('POST', '/ai-studio/models', {
    code, displayName: code, moduleCode: meta.moduleCode, kind: meta.kind,
    channelId: cxts2.id, capabilities: {}, creditCost: 0, creditUnit: 'per_call', enabled: true,
  });
  if (res.json?.ok === true) imported += 1;
  else failed.push(`${code}(${res.status})`);
}
check('模型全部导入到 cxts2', failed.length === 0, `成功 ${imported} 个${failed.length ? '，失败 ' + failed.join(',') : ''}`);

// ---------- 5. 汇总 ----------
const finalChannels = await listChannels();
const finalModels = await listModels();
const works = (await api('GET', '/ai-studio/works?limit=100')).json?.items ?? [];
console.log('\n渠道：');
for (const c of finalChannels) console.log(`  ${c.id}  ${c.name}  (${finalModels.filter((m) => m.channelId === c.id).length} 个模型)`);
console.log(`模型：${finalModels.length} 个`);
console.log(`作品：${works.length} 件`);
check('渠道恢复到 4 条', finalChannels.length === 4, `${finalChannels.length} 条`);
check('模型数量与上游一致', finalModels.length === names.length + 2,
  `${finalModels.length} = 上游 ${names.length} + mock-image-v1 + sana`);

const bad = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - bad.length}，失败 ${bad.length} =====`);
if (bad.length) process.exit(1);
