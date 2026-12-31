// 端到端验证模型网关：建 mock 渠道 → 建模型 → 出图（异步轮询）/文案（同步直出）/视频（失败返还）
// 用法：node verify-gateway.mjs <baseUrl>
const BASE = (process.argv[2] || 'http://127.0.0.1:3210').replace(/\/+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let token = '';
async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      // 无请求体时不要带 Content-Type，否则 Fastify 会报空 JSON 体
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: res.status, ok: res.ok, json, text };
}

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

// ---------- 1. 登录 ----------
const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
if (!login.ok) { console.error('登录失败', login.status, login.text); process.exit(1); }
token = login.json.token ?? login.json.accessToken ?? login.json.data?.token;
check('管理员登录', Boolean(token), `credits=${login.json.user?.credits ?? login.json.credits}`);

const creditsOf = async () => {
  const me = await api('GET', '/api/auth/me');
  return Number(me.json?.user?.credits ?? me.json?.credits);
};
const startCredits = await creditsOf();
console.log(`初始积分：${startCredits}`);

// ---------- 2. 复用或新建 mock 渠道 ----------
// 必须幂等：否则每跑一次测试就多留一个渠道，开发库会被测试数据堆满
const existingChannels = (await api('GET', '/api/admin/channels')).json?.items ?? [];
// 记下测试开始前就存在的东西，结束时只清理本次新建的，避免污染开发库
const preExistingChannelIds = new Set(existingChannels.map((c) => c.id));
const preExistingModelCodes = new Set(
  ((await api('GET', '/api/admin/models')).json?.items ?? []).map((m) => m.code),
);

const reused = existingChannels.find((c) => c.protocol === 'mock');
let channelId = reused?.id;
if (channelId) {
  check('复用已有 mock 渠道', true, channelId.slice(0, 8));
} else {
  const chCreate = await api('POST', '/api/admin/channels', {
    name: 'MOCK 自测渠道',
    protocol: 'mock',
    baseUrl: 'mock://local',
    models: [],
    enabled: true,
    remark: '内置离线渠道，用于验证链路，不产生真实调用',
  });
  check('创建 mock 渠道', chCreate.ok, `HTTP ${chCreate.status}`);
  channelId = chCreate.json?.channel?.id;
}

const chTest = await api('POST', `/api/admin/channels/${channelId}/test`);
check('渠道连通性测试', chTest.ok && chTest.json?.ok === true, chTest.json?.detail);

// 密钥掩码：确认接口不回显明文
const chList = await api('GET', '/api/admin/channels');
const listed = (chList.json?.items ?? []).find((c) => c.id === channelId);
check('渠道列表不泄露密钥字段', listed !== undefined && !('apiKeyEnc' in listed), `keys=${Object.keys(listed ?? {}).join(',')}`);

// ---------- 3. 建三个模型 ----------
const models = [
  { code: 'mock-image-v1', displayName: 'MOCK 出图', moduleCode: 'image', kind: 'image', creditCost: 135, creditUnit: 'per_call' },
  { code: 'mock-copy-v1', displayName: 'MOCK 文案', moduleCode: 'copy', kind: 'text', creditCost: 10, creditUnit: 'per_call' },
  { code: 'mock-video-v1', displayName: 'MOCK 视频', moduleCode: 'video', kind: 'video', creditCost: 300, creditUnit: 'per_call' },
];
const modelIds = {};
for (const m of models) {
  const r = await api('POST', '/api/admin/models', { ...m, channelId, enabled: true, capabilities: { maxCount: 4 } });
  if (r.status === 409) {
    // 已存在则直接启用并重新绑定渠道
    const all = await api('GET', '/api/admin/models');
    const found = (all.json?.items ?? []).find((x) => x.code === m.code);
    if (found) {
      await api('PATCH', `/api/admin/models/${found.id}`, { channelId, enabled: true, creditCost: m.creditCost });
      modelIds[m.code] = found.id;
    }
    check(`模型 ${m.code}`, Boolean(found), '已存在，改为启用并绑定 mock 渠道');
  } else {
    modelIds[m.code] = r.json?.model?.id;
    check(`模型 ${m.code}`, r.ok, `HTTP ${r.status}`);
  }
}

