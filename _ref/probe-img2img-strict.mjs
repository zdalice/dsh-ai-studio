// 更严格的参考图测试：提示词要求「原样保留参考图」，参考图是纯红方块。
// 若输出不是红色方块，就说明该字段被上游忽略了。
// 覆盖：cxts 的几种常见字段名 / 模型，以及 Pollinations 的 img2img 入口。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const KEY = /CXTS2_API_KEY\s*[:=]\s*(\S+)/.exec(raw)?.[1];
const BASE = 'https://www.cxts.top/v1';
const OUT = new URL('.', import.meta.url);

// 公网可访问的纯红方块（Pollinations 现生成）
const RED_URL = 'https://image.pollinations.ai/prompt/a%20plain%20solid%20red%20square%2C%20flat%20color%2C%20no%20text%2C%20centered?width=512&height=512';
const KEEP = '保持参考图的所有内容与形状完全不变，只输出这张参考图本身';
// 本地红方块（data URL）
const RED_DATA = `data:image/png;base64,${fs.readFileSync(new URL('ref-red.png', OUT)).toString('base64')}`;

async function save(label, buf) {
  fs.writeFileSync(new URL(`ref-${label}.png`, OUT), buf);
  const isPng = buf.subarray(1, 4).toString('latin1') === 'PNG';
  const isJpg = buf.subarray(0, 3).toString('hex').toLowerCase().startsWith('ffd8ff');
  console.log(`  -> ref-${label}.png（${buf.length} 字节，${isPng ? 'PNG' : isJpg ? 'JPEG' : '未知'}）`);
}

async function cxts(label, extra) {
  const body = { model: 'qwen-image-3.0', prompt: KEEP, n: 1, ...extra };
  console.log(`\n[cxts/${label}] 字段：${Object.keys(extra).join(', ')}`);
  try {
    const res = await fetch(`${BASE}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text) } catch { json = undefined }
    console.log(`  HTTP ${res.status}`);
    const url = json?.data?.[0]?.url ?? null;
    if (!url) { console.log('  body: ' + text.slice(0, 240)); return }
    const img = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    await save(label, Buffer.from(await img.arrayBuffer()));
  } catch (e) { console.log('  FAIL ' + e.message) }
}

async function pollinations(label, imageValue) {
  const prompt = encodeURIComponent(KEEP);
  const url = `https://image.pollinations.ai/prompt/${prompt}?model=flux&width=512&height=512&image=${encodeURIComponent(imageValue)}`;
  console.log(`\n[pollinations/${label}]`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    const type = res.headers.get('content-type') ?? '';
    const buf = Buffer.from(await res.arrayBuffer());
    console.log(`  HTTP ${res.status} ${type} ${buf.length}B`);
    if (!/^image\//.test(type)) { console.log('  body: ' + buf.toString('utf8').slice(0, 240)); return }
    await save(label, buf);
  } catch (e) { console.log('  FAIL ' + e.message) }
}

// cxts：换字段名 / 模型
await cxts('images-array', { images: [RED_URL] });
await cxts('ref-image', { ref_image: RED_URL });
await cxts('pro-image', { model: 'qwen-image-3.0-pro', image: RED_URL });
// Pollinations：公网 URL / data URL
await pollinations('poll-public', RED_URL);
await pollinations('poll-data', RED_DATA);
