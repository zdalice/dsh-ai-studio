// 把 Pollinations（免密钥免费生图）接进创作台，并端到端验证一张图真的落进作品库。
//
// 为什么用它：cxts.top 的 /v1/models 只有对话与视频模型，没有生图；
// Pollinations 的 Classic 入口不需要密钥、不需要注册。
// 代价：免费档限速 1 张 / 45 秒，高峰期 503，且**只认英文提示词**（实测见报告）。
//
// 用法：node setup-pollinations.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:61795';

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHANNEL_NAME = 'Pollinations 免费生图（提示词请用英文）';
const BASE_URL = 'https://image.pollinations.ai';
const MODEL_CODE = 'sana';

// ---------- 1. 渠道 ----------
const channelsBefore = (await api('GET', '/ai-studio/channels')).json?.items ?? [];
let channel = channelsBefore.find((c) => c.baseUrl === BASE_URL);
if (channel) {
  check('Pollinations 渠道已存在，不重复建', true, channel.id);
} else {
  const created = await api('POST', '/ai-studio/channels', {
    name: CHANNEL_NAME,
    protocol: 'custom',
    baseUrl: BASE_URL,
    models: [],
    enabled: true,
    timeoutMs: 180000,
    mapping: {
      // 免密钥的公共接口：没有密钥也允许提交，并且不发鉴权头
      noAuth: true,
      byKind: {
        image: {
          // GET 一个地址就把图吐出来，响应体就是图片本身
          createMethod: 'GET',
          createPath: '/prompt/{prompt}?model={model}&width={width}&height={height}&nologo=true&seed={seed}',
          binaryOutput: true,
        },
      },
    },
  });
  check('创建 Pollinations 渠道', created.json?.ok === true, JSON.stringify(created.json));
  channel = { id: created.json?.channelId };
}

const reloaded = ((await api('GET', '/ai-studio/channels')).json?.items ?? []).find((c) => c.id === channel.id);
check('渠道带上了 noAuth / GET / binaryOutput 映射',
  reloaded?.mapping?.noAuth === true
  && reloaded?.mapping?.byKind?.image?.createMethod === 'GET'
  && reloaded?.mapping?.byKind?.image?.binaryOutput === true,
  JSON.stringify(reloaded?.mapping ?? null));

// ---------- 2. 模型 ----------
const modelRes = await api('POST', '/ai-studio/models', {
  code: MODEL_CODE,
  displayName: '免费出图 · Pollinations',
  moduleCode: 'image',
  kind: 'image',
  channelId: channel.id,
  // 一次请求只出一张，别让面板的 1/2/4 骗人
  capabilities: { maxCount: 1 },
  creditCost: 0,
  creditUnit: '免费',
  enabled: true,
});
check('创建生图模型', modelRes.json?.ok === true, JSON.stringify(modelRes.json));

// ---------- 3. 真出一张图（英文提示词：中文实测不被理解） ----------
const PROMPT = 'a cozy reading nook by a rainy window, warm lamp light, flat illustration';

let task = null;
for (let attempt = 1; attempt <= 4; attempt++) {
  const gen = await api('POST', '/ai-studio/generate', {
    moduleCode: 'image',
    // 刻意不带分类：分类预置的提示词模板是中文（「突出主体与卖点」之类），
    // 而这个免费模型不认中文，会把它当成噪声
    modelCode: MODEL_CODE,
    prompt: PROMPT,
    params: { width: 768, height: 768, count: 1 },
  });
  check(`[第 ${attempt} 次] 提交生成`, gen.json?.ok === true, `taskId=${gen.json?.taskId} ${gen.json?.error ?? ''}`);
  const taskId = gen.json?.taskId;
  if (!taskId) break;

  for (let i = 0; i < 30; i++) {
    await sleep(2000);
    task = (await api('GET', `/ai-studio/task/${taskId}`)).json?.task;
    if (!task) break;
    if (['succeeded', 'failed', 'canceled'].includes(task.status)) break;
  }
  if (task?.status === 'succeeded') break;
  console.log(`  第 ${attempt} 次没成：${String(task?.error ?? '').slice(0, 160)}`);
  if (attempt < 4) {
    console.log('  等 50 秒（免费档 1 张 / 45 秒）…');
    await sleep(50_000);
  }
}

check('最终出图成功', task?.status === 'succeeded', `status=${task?.status} error=${String(task?.error ?? '').slice(0, 200)}`);
check('没有被误判成异步任务（免费上游是同步直出）', !task?.providerJobId, String(task?.providerJobId ?? '（无 jobId，正确）'));

const asset = (task?.outputAssets ?? [])[0];
check('产物登记为图片并指向本地 raw 路由',
  asset?.kind === 'image' && typeof asset?.url === 'string' && asset.url.startsWith('/ai-studio/works/'),
  String(asset?.url ?? '（无）'));

if (asset?.url) {
  const raw = await fetch(`${BASE}${asset.url}`);
  const bytes = Buffer.from(await raw.arrayBuffer());
  const isJpeg = bytes.subarray(0, 3).toString('hex').toLowerCase().startsWith('ffd8ff');
  const isPng = bytes.subarray(0, 4).toString('latin1') === '\x89PNG';
  check('raw 路由能取回真实图片字节', raw.ok && (isJpeg || isPng),
    `HTTP ${raw.status} ${raw.headers.get('content-type')} ${bytes.length}B ${isJpeg ? 'JPEG' : isPng ? 'PNG' : '未知格式'}`);
  check('图片不是错误页（体积够大）', bytes.length > 10_000, `${bytes.length} 字节`);
  const { writeFileSync } = await import('node:fs');
  const out = new URL('./works-free-image.jpg', import.meta.url);
  writeFileSync(out, bytes);
  console.log('  已存样本：' + out.pathname);
}

const works = (await api('GET', '/ai-studio/works?limit=5')).json?.items ?? [];
check('作品库里能看到这张图', works.some((w) => w.taskId === task?.id), `${works.length} 件`);

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
