// 浏览器端真实点按验证：登录 → 进创作页 → 选模型 → 填描述 → 点生成 → 等结果 → 截图各页
// 用法：node verify-ui.mjs <chromePort> <outDir> <baseUrl>
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.argv[2]);
const outDir = process.argv[3] || '.';
const BASE = (process.argv[4] || 'http://127.0.0.1:3210').replace(/\/+$/, '');
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target = null;
for (let i = 0; i < 60; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    target = list.find((t) => t.type === 'page');
    if (target) break;
  } catch { /* 未就绪 */ }
  await sleep(250);
}
if (!target) { console.error('FATAL: 找不到页面目标'); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });

let seq = 0;
const pending = new Map();
const consoleErrors = [];
const pageErrors = [];

ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push(String(m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
  }
});

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description ?? ''));
  return r.result ? r.result.value : undefined;
};
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outDir, name), Buffer.from(s.data, 'base64'));
  return name;
};
const text = async (limit = 900) =>
  evaluate(`(document.body.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, ${limit})`);

async function goto(url, waitMs = 3500) {
  await send('Page.navigate', { url });
  await sleep(waitMs);
  return { href: await evaluate('location.href'), text: await text() };
}

await send('Page.enable');
await send('Runtime.enable');

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

// ---------- 1. 登录 ----------
console.log('===== 1. 登录 =====');
await goto(`${BASE}/login`, 3000);
const loginOk = await evaluate(`(() => {
  const setVal = (el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const inputs = [...document.querySelectorAll('input')];
  const userEl = inputs.find(i => (i.placeholder || '').includes('账号')) || inputs[0];
  const passEl = inputs.find(i => i.type === 'password');
  if (!userEl || !passEl) return 'no-inputs:' + inputs.length;
  setVal(userEl, 'admin');
  setVal(passEl, 'admin12345');
  const btn = [...document.querySelectorAll('button')].find(b => (b.innerText || '').includes('登录'));
  if (!btn) return 'no-button';
  btn.click();
  return 'clicked';
})()`);
await sleep(4000);
const afterLogin = await evaluate('location.href');
check('登录并进入工作台', afterLogin.includes('/workbench'), `${loginOk} → ${afterLogin}`);
await shot('01-workbench.png');

// 侧边菜单是否包含新增项
const menu = await text(400);
check('菜单含「作品库」', menu.includes('作品库'), '');
check('菜单含「模型渠道」', menu.includes('模型渠道'), '');
check('菜单含「模型管理」', menu.includes('模型管理'), '');

// ---------- 2. 图片设计 ----------
console.log('\n===== 2. 图片设计 =====');
const design = await goto(`${BASE}/design`, 4000);
check('图片设计页渲染分类', design.text.includes('AI 出图') && design.text.includes('电商平台'), '');
await shot('02-design.png');

// ---------- 3. 创作页真实出图 ----------
console.log('\n===== 3. 创作页真实出图 =====');
const leaf = await evaluate(`(async () => {
  const r = await fetch('/api/catalog/tree?module=image').then(x => x.json());
  const find = (nodes) => {
    for (const n of nodes) {
      if (n.children && n.children.length) { const f = find(n.children); if (f) return f; }
      else return n;
    }
    return null;
  };
  const node = find(r.items);
  return JSON.stringify(node ? { id: node.id, name: node.name } : null);
})()`);
const leafObj = JSON.parse(leaf || 'null');
const create = await goto(`${BASE}/create/${leafObj.id}`, 4000);
check('创作页显示面包屑与分类名', create.text.includes(leafObj.name), leafObj.name);
check('模型下拉可用（自测模型已启用）', !create.text.includes('后台尚未启用任何模型'), '');
await shot('03-create.png');

// 选模型
const pickModel = await evaluate(`(async () => {
  const select = document.querySelector('.el-select');
  if (!select) return 'no-select';
  select.querySelector('.el-select__wrapper, .el-input__wrapper, input')?.click();
  select.click();
  await new Promise(r => setTimeout(r, 600));
  const items = [...document.querySelectorAll('.el-select-dropdown__item')];
  const target = items.find(i => (i.innerText || '').includes('MOCK'));
  if (!target) return 'no-option:' + items.map(i => i.innerText).join('|');
  target.click();
  await new Promise(r => setTimeout(r, 400));
  return 'picked:' + target.innerText.trim();
})()`);
check('选择 MOCK 模型', String(pickModel).startsWith('picked'), String(pickModel));

