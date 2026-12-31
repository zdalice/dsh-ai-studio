// 探测 Pollinations 免费生图接口的真实形状。
// 用 Node 的 fetch（和插件同一条网络栈）：PowerShell 的 .NET TLS 对部分主机连不上，
// 用它会得出「接口不可用」的错误结论。
const CASES = [
  { name: 'GET /models', url: 'https://image.pollinations.ai/models', kind: 'json' },
  { name: 'GET /prompt/{p} 默认模型', url: 'https://image.pollinations.ai/prompt/a red paper boat on a lake?width=512&height=512&nologo=true', kind: 'bytes' },
  { name: 'GET /prompt/{p} model=flux', url: 'https://image.pollinations.ai/prompt/a red paper boat on a lake?model=flux&width=512&height=512&nologo=true', kind: 'bytes' },
  { name: 'POST /openai/images/generations', url: 'https://image.pollinations.ai/openai/images/generations', kind: 'bytes', post: true },
  { name: 'POST /v1/images/generations', url: 'https://image.pollinations.ai/v1/images/generations', kind: 'bytes', post: true },
];

for (const c of CASES) {
  const started = Date.now();
  try {
    const init = c.post
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'flux', prompt: 'a red paper boat on a lake', n: 1, size: '512x512' }),
        }
      : { method: 'GET' };
    const res = await fetch(c.url, { ...init, signal: AbortSignal.timeout(90_000) });
    const type = res.headers.get('content-type') ?? '';
    const buf = Buffer.from(await res.arrayBuffer());
    const ms = Date.now() - started;
    console.log(`${c.name}\n  HTTP ${res.status}  ${type}  ${buf.length} bytes  ${ms}ms`);
    if (c.kind === 'json' || /json/i.test(type)) {
      console.log('  body: ' + buf.toString('utf8').slice(0, 600));
    } else if (buf.length > 0) {
      const head = buf.subarray(0, 12).toString('hex');
      console.log(`  magic: ${head}${buf.subarray(0, 4).toString('latin1') === '\x89PNG' ? '  (PNG)' : ''}`);
      console.log('  text head: ' + buf.toString('utf8').slice(0, 200).replace(/\n/g, ' '));
    }
  } catch (error) {
    console.log(`${c.name}\n  FAIL ${error?.name}: ${error?.message}  (${Date.now() - started}ms)`);
  }
}
