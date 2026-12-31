// 决定性一测：中文提示词到底能不能被理解。
// 用一个视觉上不可能认错的提示词（红苹果 + 木桌）：出苹果就是懂中文，
// 又出人像就是不懂（前面三次中文都出无关人像）。
// 顺带试一下新版入口 gen.pollinations.ai 是否接受中文。
import fs from 'node:fs';

const OUT = new URL('.', import.meta.url);
const zh = '一个红色的苹果放在木桌上';
const cases = [
  { name: 'F-中文 苹果 / Classic 入口', url: `https://image.pollinations.ai/prompt/${encodeURIComponent(zh)}?width=512&height=512`, file: 'poll-apple-classic.jpg' },
  { name: 'G-中文 苹果 / gen 入口', url: `https://gen.pollinations.ai/image/${encodeURIComponent(zh)}?width=512&height=512`, file: 'poll-apple-gen.jpg' },
  { name: 'H-英文 apple 对照', url: 'https://image.pollinations.ai/prompt/a%20red%20apple%20on%20a%20wooden%20table?width=512&height=512', file: 'poll-apple-en.jpg' },
];

for (const c of cases) {
  let done = false;
  for (let attempt = 1; attempt <= 3 && !done; attempt++) {
    try {
      const res = await fetch(c.url, { signal: AbortSignal.timeout(120_000) });
      const type = res.headers.get('content-type') ?? '';
      const buf = Buffer.from(await res.arrayBuffer());
      if (/^image\//i.test(type) && buf.length > 2000) {
        fs.writeFileSync(new URL(c.file, OUT), buf);
        console.log(`${c.name}: HTTP ${res.status} ${type} ${buf.length} bytes -> ${c.file}`);
        done = true;
      } else {
        console.log(`${c.name}: HTTP ${res.status} ${type} — ${buf.toString('utf8').slice(0, 240).replace(/\n/g, ' ')}`);
      }
    } catch (error) {
      console.log(`${c.name}: FAIL ${error?.message}`);
    }
    if (!done) await new Promise((r) => setTimeout(r, 50_000));
  }
  if (!done) console.log(`${c.name}: 没拿到图`);
  await new Promise((r) => setTimeout(r, 50_000));
}
