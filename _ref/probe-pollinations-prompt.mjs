// 分辨「提示词被忽略」的两种可能：
//   A) 非 ASCII 在路径里被上游按 latin-1 解，中文变乱码 → 换个编码方式就能救
//   B) 免费档的 sana 本来就无视提示词 → 这个上游不能用来出图
// 各存一张图，靠肉眼比对内容是否跟随提示词。
import fs from 'node:fs';

const OUT_DIR = new URL('.', import.meta.url);

const cases = [
  {
    name: 'A-英文提示词',
    url: 'https://image.pollinations.ai/prompt/a%20red%20apple%20on%20a%20wooden%20table%2C%20studio%20light?width=512&height=512&nologo=true',
    file: 'poll-en.png',
  },
  {
    name: 'B-中文提示词',
    url: `https://image.pollinations.ai/prompt/${encodeURIComponent('一只戴着工程师安全帽的橘猫')}?width=512&height=512&nologo=true`,
    file: 'poll-zh.png',
  },
  {
    name: 'C-英文提示词 + 不指定模型',
    url: 'https://image.pollinations.ai/prompt/a%20blue%20sports%20car%20on%20a%20mountain%20road?width=512&height=512&nologo=true',
    file: 'poll-car.png',
  },
];

for (const c of cases) {
  let done = false;
  for (let attempt = 1; attempt <= 3 && !done; attempt++) {
    try {
      const res = await fetch(c.url, { signal: AbortSignal.timeout(120_000) });
      const type = res.headers.get('content-type') ?? '';
      const buf = Buffer.from(await res.arrayBuffer());
      const isImage = /^image\//i.test(type) && buf.length > 2000;
      console.log(`${c.name}: HTTP ${res.status} ${type} ${buf.length} bytes`);
      if (isImage) {
        fs.writeFileSync(new URL(c.file, OUT_DIR), buf);
        console.log(`  saved ${c.file}`);
        done = true;
      } else {
        console.log('  body: ' + buf.toString('utf8').slice(0, 200).replace(/\n/g, ' '));
      }
    } catch (error) {
      console.log(`${c.name}: FAIL ${error?.message}`);
    }
    if (!done) {
      console.log('  等 50 秒重试…');
      await new Promise((r) => setTimeout(r, 50_000));
    }
  }
  if (!done) console.log(`${c.name}: 3 次都没拿到图`);
  await new Promise((r) => setTimeout(r, 50_000));
}
