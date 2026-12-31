// 第二轮加固后的契约验证：/status 的落点自证、/modules 的 supported 标记、
// 提交失败时把 taskId 带回来（面板据此显示失败卡片）。
// 用法：node verify-plugin-round2.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:53825';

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

// ---------- 1. 存储落点自证 ----------
const status = await api('GET', '/ai-studio/status');
check('status 自证存储落点', status.json?.store === 'kv' || status.json?.store === 'file',
  `store=${status.json?.store} loadedFrom=${status.json?.loadedFrom} storageReason=${status.json?.storageReason}`);
check('退回文件时给出原因', status.json?.store !== 'file' || typeof status.json?.storageReason === 'string',
  String(status.json?.storageReason));

// ---------- 2. 模块 supported 标记 ----------
const modules = await api('GET', '/ai-studio/modules');
const items = modules.json?.items ?? [];
check('每个模块都带 supported 布尔', items.length > 0 && items.every((m) => typeof m.supported === 'boolean'),
  items.map((m) => `${m.code}:${m.supported}`).join(', '));
check('canvas 被标记为不可生成', items.some((m) => m.code === 'canvas' && m.supported === false), '');
check('image/copy/video 都可生成',
  ['image', 'copy', 'video'].every((code) => items.some((m) => m.code === code && m.supported === true)), '');

// ---------- 3. 失败的提交要把 taskId 带回来 ----------
// mock 渠道对视频是刻意失败的：拿它来验证「失败也是一条可查的任务」
const chList = await api('GET', '/ai-studio/channels');
const mock = (chList.json?.items ?? []).find((c) => c.protocol === 'mock');
check('存在 mock 渠道可用于失败路径', Boolean(mock), mock ? mock.id : '（缺 mock 渠道）');

if (mock) {
  const failedModel = await api('POST', '/ai-studio/models', {
    code: 'probe-video-fail', displayName: '探针视频模型', moduleCode: 'video', kind: 'video',
    channelId: mock.id, enabled: true, creditCost: 0, creditUnit: 'per_call', capabilities: {},
  });
  check('建探针视频模型', failedModel.json?.ok === true, JSON.stringify(failedModel.json));

  const gen = await api('POST', '/ai-studio/generate', {
    moduleCode: 'video', modelCode: 'probe-video-fail', prompt: '一只猫在草地上奔跑',
    params: { width: 720, height: 1280, count: 1 },
  });
  check('mock 视频提交失败（HTTP 400）', gen.status === 400, `HTTP ${gen.status}`);
  check('失败响应里带 taskId', typeof gen.json?.taskId === 'string' && gen.json.taskId.length > 0,
    String(gen.json?.taskId));

  if (gen.json?.taskId) {
    const t = await api('GET', `/ai-studio/task/${gen.json.taskId}`);
    check('那条失败任务真的在库里且状态 failed',
      t.json?.task?.status === 'failed', `status=${t.json?.task?.status} error=${String(t.json?.task?.error ?? '').slice(0, 60)}`);
  }

  await api('DELETE', '/ai-studio/models/probe-video-fail');
  check('探针模型已清理', !(((await api('GET', '/ai-studio/models?all=1')).json?.items ?? []).some((m) => m.code === 'probe-video-fail')), '');
}

// ---------- 4. 作品库带 url（面板优先用它） ----------
const works = await api('GET', '/ai-studio/works');
const withUrl = (works.json?.items ?? []).every((w) => w.url === null || typeof w.url === 'string');
check('作品都带 url 字段（可为 null）', withUrl, `${works.json?.items?.length} 件`);

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
