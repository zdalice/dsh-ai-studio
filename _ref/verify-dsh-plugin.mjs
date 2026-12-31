// 端到端验证 DSH 插件：建 mock 渠道 → 建模型 → 生成 → 轮询 → 取回产物字节
const BASE = process.argv[2] ?? 'http://127.0.0.1:53825';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  let json
  try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
  return { status: res.status, ok: res.ok, json, text }
}

// ---------- 1. 状态 ----------
const status = await api('GET', '/ai-studio/status');
check('Host 路由可用', status.status === 200 && status.json?.ok === true, JSON.stringify(status.json));

// ---------- 2. 静态配置（分类树 / 尺寸） ----------
const modules = await api('GET', '/ai-studio/modules');
check('模块接口返回 4 个模块', modules.json?.items?.length === 4, (modules.json?.items ?? []).map((m) => m.code).join(', '));

const tree = await api('GET', '/ai-studio/tree?module=image');
check('分类树接口可用', Array.isArray(tree.json?.items) && tree.json.items.length > 0, `一级 ${tree.json?.items?.length} 个`);
const l1 = tree.json?.items?.[0];
const l2 = l1?.children?.[0];
const l3 = l2?.children?.[0];
check('分类树支持三层（image）', Boolean(l3?.id), `${l1?.name} / ${l2?.name} / ${l3?.name}`);

const sizes = await api('GET', '/ai-studio/sizes?module=image');
check('尺寸接口可用', Array.isArray(sizes.json?.items) && sizes.json.items.length > 0, `${sizes.json?.items?.length} 个`);

// ---------- 3. mock 渠道与模型 ----------
// 已有 mock 渠道就复用，不新建：每次验证都插一条会把用户的渠道列表撑满，
// 而清理脚本又只能（也必须）只删 mock——少制造垃圾比多写清理逻辑靠得住。
const chListBefore = await api('GET', '/ai-studio/channels');
const existingMock = (chListBefore.json?.items ?? []).find((c) => c.protocol === 'mock');
let channelId = existingMock ? existingMock.id : '';
if (existingMock) {
  check('复用已有的 MOCK 自测渠道', true, `${channelId} ${existingMock.name}`);
} else {
  const chRes = await api('POST', '/ai-studio/channels', {
    name: 'MOCK 自测渠道', protocol: 'mock', baseUrl: 'mock://local', models: [], enabled: true,
  });
  check('创建渠道', chRes.status === 200 && chRes.json?.ok === true, JSON.stringify(chRes.json));
  channelId = chRes.json?.channelId ?? chRes.json?.id;
}

const chList = await api('GET', '/ai-studio/channels');
const ch = (chList.json?.items ?? []).find((c) => c.id === channelId);
check('渠道列表可见且不泄露明文密钥', Boolean(ch) && !('apiKey' in ch), JSON.stringify(ch));

const mdRes = await api('POST', '/ai-studio/models', {
  code: 'mock-image-v1', displayName: 'MOCK 出图', moduleCode: 'image', kind: 'image',
  channelId, enabled: true, creditCost: 0, creditUnit: 'per_call', capabilities: { maxCount: 4 },
});
check('创建模型', mdRes.status === 200 && mdRes.json?.ok === true, JSON.stringify(mdRes.json));

const modelList = await api('GET', '/ai-studio/models?module=image');
check('模型接口按模块过滤', (modelList.json?.items ?? []).some((m) => m.code === 'mock-image-v1'), `${modelList.json?.items?.length} 个`);

// ---------- 4. 生成 ----------
const genRes = await api('POST', '/ai-studio/generate', {
  moduleCode: 'image', categoryId: l3?.id ?? null, modelCode: 'mock-image-v1',
  prompt: '一杯冒热气的拿铁，木质桌面，晨光',
  params: { width: 512, height: 768, count: 1 },
});
check('提交生成任务', genRes.status === 200 && genRes.json?.ok === true, `taskId=${genRes.json?.taskId} ${genRes.json?.error ?? ''}`);
const taskId = genRes.json?.taskId;

// 分类提示词模板应当被拼接（商品主图的 template + suffix）
const firstTask = await api('GET', `/ai-studio/task/${taskId}`);
check('任务记录带上了分类提示词模板', /商品主图|商业产品摄影/.test(firstTask.json?.task?.prompt ?? ''),
  (firstTask.json?.task?.prompt ?? '').slice(0, 80));

// ---------- 5. 轮询到完成 ----------
let final = null;
for (let i = 0; i < 30; i++) {
  await sleep(2000);
  const t = await api('GET', `/ai-studio/task/${taskId}`);
  final = t.json?.task;
  if (!final) break;
  if (i % 2 === 0) console.log(`  ${(i + 1) * 2}s: status=${final.status} progress=${final.progress}`);
  if (['succeeded', 'failed', 'canceled'].includes(final.status)) break;
}
check('任务最终成功', final?.status === 'succeeded', `status=${final?.status} error=${final?.error ?? '-'}`);
const asset = (final?.outputAssets ?? [])[0];
check('产物被转存为同源相对路径', typeof asset?.url === 'string' && asset.url.startsWith('/ai-studio/works/'), asset?.url);

// ---------- 6. 作品库与字节 ----------
const works = await api('GET', '/ai-studio/works');
check('作品库登记了产物', (works.json?.items ?? []).length > 0, `${works.json?.items?.length} 件`);

if (asset?.url) {
  const raw = await fetch(`${BASE}${asset.url}`);
  const body = await raw.text();
  check('产物字节可经路由取回', raw.ok && /<svg/.test(body), `HTTP ${raw.status} ${raw.headers.get('content-type')} ${body.length}B`);
  check('产物内容是 mock 生成的 SVG', /MOCK/.test(body), '');
  check('产物尺寸符合请求', /512/.test(body) && /768/.test(body), '');
}

// ---------- 7. 工具专用查询（与面板共用同一份数据） ----------
const tasks = await api('GET', '/ai-studio/tasks?limit=5');
check('任务列表接口可用', (tasks.json?.items ?? []).length > 0, `${tasks.json?.items?.length} 条`);

const finalStatus = await api('GET', '/ai-studio/status');
check('状态计数已更新', finalStatus.json?.channels >= 1 && finalStatus.json?.models >= 1 && finalStatus.json?.works >= 1,
  JSON.stringify(finalStatus.json));

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
