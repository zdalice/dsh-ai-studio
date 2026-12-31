/**
 * 视频拆解与复刻 —— DSH 插件 Host 半边。
 *
 * 四件事：
 *  1. 跑工作区里已有的两个 Python 脚本（口播转写、分镜拆解、成片合成），并把输出落进任务日志；
 *  2. 提供两个"把源视频搞进来"的入口：浏览器上传（流式落盘）与按链接抓取（yt-dlp）；
 *  3. 用 webServer 注册同源 HTTP 路由（前缀 /video-remake），供左侧栏面板读写；
 *  4. 把同样的操作注册成 Agent 工具，让对话里也能直接拆解 / 抓取 / 出片。
 *
 * ── 几个刻意的设计决定（都是踩过的坑）──
 *
 * · 为什么不 import 任何 @deepseek-ai/* 包？
 *   本插件是「工作区目录 link 进 profile」的，真实路径在工作区，Node 从那里向上找
 *   node_modules 够不到 dsh 自带的包（会 ERR_MODULE_NOT_FOUND）。所以工具用裸
 *   ToolDefinition 注册，不写 Config（那需要 schemastery）。
 *
 * · 为什么自带 HTTP 路由而不是走 ctx.remote？
 *   Remote 命名空间是编译期生成的固定集合，插件加不了自己的命名空间；官方给的
 *   UI→Host 路线 ctx.remote.commands.execute(sessionId, ...) 又要求有会话，而本面板
 *   是全局页面。webServer 用的是标准 Request/Response，同源 fetch 即可。
 *
 * · 为什么 handler 而不是 resource？
 *   实测 resource 只服务 GET/HEAD，POST 会 405；本面板要提交任务，必须能写。
 *
 * · 为什么所有文件访问都锁在 WORKSPACE 内？
 *   路由是 HTTP 的，任何能打开本页面的人都能打。用 path.relative 拦住越界路径，
 *   避免它变成一个任意文件读取接口。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

/** tools / webServer 是硬依赖；缺任一就保持不激活，而不是抛错。 */
export const inject = ['tools', 'webServer']

/** 插件包目录；正常情况下工作区取它的上一级（本插件放在 <工作区>/dsh-video-remake/）。 */
const PKG_DIR = path.dirname(fileURLToPath(import.meta.url))

/** 一个目录像不像本插件要的工作区：看它有没有 tools/make_video.py。 */
function looksLikeWorkspace(dir) {
  try { return fs.existsSync(path.join(dir, 'tools', 'make_video.py')) } catch { return false }
}

/**
 * 定位工作区。
 *
 * 本地目录安装时 DSH 记录的是 link:（真实路径仍在工作区），所以 import.meta.url 的
 * 上一级就是工作区。但如果哪天变成复制安装，包会落在 profile 里、上一级就不是工作区了——
 * 所以这里向上找几层，找到带 tools/make_video.py 的那一级为止，兜底才是上一级。
 */
function resolveWorkspace() {
  if (process.env.VIDEO_REMAKE_WORKSPACE) return path.resolve(process.env.VIDEO_REMAKE_WORKSPACE)
  let dir = path.dirname(PKG_DIR)
  for (let i = 0; i < 4; i += 1) {
    if (looksLikeWorkspace(dir)) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return path.dirname(PKG_DIR)
}

const WORKSPACE = resolveWorkspace()

/** 依赖装在 <工作区>/tools/pylibs（3.14 版）与 tools/pylibs312（3.12 版，脚本自己切换）。 */
const PYLIBS = path.join(WORKSPACE, 'tools', 'pylibs')

/** 上传落点：留在工作区里，之后想重跑拆解不用再传一遍。 */
const UPLOAD_DIR = path.join(WORKSPACE, 'uploads')
/** 合成素材的落点：面板上的「上传素材」把图片/视频传到这里。 */
const MEDIA_DIR = path.join(WORKSPACE, 'media')
/** 链接下载落点（在工作区内，所以也会被 /state 扫进候选列表）。 */
const REF_DIR = path.join(WORKSPACE, 'ref')
/** 单文件上传上限。 */
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024
/** 可选的登录 cookies：把 cookies.txt 放到工作区根目录就会被链接下载自动带上。 */
const COOKIES_FILE = path.join(WORKSPACE, 'cookies.txt')

/** 任务日志落盘目录；放在工作区里，重启后日志还在。 */
const JOB_LOG_DIR = path.join(WORKSPACE, 'build', 'video-remake-jobs')
/** 读日志尾部时最多回看的字节数，避免大日志拖慢接口。 */
const LOG_TAIL_BYTES = 256 * 1024
/** 接口一次返回的日志行数。 */
const LOG_TAIL_LINES = 120
/**
 * 单步最长允许时间：超时就连同子进程树一起结束。
 * 这是最后一道保险 —— 坏素材曾让 ffmpeg 无限空转，任务永远停在"进行中"。
 */
const STEP_TIMEOUT_MS = 15 * 60 * 1000
/** 发过终止信号后，等子进程退出多久就算它没救了、直接判定该步结束。 */
const KILL_GRACE_MS = 8000

/** 可作为参考视频/音频的扩展名。 */
const MEDIA_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.flv', '.ts', '.mpg', '.mpeg', '.mp3', '.wav', '.m4a', '.aac', '.flac'])

/** 可作为合成素材的图片扩展名。 */
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'])

/** 扫描工作区时跳过的重目录。 */
const SKIP_DIRS = new Set(['node_modules', '.git', '.pnpm-store', 'dist', 'build', '_ref', 'wheels', 'wheels312', 'pylibs', 'pylibs312'])

const MIME = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.ass': 'text/plain; charset=utf-8', '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
}

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