// 公开模型列表应能看到它们
const pub = await api('GET', '/api/models?module=image');
const pubCodes = (pub.json?.items ?? pub.json?.models ?? []).map((x) => x.code);
check('公开模型列表含 mock 模型', pubCodes.includes('mock-image-v1'), `含 ${pubCodes.length} 个`);

// ---------- 4. 图片：异步轮询 ----------
console.log('\n--- 图片生成（异步） ---');
const imgSubmit = await api('POST', '/api/generations', {
  moduleCode: 'image',
  modelCode: 'mock-image-v1',
  prompt: '一杯冒热气的拿铁，木质桌面，晨光',
  params: { width: 1024, height: 1024, count: 1 },
});
check('提交图片任务', imgSubmit.status === 201 && Boolean(imgSubmit.json?.taskId), `HTTP ${imgSubmit.status} ${imgSubmit.json?.error ?? ''}`);
let imgTask = imgSubmit.json?.task;
const imgId = imgSubmit.json?.taskId;

const afterHold = await creditsOf();
check('提交后已预扣 135 积分', Math.abs((startCredits - afterHold) - 135) < 0.001, `${startCredits} → ${afterHold}`);

let imgFinal = null;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const r = await api('GET', `/api/generations/${imgId}`);
  const t = r.json?.task;
  if (!t) break;
  if (i % 4 === 0) console.log(`  轮询 ${i}s: status=${t.status} progress=${t.progress}`);
  if (t.status === 'succeeded' || t.status === 'failed' || t.status === 'canceled') { imgFinal = t; break; }
}
check('图片任务最终成功', imgFinal?.status === 'succeeded', `status=${imgFinal?.status} error=${imgFinal?.error ?? '-'}`);
const imgAsset = imgFinal?.outputAssets?.[0];
check('产出可用的图片地址', Boolean(imgAsset?.url), imgAsset?.url);

if (imgAsset?.url) {
  const fileRes = await fetch(imgAsset.url);
  const ct = fileRes.headers.get('content-type') ?? '';
  check('产物文件可访问', fileRes.ok && ct.includes('svg'), `HTTP ${fileRes.status} ${ct}`);
}

const afterImg = await creditsOf();
check('成功后积分保持扣减（结算）', Math.abs((startCredits - afterImg) - 135) < 0.001, `当前 ${afterImg}`);
check('成功后积分状态置为 settled', imgFinal?.creditState === 'settled', `creditState=${imgFinal?.creditState}`);

// ---------- 5. 文案：同步直出 ----------
console.log('\n--- 文案生成（同步） ---');
const copySubmit = await api('POST', '/api/generations', {
  moduleCode: 'copy',
  modelCode: 'mock-copy-v1',
  prompt: '秋季新品拿铁咖啡的小红书文案',
  params: {},
});
check('提交文案任务', copySubmit.status === 201, `HTTP ${copySubmit.status}`);
const copyTask = copySubmit.json?.task;
check('文案同步返回结果', copyTask?.status === 'succeeded' && Boolean(copyTask?.outputAssets?.[0]?.text),
  `status=${copyTask?.status} 字数=${copyTask?.outputAssets?.[0]?.text?.length ?? 0}`);

// ---------- 6. 视频：失败必须返还 ----------
console.log('\n--- 视频生成（预期失败并返还） ---');
const beforeVideo = await creditsOf();
const vidSubmit = await api('POST', '/api/generations', {
  moduleCode: 'video',
  modelCode: 'mock-video-v1',
  prompt: '一只猫在草地上奔跑',
  params: { durationSec: 5 },
});
check('提交视频任务被明确拒绝', vidSubmit.status === 400, `HTTP ${vidSubmit.status} ${vidSubmit.json?.error ?? ''}`);
const afterVideo = await creditsOf();
check('失败后积分已全额返还', Math.abs(beforeVideo - afterVideo) < 0.001, `${beforeVideo} → ${afterVideo}`);

// ---------- 7. 积分流水与作品库 ----------
const works = await api('GET', '/api/works');
check('作品库包含本次产物', (works.json?.items ?? []).length > 0, `${(works.json?.items ?? []).length} 件`);

