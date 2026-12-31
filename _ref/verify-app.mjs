// 验证本地已构建的 AI 创作台前端：登录 → 各页面渲染 → 截图 → 收集控制台错误。
// 用法：node verify-app.mjs <chromePort> <outDir> <baseUrl> <username> <password>
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.argv[2]);
const outDir = process.argv[3] || '.';
const BASE = (process.argv[4] || 'http://127.0.0.1:3210').replace(/\/+$/, '');
const USERNAME = process.argv[5];
const PASSWORD = process.argv[6];
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target = null;
for (let i = 0; i < 40; i++) {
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
  const p = path.join(outDir, name);
  fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
  return p;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');

async function goto(url, waitMs = 3500) {
  await send('Page.navigate', { url });
  await sleep(waitMs);
  const info = JSON.parse(await evaluate(`JSON.stringify({
    href: location.href,
    title: document.title,
    text: (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, 1200)
  })`));
  return info;
}

const report = [];

// ---------- 1. 登录 ----------
console.log('===== 1. 登录页 =====');
let info = await goto(`${BASE}/login`);
console.log('HREF ' + info.href);
console.log('SHOT ' + (await shot('01-login.png')));

const loginResult = await evaluate(`(async () => {
  const setVal = (el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const inputs = [...document.querySelectorAll('input')];
  const userEl = inputs.find(i => (i.placeholder || '').includes('账号')) || inputs[0];
  const passEl = inputs.find(i => i.type === 'password');
  if (!userEl || !passEl) return JSON.stringify({ ok: false, why: '找不到输入框', count: inputs.length });
  setVal(userEl, ${JSON.stringify(USERNAME)});
  setVal(passEl, ${JSON.stringify(PASSWORD)});
  await new Promise(r => setTimeout(r, 300));
  const btn = [...document.querySelectorAll('button')].find(b => (b.innerText || '').includes('登录'));
  if (!btn) return JSON.stringify({ ok: false, why: '找不到登录按钮' });
  btn.click();
  return JSON.stringify({ ok: true });
})()`);
console.log('LOGIN_CLICK ' + loginResult);
await sleep(4000);
info = JSON.parse(await evaluate(`JSON.stringify({ href: location.href, title: document.title, text: (document.body.innerText||'').replace(/\\n{2,}/g,'\\n').slice(0,1500) })`));
console.log('AFTER_LOGIN_HREF ' + info.href);
console.log('AFTER_LOGIN_TEXT\n' + info.text);
console.log('SHOT ' + (await shot('02-workbench.png')));
report.push({ page: 'workbench', href: info.href, text: info.text.slice(0, 600) });

// ---------- 2. 图片设计 ----------
console.log('\n===== 2. 图片设计 =====');
info = await goto(`${BASE}/design`, 4000);
console.log('HREF ' + info.href);
console.log('TEXT\n' + info.text);
console.log('SHOT ' + (await shot('03-design.png')));
report.push({ page: 'design', href: info.href, text: info.text.slice(0, 800) });

// ---------- 3. 创作页（取第一个叶子分类） ----------
console.log('\n===== 3. 创作页 =====');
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
console.log('LEAF ' + leaf);
const leafObj = JSON.parse(leaf || 'null');
if (leafObj) {
  info = await goto(`${BASE}/create/${leafObj.id}`, 4000);
  console.log('HREF ' + info.href);
  console.log('TEXT\n' + info.text);
  console.log('SHOT ' + (await shot('04-create.png')));
  report.push({ page: 'create', href: info.href, text: info.text.slice(0, 800) });
}

// ---------- 4. 文案生成 ----------
console.log('\n===== 4. 文案生成 =====');
info = await goto(`${BASE}/copywriting`, 3500);
console.log('HREF ' + info.href);
console.log('SHOT ' + (await shot('05-copywriting.png')));

// ---------- 5. 视频生成 ----------
console.log('\n===== 5. 视频生成 =====');
info = await goto(`${BASE}/video`, 3500);
console.log('HREF ' + info.href);
console.log('SHOT ' + (await shot('06-video.png')));

// ---------- 6. 后台分类管理 ----------
console.log('\n===== 6. 后台分类管理 =====');
info = await goto(`${BASE}/admin/categories`, 4000);
console.log('HREF ' + info.href);
console.log('TEXT\n' + info.text.slice(0, 1500));
console.log('SHOT ' + (await shot('07-admin-categories.png')));
report.push({ page: 'admin-categories', href: info.href, text: info.text.slice(0, 800) });

// ---------- 7. 后台尺寸预设 ----------
console.log('\n===== 7. 后台尺寸预设 =====');
info = await goto(`${BASE}/admin/sizes`, 4000);
console.log('HREF ' + info.href);
console.log('TEXT\n' + info.text.slice(0, 1200));
console.log('SHOT ' + (await shot('08-admin-sizes.png')));
report.push({ page: 'admin-sizes', href: info.href, text: info.text.slice(0, 800) });

console.log('\n===== 控制台错误 =====');
console.log('consoleErrors=' + JSON.stringify(consoleErrors.slice(0, 10), null, 1));
console.log('pageErrors=' + JSON.stringify(pageErrors.slice(0, 10), null, 1));

fs.writeFileSync(path.join(outDir, 'verify-report.json'), JSON.stringify({ report, consoleErrors, pageErrors }, null, 2));
ws.close();
console.log('\nDONE');
process.exit(0);
