// 拉取用户在「创想通算」渠道上可用的真实模型名
const BASE = 'http://127.0.0.1:3210';

const login = await (await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'admin12345' }),
})).json();
const token = login.token ?? login.accessToken;
const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

const channels = (await (await fetch(`${BASE}/api/admin/channels`, { headers: H })).json()).items;
const target = channels.find((c) => c.baseUrl.includes('cxts'));
if (!target) {
  console.log('没找到 cxts 渠道');
  process.exit(0);
}

const res = await fetch(`${BASE}/api/admin/channels/${target.id}/models`, { headers: H });
const j = await res.json();
console.log(`ok=${j.ok}  ${j.detail}\n`);
if (j.models?.length) {
  // 粗分类，方便用户挑
  const guess = (n) => {
    const s = n.toLowerCase();
    if (/(kling|veo|seedance|sora|wan|hailuo|video|runway|pika|vidu)/.test(s)) return '视频';
    if (/(gpt-image|dall|flux|midjourney|mj|sd|stable|imagen|seedream|qwen-image|image|draw|kolors|nano-banana)/.test(s)) return '图片';
    if (/(gpt|claude|deepseek|qwen|glm|gemini|grok|moonshot|kimi|doubao|ernie|llama|chat)/.test(s)) return '文案';
    return '未知';
  };
  const groups = {};
  for (const m of j.models) (groups[guess(m)] ??= []).push(m);
  for (const [k, list] of Object.entries(groups)) {
    console.log(`--- 疑似${k}（${list.length}）---`);
    for (const m of list) console.log('  ' + m);
  }
}
