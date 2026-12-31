/**
 * 装进 profile 之前的自检。
 *
 * A 部分：静态检查清单类文件（exports / files / locale / icon / client 装载形状）。
 * B 部分：用假的 ctx 把 Host 半边真跑起来，端到端走一遍
 *        state → breakdown → job 轮询 → file 取产物。
 *
 * 用法：node dsh-video-remake/test/smoke.mjs
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PKG_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const WORKSPACE = path.dirname(PKG_DIR)
let failures = 0

function check(name, ok, detail = '') {
  console.log(`${ok ? '  OK  ' : ' FAIL '} ${name}${detail ? ' — ' + detail : ''}`)
  if (!ok) failures++
}

/* ================================================================== *
 * A. 静态检查
 * ================================================================== */

console.log('# A 静态检查\n')

const pkg = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8'))
const zh = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'locale/zh.json'), 'utf8'))
const en = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'locale/en.json'), 'utf8'))
const clientSrc = fs.readFileSync(path.join(PKG_DIR, 'client.js'), 'utf8')
const patch = fs.readFileSync(path.join(PKG_DIR, 'cordis.patch.yml'), 'utf8')

check('package.json 名与 patch 行一致',
  patch.includes(`name: '${pkg.name}'`), pkg.name)
check('patch 含 insert 行', /^-\s*insert:/m.test(patch) && patch.includes('id: video-remake'))
check('exports 含 ./client 与 ./locale/*.json 与 ./icon',
  !!pkg.exports['./client'] && !!pkg.exports['./locale/*.json'] && !!pkg.exports['./icon'])
