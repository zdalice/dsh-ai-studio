// 本轮四项改动的验证：
//   1) 作品库能下载（Content-Disposition 带文件名）与保存到磁盘（返回绝对路径）
//   2) 分类级尺寸：选分类后能拿到该分类专属的比例，且有默认值
//   3) 记住上次选择的模型 / 分类 → 这是纯客户端 localStorage，这里只校验前端代码路径
//   4) 蓝白配色 → 静态检查（调色板变量是否闭合）
//
// 用法：node verify-round3.mjs [baseUrl]
import fs from 'node:fs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:60981';
const CLIENT = new URL('../ai-studio-dsh/client.js', import.meta.url);

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
  return { status: res.status, ok: res.ok, json, text, headers: res.headers };
}

// ---------- 1. 作品库：下载 ----------
const works = (await api('GET', '/ai-studio/works?limit=60')).json?.items ?? [];
check('作品库有可测的作品', works.length > 0, `${works.length} 件`);

const imageWork = works.find((w) => w.kind === 'image' && typeof w.url === 'string' && w.url.startsWith('/ai-studio/'));
if (imageWork) {
  const dl = await fetch(`${BASE}/ai-studio/works/${encodeURIComponent(imageWork.id)}/download`);
  const disp = dl.headers.get('content-disposition') ?? '';
  const bytes = Buffer.from(await dl.arrayBuffer());
  check('图片作品可下载', dl.ok && bytes.length > 0, `HTTP ${dl.status} ${bytes.length}B ${dl.headers.get('content-type')}`);
  check('下载响应带 attachment 文件名', /attachment;.*filename=/.test(disp), disp);
  check('文件名是 ai-studio- 前缀且带扩展名', /ai-studio-[a-z]+-[\dT-]+-[0-9a-f]{8}\.(jpg|jpeg|png|webp|gif|svg)/i.test(disp), disp);
} else {
  check('图片作品可下载', false, '没有本地图片作品可测');
}

const textWork = works.find((w) => w.kind === 'text' && typeof w.text === 'string' && w.text.length > 0);
if (textWork) {
  const dl = await fetch(`${BASE}/ai-studio/works/${encodeURIComponent(textWork.id)}/download`);
  const body = await dl.text();
  check('文案作品可下载为文本', dl.ok && body.length > 0,
    `HTTP ${dl.status} ${dl.headers.get('content-type')} ${body.length} 字`);
  check('文案下载是 .txt', /\.txt/.test(dl.headers.get('content-disposition') ?? ''),
    dl.headers.get('content-disposition') ?? '');
} else {
  check('文案作品可下载', false, '没有文案作品可测');
}

// ---------- 2. 作品库：保存到磁盘 ----------
if (imageWork) {
  const saved = await api('POST', `/ai-studio/works/${encodeURIComponent(imageWork.id)}/save`);
  const savedPath = saved.json?.path ?? '';
  check('保存接口返回成功', saved.json?.ok === true, JSON.stringify(saved.json));
  check('返回的是绝对路径', /^[A-Za-z]:\\/.test(savedPath), savedPath);
  check('文件真的落在了磁盘上', Boolean(savedPath) && fs.existsSync(savedPath),
    savedPath ? `${fs.statSync(savedPath).size} 字节` : '（无路径）');
  check('保存在 exports/ 目录下', /[\\/]exports[\\/]/.test(savedPath), savedPath);
  // 不删这个副本：exports/ 在会话工作区之外，沙箱（正确地）不允许删。
  // 它本身就是「保存」功能的产物，留一两份不影响什么。
}

if (textWork) {
  const saved = await api('POST', `/ai-studio/works/${encodeURIComponent(textWork.id)}/save`);
  check('文案也能保存成 .txt', saved.json?.ok === true && /\.txt$/.test(saved.json?.path ?? ''),
    saved.json?.path ?? '');
}

// ---------- 3. 分类级尺寸（自动匹配） ----------
const CASES = [
  ['image/ai-image/ecommerce/product-main', '1:1 主图'],
  ['image/ai-image/social-media/xhs-cover', '3:4 笔记封面'],
  ['image/ai-image/office/id-photo', '一寸竖版 3:4'],
  ['image/ai-image/office/ppt', '16:9 宽屏'],
];
for (const [categoryId, expectDefault] of CASES) {
  const res = await api('GET', `/ai-studio/sizes?module=image&categoryId=${encodeURIComponent(categoryId)}`);
  const items = res.json?.items ?? [];
  const own = items.filter((s) => s && s.moduleLevel === false);
  const def = own.find((s) => s.isDefault);
  check(`分类自带比例：${categoryId.split('/').pop()}`,
    own.length > 0 && Boolean(def),
    `${own.length} 个专属，默认=${def?.label ?? '（无）'}`);
  check(`默认比例符合预期：${categoryId.split('/').pop()}`, def?.label === expectDefault,
    `期望 ${expectDefault}，实际 ${def?.label ?? '（无）'}`);
}

const freeRes = await api('GET', '/ai-studio/sizes?module=image&categoryId=' + encodeURIComponent('image/free-image'));
const freeOwn = (freeRes.json?.items ?? []).filter((s) => s && s.moduleLevel === false);
check('自由出图不限定比例（沿用模块全部比例）', freeOwn.length === 0,
  `专属 ${freeOwn.length} 个，总数 ${(freeRes.json?.items ?? []).length}`);

// ---------- 4. 前端静态检查 ----------
const src = fs.readFileSync(CLIENT, 'utf8');
check('前端有「记住上次选择」的偏好读写', /function readPref\(/.test(src) && /function writePref\(/.test(src), '');
check('模型选择会写入偏好', /prefSet\('model:' \+ moduleCode/.test(src), '');
check('模型加载会优先恢复偏好', /prefGet\('model:' \+ moduleCode\)/.test(src), '');
check('分类会写入偏好并在换模块时恢复',
  /prefSet\('category:' \+ moduleCode/.test(src) && /prefGet\('category:' \+ moduleCode\)/.test(src), '');
check('尺寸选择会写入偏好', /prefSet\('size:' \+ moduleCode/.test(src), '');
check('分类有专属比例时自动套用其默认值', /if \(own\.length > 0\) return nextId/.test(src), '');
check('作品格有下载与保存两个动作', /as-work-act/.test(src) && /\/download'/.test(src) && /\/save'/.test(src), '');
check('作品库有类型筛选', /WORK_FILTERS/.test(src) && /onFilter/.test(src), '');
check('蓝白调色板 + 深色覆盖都有', /--as-brand:#2563eb/.test(src) && /data-scheme="dark"/.test(src), '');

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