/** 把用户给的相对路径解析成工作区内的绝对路径；越界返回 null。 */
function safeResolve(p) {
  if (typeof p !== 'string' || !p.trim()) return null
  const abs = path.resolve(WORKSPACE, p)
  const rel = path.relative(WORKSPACE, abs)
  if (!rel) return null                                    // 就是工作区根目录本身
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  return abs
}

/** 转成给前端用的相对路径（始终用 / 分隔，跨平台一致）。 */
function relOf(abs) {
  return path.relative(WORKSPACE, abs).split(path.sep).join('/')
}

/** 把浏览器给的文件名洗成一个安全的纯文件名（去掉目录成分与非法字符）。 */
function sanitizeName(raw) {
  const base = path.basename(String(raw || '').replace(/[\\/]+/g, path.sep))
  const cleaned = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim()
  return cleaned.slice(0, 120)
}

/** 目标路径已被占用时，追加 -1 / -2 …（不覆盖已有文件）。 */
function uniquePath(dir, name) {
  const ext = path.extname(name)
  const stem = path.basename(name, ext)
  let candidate = path.join(dir, name)
  let i = 1
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}-${i}${ext}`)
    i += 1
  }
  return candidate
}

/** 工作区根目录里的可选 cookies 文件；没有就返回 null。 */
function cookiesPath() {
  try { return fs.existsSync(COOKIES_FILE) ? COOKIES_FILE : null } catch { return null }
}

/**
 * 结束一个子进程**及其全部后代**。
 *
 * 直接 child.kill() 只杀得掉直接子进程，而真正干活的是 python 拉起的 ffmpeg：
 * 父进程一死，ffmpeg 会变成孤儿继续占 CPU、继续写半截文件。
 * Windows 上用 taskkill /T 杀整棵树。
 */
function killTree(child) {
  if (!child || child.exitCode !== null) return
  const pid = child.pid
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      try { process.kill(-pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }
  } catch {
    try { child.kill('SIGKILL') } catch { /* 已经没了 */ }
  }
}

/**
 * 在目录里找这次任务下载到的音视频文件。
 *
 * 先看修改时间在本次任务之后的新文件；一个都没有时，退回到"目录里最大的那个"。
 * 这个退化分支是必须的：yt-dlp 默认不覆盖，重复抓同一个链接它会打印
 * "has already been downloaded" 并以 0 退出 —— 此时产物就是那个已存在的文件。
 */
async function findNewestMedia(dir, sinceMs) {
  let entries
  try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return null }
  const all = []
  for (const e of entries) {
    if (!e.isFile()) continue
    if (!MEDIA_EXT.has(path.extname(e.name).toLowerCase())) continue
    const abs = path.join(dir, e.name)
    try {
      const st = await fsp.stat(abs)
      if (st.size < 4096) continue
      all.push({ abs, size: st.size, mtimeMs: st.mtimeMs })
    } catch { /* 忽略 */ }
  }
  if (!all.length) return null
  const bySize = (list) => list.slice().sort((a, b) => b.size - a.size)[0]
  const fresh = all.filter((f) => f.mtimeMs >= sinceMs - 3000)
  if (fresh.length) return { ...bySize(fresh), reused: false }
  return { ...bySize(all), reused: true }
}

/** 原生 res 上回一个 JSON（上传路由不走标准 Response，因为要先流式落盘）。 */
function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8')
  res.statusCode = status
  try {
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('content-length', String(buf.length))
    res.setHeader('cache-control', 'no-store')
  } catch { /* 头写不进去就只回体 */ }
  res.end(buf)
}

/**
 * 上传：把请求体直接流式写进 uploads/。
 *
 * 刻意不走 toFetchRequest —— 那个会把整个请求体读进内存，传几百兆的视频会直接把宿主撑爆。
 * 这里用 pipeline 边收边写，并用一个计数 Transform 兜住超限（不信任 content-length）。
 */
async function handleUpload(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const declared = Number(req.headers['content-length'] || 0)
  if (declared && declared > MAX_UPLOAD_BYTES) {
    sendJson(res, 413, { error: `文件超过上限 ${(MAX_UPLOAD_BYTES / 1048576).toFixed(0)}MB。` })
    return
  }
  // dir=media 是合成素材，默认是参考视频
  const targetDir = url.searchParams.get('dir') === 'media' ? MEDIA_DIR : UPLOAD_DIR
  const name = sanitizeName(url.searchParams.get('name')) || `upload-${Date.now().toString(36)}.mp4`
  try { fs.mkdirSync(targetDir, { recursive: true }) } catch { /* 下面写文件会报错 */ }
  const abs = uniquePath(targetDir, name)

  let written = 0
  const guard = new Transform({
    transform(chunk, _enc, cb) {
      written += chunk.length
      if (written > MAX_UPLOAD_BYTES) { cb(new Error('UPLOAD_TOO_LARGE')); return }
      cb(null, chunk)
    },
  })

  try {
    await pipeline(req, guard, fs.createWriteStream(abs))
  } catch (error) {
    try { fs.unlinkSync(abs) } catch { /* 清掉半截文件 */ }
    const tooLarge = String(error?.message ?? '').includes('UPLOAD_TOO_LARGE')
    sendJson(res, tooLarge ? 413 : 500, {
      error: tooLarge
        ? `文件超过上限 ${(MAX_UPLOAD_BYTES / 1048576).toFixed(0)}MB。`
        : `上传中断：${String(error?.message ?? error)}`,
    })
    return
  }

  if (!written) {
    try { fs.unlinkSync(abs) } catch { /* 忽略 */ }
    sendJson(res, 400, { error: '没有收到文件内容。' })
    return
  }
  sendJson(res, 200, { ok: true, path: relOf(abs), name: path.basename(abs), size: written })
}

/** 找一个能用的 python：优先环境变量，其次系统安装路径，最后退回 PATH 上的 python。 */
function resolvePython() {
  const candidates = [
    process.env.VIDEO_REMAKE_PYTHON,
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', 'Python314', 'python.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', 'Python312', 'python.exe'),
  ].filter(Boolean)
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c } catch { /* 忽略 */ }
  }
  return 'python'
}

/** 某个任务的日志文件路径。 */
function jobLogPath(id) {
  return path.join(JOB_LOG_DIR, `${id}.log`)
}

/**
 * 追加一行任务日志。
 *
 * 刻意落盘，而不是用管道去收子进程的 stdout：
 * Node 在 Windows 上给子进程的 stdio 建的是**命名管道**，受限环境下会直接
 * `spawn EPERM`（DSH 沙箱的已知边界）。改成把子进程的 stdout/stderr 接到一个
 * 已打开的文件描述符上（stdio: ['ignore', fd, fd]），既不经过命名管道，
 * 又顺带把完整日志留在 build/video-remake-jobs/ 下便于事后排查。
 */
function pushLog(job, line) {
  job.lineCount += 1
  try { fs.appendFileSync(job.logPath, line + '\n', 'utf8') } catch { /* 日志写不进去也不能拖垮任务 */ }
}

/** 读日志尾部若干行（只回看最后一段字节，保证接口不被大日志拖慢）。 */
function readLogTail(id, maxLines = LOG_TAIL_LINES) {
  try {
    const p = jobLogPath(id)
    const size = fs.statSync(p).size
    const start = Math.max(0, size - LOG_TAIL_BYTES)
    const fd = fs.openSync(p, 'r')
    try {
      const buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      const lines = buf.toString('utf8').split(/\r?\n/)
      if (lines.length && lines[lines.length - 1] === '') lines.pop()
      return lines.slice(-maxLines)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return []
  }
}

/** 递归找出工作区里的音视频文件（限深度、按修改时间倒序）。 */
async function listMedia(root, depth = 3, out = []) {
  if (depth < 0) return out
  let entries
  try { entries = await fsp.readdir(root, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const abs = path.join(root, e.name)
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue
      await listMedia(abs, depth - 1, out)
    } else if (MEDIA_EXT.has(path.extname(e.name).toLowerCase())) {
      try {
        const st = await fsp.stat(abs)
        if (st.size > 4096) out.push({ path: relOf(abs), name: e.name, size: st.size, mtime: st.mtimeMs })
      } catch { /* 忽略 */ }
    }
  }
  return out
}

/** 扫「素材目录」时跳过的目录：工具、产物、以及从参考视频抽出来的帧（不该被当素材用）。 */
const MEDIA_DIR_SKIP = new Set([
  ...SKIP_DIRS, 'analysis', '_selfcheck', 'output', 'uploads', 'ref', 'build',
])

/**
 * 列出工作区里"含图片/视频的目录"，供面板做素材目录下拉。
 *
 * 跳过三类：
 *  - analysis/ 等抽帧目录 —— 那里是从参考视频抽出来的帧，用它们当素材等于搬原片画面，不该被推荐；
 *  - uploads/ 与 ref/ —— 存放参考视频的地方，同理；
 *  - 带 package.json 的目录 —— 那是代码工程（含插件自己），不是素材目录。
 * media/ 是素材主目录，必须留在候选里。
 */
async function listMediaDirs(root, depth = 3, out = []) {
  let entries
  try { entries = await fsp.readdir(root, { withFileTypes: true }) } catch { return out }
  const subdirs = []
  let count = 0
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const abs = path.join(root, e.name)
    if (e.isDirectory()) {
      if (MEDIA_DIR_SKIP.has(e.name)) continue
      try { if (fs.existsSync(path.join(abs, 'package.json'))) continue } catch { /* 忽略 */ }
      subdirs.push(abs)
    } else {
      const ext = path.extname(e.name).toLowerCase()
      if (IMAGE_EXT.has(ext) || MEDIA_EXT.has(ext)) count += 1
    }
  }
  if (count > 0) out.push({ path: relOf(root), count })
  if (depth > 0) {
    for (const d of subdirs) await listMediaDirs(d, depth - 1, out)
  }
  return out
}

/** 列出目录下的产物文件（用于拆解结果展示）。 */async function listOutputs(dir) {
  const out = []
  let entries
  try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const abs = path.join(dir, e.name)
    if (e.isDirectory()) { out.push(...await listOutputs(abs)); continue }
    try {
      const st = await fsp.stat(abs)
      out.push({ path: relOf(abs), name: e.name, size: st.size, ext: path.extname(e.name).toLowerCase() })
    } catch { /* 忽略 */ }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/* ------------------------------------------------------------------ *
 * 任务运行器
 * ------------------------------------------------------------------ */

/**
 * 建一个任务：steps 依次执行，任一步失败（且非 optional）就整体失败。
 * @param {object} ctx 插件上下文
 * @param {Map<string, object>} jobs 任务表
 * @param {object} spec { kind, title, steps, inputs, onDone }
 */
function startJob(ctx, jobs, spec) {
  const id = 'vr' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const job = {
    id,
    kind: spec.kind,
    title: spec.title,
    inputs: spec.inputs ?? {},
    status: 'running',
    startedAt: Date.now(),
    endedAt: null,
    lineCount: 0,
    logPath: jobLogPath(id),
    outputs: [],
    summary: null,
    nextJobId: null,
    canceled: false,
    child: null,
  }
  jobs.set(id, job)
  try {
    fs.mkdirSync(JOB_LOG_DIR, { recursive: true })
    fs.writeFileSync(job.logPath, '', 'utf8')
  } catch { /* 日志目录建不出来时下面的 pushLog 会静默失败，任务本身照跑 */ }

  const python = resolvePython()
  const env = {
    ...process.env,
    PYTHONPATH: PYLIBS,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
  }

  const spawnStep = (argv) => new Promise((resolve) => {
    let child
    let fd = -1
    let timer = null
    let killTimer = null
    let timedOut = false
    let settled = false

    const finish = (code) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      job.child = null
      if (fd >= 0) { try { fs.closeSync(fd) } catch { /* 忽略 */ } }
      resolve(code)
    }

    try {
      // 子进程的 stdout/stderr 直接接到日志文件描述符：不经命名管道，日志也天然落盘
      fd = fs.openSync(job.logPath, 'a')
      child = spawn(argv[0], argv.slice(1), {
        cwd: WORKSPACE, env, windowsHide: true, stdio: ['ignore', fd, fd],
      })
    } catch (error) {
      pushLog(job, `启动失败：${String(error?.message ?? error)}`)
      finish(-1)
      return
    }

    job.child = child

    timer = setTimeout(() => {
      timedOut = true
      pushLog(job, `单步超过 ${Math.round((spec.timeoutMs ?? STEP_TIMEOUT_MS) / 60000)} 分钟，强制结束。`)
      killTree(child)
      // 杀完再等一会儿；有的进程拒绝退出，不能让它把任务永远吊着
      killTimer = setTimeout(() => {
        pushLog(job, '子进程未在宽限期内退出，直接判定该步结束。')
        finish(-9)
      }, KILL_GRACE_MS)
    }, spec.timeoutMs ?? STEP_TIMEOUT_MS)

    child.on('error', (error) => {
      pushLog(job, `进程错误：${String(error?.message ?? error)}`)
      finish(-1)
    })
    child.on('close', (code) => finish(timedOut ? -9 : (code ?? -1)))
  })

  void (async () => {
    pushLog(job, `任务 ${id}｜${spec.title}`)
    pushLog(job, `工作区 ${WORKSPACE}`)
    pushLog(job, `解释器 ${python}`)
    for (const step of spec.steps) {
      if (job.canceled) return
      const argv = [python, '-u', ...step.argv]
      pushLog(job, '')
      pushLog(job, `$ ${step.argv.join(' ')}`)
      const code = await spawnStep(argv)
      if (job.canceled) {
        pushLog(job, '任务已被结束，不再执行后续步骤。')
        return
      }
      if (code !== 0) {
        if (step.optional) {
          pushLog(job, `（这一步退出码 ${code}，按可跳过处理，继续下一步）`)
          continue
        }
        job.status = 'failed'
        job.summary = `步骤失败（退出码 ${code}）：${step.argv.join(' ')}`
        job.endedAt = Date.now()
        pushLog(job, `任务失败：${job.summary}`)
        return
      }
    }
    try {
      const done = await spec.onDone?.(job)
      if (job.canceled) return
      if (done?.summary) job.summary = done.summary
      if (done?.outputs) job.outputs = done.outputs
    } catch (error) {
      pushLog(job, `收尾时出错：${String(error?.message ?? error)}`)
    }
    if (job.canceled) return
    job.status = 'done'
    job.endedAt = Date.now()
    pushLog(job, `任务完成（用时 ${((job.endedAt - job.startedAt) / 1000).toFixed(1)}s）`)
  })()

  return job
}

/** 结束一个正在跑的任务（连同子进程树）。返回是否真的结束了。 */
function cancelJob(job) {
  if (!job || job.status !== 'running') return false
  job.canceled = true
  if (job.child) killTree(job.child)
  job.status = 'canceled'
  job.summary = '已手动结束。'
  job.endedAt = Date.now()
  pushLog(job, '已手动结束该任务（子进程树一并终止）。')
  return true
}

/** 给前端/工具看的任务快照（日志只回最后 N 行）。 */
function jobView(job) {
  return {
    id: job.id,
    kind: job.kind,
    title: job.title,
    inputs: job.inputs,
    status: job.status,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    elapsed: ((job.endedAt ?? Date.now()) - job.startedAt) / 1000,
    log: readLogTail(job.id),
    lineCount: job.lineCount,
    outputs: job.outputs,
    summary: job.summary,
    // 抓取任务下载完成后指向自动接上的拆解任务；前端顺着它继续跟
    nextJobId: job.nextJobId ?? null,
  }
}

/* ------------------------------------------------------------------ *
 * 两个操作（面板和 Agent 工具共用同一份实现）
 * ------------------------------------------------------------------ */

/** 拆解：先本地转写口播，再拆分镜与节奏。 */
function opBreakdown(ctx, jobs, { video, threshold }) {
  const abs = safeResolve(video)
  if (!abs) return { error: '视频路径不在工作区内，或路径为空。' }
  if (!fs.existsSync(abs)) return { error: `找不到文件：${relOf(abs)}` }
  const stem = path.basename(abs, path.extname(abs))
  const outdir = path.join(WORKSPACE, 'analysis', stem)
  const outrel = `analysis/${stem}`
  const steps = [
    { argv: ['tools/asr_sensevoice.py', '--audio', abs, '--out', path.join(outdir, 'transcript.md'), '--json', path.join(outdir, 'transcript.json')], optional: true },
    { argv: ['tools/probe_reference.py', '--input', abs, '--outdir', outrel, ...(threshold ? ['--threshold', String(threshold)] : [])] },
  ]
  return startJob(ctx, jobs, {
    kind: 'breakdown',
    title: `拆解 ${path.basename(abs)}`,
    inputs: { video: relOf(abs) },
    steps,
    onDone: async () => {
      const outputs = await listOutputs(outdir)
      const hasTranscript = outputs.some((o) => o.name === 'transcript.md')
      return {
        outputs,
        summary: `拆解完成，产出 ${outputs.length} 个文件到 ${outrel}/`
          + (hasTranscript ? '（含口播转写）' : '（没有转写出文字，可能这段没有口播）'),
      }
    },
  })
}

/** 复刻：按文案 + 素材合成成片。 */
function opRemake(ctx, jobs, { scriptText, scriptPath, media, ratio, voice, rate, outName }) {
  let scriptAbs = null
  if (scriptText && scriptText.trim()) {
    const stem = `script-${Date.now().toString(36)}`
    scriptAbs = path.join(WORKSPACE, 'build', `${stem}.txt`)
    fs.mkdirSync(path.dirname(scriptAbs), { recursive: true })
    fs.writeFileSync(scriptAbs, scriptText.replace(/\r\n/g, '\n'), 'utf8')
  } else if (scriptPath) {
    scriptAbs = safeResolve(scriptPath)
    if (!scriptAbs || !fs.existsSync(scriptAbs)) return { error: '文案文件不在工作区内或不存在。' }
  }
  if (!scriptAbs) return { error: '需要文案：要么直接粘文案文本，要么给一个文案文件路径。' }

  const mediaAbs = media ? safeResolve(media) : null
  if (media && (!mediaAbs || !fs.existsSync(mediaAbs))) return { error: '素材目录不在工作区内或不存在。' }

  const name = (outName && outName.trim() ? outName.trim() : `remake-${Date.now().toString(36)}`).replace(/[\\/:*?"<>|]/g, '_')
  const outAbs = path.join(WORKSPACE, 'output', name.endsWith('.mp4') ? name : `${name}.mp4`)
  fs.mkdirSync(path.dirname(outAbs), { recursive: true })
  const segAbs = outAbs.replace(/\.mp4$/i, '.segments.json')

  const argv = ['tools/make_video.py', '--script', scriptAbs, '--out', outAbs, '--segments-json', segAbs]
  if (mediaAbs) argv.push('--media', mediaAbs)
  if (ratio) argv.push('--ratio', ratio)
  if (voice) argv.push('--voice', voice)
  if (rate) argv.push('--rate', rate)

  return startJob(ctx, jobs, {
    kind: 'remake',
    title: mediaAbs ? `复刻 ${path.basename(outAbs)}` : `复刻 ${path.basename(outAbs)}（无素材·纯色底）`,
    inputs: { script: relOf(scriptAbs), media: mediaAbs ? relOf(mediaAbs) : null, out: relOf(outAbs) },
    steps: [{ argv }],
    onDone: async () => {
      const outputs = []
      for (const p of [outAbs, segAbs]) {
        try {
          const st = await fsp.stat(p)
          outputs.push({ path: relOf(p), name: path.basename(p), size: st.size, ext: path.extname(p).toLowerCase() })
        } catch { /* 没产出就不列 */ }
      }
      const video = outputs.find((o) => o.ext === '.mp4')
      // 没给素材时把话说死：成片会是纯色底，看着接近黑屏，不是渲染坏了
      const noMedia = mediaAbs ? '' : '　没有指定素材目录，画面是纯色底 + 字幕（看起来接近黑屏）。'
      return {
        outputs,
        summary: (video
          ? `成片 ${video.path}（${(video.size / 1048576).toFixed(1)}MB）`
          : '没有产出成片，请看日志。') + noMedia,
      }
    },
  })
}

/**
 * 抓取：按链接下载视频，下载完自动接着拆解。
 *
 * 下载走 yt-dlp（装在 tools/pylibs 里，用 python -m yt_dlp 调）。
 * 工作区根目录若有 cookies.txt 会自动带上——抖音/小红书这类需要登录态的平台才用得到。
 * 下载完成后把同一个任务挂上 nextJobId 指向新的拆解任务，前端/工具顺着这个链往下跟。
 */
function opFetch(ctx, jobs, { url: rawUrl }) {
  let parsed
  try {
    parsed = new URL(String(rawUrl ?? '').trim())
  } catch {
    return { error: '链接格式不对，需要以 http:// 或 https:// 开头。' }
  }
  if (!/^https?:$/.test(parsed.protocol)) return { error: '只支持 http/https 链接。' }

  const cookies = cookiesPath()
  const argv = [
    '-m', 'yt_dlp', '--no-playlist', '--no-warnings', '--no-progress',
    '-f', 'bv*+ba/b', '--merge-output-format', 'mp4',
    '--max-filesize', String(MAX_UPLOAD_BYTES),
    '-o', path.join(REF_DIR, '%(title).60s.%(ext)s'),
  ]
  if (cookies) argv.push('--cookies', cookies)
  argv.push(parsed.href)

  const startedAt = Date.now()
  return startJob(ctx, jobs, {
    kind: 'fetch',
    title: `下载 ${parsed.hostname}`,
    inputs: { url: parsed.href, cookies: !!cookies },
    steps: [{ argv }],
    onDone: async (job) => {
      const file = await findNewestMedia(REF_DIR, startedAt)
      if (!file) {
        return {
          summary: '下载结束但没找到视频文件，请看日志。'
            + (cookies ? '' : '若提示需要登录，把 cookies.txt 放到工作区根目录再试。'),
        }
      }
      const rel = relOf(file.abs)
      if (file.reused) pushLog(job, `（yt-dlp 报告这个链接之前已下载过，直接复用 ${rel}）`)
      const next = opBreakdown(ctx, jobs, { video: rel })
      if (!next.error) job.nextJobId = next.id
      return {
        outputs: [{ path: rel, name: path.basename(file.abs), size: file.size, ext: path.extname(file.abs).toLowerCase() }],
        summary: next.error
          ? `已下载 ${rel}，但拆解没起来：${next.error}`
          : `${file.reused ? '复用已有文件' : '已下载'} ${rel}，接着开始拆解（任务 ${next.id}）。`,
      }
    },
  })
}

/* ------------------------------------------------------------------ *
 * HTTP 路由（同源，供左侧栏面板调用）
 * ------------------------------------------------------------------ */

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** 把 Node 的 IncomingMessage 读成标准 Request。 */
async function toFetchRequest(nodeReq) {
  const chunks = []
  for await (const chunk of nodeReq) chunks.push(chunk)
  const body = chunks.length ? Buffer.concat(chunks) : undefined
  const headers = {}
  for (const [k, v] of Object.entries(nodeReq.headers)) {
    if (typeof v === 'string') headers[k] = v
    else if (Array.isArray(v)) headers[k] = v.join(', ')
  }
  const host = nodeReq.headers.host ?? '127.0.0.1'
  const init = { method: nodeReq.method, headers }
  if (body && nodeReq.method !== 'GET' && nodeReq.method !== 'HEAD') init.body = body
  return new Request(`http://${host}${nodeReq.url}`, init)
}

