// 再试 Pollinations 的两条 img2img 专用模型（kontext / nanobanana）：
// Classic 的 image= 参数在默认模型上被忽略，但专用编辑模型可能认。
const ref = 'https://image.pollinations.ai/prompt/a%20plain%20solid%20red%20square%2C%20flat%20color%2C%20centered?width=512&height=512';
const KEEP = encodeURIComponent('保持参考图不变，只输出这张红色方块');

for (const model of ['kontext', 'nanobanana', 'gptimage']) {
  const url = `https://image.pollinations.ai/prompt/${KEEP}?model=${model}&width=512&height=512&image=${encodeURIComponent(ref)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    const type = res.headers.get('content-type') ?? '';
    const buf = Buffer.from(await res.arrayBuffer());
    let note = '';
    if (!/^image\//.test(type)) {
      let j; try { j = JSON.parse(buf.toString('utf8')) } catch { j = undefined }
      note = ' — ' + (j?.error?.code ?? buf.toString('utf8').slice(0, 120));
    } else {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(new URL(`poll-${model}.jpg`, import.meta.url), buf);
      note = ` — 已存 poll-${model}.jpg`;
    }
    console.log(`${model}: HTTP ${res.status} ${type} ${buf.length}B${note}`);
  } catch (error) {
    console.log(`${model}: FAIL ${error?.message}`);
  }
  // 免费档 1 张 / 45 秒
  await new Promise((r) => setTimeout(r, 48_000));
}
