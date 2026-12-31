/**
 * 安装后的活体验证：直接打当前 GUI 的同源接口，确认 Host 半边真的在 DSH 宿主进程里跑着。
 *
 * 这比 list_plugins 更有说服力 —— 路由能应答，说明插件已经激活、任务运行器能在
 * 宿主进程里真的拉起 python 子进程（宿主不受工具沙箱限制）。
 *
 * 用法：node dsh-video-remake/test/verify-live.mjs [http://127.0.0.1:61629]
 */
import fs from 'node:fs'

const BASE = (process.argv[2] || process.env.DSH_GUI_URL || 'http://127.0.0.1:61629').replace(/\/+$/, '')
let failures = 0

function check(name, ok, detail = '') {
  console.log(`${ok ? '  OK  ' : ' FAIL '} ${name}${detail ? ' — ' + detail : ''}`)
  if (!ok) failures++
}

async function getJson(pathname) {
  const r = await fetch(`${BASE}${pathname}`)
  let json = null
  try { json = await r.json() } catch { /* 非 JSON */ }
  return { status: r.status, json }
}

console.log(`# 活体验证 @ ${BASE}\n`)

const state = await getJson('/video-remake/state')
check('Host 路由在活体宿主里应答', state.status === 200, `HTTP ${state.status}`)
check('返回工作区路径', typeof state.json?.workspace === 'string', state.json?.workspace)
check('返回解释器路径', typeof state.json?.python === 'string', state.json?.python)
check('扫到工作区里的音视频', Array.isArray(state.json?.videos) && state.json.videos.length > 0,
  `${state.json?.videos?.length ?? 0} 个`)
check('新版本已加载：/state 带回上传上限',
  typeof state.json?.maxUploadBytes === 'number',
  typeof state.json?.maxUploadBytes === 'number'
    ? `${Math.round(state.json.maxUploadBytes / 1048576)}MB，cookies ${state.json.hasCookies}`
    : '没有这个字段 —— 运行中的宿主还是旧代码，重启 DSH 后再跑这个脚本')

/* ---- 上传入口 ---- */
const samplePath = `${state.json?.workspace ?? ''}/test_out/tts_test.mp3`
let sampleBuf = null
try { sampleBuf = fs.readFileSync(samplePath) } catch { /* 没有样例文件就跳过 */ }

if (sampleBuf) {
  const upRes = await fetch(`${BASE}/video-remake/upload?name=live-check.mp3`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: sampleBuf,
  })
  const up = await upRes.json().catch(() => null)
  check('POST /upload 在活体里可用', upRes.status === 200 && up?.ok === true,
    up?.error ?? up?.path)
  check('上传字节数一致',
    !!up?.path && fs.existsSync(`${state.json.workspace}/${up.path}`)
    && fs.statSync(`${state.json.workspace}/${up.path}`).size === sampleBuf.length,
    up?.path)
} else {
  console.log('  跳过  上传检查：没找到样例文件 test_out/tts_test.mp3')
}

/* ---- 链接入口的参数校验（不真的下载，避免依赖外网与平台）---- */
const badUrl = await fetch(`${BASE}/video-remake/fetch`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ url: 'not-a-url' }),
})
check('POST /fetch 拒绝非法链接', badUrl.status === 400, `HTTP ${badUrl.status}`)

const demo = state.json?.videos?.find((v) => v.path === 'test_out/demo.mp4')

if (demo) {
  const started = await fetch(`${BASE}/video-remake/breakdown`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video: demo.path }),
  }).then((r) => r.json())

  check('能提交拆解任务', !!started.jobId, started.jobId || started.error)

  if (started.jobId) {
    const deadline = Date.now() + 240000
    let job = null
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2500))
      job = (await getJson(`/video-remake/job?id=${encodeURIComponent(started.jobId)}`)).json
      if (!job || job.status !== 'running') break
      process.stdout.write(`  … ${job.status} ${job.elapsed.toFixed(0)}s\r`)
    }
    console.log('')
    if (job?.status !== 'done') {
      console.log('  —— 日志 ——')
      for (const line of job?.log ?? []) console.log('  | ' + line)
    }
    check('宿主里真的拉起了 python 子进程并跑完', job?.status === 'done',
      `${job?.status} ${job?.elapsed?.toFixed(1)}s`)
    check('产出齐了（转写 + 报告 + 联系表）',
      ['transcript.md', 'report.md', 'contact_sheet.jpg']
        .every((n) => job?.outputs?.some((o) => o.name === n)),
      (job?.outputs ?? []).map((o) => o.name).join(', '))
  }
}

// 顺带看一眼客户端模块有没有进页面引导负载。
// 这只是辅助信号：客户端是懒加载的，未出现不代表失败，真正的判据是安装结果的 application 字段。
const html = await fetch(BASE).then((r) => r.text()).catch(() => '')
const inBoot = html.includes('video-remake')
console.log(`  参考  页面引导负载里${inBoot ? '已出现' : '未出现'}该插件（客户端懒加载，需刷新页面确认渲染）`)

console.log(`\n${failures === 0 ? '活体验证通过 ✓' : `${failures} 项未通过 ✗`}`)
process.exit(failures === 0 ? 0 : 1)
