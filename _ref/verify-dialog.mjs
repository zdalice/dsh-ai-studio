// 确认渠道编辑弹窗里的新字段（bodyTemplate / 按类型覆盖）真的渲染出来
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
if (!target) { console.error('FATAL: 找不到页面'); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });

let seq = 0;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
});
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result ? r.result.value : undefined;
};
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outDir, name), Buffer.from(s.data, 'base64'));
};

await send('Page.enable');
await send('Runtime.enable');

// 登录
await send('Page.navigate', { url: `${BASE}/login` });
await sleep(3000);
const href = await evaluate('location.href');
if (href.includes('/login')) {
  await evaluate(`(() => {
    const setVal = (el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const ins = [...document.querySelectorAll('input')];
    setVal(ins[0], 'admin');
    setVal(ins.find(i => i.type === 'password'), 'admin12345');
    [...document.querySelectorAll('button')].find(b => b.innerText.includes('登录')).click();
  })()`);
  await sleep(4000);
}

// 进渠道页并打开 cxts 渠道的编辑
await send('Page.navigate', { url: `${BASE}/admin/channels` });
await sleep(4000);

const opened = await evaluate(`(async () => {
  const rows = [...document.querySelectorAll('.el-table__row')];
  const row = rows.find(r => (r.innerText || '').includes('cxts'));
  if (!row) return 'no-row:' + rows.length;
  const btn = [...row.querySelectorAll('button')].find(b => (b.innerText || '').includes('编辑'));
  if (!btn) return 'no-edit-btn';
  btn.click();
  await new Promise(r => setTimeout(r, 1200));
  // 展开"高级：字段映射"
  const head = [...document.querySelectorAll('.el-collapse-item__header')].find(h => (h.innerText || '').includes('高级'));
  if (head && !head.classList.contains('is-active')) { head.click(); await new Promise(r => setTimeout(r, 900)); }
  const dialog = document.querySelector('.el-dialog');
  return dialog ? (dialog.innerText || '').slice(0, 1600) : 'no-dialog';
})()`);

console.log('=== 弹窗内容 ===');
console.log(opened);
console.log('\n含 bodyTemplate：', String(opened).includes('bodyTemplate'));
console.log('含 按类型覆盖：', String(opened).includes('按类型覆盖'));
console.log('Idempotency-Key 已回填：', String(opened).includes('Idempotency-Key'));
console.log('页面异常：', JSON.stringify(errors));

await shot('12-channel-dialog.png');
console.log('SHOT 12-channel-dialog.png');
ws.close();
process.exit(0);
