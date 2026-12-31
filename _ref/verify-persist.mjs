// 数据持久化验证（两阶段）：
//   A 阶段：记录当前渠道/模型/作品数，写一个标记偏好，并核对 data.json 与 API 一致
//   B 阶段：插件重载后，确认标记与数据都还在
//
// 用法：node verify-persist.mjs <baseUrl> <phase>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:54967';
const PHASE = process.argv[3] ?? 'A';
const DATA = process.env.AI_STUDIO_DATA
  ?? path.join(os.homedir(), '.dsh', 'ai-studio', 'data.json');
const EXPECT = new URL('./.persist-expect.json', import.meta.url);
const MARK = 'persistProbe';

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
  return { status: res.status, ok: res.ok, json, text };
}

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const readFileState = () => {
  const j = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  return j;
};

const channels = ((await api('GET', '/ai-studio/channels')).json?.items ?? []);
const models = ((await api('GET', '/ai-studio/models?all=1')).json?.items ?? []);
const works = ((await api('GET', '/ai-studio/works?limit=100')).json?.items ?? []);
const prefs = (await api('GET', '/ai-studio/prefs')).json?.items ?? {};

if (PHASE === 'A') {
  await api('POST', '/ai-studio/prefs', { key: MARK, value: String(Date.now()) });
  // 等一拍让防抖落盘
  await new Promise((r) => setTimeout(r, 400));

  const file = readFileState();
  check('API 与 data.json 的渠道一致', file.channels.length === channels.length,
    `api=${channels.length} file=${file.channels.length}`);
  check('API 与 data.json 的模型一致', file.models.length === models.length,
    `api=${models.length} file=${file.models.length}`);
  check('data.json 里有刚写的标记偏好', (file.prefs ?? []).some((p) => p.id === MARK), '');
  check('渠道里有 MOCK 与 Pollinations',
    channels.some((c) => c.protocol === 'mock') && channels.some((c) => c.baseUrl === 'https://image.pollinations.ai'),
    channels.map((c) => c.name).join(', '));

  // 顺手清掉回归脚本残留的禁用探针模型
  if (models.some((m) => m.code === 'probe-disabled')) {
    const del = await api('DELETE', '/ai-studio/models/probe-disabled');
    check('清理残留的 probe-disabled', del.json?.ok === true, '');
  }

  // 记录「重载后应当还是这些」的期望值，避免测试里硬编码数字
  const after = (await api('GET', '/ai-studio/models?all=1')).json?.items ?? [];
  fs.writeFileSync(EXPECT, JSON.stringify({
    channels: channels.length,
    models: after.length,
    works: works.length,
  }, null, 2))

  console.log(`\nA 阶段快照：channels=${channels.length} models=${after.length} works=${works.length}`);
  console.log(`标记值：${(await api('GET', '/ai-studio/prefs')).json?.items?.[MARK]}`);
} else {
  const expect = JSON.parse(fs.readFileSync(EXPECT, 'utf8'));
  const file = readFileState();
  check('重载后标记偏好仍在', typeof prefs[MARK] === 'string' && prefs[MARK].length > 0, String(prefs[MARK] ?? ''));
  check('重载后渠道数不变', channels.length === expect.channels, `${channels.length} / 期望 ${expect.channels}`);
  check('重载后模型数不变', models.length === expect.models, `${models.length} / 期望 ${expect.models}`);
  check('重载后作品数没有减少', works.length >= expect.works, `${works.length} / 期望 ≥${expect.works}`);
  check('重载后文件与 API 仍一致', file.channels.length === channels.length && file.models.length === models.length,
    `file=${file.channels.length}/${file.models.length}`);

  // 收尾：删掉标记
  await api('POST', '/ai-studio/prefs', { key: MARK, value: '' });
  console.log(`\nB 阶段快照：channels=${channels.length} models=${models.length} works=${works.length}`);
}

const bad = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - bad.length}，失败 ${bad.length} =====`);
if (bad.length) process.exit(1);