/** 把标准 Response 写回 Node 的 ServerResponse。 */
async function writeFetchResponse(nodeRes, response) {
  nodeRes.statusCode = response.status
  response.headers.forEach((value, key) => {
    try { nodeRes.setHeader(key, value) } catch { /* 忽略非法头 */ }
  })
  const buf = Buffer.from(await response.arrayBuffer())
  nodeRes.end(buf)
}

function createRoutes(ctx, jobs) {
  return async function handle(request, url) {
    const p = url.pathname.replace(/^\/video-remake/, '') || '/'
    const method = request.method.toUpperCase()

    if (method === 'GET' && p === '/state') {
      const videos = await listMedia(WORKSPACE)
      videos.sort((a, b) => b.mtime - a.mtime)
      return json({
        workspace: WORKSPACE,
        python: resolvePython(),
        videos: videos.slice(0, 200).map((v) => ({ path: v.path, name: v.name, size: v.size })),
        jobs: [...jobs.values()].slice(-20).reverse().map(jobView),
        maxUploadBytes: MAX_UPLOAD_BYTES,
        uploadsDir: relOf(UPLOAD_DIR),
        mediaDir: relOf(MEDIA_DIR),
        mediaDirs: await listMediaDirs(WORKSPACE),
        hasCookies: !!cookiesPath(),
      })
    }

    if (method === 'GET' && p === '/job') {
      const job = jobs.get(url.searchParams.get('id') ?? '')
      if (!job) return json({ error: '找不到任务' }, 404)
      return json(jobView(job))
    }

    if (method === 'POST' && p === '/breakdown') {
      const body = await request.json().catch(() => ({}))
      const result = opBreakdown(ctx, jobs, body)
      if (result.error) return json({ error: result.error }, 400)
      return json({ jobId: result.id })
    }

    if (method === 'POST' && p === '/remake') {
      const body = await request.json().catch(() => ({}))
      const result = opRemake(ctx, jobs, body)
      if (result.error) return json({ error: result.error }, 400)
      return json({ jobId: result.id })
    }

    if (method === 'POST' && p === '/fetch') {
      const body = await request.json().catch(() => ({}))
      const result = opFetch(ctx, jobs, body)
      if (result.error) return json({ error: result.error }, 400)
      return json({ jobId: result.id })
    }

    if (method === 'POST' && p === '/cancel') {
      const body = await request.json().catch(() => ({}))
      const job = jobs.get(body.jobId ?? '')
      if (!job) return json({ error: '找不到任务' }, 404)
      const ok = cancelJob(job)
      return json({
        ok,
        status: job.status,
        message: ok ? '已结束。' : `任务当前状态是 ${job.status}，不需要结束。`,
      })
    }

    if (method === 'GET' && p === '/file') {
      const abs = safeResolve(url.searchParams.get('path') ?? '')
      if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return json({ error: '文件不存在或越界' }, 404)
      const size = fs.statSync(abs).size
      const type = MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream'
      const baseHeaders = { 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes' }

      // 支持 Range：否则 <video> 能播但不能拖进度条
      const range = request.headers.get('range')
      const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
      if (m) {
        const start = m[1] ? Number(m[1]) : 0
        const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
        if (!Number.isFinite(start) || start > end || start >= size) {
          return new Response(null, { status: 416, headers: { ...baseHeaders, 'content-range': `bytes */${size}` } })
        }
        const stream = fs.createReadStream(abs, { start, end })
        return new Response(Readable.toWeb(stream), {
          status: 206,
          headers: { ...baseHeaders, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
        })
      }

      // 大文件流式返回，别把整个视频读进内存
      const stream = fs.createReadStream(abs)
      return new Response(Readable.toWeb(stream), {
        headers: { ...baseHeaders, 'content-length': String(size) },
      })
    }

    if (method === 'POST' && p === '/reveal') {
      const body = await request.json().catch(() => ({}))
      const abs = safeResolve(body.path ?? '')
      if (!abs || !fs.existsSync(abs)) return json({ error: '文件不存在或越界' }, 404)
      try {
        spawn('explorer.exe', ['/select,' + abs], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
        return json({ ok: true })
      } catch (error) {
        return json({ error: String(error?.message ?? error) }, 500)
      }
    }

    return json({ error: `未知接口 ${method} ${p}` }, 404)
  }
}

/* ------------------------------------------------------------------ *
 * Agent 工具（与面板共用上面的两个操作）
 * ------------------------------------------------------------------ */

/** 裸 ToolDefinition 的契约：{ name, description, parameters, output, execute }，output 必填。 */
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
}

function registerTools(ctx, jobs) {
  ctx.effect(() => ctx.tools.register({
    name: 'video_breakdown',
    description:
      '拆解一个参考视频：先本地转写它的口播（SenseVoice，离线免费），再拆出分镜、每段时长、切点与抽帧联系表。'
      + '返回任务 id；转写和抽帧需要几十秒到几分钟，用 video_job_status 查结果。产物落在工作区 analysis/<视频名>/ 下。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        video: { type: 'string', description: '工作区内的视频/音频路径（相对路径，如 test_out/demo.mp4）。' },
        threshold: { type: 'number', description: '可选：镜头切点灵敏度，0~1，越小切得越碎。默认 0.30，画面很平时会自动降低。' },
      },
      required: ['video'],
    },
    output: TEXT_OUTPUT,
    async execute(args) {
      const job = opBreakdown(ctx, jobs, { video: args.video, threshold: args.threshold })
      if (job.error) return `拆解失败：${job.error}`
      return `已开始拆解（任务 id ${job.id}）。产物会写到 analysis/ 下。`
        + `转写加抽帧通常要几十秒，请稍后用 video_job_status 传入这个 id 查询；`
        + `完成时会返回转写文本和分镜表所在的文件。`
    },
  }), 'video-remake: tool video_breakdown')

  ctx.effect(() => ctx.tools.register({
    name: 'video_remake',
    description:
      '按自有文案合成一条复刻视频：AI 配音 + 逐句对齐字幕 + 素材按镜头拼接，形式照参考视频的结构走。'
      + '素材目录里的图片/视频按文件名顺序循环使用。返回任务 id，用 video_job_status 查结果。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scriptText: { type: 'string', description: '文案正文，一行一段（一段 = 一个镜头）。与 scriptPath 二选一。' },
        scriptPath: { type: 'string', description: '或者给一个工作区内的文案文件路径（相对路径）。' },
        media: { type: 'string', description: '可选：素材目录（工作区内相对路径）。不给就用纯色底 + 字幕。' },
        ratio: { type: 'string', description: '可选：画幅，9:16 / 16:9 / 1:1 / 4:3 / 3:4，默认 9:16。' },
        voice: { type: 'string', description: '可选：音色，如 zh-CN-XiaoxiaoNeural（女）/ zh-CN-YunxiNeural（男）。' },
        rate: { type: 'string', description: '可选：语速，如 +8%。' },
        outName: { type: 'string', description: '可选：输出文件名（不含目录），默认 remake-<时间戳>.mp4，落在 output/ 下。' },
      },
      required: [],
    },
    output: TEXT_OUTPUT,
    async execute(args) {
      const job = opRemake(ctx, jobs, args)
      if (job.error) return `无法开始复刻：${job.error}`
      return `已开始合成（任务 id ${job.id}）。配音加合成通常要一两分钟，请稍后用 video_job_status 查询；`
        + `完成后返回成片路径（output/ 下），可在「视频拆解与复刻」面板里直接预览。`
    },
  }), 'video-remake: tool video_remake')

  ctx.effect(() => ctx.tools.register({
    name: 'video_fetch',
    description:
      '按链接下载一个参考视频（yt-dlp），下载完自动接着拆解。适合 B 站这类免登录可抓的平台；'
      + '抖音/小红书常常需要登录 cookies（把 cookies.txt 放到工作区根目录即可），微信视频号抓不到。'
      + '返回下载任务 id，用 video_job_status 查询；完成时会给出接上的拆解任务 id。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: '视频页面链接，http/https 开头。' },
      },
      required: ['url'],
    },
    output: TEXT_OUTPUT,
    async execute(args) {
      const job = opFetch(ctx, jobs, { url: args.url })
      if (job.error) return `无法开始下载：${job.error}`
      return `已开始下载（任务 id ${job.id}）。下载完成后会自动接上拆解任务，`
        + `请用 video_job_status 传入这个 id 查询；返回里会带上接上的拆解任务 id。`
    },
  }), 'video-remake: tool video_fetch')

  ctx.effect(() => ctx.tools.register({
    name: 'video_job_status',
    description:
      '查询视频拆解/复刻任务的状态、日志尾部与产物列表；也可以结束一个正在跑的任务。'
      + '任务 id 由 video_breakdown / video_fetch / video_remake 返回。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        jobId: { type: 'string', description: '任务 id。' },
        action: {
          type: 'string',
          description: '可选：status（默认）查状态；cancel 结束这个正在跑的任务（连同子进程树）。',
        },
      },
      required: ['jobId'],
    },
    output: TEXT_OUTPUT,
    async execute(args) {
      const job = jobs.get(args.jobId)
      if (!job) return `找不到任务 ${args.jobId}。`
      if (args.action === 'cancel') {
        const ok = cancelJob(job)
        return ok
          ? `已结束任务 ${job.id}，子进程树一并终止。已经产出的文件保留在磁盘上。`
          : `任务 ${job.id} 当前状态是 ${job.status}，不需要结束。`
      }
      const view = jobView(job)
      const head = view.status === 'running'
        ? `任务 ${job.id} 仍在进行（已 ${view.elapsed.toFixed(0)}s）。`
        : view.status === 'done'
          ? `任务 ${job.id} 已完成（用时 ${view.elapsed.toFixed(0)}s）。`
          : `任务 ${job.id} 失败：${view.summary ?? '见日志'}`
      const lines = [head]
      if (view.nextJobId) {
        lines.push(`已自动接上后续任务 ${view.nextJobId}（用同一个工具传这个 id 继续查）。`)
      }
      if (view.outputs.length) {
        lines.push('', '产物：')
        for (const o of view.outputs) lines.push(`- ${o.path}（${(o.size / 1024).toFixed(0)} KB）`)
      }
      lines.push('', '日志尾部：', ...view.log.slice(-25))
      return lines.join('\n')
    },
  }), 'video-remake: tool video_job_status')
}

/* ------------------------------------------------------------------ *
 * 插件入口
 * ------------------------------------------------------------------ */

export function apply(ctx) {
  const jobs = new Map()

  const handle = createRoutes(ctx, jobs)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/video-remake',
    handler: async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1')
        // 上传单独走：请求体要边收边落盘，不能进 toFetchRequest 的缓冲
        if (url.pathname === '/video-remake/upload') {
          await handleUpload(req, res)
          return
        }
        await writeFetchResponse(res, await handle(await toFetchRequest(req), url))
      } catch (error) {
        await writeFetchResponse(res, json({ error: `内部错误：${String(error?.message ?? error)}` }, 500))
      }
    },
  }), 'video-remake: routes')

  registerTools(ctx, jobs)

  // 插件卸载/退出时，把还在跑的子进程树一并带走，别留孤儿继续占 CPU
  ctx.effect(() => () => {
    for (const job of jobs.values()) {
      if (job.status === 'running' && job.child) killTree(job.child)
    }
  }, 'video-remake: kill running children')

  ctx.logger?.info?.(`视频拆解与复刻已就绪：工作区 ${WORKSPACE}，解释器 ${resolvePython()}`)
}
