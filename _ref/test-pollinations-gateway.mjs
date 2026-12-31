// 直接用 gateway 的 submitGeneration 测「免密钥 + GET + 二进制产物」这条新路径，
// 先不经过插件，这样失败时能分清是 gateway 的问题还是渠道配置的问题。
//
// 免费档限速 1 张 / 45 秒，且高峰期会返回 503「容量已满」，所以这里最多试 4 轮。
import fs from 'node:fs';
import { submitGeneration } from '../ai-studio-dsh/lib/gateway.js';

const OUT = new URL('./pollinations-gateway.jpg', import.meta.url);

const channel = {
  id: 'ch-free-probe',
  name: 'Pollinations 免费生图',
  protocol: 'custom',
  baseUrl: 'https://image.pollinations.ai',
  apiKey: null,
  timeoutMs: 180_000,
  mapping: {
    noAuth: true,
    byKind: {
      image: {
        createMethod: 'GET',
        createPath: '/prompt/{prompt}?model={model}&width={width}&height={height}&nologo=true&seed={seed}',
        binaryOutput: true,
      },
    },
  },
};

const prompt = '一只戴着工程师安全帽的橘猫，坐在服务器机柜前，扁平插画风格，暖色调';

let lastError = null;
for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    const res = await submitGeneration({
      channel,
      modelCode: 'sana',
      kind: 'image',
      prompt,
      params: { width: 768, height: 768, count: 1 },
      inputAssets: [],
      capabilities: {},
    });
    const asset = res.outputs[0];
    const mime = String(asset.mimeType ?? '');
    const b64 = String(asset.url).replace(/^data:[^,]*,/, '');
    const bytes = Buffer.from(b64, 'base64');
    const isJpeg = bytes.subarray(0, 3).toString('hex').toLowerCase().startsWith('ffd8ff');
    console.log(`PASS  第 ${attempt} 次拿到产物`);
    console.log(`  url 前缀: ${String(asset.url).slice(0, 40)}…`);
    console.log(`  mime=${mime}  kind=${asset.kind}  ${bytes.length} 字节  JPEG=${isJpeg}`);
    console.log(`  requestUrl: ${res.requestUrl}`);
    console.log(`  raw: ${JSON.stringify(res.raw)}`);
    fs.writeFileSync(OUT, bytes);
    console.log(`  已存: ${OUT.pathname}`);
    if (!isJpeg) { console.error('FAIL 不是 JPEG'); process.exit(1) }
    process.exit(0);
  } catch (error) {
    lastError = error;
    console.log(`第 ${attempt} 次失败：${String(error?.message ?? error).slice(0, 220)}`);
    if (attempt < 4) {
      console.log('  等 50 秒（免费档 1 张 / 45 秒）…');
      await new Promise((r) => setTimeout(r, 50_000));
    }
  }
}
console.error(`FAIL 4 次都没成功：${lastError?.message}`);
process.exit(1);
