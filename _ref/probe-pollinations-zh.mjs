// 中文提示词为什么会得到无关的人像？两种可能：
//   D) 免费档默认模型懂中文，只是 sana 不懂 → 去掉 model 参数就能救
//   E) 路径里的 UTF-8 被上游按 latin-1 解 → 换编码/换入口才有救
// 用同一个中文提示词分别打「不指定模型」和「model=flux」。
import fs from 'node:fs';

const OUT = new URL('.', import.meta.url);
const zh = '一只戴着工程师安全帽的橘猫，坐在服务器机柜前，扁平插画';

const cases = [
  { name: 'D-中文 + 不指定模型', url: `https://image.pollinations.ai/prompt/${encodeURIComponent(zh)}?width=512&height=512`, file: 'poll-zh-default.jpg' },
  { name: 'E-中文 + model=flux', url: `https://image.pollinations.ai/prompt/${encodeURIComponent(zh)}?model=flux&width=512&height=512`, file: 'poll-zh-flux.jpg' },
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
        console.log(`${c.name}: HTTP ${res.status} ${type} — ${buf.toString('utf8').slice(0, 200).replace(/\n/g, ' ')}`);
      }
    } catch (error) {
      console.log(`${c.name}: FAIL ${error?.message}`);
    }
    if (!done) await new Promise((r) => setTimeout(r, 50_000));
  }
  if (!done) console.log(`${c.name}: 没拿到图`);
  await new Promise((r) => setTimeout(r, 50_000));
}
