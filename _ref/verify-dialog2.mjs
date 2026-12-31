// 读取弹窗里各 textarea 的真实 value，确认 byKind 被正确回填
import fs from 'node:fs';

const PORT = Number(process.argv[2]);
const BASE = 'http://127.0.0.1:3210';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });

let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
});
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
};

await send('Runtime.enable');
await send('Page.navigate', { url: `${BASE}/admin/channels` });
await sleep(4000);

const out = await evaluate(`(async () => {
  const rows = [...document.querySelectorAll('.el-table__row')];
  const row = rows.find(r => (r.innerText || '').includes('cxts'));
  [...row.querySelectorAll('button')].find(b => (b.innerText || '').includes('编辑')).click();
  await new Promise(r => setTimeout(r, 1200));
  const head = [...document.querySelectorAll('.el-collapse-item__header')].find(h => (h.innerText || '').includes('高级'));
  if (head && !head.classList.contains('is-active')) { head.click(); await new Promise(r => setTimeout(r, 900)); }
  const tas = [...document.querySelectorAll('.el-dialog textarea')];
  return JSON.stringify(tas.map(t => ({ placeholder: (t.placeholder||'').slice(0,40), value: t.value })), null, 2);
})()`);

console.log('弹窗内 textarea 的实际值：');
console.log(out);
ws.close();
process.exit(0);