const tasks = await api('GET', '/api/generations');
check('任务列表可查询', (tasks.json?.items ?? []).length >= 3, `${(tasks.json?.items ?? []).length} 条`);

// ---------- 8. 越权与边界 ----------
const badModel = await api('POST', '/api/generations', {
  moduleCode: 'image', modelCode: 'not-exist', prompt: 'x', params: { width: 1024, height: 1024 },
});
check('未知模型被拒绝', badModel.status === 400, `HTTP ${badModel.status}`);

const badSize = await api('POST', '/api/generations', {
  moduleCode: 'image', modelCode: 'mock-image-v1', prompt: 'x', params: { width: 1000, height: 1000 },
});
check('非 16 倍数尺寸被拒绝', badSize.status === 400, badSize.json?.error ?? '');

const tinySize = await api('POST', '/api/generations', {
  moduleCode: 'image', modelCode: 'mock-image-v1', prompt: 'x', params: { width: 64, height: 64 },
});
check('像素总量过低被拒绝', tinySize.status === 400, tinySize.json?.error ?? '');

const noAuth = await fetch(`${BASE}/api/generations`);
check('未登录访问任务接口返回 401', noAuth.status === 401, `HTTP ${noAuth.status}`);

// ---------- 9. 回归：部分更新不得重置未传字段 ----------
// zod 的 .partial() 不阻止 .default() 生效，曾导致"只改 code"把模型单价清零、
// "只改备注"把渠道字段映射清空。这两条断言守住它。
console.log('\n--- 部分更新安全性 ---');
// 先写入一个可识别的映射，否则 mapping 本来就是 {}，清空了也测不出来
await api('PATCH', `/api/admin/channels/${channelId}`, {
  mapping: { createPath: '/keep-me/probe', statusPath: 'data.status' },
});
const chBefore = (await api('GET', '/api/admin/channels')).json.items.find((c) => c.id === channelId);
await api('PATCH', `/api/admin/channels/${channelId}`, { remark: 'partial-patch 回归测试' });
const chAfter = (await api('GET', '/api/admin/channels')).json.items.find((c) => c.id === channelId);
check(
  'PATCH 渠道只传 remark 不清空映射/权重',
  chAfter.mapping?.createPath === '/keep-me/probe' &&
    chAfter.mapping?.statusPath === 'data.status' &&
    chBefore.weight === chAfter.weight,
  `mapping=${JSON.stringify(chAfter.mapping)} weight=${chAfter.weight}`,
);
// 还原，别影响后续测试
await api('PATCH', `/api/admin/channels/${channelId}`, { mapping: {} });

const modelBefore = (await api('GET', '/api/admin/models')).json.items.find((m) => m.code === 'mock-image-v1');
await api('PATCH', `/api/admin/models/${modelBefore.id}`, { displayName: modelBefore.displayName });
const modelAfter = (await api('GET', '/api/admin/models')).json.items.find((m) => m.id === modelBefore.id);
check(
  'PATCH 模型只传 displayName 不清零单价',
  modelAfter.creditCost === modelBefore.creditCost && Number(modelAfter.creditCost) > 0,
  `${modelBefore.creditCost} → ${modelAfter.creditCost}`,
);

// ---------- 清理本次新建的测试资产 ----------
// 测试可以自建 mock 渠道，但不能把它留在开发库里
const cleanupModels = (await api('GET', '/api/admin/models')).json?.items ?? [];
let removedModels = 0;
for (const m of cleanupModels) {
  if (m.code.startsWith('mock-') && !preExistingModelCodes.has(m.code)) {
    await api('DELETE', `/api/admin/models/${m.id}`);
    removedModels++;
  }
}
const cleanupChannels = (await api('GET', '/api/admin/channels')).json?.items ?? [];
let removedChannels = 0;
for (const c of cleanupChannels) {
  if (!preExistingChannelIds.has(c.id)) {
    await api('DELETE', `/api/admin/channels/${c.id}`);
    removedChannels++;
  }
}
console.log(`\n已清理本次新建的测试资产：渠道 ${removedChannels} 个、模型 ${removedModels} 个`);

// ---------- 汇总 ----------
const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) {
  for (const f of failed) console.log(`  FAIL: ${f.name} — ${f.detail}`);
  process.exit(1);
}
console.log('全部通过');
