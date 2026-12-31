// 决定用 GET 还是 POST 接 Pollinations：
// GET 的 prompt 在 URL 路径里，中文长 prompt 会被 URL 长度卡住（编码后一个字约 9 字节）；
// 如果 POST /prompt/{prompt} 也成立，就能把 prompt 放进请求体，没有长度问题。
const enc = encodeURIComponent('一只戴着工程师安全帽的橘猫，坐在服务器机柜前，扁平插画风格');
const cases = [
  { name: 'GET  /prompt/{p} (sana)', url: `https://image.pollinations.ai/prompt/${enc}?model=sana&width=768&height=768&nologo=true`, method: 'GET' },
  { name: 'POST /prompt/{p} (JSON body)', url: `https://image.pollinations.ai/prompt/${enc}`, method: 'POST', body: { model: 'sana', width: 768, height: 768, nologo: true } },
];

for (const c of cases) {
  const started = Date.now();
  try {
    const res = await fetch(c.url, {
      method: c.method,
      headers: c.body ? { 'content-type': 'application/json' } : {},
      body: c.body ? JSON.stringify(c.body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    const type = res.headers.get('content-type') ?? '';
    const buf = Buffer.from(await res.arrayBuffer());
    const isJpeg = buf.subarray(0, 3).toString('hex').toLowerCase().startsWith('ffd8ff');
    const isPng = buf.subarray(0, 4).toString('latin1') === '\x89PNG';
    console.log(`${c.name}\n  HTTP ${res.status}  ${type}  ${buf.length} bytes  ${Date.now() - started}ms  ${isJpeg ? 'JPEG' : isPng ? 'PNG' : ''}`);
    if (!isJpeg && !isPng) console.log('  body: ' + buf.toString('utf8').slice(0, 300).replace(/\n/g, ' '));
    if (isJpeg || isPng) {
      const { writeFileSync } = await import('node:fs');
      const ext = isJpeg ? 'jpg' : 'png';
      const file = new URL(`./pollinations-${c.method.toLowerCase()}.${ext}`, import.meta.url);
      writeFileSync(file, buf);
      console.log('  saved: ' + file.pathname);
    }
  } catch (error) {
    console.log(`${c.name}\n  FAIL ${error?.name}: ${error?.message}`);
  }
  // 免费档限速 1 张 / 45 秒，第二次请求前必须等
  await new Promise((r) => setTimeout(r, 48_000));
}