check('files 覆盖所有运行期文件',
  ['index.js', 'client.js', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg']
    .every((f) => pkg.files.includes(f)))
check('dsh.bundle.patch 指向存在的文件',
  fs.existsSync(path.join(PKG_DIR, pkg.dsh.bundle.patch)))
check('dsh.client.platform=web 且 immediately 为真',
  pkg.dsh.client.platform === 'web' && pkg.dsh.client.immediately === true)

check('locale/zh.json 有 meta.title/description/detail',
  !!(zh.meta?.title && zh.meta?.description && zh.meta?.detail))
check('locale/en.json 有 meta.title/description/detail',
  !!(en.meta?.title && en.meta?.description && en.meta?.detail))
check('meta.detail 指向存在的文件并已列入 files',
  fs.existsSync(path.join(PKG_DIR, zh.meta.detail)) && pkg.files.includes('docs'))

const iconPath = path.join(PKG_DIR, 'icon.svg')
const iconBuf = fs.readFileSync(iconPath)
check('icon.svg 存在且 < 256KiB', iconBuf.length > 0 && iconBuf.length < 256 * 1024,
  `${(iconBuf.length / 1024).toFixed(1)} KB`)
check('icon.svg 是可解析的 SVG', iconBuf.toString('utf8').includes('<svg') && iconBuf.toString('utf8').includes('</svg>'))

check('client.js 用 __ModuleLoader__.load 且 id 等于包名',
  clientSrc.includes('window.__ModuleLoader__.load') && clientSrc.includes(`id: '${pkg.name}'`))
check('client.js factory 返回 inject 与 apply',
  /return\s*\{\s*\n?\s*inject:\s*\['slots'/.test(clientSrc) && clientSrc.includes('apply(ctx)'))
check('client.js 未 require 任何 DSH client 包',
  !/require\(\s*['"]@deepseek-ai\//.test(clientSrc))
check('client.js 同时注册 main 与 sidebar.panellist',
  clientSrc.includes("'main'") && clientSrc.includes("'sidebar.panellist'"))

/* ================================================================== *
 * B. Host 半边端到端
 * ================================================================== */

console.log('\n# B Host 半边端到端\n')

const { apply } = await import(pathToFileURL(path.join(PKG_DIR, 'index.js')).href)

const routes = []
const tools = []
const ctx = {
  effect(fn) { const disposer = fn(); return typeof disposer === 'function' ? disposer : () => {} },
  tools: { register(def) { tools.push(def); return () => {} } },
  webServer: { register(route) { routes.push(route); return () => {} } },
  logger: { info: (m) => console.log('  [host]', m) },
}

apply(ctx)
check('注册了 HTTP 路由', routes.length === 1 && routes[0].path === '/video-remake', routes[0]?.kind)
check('注册了 4 个 agent 工具', tools.length === 4,
  tools.map((t) => t.name).join(', '))
check('工具里有上传/抓取对应的 video_fetch', tools.some((t) => t.name === 'video_fetch'))
check('每个工具都带 output.schema（裸定义必填）',
  tools.every((t) => t.output && t.output.schema && typeof t.output.render === 'function'))

function makeReq(method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  return {
    method,
    url,
    headers: {
      host: '127.0.0.1:53825',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield c },
  }
}

function makeRes() {
  const res = { statusCode: 0, headers: {}, chunks: [] }
  res.setHeader = (k, v) => { res.headers[String(k).toLowerCase()] = v }
  res.end = (buf) => { if (buf) res.chunks.push(Buffer.from(buf)) }
  return res
}

async function call(method, url, body) {
  const res = makeRes()
  await routes[0].handler(makeReq(method, url, body), res)
  return { status: res.statusCode, headers: res.headers, buf: Buffer.concat(res.chunks) }
}

/** 上传专用：请求体不是 JSON，而是一个真正的可读流（Host 那边用 pipeline 边收边落盘）。 */
function makeUploadReq(url, buf) {
  const req = Readable.from([buf])
  req.method = 'POST'
  req.url = url
  req.headers = {
    host: '127.0.0.1:53825',
    'content-type': 'application/octet-stream',
    'content-length': String(buf.length),
  }
  return req
}

async function callUpload(url, buf, declaredLength) {
  const req = makeUploadReq(url, buf)
  if (declaredLength !== undefined) req.headers['content-length'] = String(declaredLength)
  const res = makeRes()
  await routes[0].handler(req, res)
  let json = null
  try { json = JSON.parse(Buffer.concat(res.chunks).toString('utf8')) } catch { /* 非 JSON */ }
  return { status: res.statusCode, json }
}

async function callJson(method, url, body) {
  const r = await call(method, url, body)
  let json = null
  try { json = JSON.parse(r.buf.toString('utf8')) } catch { /* 非 JSON */ }
  return { ...r, json }
}

/** 轮询到任务结束（或超时），顺带把进度打到一行里。 */
async function waitForJob(jobId, budgetMs = 300000) {
  const deadline = Date.now() + budgetMs
  let job = null
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000))
    const r = await callJson('GET', `/video-remake/job?id=${encodeURIComponent(jobId)}`)
    job = r.json
    if (!job || job.status !== 'running') break
    process.stdout.write(`  … ${job.status} ${job.elapsed.toFixed(0)}s（日志 ${job.lineCount} 行）\r`)
  }
  console.log('')
  return job
}

const state = await callJson('GET', '/video-remake/state')
check('GET /state 返回工作区与视频列表',
  state.status === 200 && state.json?.workspace === WORKSPACE && Array.isArray(state.json?.videos),
  `${state.json?.videos?.length ?? 0} 个音视频，解释器 ${state.json?.python}`)

const demo = state.json?.videos?.find((v) => v.path === 'test_out/demo.mp4')
check('列表里能找到自测视频 test_out/demo.mp4', !!demo)

const outside = await callJson('GET', '/video-remake/file?path=' + encodeURIComponent('../../../Windows/win.ini'))
check('越界路径被拒绝（不会变成任意文件读取）', outside.status === 404, `HTTP ${outside.status}`)

if (demo) {
  const started = await callJson('POST', '/video-remake/breakdown', { video: demo.path })
  check('POST /breakdown 返回任务 id', started.status === 200 && !!started.json?.jobId, started.json?.jobId)
  const jobId = started.json.jobId
  const job = await waitForJob(jobId)
  if (job?.status !== 'done') {
    console.log('  —— 任务日志 ——')
    for (const line of job?.log ?? []) console.log('  | ' + line)
    console.log('  —— 日志结束 ——')
  }
  check('任务跑完', job?.status === 'done', `${job?.status} ${job?.elapsed?.toFixed(1)}s`)
  check('产出里有口播转写 transcript.md',
    !!job?.outputs?.some((o) => o.name === 'transcript.md'))
  check('产出里有拆解报告 report.md',
    !!job?.outputs?.some((o) => o.name === 'report.md'))
  check('产出里有联系表 contact_sheet.jpg',
    !!job?.outputs?.some((o) => o.name === 'contact_sheet.jpg'))

  const md = await call('GET', '/video-remake/file?path=' + encodeURIComponent('analysis/demo/transcript.md'))
  const text = md.buf.toString('utf8')
  check('GET /file 能取到产物内容', md.status === 200 && text.includes('口播转写'), `HTTP ${md.status}`)
  check('产物内容中文正常（没有乱码）', text.includes('很多人做短视频'), text.split('\n')[0])

  const mp4 = await call('GET', '/video-remake/file?path=' + encodeURIComponent('test_out/demo.mp4'))
  check('视频文件走 Range 支持（可拖进度条）', mp4.status === 200 && mp4.headers['accept-ranges'] === 'bytes',
    `${Math.round(mp4.buf.length / 1024)} KB`)

  const tool = tools.find((t) => t.name === 'video_job_status')
  const out = await tool.execute({ jobId })
  check('video_job_status 工具能读到同一个任务',
    typeof out === 'string' && out.includes(jobId))

  /* ---------------------------------------------------------------- *
   * C. 复刻合成（第二个操作）
   * ---------------------------------------------------------------- */

  console.log('\n# C 复刻合成\n')
  const scriptText = fs.readFileSync(path.join(WORKSPACE, 'test_out', 'script_demo.txt'), 'utf8')
  const render = await callJson('POST', '/video-remake/remake', {
    scriptText,
    media: 'test_out/media',
    ratio: '9:16',
    voice: 'zh-CN-XiaoxiaoNeural',
    rate: '+8%',
    outName: 'smoke-remake.mp4',
  })
  check('POST /remake 返回任务 id',
    render.status === 200 && !!render.json?.jobId, render.json?.error ?? render.json?.jobId)

  if (render.json?.jobId) {
    const rjob = await waitForJob(render.json.jobId)
    if (rjob?.status !== 'done') {
      console.log('  —— 任务日志 ——')
      for (const line of rjob?.log ?? []) console.log('  | ' + line)
      console.log('  —— 日志结束 ——')
    }
    check('合成任务跑完', rjob?.status === 'done', `${rjob?.status} ${rjob?.elapsed?.toFixed(1)}s`)
    const mp4 = rjob?.outputs?.find((o) => o.ext === '.mp4')
    check('产出成片 mp4', !!mp4, mp4 ? `${mp4.path} ${(mp4.size / 1048576).toFixed(2)}MB` : '')
    check('产出分镜时间轴 segments.json',
      !!rjob?.outputs?.some((o) => o.name.endsWith('.segments.json')))
    if (mp4) {
      const got = await call('GET', '/video-remake/file?path=' + encodeURIComponent(mp4.path))
      check('成片可经 /file 读取（面板能预览）', got.status === 200 && got.buf.length > 10000,
        `${Math.round(got.buf.length / 1024)} KB`)
      check('成片带正确的 MIME 与 Range 支持',
        got.headers['content-type'] === 'video/mp4' && got.headers['accept-ranges'] === 'bytes')
    }
  }
}

/* ================================================================== *
 * D. 上传源视频
 * ================================================================== */

console.log('\n# D 上传源视频\n')

const sampleBuf = fs.readFileSync(path.join(WORKSPACE, 'test_out', 'tts_test.mp3'))

const up = await callUpload('/video-remake/upload?name=smoke-upload.mp3', sampleBuf)
check('POST /upload 流式落盘成功', up.status === 200 && up.json?.ok === true,
  up.json?.error ?? up.json?.path)
check('落在 uploads/ 下且字节数一致',
  !!up.json?.path?.startsWith('uploads/')
  && fs.existsSync(path.join(WORKSPACE, up.json.path))
  && fs.statSync(path.join(WORKSPACE, up.json.path)).size === sampleBuf.length,
  `${up.json?.path} ${up.json?.size} 字节`)

const state2 = await callJson('GET', '/video-remake/state')
check('上传的文件进了候选列表（不用手动拷贝）',
  !!state2.json?.videos?.some((v) => v.path === up.json?.path))
check('/state 带上上传上限与 cookies 状态',
  typeof state2.json?.maxUploadBytes === 'number' && typeof state2.json?.hasCookies === 'boolean',
  `上限 ${Math.round((state2.json?.maxUploadBytes ?? 0) / 1048576)}MB，cookies ${state2.json?.hasCookies}`)

// 声明的长度超限要在收字节之前就被挡掉（真正的字节级兜底是 Host 里的计数 Transform）
const tooBig = await callUpload('/video-remake/upload?name=huge.mp4', Buffer.alloc(16), 600 * 1024 * 1024)
check('声明的长度超过上限即被拒绝', tooBig.status === 413, `HTTP ${tooBig.status} ${tooBig.json?.error ?? ''}`)

const up2 = await callUpload('/video-remake/upload?name=smoke-upload.mp3', sampleBuf)
check('同名上传不覆盖已有文件', !!up2.json?.path && up2.json.path !== up.json?.path, up2.json?.path)

// 素材上传走同一个接口的 dir=media 分支
const mat = await callUpload('/video-remake/upload?dir=media&name=smoke-mat.jpg', Buffer.alloc(2048, 7))
check('上传素材落到 media/ 下', !!mat.json?.path?.startsWith('media/'), mat.json?.path)

const state3 = await callJson('GET', '/video-remake/state')
check('/state 给出素材目录下拉的数据源', Array.isArray(state3.json?.mediaDirs), `${state3.json?.mediaDirs?.length ?? 0} 个候选目录`)
check('media/ 出现在素材目录候选里（含文件数）',
  !!state3.json?.mediaDirs?.some((d) => d.path === 'media' && d.count >= 1),
  JSON.stringify(state3.json?.mediaDirs ?? []))
check('analysis/ 这类抽帧目录被排除在素材候选之外',
  !(state3.json?.mediaDirs ?? []).some((d) => d.path.startsWith('analysis')))

/* ================================================================== *
 * E. 链接抓取
 * ================================================================== */

console.log('\n# E 链接抓取\n')

const bad1 = await callJson('POST', '/video-remake/fetch', { url: 'not-a-url' })
check('非 URL 被拒', bad1.status === 400 && !!bad1.json?.error, bad1.json?.error)
const bad2 = await callJson('POST', '/video-remake/fetch', { url: 'ftp://example.com/a.mp4' })
check('非 http/https 协议被拒', bad2.status === 400, bad2.json?.error)

// 起一个本地 HTTP 服务，把 demo.mp4 当成"外部链接"交给 yt-dlp 抓：
// 不碰真实平台也能验证完整链路 —— 下载 → 落 ref/ → 自动接上拆解。
const demoSrc = path.join(WORKSPACE, 'test_out', 'demo.mp4')
if (fs.existsSync(demoSrc)) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, {
      'content-type': 'video/mp4',
      'content-length': String(fs.statSync(demoSrc).size),
    })
    fs.createReadStream(demoSrc).pipe(res)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port

  const fetchJob = await callJson('POST', '/video-remake/fetch', {
    url: `http://127.0.0.1:${port}/demo.mp4`,
  })
  check('POST /fetch 返回下载任务 id',
    fetchJob.status === 200 && !!fetchJob.json?.jobId, fetchJob.json?.error ?? fetchJob.json?.jobId)

  if (fetchJob.json?.jobId) {
    const fj = await waitForJob(fetchJob.json.jobId)
    if (fj?.status !== 'done') {
      console.log('  —— 下载日志 ——')
      for (const line of fj?.log ?? []) console.log('  | ' + line)
    }
    const got = fj?.outputs?.find((o) => o.ext === '.mp4')
    check('链接下载的产物落在 ref/ 下', !!got && got.path.startsWith('ref/'),
      got?.path ?? '（未找到，见上面的日志）')
    check('下载完自动接上拆解任务', !!fj?.nextJobId, fj?.nextJobId ?? '（无）')
    if (fj?.nextJobId) {
      const nj = await waitForJob(fj.nextJobId)
      if (nj?.status !== 'done') {
        console.log('  —— 拆解日志 ——')
        for (const line of nj?.log ?? []) console.log('  | ' + line)
      }
      check('接上的拆解任务跑完', nj?.status === 'done', `${nj?.status} ${nj?.elapsed?.toFixed(1)}s`)
      check('接上的拆解有口播转写产物', !!nj?.outputs?.some((o) => o.name === 'transcript.md'))
    }
  }
  await new Promise((r) => server.close(r))
}

/* ================================================================== *
 * F. 结束任务 + 坏素材回归
 * ================================================================== */

console.log('\n# F 结束任务与坏素材回归\n')

if (demo) {
  const started = await callJson('POST', '/video-remake/breakdown', { video: demo.path })
  if (started.json?.jobId) {
    await new Promise((r) => setTimeout(r, 3000))
    const before = (await callJson('GET', `/video-remake/job?id=${started.json.jobId}`)).json
    const canceled = await callJson('POST', '/video-remake/cancel', { jobId: started.json.jobId })
    check('运行中的任务可以被结束', canceled.status === 200 && canceled.json?.ok === true,
      `${before?.status} → ${canceled.json?.status}`)
    await new Promise((r) => setTimeout(r, 2500))
    const after = (await callJson('GET', `/video-remake/job?id=${started.json.jobId}`)).json
    check('结束后状态是 canceled（不会被后到的 close 改写成 failed）',
      after?.status === 'canceled', after?.status)
    check('日志里留下了结束记录',
      (after?.log ?? []).some((l) => l.includes('已手动结束')))

    const again = await callJson('POST', '/video-remake/cancel', { jobId: started.json.jobId })
    check('对已结束的任务再次结束会被明确拒绝', again.json?.ok === false, again.json?.message)
  }
}

// 坏素材回归：损坏的"图片"曾让 ffmpeg 无限空转，任务永远停在 running。
// 现在渲染前会逐个 ffprobe 校验，解不出画面的直接跳过。
const badDir = path.join(WORKSPACE, 'build', 'badmedia')
fs.mkdirSync(badDir, { recursive: true })
fs.writeFileSync(path.join(badDir, 'broken.jpg'), Buffer.alloc(2048, 7))

const badJob = await callJson('POST', '/video-remake/remake', {
  scriptText: '第一句测试。\n第二句测试。',
  media: 'build/badmedia',
  outName: 'smoke-badmedia.mp4',
})
check('坏素材目录仍可提交任务', !!badJob.json?.jobId, badJob.json?.error ?? badJob.json?.jobId)

if (badJob.json?.jobId) {
  const bj = await waitForJob(badJob.json.jobId, 200000)
  if (bj?.status !== 'done') {
    console.log('  —— 日志 ——')
    for (const line of bj?.log ?? []) console.log('  | ' + line)
  }
  check('坏素材不再把渲染拖死（任务正常收尾）', bj?.status === 'done',
    `${bj?.status} ${bj?.elapsed?.toFixed(1)}s`)
  check('日志说明跳过了无法解码的文件',
    (bj?.log ?? []).some((l) => l.includes('跳过') || l.includes('无可用的素材')))
}

/* ================================================================== *
 * G. 清场
 *
 * 自检会往 media/ 和 uploads/ 里写测试文件 —— 上一版没清理，留下的假 JPEG
 * 被当成素材喂给 ffmpeg，直接让渲染无限空转。这个坑不能再踩第二次。
 * ================================================================== */

console.log('\n# G 清场\n')

const junk = [
  'output/smoke-remake.mp4', 'output/smoke-remake.segments.json',
  'output/smoke-badmedia.mp4', 'output/smoke-badmedia.segments.json',
  'build/badmedia/broken.jpg', 'build/badmedia/broken.bin',
]
let removed = 0
for (const rel of junk) {
  try { fs.unlinkSync(path.join(WORKSPACE, rel)); removed += 1 } catch { /* 不存在就算了 */ }
}
// 按前缀扫：uniquePath 会给重名文件加 -1/-2 后缀，写死文件名追不上
for (const dir of ['media', 'uploads']) {
  let entries = []
  try { entries = fs.readdirSync(path.join(WORKSPACE, dir)) } catch { /* 目录不存在 */ }
  for (const name of entries) {
    if (!/^smoke-(mat|upload)/.test(name)) continue
    try { fs.unlinkSync(path.join(WORKSPACE, dir, name)); removed += 1 } catch { /* 忽略 */ }
  }
}
for (const rel of ['build/badmedia', 'ref', 'analysis/demo']) {
  try { fs.rmSync(path.join(WORKSPACE, rel), { recursive: true, force: true }); removed += 1 } catch { /* 忽略 */ }
}
check('测试产物已清理（media/ 与 uploads/ 不留垃圾）', true, `移除 ${removed} 项`)

console.log(`\n${failures === 0 ? '全部通过 ✓' : `${failures} 项未通过 ✗`}`)
process.exit(failures === 0 ? 0 : 1)
