// CDP client that attaches to an ALREADY RUNNING Chrome (started by PowerShell).
// Rationale: spawning Chrome as a child of Node trips the process-tree memory cap.
// Usage: node cdp.mjs <port> <outDir> <waitMs> <url> [url...]
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.argv[2]);
const outDir = process.argv[3] || '.';
const waitMs = Number(process.argv[4] || 10000);
const urls = process.argv.slice(5);
if (!PORT || !urls.length) { console.error('usage: cdp.mjs <port> <outDir> <waitMs> <url...>'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (p) => (await fetch(`http://127.0.0.1:${PORT}${p}`)).json();

let target = null;
for (let i = 0; i < 40; i++) {
  try {
    const list = await getJson('/json/list');
    target = list.find((t) => t.type === 'page');
    if (target) break;
  } catch { /* not up yet */ }
  await sleep(250);
}
if (!target) { console.error('FATAL no page target on port ' + PORT); process.exit(1); }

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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''));
  return r.result ? r.result.value : undefined;
};

await send('Page.enable');
await send('Runtime.enable');

const slugOf = (u) => {
  const p = new URL(u);
  return ((p.pathname + p.hash).replace(/[^a-z0-9]/gi, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'root').slice(0, 60);
};

const report = [];
for (const url of urls) {
  console.log(`\n===== ${url} =====`);
  try {
    await send('Page.navigate', { url });
    await sleep(waitMs);
    const info = await evaluate(`JSON.stringify({
      href: location.href,
      title: document.title,
      text: (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, 3000),
      inputs: [...document.querySelectorAll('input')].map(i => ({t: i.type, ph: i.placeholder, n: i.name, id: i.id})),
      buttons: [...document.querySelectorAll('button, .el-button, a[href]')].slice(0, 50).map(b => (b.innerText || b.value || '').trim()).filter(Boolean)
    })`);
    const parsed = JSON.parse(info || '{}');
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const png = path.join(outDir, `${slugOf(url)}.png`);
    fs.writeFileSync(png, Buffer.from(shot.data, 'base64'));
    report.push({ url, ...parsed, png });
    console.log('HREF  ' + parsed.href);
    console.log('TITLE ' + parsed.title);
    console.log('PNG   ' + png);
    console.log('INPUTS ' + JSON.stringify(parsed.inputs));
    console.log('BUTTONS ' + JSON.stringify(parsed.buttons));
    console.log('TEXT  ' + (parsed.text || '').slice(0, 1500));
  } catch (e) {
    console.log('ERROR ' + e.message);
  }
}
fs.writeFileSync(path.join(outDir, 'probe-report.json'), JSON.stringify(report, null, 2));
ws.close();
console.log('\nDONE');
process.exit(0);