// 填描述
const typed = await evaluate(`(() => {
  const tas = [...document.querySelectorAll('textarea')];
  if (!tas.length) return 'no-textarea';
  const el = tas[0];
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, '一杯冒热气的拿铁，木质桌面，清晨侧光，商业摄影');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return 'typed:' + el.value.slice(0, 20);
})()`);
check('填写创作描述', String(typed).startsWith('typed'), String(typed));

await sleep(600);
const beforeClick = await text(600);
check('按钮已可用（非「暂不可生成」）', !beforeClick.includes('暂不可生成'), '');

// 点生成
const clicked = await evaluate(`(() => {
  const btn = [...document.querySelectorAll('button')].find(b => (b.innerText || '').includes('开始生成'));
  if (!btn) return 'no-button';
  btn.click();
  return 'clicked';
})()`);
check('点击「开始生成」', clicked === 'clicked', String(clicked));

// 等结果（图片约 15 秒后就绪）
let gotResult = false;
let resultInfo = '';
for (let i = 0; i < 40; i++) {
  await sleep(2000);
  const info = await evaluate(`(() => {
    const img = [...document.querySelectorAll('img')].find(i => (i.alt || '').startsWith('生成结果'));
    const body = document.body.innerText || '';
    const failed = body.includes('生成失败');
    const running = body.includes('生成中');
    return JSON.stringify({ hasImg: Boolean(img), src: img?.src ?? '', failed, running });
  })()`);
  const parsed = JSON.parse(info);
  if (i % 5 === 0) console.log(`  ${(i + 1) * 2}s: 图=${parsed.hasImg} 生成中=${parsed.running} 失败=${parsed.failed}`);
  if (parsed.hasImg) { gotResult = true; resultInfo = parsed.src; break; }
  if (parsed.failed) { resultInfo = 'failed:' + (await text(600)); break; }
}
check('出图成功并展示结果', gotResult, resultInfo.slice(0, 160));
await shot('04-create-result.png');

if (gotResult) {
  const fileOk = await evaluate(`(async () => {
    const img = [...document.querySelectorAll('img')].find(i => (i.alt || '').startsWith('生成结果'));
    const r = await fetch(img.src);
    return r.status + ' ' + (r.headers.get('content-type') || '');
  })()`);
  check('结果图片真实可访问', String(fileOk).startsWith('200'), String(fileOk));
}

// ---------- 4. 作品库 ----------
console.log('\n===== 4. 作品库 =====');
const works = await goto(`${BASE}/works`, 4000);
check('作品库渲染历史产物', (await evaluate('document.querySelectorAll("img").length')) > 0, works.text.slice(0, 80).replace(/\n/g, ' '));
await shot('05-works.png');

// ---------- 5. 文案 / 视频 ----------
console.log('\n===== 5. 文案与视频 =====');
await goto(`${BASE}/copywriting`, 3500);
await shot('06-copywriting.png');
await goto(`${BASE}/video`, 3500);
await shot('07-video.png');

// ---------- 6. 后台新页面 ----------
console.log('\n===== 6. 后台页面 =====');
const ch = await goto(`${BASE}/admin/channels`, 4000);
check('模型渠道页显示掩码而非明文', ch.text.includes('MOCK') && !ch.text.includes('sk-replace-me'), ch.text.slice(0, 70).replace(/\n/g, ' '));
await shot('08-admin-channels.png');

const md = await goto(`${BASE}/admin/models`, 4000);
check('模型管理页显示自测模型', md.text.includes('MOCK'), md.text.slice(0, 70).replace(/\n/g, ' '));
await shot('09-admin-models.png');

await goto(`${BASE}/admin/categories`, 3500);
await shot('10-admin-categories.png');
await goto(`${BASE}/admin/sizes`, 3500);
await shot('11-admin-sizes.png');

// ---------- 汇总 ----------
console.log('\n===== 控制台错误 =====');
console.log('consoleErrors=' + JSON.stringify(consoleErrors.slice(0, 8)));
console.log('pageErrors=' + JSON.stringify(pageErrors.slice(0, 8)));

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
fs.writeFileSync(path.join(outDir, 'ui-report.json'), JSON.stringify({ results, consoleErrors, pageErrors }, null, 2));
ws.close();
process.exit(failed.length || consoleErrors.length || pageErrors.length ? 1 : 0);
