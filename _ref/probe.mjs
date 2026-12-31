// Minimal Chrome DevTools Protocol probe (zero deps; Node >= 22 for global WebSocket/fetch).
// Usage: node probe.mjs <outDir> <waitMs> <url> [url...]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const outDir = process.argv[2] || '.';
const waitMs = Number(process.argv[3] || 10000);
const urls = process.argv.slice(4);
if (!urls.length) { console.error('no url given'); process.exit(2); }

const PORT = 9333 + Math.floor(Math.random() * 200);
fs.mkdirSync(outDir, { recursive: true });
const profile = path.join(outDir, 'cdp-profile');

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--no-sandbox', '--disable-extensions', '--disable-background-networking',
  '--window-size=1440,1000', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (p) => (await fetch(`http://127.0.0.1:${PORT}${p}`)).json();

let ok = false;
for (let i = 0; i < 80; i++) {
  try { await getJson('/json/version'); ok = true; break; } catch { await sleep(250); }
}
if (!ok) { console.error('FATAL devtools unreachable'); chrome.kill(); process.exit(1); }

const list = await getJson('/json/list');
const target = list.find((t) => t.type === 'page');
if (!target) { console.error('FATAL no page target'); chrome.kill(); process.exit(1); }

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
  return r.result ? r.result.value : undefined;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');

const report = [];
for (const url of urls) {
  try {
    await send('Page.navigate', { url });
    await sleep(waitMs);
    const info = await evaluate(`JSON.stringify({
      href: location.href,
      title: document.title,
      text: (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, 3000),
      inputs: [...document.querySelectorAll('input')].map(i => ({t: i.type, ph: i.placeholder, n: i.name})),
      buttons: [...document.querySelectorAll('button, .el-button, a[href]')].slice(0, 40).map(b => (b.innerText || b.value || '').trim()).filter(Boolean)
    })`);
    const parsed = JSON.parse(info || '{}');
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const slug = (new URL(url).pathname + new URL(url).hash).replace(/[^a-z0-9]/gi, '_').replace(/_+/g, '_').slice(0, 60) || 'root';
    const png = path.join(outDir, `${slug}.png`);
    fs.writeFileSync(png, Buffer.from(shot.data, 'base64'));
    report.push({ url, ...parsed, png });
    console.log(`\n===== ${url} =====`);
    console.log('HREF  ' + parsed.href);
    console.log('TITLE ' + parsed.title);
    console.log('PNG   ' + png);
    console.log('INPUTS ' + JSON.stringify(parsed.inputs));
    console.log('BUTTONS ' + JSON.stringify(parsed.buttons));
    console.log('TEXT  ' + (parsed.text || '').slice(0, 1200));
  } catch (e) {
    console.log(`\n===== ${url} =====\nERROR ${e.message}`);
  }
}
fs.writeFileSync(path.join(outDir, 'probe-report.json'), JSON.stringify(report, null, 2));
ws.close();
chrome.kill();
process.exit(0);
