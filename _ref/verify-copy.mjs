// 文案生成的端到端验证。
//
// 背景：用户遇到的现象是「生成文案报错：查询上游失败 HTTP 404：Invalid URL
// (GET /v1/chat/completions/02179...)」。根因是推理型模型把 token 预算花在思维链上，
// content 为空 → 产物提取为空 → 代码把 chat 响应的 id 当成异步任务号 → 轮询 404。
//
// 这个脚本用真正的中文 prompt 打一次真实上游（注意：不能用 PowerShell 的
// Invoke-WebRequest 拼 body，它会把中文变成 "?"，那样测的就不是同一件事了）。
//
// 用法：node verify-copy.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:61795';
const MODEL = process.argv[3] ?? 'deepseek-flash';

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

const PROMPT = '名字：算力老橙\n业务：卖算力\n请写一段 60 字以内的朋友圈文案';

async function runCopy(label, maxTokens) {
  const gen = await api('POST', '/ai-studio/generate', {
    moduleCode: 'copy',
    categoryId: 'copy/general/persona-copy',
    modelCode: MODEL,
    prompt: PROMPT,
    params: { maxTokens },
  });
  check(`[${label}] 提交成功`, gen.json?.ok === true, `taskId=${gen.json?.taskId} ${gen.json?.error ?? ''}`);
  const taskId = gen.json?.taskId;
  if (!taskId) return null;

  let task = null;
  for (let i = 0; i < 45; i++) {
    await sleep(2000);
    const t = await api('GET', `/ai-studio/task/${taskId}`);
    task = t.json?.task;
    if (!task) break;
    if (['succeeded', 'failed', 'canceled'].includes(task.status)) break;
  }
  return task;
}

// ---------- 1. 中文 prompt 原样送达（不再被 shell 变成 ?） ----------
const probe = await api('GET', '/ai-studio/status');
check('Host 路由可用', probe.json?.ok === true, `store=${probe.json?.store}`);

// ---------- 2. 标准档（4000 token）应当真的出稿 ----------
const okTask = await runCopy('标准 4000', 4000);
if (okTask) {
  check('[标准 4000] 任务成功', okTask.status === 'succeeded', `status=${okTask.status} error=${String(okTask.error ?? '').slice(0, 160)}`);
  const textAsset = (okTask.outputAssets ?? []).find((a) => a.kind === 'text');
  check('[标准 4000] 拿到正文', typeof textAsset?.text === 'string' && textAsset.text.trim().length > 0,
    textAsset?.text ? `${textAsset.text.length} 字：${textAsset.text.slice(0, 60).replace(/\n/g, ' ')}…` : '（空）');
  check('[标准 4000] 提示词没被截断成问号', !/^\?+/.test(String(okTask.prompt ?? '').trim()),
    String(okTask.prompt ?? '').slice(0, 40).replace(/\n/g, '⏎'));
  check('[标准 4000] 留了上游原始响应可供事后排查', typeof okTask.providerRaw === 'string' && okTask.providerRaw.length > 0,
    okTask.providerRaw ? `${okTask.providerRaw.length} 字符` : '（无）');
  check('[标准 4000] 没有被误判成异步任务', !okTask.providerJobId,
    String(okTask.providerJobId ?? '（无 jobId，正确）'));
  check('[标准 4000] 错误信息里没有 chat/completions 轮询的痕迹',
    !/chat\/completions\//.test(String(okTask.error ?? '')), String(okTask.error ?? '（无错误）').slice(0, 80));
  check('[标准 4000] 产物进了作品库',
    (((await api('GET', '/ai-studio/works?limit=5')).json?.items ?? []).some((w) => w.taskId === okTask.id)), '');
}

// ---------- 3. 短文案档（2000 token）：要么成功，要么给出能照做的错误 ----------
const shortTask = await runCopy('短文案 2000', 2000);
if (shortTask) {
  const textAsset = (shortTask.outputAssets ?? []).find((a) => a.kind === 'text');
  const succeeded = shortTask.status === 'succeeded' && typeof textAsset?.text === 'string' && textAsset.text.trim().length > 0;
  check('[短文案 2000] 成功出稿，或失败时给出可照做的原因', succeeded
    || /空文案|token|reasoning_content|非推理模型/.test(String(shortTask.error ?? '')),
    succeeded ? `成功：${textAsset.text.length} 字` : `失败但原因可读：${String(shortTask.error ?? '').slice(0, 150)}`);
  check('[短文案 2000] 无论成败都不该出现 404 轮询', !/chat\/completions\//.test(String(shortTask.error ?? '')),
    String(shortTask.error ?? '（无错误）').slice(0, 80));
}

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
