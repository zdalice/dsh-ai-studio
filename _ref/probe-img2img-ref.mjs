// 图生图可行性（决定性一测）：
// 参考图给一个「纯红方块」，提示词要求「把方块改成蓝色」。
//   · 输出是蓝色方块 → 参考图被采纳
//   · 输出是别的东西 → 参考图被忽略（这条路对产品没用）
// 同时对比两种传图方式：data URL（全本地）与公网 URL（需要外网可达）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
if (!KEY) { console.error('找不到密钥'); process.exit(1) }
const BASE = 'https://www.cxts.top/v1';
const OUT = new URL('.', import.meta.url);

/* ---------- 手搓一张 256×256 纯红 PNG（不引第三方库） ---------- */
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const makePng = (size, [r, g, b]) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 2;   // RGB
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b }
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const redPng = makePng(256, [220, 30, 30]);
fs.writeFileSync(new URL('ref-red.png', OUT), redPng);
const dataUrl = `data:image/png;base64,${redPng.toString('base64')}`;
console.log(`参考图：256×256 纯红 PNG，${redPng.length} 字节；data URL ${dataUrl.length} 字符`);

const PROMPT = '把这张图里的方块颜色改成明亮的蓝色，保持纯色方块、不要加任何其他元素';

async function generate(label, imageField) {
  const body = { model: 'qwen-image-3.0', prompt: PROMPT, n: 1 };
  if (imageField !== undefined) body.image = imageField;
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text) } catch { json = undefined }
    const url = json?.data?.[0]?.url ?? json?.data?.[0]?.b64_json ?? null;
    console.log(`\n[${label}] HTTP ${res.status} ${Date.now() - started}ms`);
    if (res.status !== 200) { console.log('  body: ' + text.slice(0, 300)); return }
    if (!url) { console.log('  body: ' + text.slice(0, 300)); return }
    if (String(url).startsWith('data:') || json?.data?.[0]?.b64_json) {
      const b64 = String(url).replace(/^data:[^,]*,/, '');
      fs.writeFileSync(new URL(`${label}.png`, OUT), Buffer.from(b64, 'base64'));
      console.log(`  已存 ${label}.png（${Buffer.from(b64, 'base64').length} 字节，base64 直出）`);
      return;
    }
    const img = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    const buf = Buffer.from(await img.arrayBuffer());
    fs.writeFileSync(new URL(`${label}.png`, OUT), buf);
    console.log(`  已存 ${label}.png（${buf.length} 字节）`);
  } catch (e) {
    console.log(`\n[${label}] FAIL ${e.message}`);
  }
}

// A：不给参考图（基线）
await generate('baseline', undefined);
// B：data URL（全本地，无需公网）
await generate('dataurl', dataUrl);
// C：公网 URL（Pollinations 生成的红方块，外部可访问）
const publicRef = 'https://image.pollinations.ai/prompt/a%20plain%20solid%20red%20square%2C%20flat%2C%20no%20text?width=512&height=512';
await generate('publicurl', publicRef);
