/**
 * AI 创作台 —— DSH 插件 Host 半边。
 *
 * 三件事：
 *  1. 注册 studio_* 工具，让 Agent 能在对话里直接出图 / 写文案；
 *  2. 用 webServer 注册同源 HTTP 路由（前缀 /ai-studio），供 Web 面板读取与提交；
 *  3. 后台轮询上游异步任务，把产物落到本地并登记进作品库。
 *
 * ── 几个刻意的设计决定 ──
 *
 * · 为什么自带 HTTP 路由，而不是走 ctx.remote？
 *   Remote 命名空间是编译期生成的固定集合，插件加不了自己的命名空间。
 *   官方给的 UI→Host 路线是 `ctx.remote.commands.execute(sessionId, ...)`，它**要求有会话**，
 *   而创作台是全局页面、与会话无关。webServer 的 WebResourceRoute 用的就是标准
 *   Request/Response，同源 fetch 即可，天然没有会话耦合。
 *
 * · 为什么不用 DSH 的 storage 服务？
 *   `storageDomain` 的表结构要求 zod schema（`domainTable(ZodType)`），而 zod 是第三方包：
 *   插件从工作区加载时，`import 'zod'` 解析不到 DSH profile 的 node_modules。
 *   所以 v1 把插件数据放在 $DSH_HOME 下的 JSON 文件里，零依赖、可控。
 *   密钥例外——它走 credentials，那是 DSH 自带包，能正常 import。
 *
 * · 为什么用原生 setInterval 而不是 ctx.timer？
 *   timer 服务是否在所有 profile 默认挂载尚未证实；profile 里真实在跑的插件
 *   普遍用原生定时器 + ctx.effect 清理。这里跟随既成做法，并同样交给 ctx.effect 管生命周期。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import * as catalog from './lib/catalog.js'
import { probeChannel, queryGeneration, submitGeneration } from './lib/gateway.js'

/** 只有 tools / webServer / credentials 是硬依赖；缺任何一个就保持不激活而不是抛错 */
export const inject = ['tools', 'webServer', 'credentials']

/**
 * 为什么这里不 import 任何 @deepseek-ai/*、也不 export Config：
 *
 * 第一次安装时 Host 半边报 ERR_MODULE_NOT_FOUND: '@deepseek-ai/schemastery'。
 * dsh 自带包只在「安装目录 / profile 目录」下能被解析到 —— 那是 Electron 引导给
 * Module._nodeModulePaths 打过的补丁；而本插件是**工作区目录 link 进 profile** 的，
 * 真实路径在工作区，Node 从那里向上找 node_modules，够不到 dsh 的包。
 *
 * 所以：Config 用常量替代（v1 不需要可调旋钮），工具用裸 ToolDefinition 注册，
 * 凭证走 credentials 的字符串「引用」空间（branded 类型在运行时就是字符串）。
 */
const POLL_INTERVAL_MS = 5000
const MAX_WORKS = 200

/** 上游密钥在 credentials「引用」空间里的名字，形如环境变量名 */
const API_KEY_REF = 'AI_STUDIO_UPSTREAM_API_KEY'

/* ------------------------------------------------------------------ *
 * 数据落点
 * ------------------------------------------------------------------ */

/** $DSH_HOME 由 DSH 在启动时注入；拿不到时退化到用户主目录下的同名目录 */
function resolveDataDir() {
  const home = process.env.DSH_HOME ?? path.join(process.env.USERPROFILE ?? process.cwd(), '.dsh')
  return path.join(home, 'ai-studio')
}

function newId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`
}

/** 渠道 id：字符集受限但可读，且不会与任何外部 id 冲突 */
function newChannelId() {
  return `ch-${crypto.randomBytes(4).toString('hex')}`
}

/* ------------------------------------------------------------------ *
 * 存储
 *
 * 两个落点，优先用宿主那一个：
 *   1) DSH `storage` 服务的 KV 形态（storage.backend → backend.kv.open）：
 *      按记录写、按记录删，插件不自己管文件，也不会每轮轮询把整份数据重写一遍。
 *   2) 自带 JSON 文件（$DSH_HOME/ai-studio/data.json）：**始终保留**的镜像。
 *      KV 在这个 build 上不一定挂得出来（没挂 KV 后端就取不到），而且用户能直接
 *      拷走/查看这份文件。
 * 读的时候两边都读、按 updatedAt 取新的那份：既不会把上次以文件形态落下的数据读丢，
 * 也不会因为 flush 时 KV 异步没写完而回退到旧快照。
 * storage 是可选服务：取不到就安静地走文件，插件绝不因此不激活。
 * ------------------------------------------------------------------ */

/**
 * KV 里的表。
 * 注意：**不要在 STORE_TABLES 里加新表**——KV 单元的表集合在 `open()` 创建时就固定了，
 * 往旧单元里加一张表不会报错，但也读不回来（prefs 就这么丢过一次）。
 * 后加的小数据放全局对象（setGlobal）里，那才是可扩展的位置。
 */
const STORE_TABLES = ['channels', 'models', 'tasks', 'works']

/**
 * KV 单元名。实测（本 build）：后端 `json` 会以 `invalid unit name 'ai-studio'`
 * 拒掉带连字符的名字，所以候选里先放驼峰/下划线写法。
 * 顺序必须固定：单元名就是数据的身份，换名字等于换一份数据；
 * 只要第一个能开的写法不变，每次加载都会落到同一个单元上。
 */
const STORE_UNIT_NAMES = ['aiStudio', 'ai_studio', 'aistudio', 'ai-studio']

/** 表内主键：模型用 code（它才是模型的标识），其余用 id */
function rowKey(row) {
  return String(row?.id ?? row?.code ?? '')
}

/**
 * 行主键 → KV 的键。
 *
 * KV 后端对键有路径安全要求：`/^[a-zA-Z0-9_-]+$/`（实测报错
 * `per-record key 'zhipu/glm-5.3' is not path-safe`）。而模型 code 普遍带
 * `/`（如 `zhipu/glm-5.3`、`kimi/kimi-k3`）甚至 `.`，直接用会让**整次 KV 写入失败**：
 * 我的 persistKvOnce 遇到异常就中止，于是 KV 永远停在旧快照上。
 *
 * 所以安全字符原样用，其它一律 base64url 编码并加前缀——可逆、无碰撞。
 */
function kvSafeKey(key) {
  const text = String(key ?? '')
  if (/^[A-Za-z0-9_-]+$/.test(text)) return text
  return 'b64_' + Buffer.from(text, 'utf8').toString('base64url')
}

function emptyState() {
  return { version: 1, channels: [], models: [], tasks: [], works: [], prefs: [], maxWorks: MAX_WORKS }
}

/** 只用来排序两套落点的先后；两边都没有时它也不存在 */
function stampOf(state) {
  return typeof state?.updatedAt === 'string' ? state.updatedAt : ''
}

/**
 * 一份快照里到底有多少条业务数据。
 *
 * 用来识别「时间戳新、内容却更少」的**半截快照**：
 * KV 写入是异步的，如果进程在写了一半时被杀掉，KV 里就会出现
 * 「updatedAt 已是新的、表里只有部分行」的状态。以前正好拿时间戳当唯一判据，
 * 于是这种半截快照会盖掉完整的文件快照——这就是用户重启后模型和作品消失的原因。
 */
function rowTotal(state) {
  if (!state) return 0
  let total = 0
  for (const table of STORE_TABLES) {
    if (Array.isArray(state[table])) total += state[table].length
  }
  if (Array.isArray(state.prefs)) total += state.prefs.length
  return total
}

/**
 * 挂到 storage 的 KV 形态上。后端名不写死：`names()` 里谁有 kv 就用谁，
 * 描述不被接受（版本/形态不匹配）就试下一个。
 * 返回 `{ unit, backend, reason }`；拿不到时 unit 为 null，reason 说明卡在哪一步。
 */
async function openStorageUnit(ctx) {
  /** 探测结论会进 /status：让「为什么退回了文件」是可查的，而不是靠猜 */
  const no = (reason, extra) => ({ unit: null, backend: null, reason, ...(extra ?? {}) })
  try {
    const storage = typeof ctx.get === 'function' ? ctx.get('storage') : null
    if (!storage) return no('no-storage-service')
    const registry = storage.backend
    if (!registry || typeof registry.names !== 'function' || typeof registry.get !== 'function') {
      return no('unexpected-storage-shape')
    }
    let names = []
    try { names = registry.names() ?? [] } catch { return no('names-failed') }
    if (!names.length) return no('no-backends')
    let sawKv = false
    let lastError = ''
    for (const name of names) {
      let backend = null
      try { backend = registry.get(name) } catch { continue }
      if (!backend?.kv || typeof backend.kv.open !== 'function') continue
      sawKv = true
      // 单元名 × 描述形态挨个试：名字的合法字符集与 layout 的容忍度都按后端不同
      for (const unitName of STORE_UNIT_NAMES) {
        const base = { name: unitName, version: 1, tables: STORE_TABLES, hasGlobal: true }
        for (const variant of [{ ...base, layout: 'per-record' }, base, { ...base, layout: 'single' }]) {
          try {
            const unit = await backend.kv.open(variant)
            if (unit && typeof unit.loadAll === 'function' && typeof unit.putRecord === 'function') {
              return { unit, backend: String(name), unitName, reason: 'ok', backends: names.map(String) }
            }
          } catch (error) {
            lastError = String(error?.message ?? error).slice(0, 300)
          }
        }
      }
    }
    return no(sawKv ? 'kv-open-rejected' : 'no-kv-backend', {
      backends: names.map(String),
      error: lastError,
    })
  } catch (error) {
    return no('probe-threw', { error: String(error?.message ?? error).slice(0, 300) })
  }
}

/** 从 KV 读一份快照；一条记录都没有算「没有」（此时该听文件的） */
async function readKvState(unit) {
  if (!unit) return null
  try {
    const all = await unit.loadAll()
    const tables = all?.tables ?? {}
    const out = emptyState()
    let any = false
    for (const table of STORE_TABLES) {
      const rows = tables[table]
      if (!rows || typeof rows !== 'object') continue
      const list = Object.values(rows).filter((row) => row && typeof row === 'object')
      out[table] = list
      if (list.length) any = true
    }
    if (all?.global && typeof all.global === 'object') {
      Object.assign(out, all.global)
      // 有 prefs 也算「有数据」：只有偏好时不该被判成空、退回文件
      if (Array.isArray(all.global.prefs) && all.global.prefs.length) any = true
    }
    return any ? out : null
  } catch {
    return null
  }
}

/** 读 JSON 镜像；坏文件改名留档后当作没有 */
function readFileState(file) {
  if (!fs.existsSync(file)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return null
    return { ...emptyState(), ...parsed }
  } catch {
    // 文件损坏时不能直接崩：备份一份再从头开始，用户还能手工找回
    try {
      fs.renameSync(file, `${file}.broken-${Date.now()}`)
    } catch { /* 备份失败也不该阻止启动 */ }
    return null
  }
}

/**
 * 从两套落点里选一份快照。
 *
 * 判据不能只看时间戳：KV 的写入是异步的，进程半路被杀会留下
 * 「时间戳已更新、表里只有部分行」的半截快照。**时间戳新但条数更少的一律不采信**，
 * 宁可回退到稍旧但完整的文件快照（用户少丢一次数据，代价只是丢掉最后几毫秒的改动）。
 *
 * 导出是为了能在离线自查里单测这条规则——数据丢失这种 bug 不该靠重启去试。
 *
 * @param {object|null} kvState
 * @param {object|null} fileState
 * @returns {{ state: object, from: 'kv'|'file'|'empty', reason: string }}
 */
export function chooseSnapshot(kvState, fileState) {
  const empty = () => ({ state: emptyState(), from: 'empty', reason: 'empty' })
  if (!kvState && !fileState) return empty()

  if (kvState && fileState) {
    const kvRows = rowTotal(kvState)
    const fileRows = rowTotal(fileState)
    if (stampOf(kvState) > stampOf(fileState) && kvRows < fileRows) {
      return { state: fileState, from: 'file', reason: `kv-partial(${kvRows}<${fileRows})` }
    }
    if (stampOf(kvState) >= stampOf(fileState)) {
      return { state: kvState, from: 'kv', reason: 'kv-newer' }
    }
    return { state: fileState, from: 'file', reason: 'file-newer' }
  }
  if (kvState) return { state: kvState, from: 'kv', reason: 'kv-only' }
  return { state: fileState, from: 'file', reason: 'file-only' }
}

async function createStore(ctx, dataDir) {
  const file = path.join(dataDir, 'data.json')
  const assetDir = path.join(dataDir, 'assets')
  fs.mkdirSync(assetDir, { recursive: true })

  const opened = await openStorageUnit(ctx)
  const unit = opened?.unit ?? null

  const kvState = await readKvState(unit)
  const fileState = readFileState(file)

  const chosen = chooseSnapshot(kvState, fileState)
  const state = chosen.state
  const loadedFrom = chosen.from
  const loadReason = chosen.reason

  // 每个表上次写进 KV 的主键集合，用来算出「这轮该删哪些」
  const knownKeys = {}
  for (const table of STORE_TABLES) {
    knownKeys[table] = new Set((state[table] ?? []).map(rowKey).filter(Boolean))
  }

  function persistFile() {
    try {
      // 先留一份上一版：万一这次写的是坏数据，用户还有得救
      try {
        if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`)
      } catch { /* 备份失败不阻止主写入 */ }
      // 写临时文件再 rename：中途断电不会留下半个 JSON
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
      fs.renameSync(tmp, file)
    } catch { /* 落盘失败不中断服务 */ }
  }

  /** KV 最后一次写入失败的原因；探测不吞异常，出问题要能看见 */
  let kvErrorText = null

  async function persistKvOnce() {
    if (!unit) return
    try {
      /*
       * 顺序很关键：**先写所有行，最后才写 global（时间戳）**。
       * 时间戳是「这份快照写完了」的凭据；先写它就等于在写到一半时宣布完成，
       * 一旦进程被杀，KV 里会留下「时间戳最新、内容只有一半」的坏快照。
       * 用户重启后模型与作品消失，正是这个顺序造成的。
       */
      let rowErrors = 0
      let lastRowError = ''
      for (const table of STORE_TABLES) {
        const rows = Array.isArray(state[table]) ? state[table] : []
        const live = new Set()
        for (const row of rows) {
          const key = rowKey(row)
          if (!key) continue
          live.add(key)
          // 用 KV 安全的键：`zhipu/glm-5.3` 这种含 `/` 的名字直接传会整次写入失败
          try {
            await unit.putRecord(table, kvSafeKey(key), row)
          } catch (error) {
            // 单行失败不该拖垮整同步：记下来，继续写后面的行
            rowErrors += 1
            lastRowError = `${table}/${key}: ${String(error?.message ?? error).slice(0, 160)}`
          }
        }
        const gone = [...knownKeys[table]].filter((key) => !live.has(key))
        if (gone.length) {
          const safeGone = gone.map(kvSafeKey)
          try {
            if (typeof unit.deleteRecords === 'function') await unit.deleteRecords(table, safeGone)
            else if (typeof unit.deleteRecord === 'function') {
              for (const key of safeGone) await unit.deleteRecord(table, key)
            }
          } catch (error) {
            rowErrors += 1
            lastRowError = `${table} delete: ${String(error?.message ?? error).slice(0, 160)}`
          }
        }
        knownKeys[table] = live
      }
      // 有行没写成功就不推进时间戳：宁可让这份 KV 显得「旧」，
      // 也不能让加载侧误以为它是一份完整的新快照（那正是之前丢数据的方式）
      if (rowErrors > 0) {
        kvErrorText = `${rowErrors} 行写入失败，时间戳未推进；最后一条：${lastRowError}`
        return
      }
      if (typeof unit.setGlobal === 'function') {
        // 行都写完了，才把时间戳与 prefs 一起写下去
        await unit.setGlobal({
          version: state.version ?? 1,
          maxWorks: state.maxWorks ?? MAX_WORKS,
          updatedAt: state.updatedAt ?? null,
          // prefs 放在全局里（不是表里）：KV 单元的表集合在创建时就固定，后加的表读不回来
          prefs: Array.isArray(state.prefs) ? state.prefs : [],
        })
      }
      kvErrorText = null
    } catch (error) {
      // KV 写失败不影响服务（文件里已经有全量数据），但必须记下来
      kvErrorText = String(error?.message ?? error).slice(0, 300)
    }
  }

  /**
   * KV 写入串成一条链。
   * 原因：卸载时 flush() 之后紧接着 close()，如果不等写入落地就关单元，
   * 最后一次改动就只留在文件里；串行化之后 close() 能等到队尾。
   */
  let kvWrite = Promise.resolve()
  function persistKv() {
    if (!unit) return kvWrite
    kvWrite = kvWrite.then(persistKvOnce, persistKvOnce)
    return kvWrite
  }

  /** 每次真正落盘前打一个时间戳，两套落点靠它判定谁更新 */
  function touch() {
    state.updatedAt = new Date().toISOString()
  }

  let writeTimer = null
  /** 合并短时间内的多次写入，避免频繁落盘 */
  function save() {
    if (writeTimer) return
    writeTimer = setTimeout(() => {
      writeTimer = null
      touch()
      persistFile()
      void persistKv()
    }, 50)
    writeTimer.unref?.()
  }

  function flush() {
    if (writeTimer) {
      clearTimeout(writeTimer)
      writeTimer = null
    }
    touch()
    persistFile()
    void persistKv()
  }

  return {
    state,
    save,
    flush,
    assetDir,
    file,
    /** 'kv' = 主落点是宿主的 storage；'file' = 这个 build 没挂 KV 后端 */
    mode: unit ? 'kv' : 'file',
    loadedFrom,
    /** 为什么选了这一侧（kv-newer / file-newer / kv-partial / file-only …） */
    loadReason,
    storageBackend: opened?.backend ?? null,
    /** 实际开出来的 KV 单元名（`storageBackend` 为 null 时无意义） */
    storageUnit: opened?.unitName ?? null,
    /** 退回文件时卡在哪一步（探测结论，见 openStorageUnit） */
    storageReason: opened?.reason ?? 'not-probed',
    /** 探测到的后端名与最后一条失败原因，排障用 */
    storageBackends: opened?.backends ?? null,
    storageError: opened?.error ?? null,
    /**
     * 排障用：把「两套落点各自有什么」摊开。
     * 有了它，`loadedFrom` 为什么会选中某一侧是可以当场看出来的，而不是靠猜。
     */
    async probe() {
      const out = {
        mode: unit ? 'kv' : 'file',
        unitName: opened?.unitName ?? null,
        loadedFrom,
        loadReason,
        fileStamp: stampOf(fileState) || null,
        kvStampAtLoad: kvState ? stampOf(kvState) || null : null,
        kvTables: null,
        kvGlobal: null,
        kvReadError: null,
        kvWriteError: kvErrorText,
      }
      if (!unit) return out
      try {
        const all = await unit.loadAll()
        const tables = all?.tables ?? {}
        out.kvTables = STORE_TABLES.reduce((acc, table) => {
          const rows = tables[table]
          acc[table] = rows && typeof rows === 'object' ? Object.keys(rows).length : 0
          return acc
        }, {})
        out.kvGlobal = all?.global ?? null
      } catch (error) {
        out.kvReadError = String(error?.message ?? error).slice(0, 300)
      }
      return out
    },
    close: async () => {
      // 先把排队的 KV 写入落干净，再关单元：顺序反了最后一次改动就丢了
      try { await kvWrite } catch { /* 写失败也不该拦住退出 */ }
      try { await unit?.close?.() } catch { /* 关不掉也不影响退出 */ }
    },
  }
}

/* ------------------------------------------------------------------ *
 * HTTP 小工具
 * ------------------------------------------------------------------ */

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })

const fail = (message, status = 400) => json({ error: message }, status)

async function readJsonBody(request) {
  try {
    const text = await request.text()
    if (!text) return {}
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return null // 调用方据此返回 400
  }
}

/** 请求体上限：面板只会发 JSON，5MB 绰绰有余 */
const MAX_BODY_BYTES = 5 * 1024 * 1024

/** 把 Node 的 IncomingMessage 读成 Buffer，超限即断开 */
function readRawBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        req.destroy()
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(null))
  })
}

/**
 * Node req → 标准 Request。
 *
 * 为什么要这层适配：webServer 的两种路由形式能力不同 ——
 * `resource`（WebResourceRoute）**只服务 GET/HEAD**，POST 会返回 405 Allow: GET, HEAD；
 * `handler`（WebRoute）拿到原生 req/res，任意方法都能处理。
 * 我们既要读又要写，所以注册用 handler，再在这里转成标准 Request，
 * 让路由实现继续用 fetch 风格的 Request/Response 写，不必为宿主 API 改变写法。
 */
async function toFetchRequest(req) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const method = (req.method ?? 'GET').toUpperCase()
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(key, value)
    else if (Array.isArray(value)) headers.set(key, value.join(', '))
  }
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readRawBody(req)
  return new Request(url, { method, headers, body: body ?? undefined })
}

async function writeFetchResponse(res, response) {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    try {
      res.setHeader(key, value)
    } catch { /* 个别头不允许透传时忽略，不影响响应体 */ }
  })
  res.end(Buffer.from(await response.arrayBuffer()))
}

/* ------------------------------------------------------------------ *
 * 产物落盘
 * ------------------------------------------------------------------ */

const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024

function extFromMime(mime, fallback) {
  const map = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  }
  return map[String(mime ?? '').split(';')[0].trim().toLowerCase()] ?? fallback
}

/**
 * 把上游产物变成本地文件 + 一条作品记录。
 *
 * 必须转存：中转站给的 URL 往往几小时就失效，直接存远端链接会让「昨天的作品」变成裂图。
 * 下载失败时降级——作品记录仍保留，只是标记为远端链接。
 */
async function persistAsset(store, task, asset) {
  const workId = newId('w')
  const base = {
    id: workId,
    taskId: task.id,
    moduleCode: task.moduleCode,
    kind: asset.kind,
    createdAt: new Date().toISOString(),
    width: asset.width ?? null,
    height: asset.height ?? null,
    mimeType: asset.mimeType ?? null,
  }

  // 文案类没有文件，正文直接存进记录
  if (asset.kind === 'text' || (!asset.url && asset.text)) {
    const work = { ...base, text: asset.text ?? '', file: null, remoteUrl: null }
    store.state.works.unshift(work)
    return { kind: 'text', text: work.text, url: undefined }
  }

  if (!asset.url) return null

  try {
    let buffer
    let mime = asset.mimeType ?? null

    if (asset.url.startsWith('data:')) {
      const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(asset.url)
      if (!match) throw new Error('无法解析 data URL')
      mime = match[1] ?? mime ?? 'image/png'
      buffer = match[2]
        ? Buffer.from(match[3], 'base64')
        : Buffer.from(decodeURIComponent(match[3]), 'utf8')
    } else if (/^https?:\/\//i.test(asset.url)) {
      const response = await fetch(asset.url, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const declared = Number(response.headers.get('content-length') ?? '0')
      if (declared > MAX_DOWNLOAD_BYTES) throw new Error('产物过大')
      buffer = Buffer.from(await response.arrayBuffer())
      mime = response.headers.get('content-type') ?? mime
    } else {
      // 已经是本地相对路径，没什么可做的
      return { kind: asset.kind, url: asset.url, width: asset.width, height: asset.height, mimeType: mime ?? undefined }
    }

    if (buffer.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('产物过大')

    const ext = extFromMime(mime, asset.kind === 'video' ? 'mp4' : 'png')
    const fileName = `${workId}.${ext}`
    fs.writeFileSync(path.join(store.assetDir, fileName), buffer)

    const work = { ...base, mimeType: mime, file: fileName, text: null, remoteUrl: null, sizeBytes: buffer.byteLength }
    store.state.works.unshift(work)
    return {
      kind: asset.kind,
      url: `/ai-studio/works/${workId}/raw`,
      width: asset.width,
      height: asset.height,
      mimeType: mime ?? undefined,
    }
  } catch (error) {
    // 降级：保留远端链接，作品仍可见
    const work = { ...base, mimeType: asset.mimeType ?? null, file: null, text: null, remoteUrl: asset.url }
    store.state.works.unshift(work)
    return { kind: asset.kind, url: asset.url, width: asset.width, height: asset.height, mimeType: asset.mimeType }
  }
}

async function persistAssets(store, task, outputs) {
  const persisted = []
  for (const asset of outputs ?? []) {
    const result = await persistAsset(store, task, asset)
    if (result) persisted.push(result)
  }
  // 作品库上限：连同淘汰掉的产物文件一起清理，避免磁盘无限增长
  const maxWorks = store.state.maxWorks ?? 200
  return persisted
}

/** 按上限淘汰最旧的作品，并删掉它们的文件 */
function trimWorks(store, maxWorks) {
  if (!Number.isFinite(maxWorks) || maxWorks <= 0) return
  while (store.state.works.length > maxWorks) {
    const dropped = store.state.works.pop()
    if (dropped?.file) {
      try {
        fs.unlinkSync(path.join(store.assetDir, dropped.file))
      } catch { /* 文件可能已被删除 */ }
    }
  }
}

/* ------------------------------------------------------------------ *
 * 任务轮询
 * ------------------------------------------------------------------ */

/** 渠道 → 网关需要的形状（含解密后的密钥） */
async function toGatewayChannel(ctx, channel, apiKey) {
  return {
    id: channel.id,
    name: channel.name,
    protocol: channel.protocol,
    baseUrl: channel.baseUrl,
    apiKey: apiKey ?? null,
    mapping: channel.mapping ?? {},
    timeoutMs: channel.timeoutMs ?? 300_000,
  }
}

/**
 * 密钥：**按渠道各自的凭证引用**。
 *
 * credentials 有两个空间：按「引用」（环境变量式的名字，一 name 一值）与按「记录」
 * （`<scope>/<id>`，可多把）。原本只用了全局那一把 `AI_STUDIO_UPSTREAM_API_KEY`，
 * 于是「两个中转站账号各有一把钥匙」就做不到——换一个渠道就等于换掉所有渠道的钥匙。
 *
 * 现在每个渠道可以声明 `credentialRef`（一个引用名），解析时用它；留空才退回全局那把。
 * 好处是可以直接复用 DSH 自己已经存好的引用，例如 dsh 的 LLM provider `cxts2`
 * 用的是 `CXTS2_API_KEY` —— 面板里填上这个名字，插件就复用同一把钥匙，
 * 不用把密钥再抄一遍。
 *
 * 想给某个渠道单独存一把新钥匙，也可以直接在面板里填 API Key：
 * 只要这个渠道声明了 `credentialRef`，密钥就写进那个引用。
 */
function channelKeyRef(channel) {
  const ref = typeof channel?.credentialRef === 'string' ? channel.credentialRef.trim() : ''
  return ref || API_KEY_REF
}

/** 只有插件自己建的引用才允许清理，避免误删 dsh 自己的 provider 密钥 */
function isOwnRef(ref) {
  const name = String(ref ?? '')
  return name === API_KEY_REF || name.startsWith('AI_STUDIO_')
}

/** 读某个渠道的密钥；返回实际用的引用名，便于在界面上说清「用的哪把」 */
async function readChannelKey(ctx, channel) {
  const ref = channelKeyRef(channel)
  try {
    const hit = await ctx.credentials.resolve(ref)
    return { ref, value: hit?.value ?? null }
  } catch {
    return { ref, value: null } // 读不到就是没配置，不是错误
  }
}

/** 全局那把（面板「API Key」输入框在渠道没声明引用时写的就是它） */
async function readApiKey(ctx) {
  try {
    const hit = await ctx.credentials.resolve(API_KEY_REF)
    return hit?.value ?? null
  } catch {
    return null
  }
}

async function writeRef(ctx, ref, value) {
  await ctx.credentials.set(ref, String(value))
}

async function clearRef(ctx, ref) {
  if (!isOwnRef(ref)) return
  try {
    await ctx.credentials.unset(ref)
  } catch { /* 不存在即已清空 */ }
}

async function writeApiKey(ctx, value) {
  await writeRef(ctx, API_KEY_REF, value)
}

async function clearApiKey(ctx) {
  await clearRef(ctx, API_KEY_REF)
}

/** 只用于回显掩码；渠道各自引用时描述各自的 */
async function describeRef(ctx, ref) {
  try {
    return (await ctx.credentials.describe(ref)) ?? null
  } catch {
    return null
  }
}

/** 扩展名 → MIME（与 extFromMime 互为反向，只覆盖产物会出现的类型） */
const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
}

/**
 * 自愈：assets 里有文件、works 里却没有记录 → 重新登记。
 *
 * 为什么需要它：产物文件与作品记录分两处落盘，任何一次「写了文件、还没写记录」
 * 的中断（进程被杀、存储半截）都会让文件变成孤儿——用户看到的就是「作品不见了」。
 * 文件还在就等于作品还在，能在启动时补回来，比让用户重做一遍强。
 *
 * @returns {number} 补回的条数
 */
function repairWorksFromAssets(store) {
  let names = []
  try {
    names = fs.readdirSync(store.assetDir)
  } catch {
    return 0
  }
  const known = new Set((store.state.works ?? []).map((w) => w && w.file).filter(Boolean))
  const added = []
  for (const name of names) {
    if (!name || known.has(name)) continue
    const ext = String(name.split('.').pop() ?? '').toLowerCase()
    const mime = MIME_BY_EXT[ext]
    if (!mime) continue // 不是已知产物类型，不猜
    const id = String(name).replace(/\.[^.]+$/, '')
    if (!/^w-[A-Za-z0-9-]+$/.test(id)) continue // 名字不合作品 id 规则，跳过
    let createdAt = new Date().toISOString()
    try {
      createdAt = fs.statSync(path.join(store.assetDir, name)).mtime.toISOString()
    } catch { /* 用当前时间兜底 */ }
    added.push({
      id,
      taskId: null,
      moduleCode: null,
      kind: mime.startsWith('video/') ? 'video' : 'image',
      createdAt,
      width: null,
      height: null,
      mimeType: mime,
      file: name,
      text: null,
      remoteUrl: null,
      /** 标明是自愈补回来的，方便排查 */
      recovered: true,
    })
  }
  if (added.length === 0) return 0
  added.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  store.state.works = [...added, ...(store.state.works ?? [])]
  store.save()
  return added.length
}

/**
 * 作品文件名：`ai-studio-<类型>-<时间>-<id8>.<ext>`。
 * 规则要求可排序、可读、且不会重名——带上 id 前 8 位就够了，撞不上别的作品。
 */
function workFileName(work) {
  const ext = work.mimeType
    ? (String(work.mimeType).split(';')[0].split('/')[1] ?? 'bin').replace('svg+xml', 'svg').replace('jpeg', 'jpg')
    : (work.kind === 'text' ? 'txt' : 'bin')
  const stamp = String(work.createdAt ?? new Date().toISOString())
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15)
  const id = String(work.id ?? '').replace(/^w-/, '').slice(0, 8)
  const kind = String(work.kind ?? 'file')
  return `ai-studio-${kind}-${stamp}-${id}.${ext}`
}

/**
 * Content-Disposition 里带非 ASCII 文件名会破坏响应头，
 * 所以给一个 ASCII 兜底名 + RFC 5987 的 filename*。
 */
function contentDisposition(fileName) {
  const ascii = String(fileName).replace(/[^\x20-\x7e]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

/** 全局那把的掩码（兼容旧调用点） */
async function describeApiKey(ctx) {
  return describeRef(ctx, API_KEY_REF)
}

/**
 * 上游响应留档：截到 2000 字符。
 * 目的只有一个——出问题时能在任务记录里看到上游「到底回了什么」，
 * 而不是只能看到我们自己归纳出来的那句话。
 */
function truncateRaw(raw) {
  if (raw === undefined || raw === null) return null
  try {
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw)
    return text ? text.slice(0, 2000) : null
  } catch {
    return null
  }
}

function findChannel(store, modelCode) {
  return store.state.channels.find((c) => c.enabled && (c.models ?? []).includes(modelCode))
    ?? store.state.channels.find((c) => c.enabled && (c.models ?? []).length === 0)
    ?? null
}

async function resolveChannelForModel(ctx, store, model) {
  const explicit = model.channelId ? store.state.channels.find((c) => c.id === model.channelId && c.enabled) : null
  const channel = (explicit ?? findChannel(store, model.code)) ?? null
  if (!channel) {
    throw new Error(`没有可用的模型渠道来运行「${model.code}」。请先在创作台面板里添加一个上游聚合站渠道并启用。`)
  }
  const { ref, value: apiKey } = await readChannelKey(ctx, channel)
  // mapping.noAuth：免密钥的公共接口（如 Pollinations 的免费档）本来就没有密钥，
  // 不能因为凭证库是空的就把它拦下来
  const keyless = channel.protocol === 'mock' || channel.mapping?.noAuth === true
  if (!keyless && !apiKey) {
    throw new Error(
      `渠道「${channel.name}」还没有配置 API Key（凭证引用 ${ref}）。请在创作台的「设置」里填写，`
      + '或给这个渠道指定一个已存在的凭证引用。',
    )
  }
  return { channel, apiKey, ref }
}

async function completeTask(ctx, store, task, outputs) {
  const persisted = await persistAssets(store, task, outputs)
  task.status = 'succeeded'
  task.progress = 100
  task.outputAssets = persisted
  task.finishedAt = new Date().toISOString()
  trimWorks(store, store.state.maxWorks ?? 200)
  store.save()
}

async function failTask(store, task, message) {
  if (task.status === 'succeeded') return
  task.status = 'failed'
  task.error = String(message).slice(0, 2000)
  task.finishedAt = new Date().toISOString()
  store.save()
}

/** 扫一轮未完成任务 */
async function pollOnce(ctx, store) {
  const pending = store.state.tasks.filter(
    (t) => (t.status === 'pending' || t.status === 'running') && t.providerJobId && t.channelId,
  )
  if (pending.length === 0) return

  for (const task of pending) {
    const channel = store.state.channels.find((c) => c.id === task.channelId)
    if (!channel) {
      await failTask(store, task, '渠道已被删除，任务无法继续')
      continue
    }

    // 超时保护：上游卡住不回状态时不能让任务永远 running
    const startedAt = new Date(task.startedAt ?? task.createdAt).getTime()
    const elapsed = Date.now() - startedAt
    if (elapsed > (channel.timeoutMs ?? 300_000)) {
      await failTask(store, task, `任务超时（超过 ${Math.round((channel.timeoutMs ?? 300_000) / 1000)} 秒未完成）`)
      continue
    }

    try {
      // 从任务所属渠道上取密钥：每个渠道可能用各自的凭证引用
      const apiKey = (await readChannelKey(ctx, channel)).value
      const result = await queryGeneration({
        channel: await toGatewayChannel(ctx, channel, apiKey),
        kind: task.kind,
        modelCode: task.modelCode,
        jobId: task.providerJobId,
        params: task.params ?? {},
        inputAssets: task.inputAssets ?? [],
      })

      if (result.state === 'succeeded') {
        await completeTask(ctx, store, task, result.outputs)
      } else if (result.state === 'failed') {
        task.queryRaw = truncateRaw(result.raw)
        await failTask(store, task, result.error ?? '上游任务失败')
      } else {
        task.status = 'running'
        if (typeof result.progress === 'number') task.progress = result.progress
        task.lastPolledAt = new Date().toISOString()
        store.save()
      }
    } catch (error) {
      // 单次查询失败不判定任务失败（可能只是网络抖动），交给超时保护兜底
      task.lastPolledAt = new Date().toISOString()
      task.lastError = String(error?.message ?? error).slice(0, 500)
      store.save()
    }
  }
}

/* ------------------------------------------------------------------ *
 * 业务操作（HTTP 路由与工具共用同一份实现）
 * ------------------------------------------------------------------ */

async function submitTask(ctx, store, input) {
  const { moduleCode, categoryId, modelCode, prompt, params, inputAssets } = input
  if (!prompt || !String(prompt).trim()) throw new Error('创作描述不能为空')

  const model = store.state.models.find((m) => m.code === modelCode && m.enabled)
  if (!model) throw new Error(`模型「${modelCode}」不存在或未启用。请先在创作面板里配置模型。`)
  if (model.moduleCode !== moduleCode) throw new Error(`模型「${modelCode}」不属于模块「${moduleCode}」`)

  // 分类提示词模板：把分类预置的画风/质感要求接到用户输入后面
  let finalPrompt = String(prompt).trim()
  if (categoryId) {
    const detail = catalog.getCategoryDetail(categoryId)
    const category = detail?.category
    if (category) {
      if (category.promptTemplate) {
        finalPrompt = category.promptTemplate.includes('{input}')
          ? category.promptTemplate.replace('{input}', finalPrompt)
          : `${finalPrompt}${category.promptTemplate}`
      }
      if (category.params?.promptSuffix) finalPrompt += category.params.promptSuffix
    }
  }

  const { channel, apiKey } = await resolveChannelForModel(ctx, store, model)
  const kind = model.kind
  const normalizedParams = { ...(params ?? {}) }
  if (kind === 'image') {
    normalizedParams.width = Number(normalizedParams.width) || 1024
    normalizedParams.height = Number(normalizedParams.height) || 1024
    normalizedParams.count = Math.max(1, Math.min(Number(normalizedParams.count) || 1, model.capabilities?.maxCount ?? 4))
  }

  const task = {
    id: newId('t'),
    moduleCode,
    categoryId: categoryId ?? null,
    modelCode: model.code,
    channelId: channel.id,
    kind,
    status: 'pending',
    progress: 0,
    prompt: finalPrompt,
    params: normalizedParams,
    inputAssets: inputAssets ?? [],
    outputAssets: [],
    providerJobId: null,
    error: null,
    createdAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    lastPolledAt: null,
  }
  store.state.tasks.unshift(task)

  try {
    const submitted = await submitGeneration({
      channel: await toGatewayChannel(ctx, channel, apiKey),
      modelCode: model.code,
      kind,
      prompt: finalPrompt,
      params: normalizedParams,
      inputAssets: task.inputAssets,
      capabilities: model.capabilities ?? {},
    })

    // 上游原始响应留一份（截断）在任务上。
    // 「这次为什么被判成异步任务」「上游到底回了什么形状」是事后最难追的两件事，
    // 而任务记录是唯一能事后查的地方——不留档就只能靠再花一次额度重试。
    task.providerRaw = truncateRaw(submitted.raw)

    if (submitted.jobId) {
      task.providerJobId = submitted.jobId
      task.status = 'running'
      task.lastPolledAt = new Date().toISOString()
      store.save()
      return task
    }

    // 同步直出：上游一次就给了结果
    await completeTask(ctx, store, task, submitted.outputs)
    return task
  } catch (error) {
    await failTask(store, task, error?.message ?? error)
    // 任务已经落库（状态 failed）了，把 id 一起带出去：
    // 调用方（面板 / 工具）据此能拿到那条失败记录，而不是只看到一句报错
    if (error && typeof error === 'object' && !error.taskId) error.taskId = task.id
    throw error
  }
}

/* ------------------------------------------------------------------ *
 * 路由
 * ------------------------------------------------------------------ */

function createRoutes(ctx, store, dataDir) {
  /** @type {(request: Request, url: URL) => Promise<Response>} */
  return async function handle(request, url) {
    const p = url.pathname
    const method = request.method.toUpperCase()

    // 面板读取的静态配置——全部来自 lib/catalog.js，插件没有数据库
    if (p === '/ai-studio/modules' && method === 'GET') {
      // 带上「能不能生成」：catalog 里 canvas（无限画布）有分类树但没有尺寸，
      // 也没有模型能产出它的节点类型。面板据此直接说「暂不支持」，
      // 而不是让用户去配一个永远配不出来的模型。
      const items = catalog.listModules().map((m) => ({
        ...m,
        supported: catalog.listSizesForScope(m.code, null).length > 0,
      }))
      return json({ items })
    }
    if (p === '/ai-studio/tree' && method === 'GET') {
      return json({ items: catalog.getCategoryTree(url.searchParams.get('module') ?? 'image') })
    }
    if (p === '/ai-studio/sizes' && method === 'GET') {
      const moduleCode = url.searchParams.get('module') ?? 'image'
      const categoryId = url.searchParams.get('categoryId') || null
      return json({ items: catalog.listSizesForScope(moduleCode, categoryId) })
    }

    if (p === '/ai-studio/models' && method === 'GET') {
      const moduleCode = url.searchParams.get('module')
      // 默认只给启用中的模型（创作面板据此决定能不能生成）；
      // 配置界面必须能看到停用的模型才能把它重新启用，所以支持 all=1。
      const includeDisabled = url.searchParams.get('all') === '1'
      const items = store.state.models.filter(
        (m) => (includeDisabled || m.enabled) && (!moduleCode || m.moduleCode === moduleCode),
      )
      return json({ items })
    }

    if (p === '/ai-studio/channels' && method === 'GET') {
      // 每个渠道可能用各自的凭证引用（见 channelKeyRef），所以掩码要逐个算。
      // 优先用 credentials.describe() 给的掩码；拿不到才自己截尾。
      const items = []
      for (const channel of store.state.channels) {
        const ref = channelKeyRef(channel)
        const info = await describeRef(ctx, ref)
        let masked = info?.masked ?? null
        if (!masked) {
          const { value } = await readChannelKey(ctx, channel)
          masked = value ? `****${value.slice(-4)}` : null
        }
        items.push({
          id: channel.id,
          name: channel.name,
          protocol: channel.protocol,
          baseUrl: channel.baseUrl,
          models: channel.models ?? [],
          mapping: channel.mapping ?? {},
          enabled: channel.enabled !== false,
          timeoutMs: channel.timeoutMs ?? 300_000,
          // 引用名不是机密，可以回显：面板要能看出「这个渠道用的是哪把钥匙」
          credentialRef: channel.credentialRef ?? null,
          credentialRefEffective: ref,
          // 永远只回显末几位：面板不需要、也不应该拿到明文密钥
          apiKeyMasked: masked,
        })
      }
      const anyKey = items.some((item) => Boolean(item.apiKeyMasked))
      return json({ items, apiKeyConfigured: anyKey })
    }

    if (p === '/ai-studio/channels' && method === 'POST') {
      const body = await readJsonBody(request)
      if (body === null) return fail('请求体不是合法 JSON')
      if (!body.name || !body.baseUrl) return fail('渠道名称与 Base URL 必填')

      let channel = body.id ? store.state.channels.find((c) => c.id === body.id) : null
      if (!channel) {
        channel = { id: newChannelId(), createdAt: new Date().toISOString() }
        store.state.channels.push(channel)
      }
      channel.name = String(body.name)
      channel.protocol = String(body.protocol ?? 'openai')
      channel.baseUrl = String(body.baseUrl)
      channel.models = Array.isArray(body.models) ? body.models.map(String).filter(Boolean) : []
      channel.mapping = body.mapping && typeof body.mapping === 'object' ? body.mapping : {}
      channel.enabled = body.enabled !== false
      channel.timeoutMs = Number(body.timeoutMs) || 300_000

      // 凭证引用：undefined = 不动；'' = 删掉（退回全局那把）；其它 = 指定引用名
      if (body.credentialRef !== undefined) {
        const ref = String(body.credentialRef ?? '').trim()
        if (ref) channel.credentialRef = ref
        else delete channel.credentialRef
      }

      // 密钥语义：undefined = 不动；'' = 清空；其它 = 覆盖。
      // 写进**这个渠道自己的引用**（没声明引用就是全局那把）。
      if (body.apiKey !== undefined) {
        const ref = channelKeyRef(channel)
        if (body.apiKey) await writeRef(ctx, ref, String(body.apiKey))
        else await clearRef(ctx, ref)
      }
      store.save()
      return json({ ok: true, id: channel.id, channelId: channel.id, credentialRef: channelKeyRef(channel) })
    }

    /**
     * 获取上游可用模型列表。
     *
     * 两种用法，对应面板上的两个入口：
     *  - `{ channelId }`：渠道行上的「获取可用模型」，用已保存的渠道配置；
     *  - `{ baseUrl, protocol, name? }`：渠道表单上的按钮，地址还没保存也能先探一次，
     *    省掉「必须先保存才有得测」的来回。
     * 没传 apiKey 就用凭证库里那把全局密钥（密钥是全局一把，不必再问用户要一次）。
     */
    if (p === '/ai-studio/probe' && method === 'POST') {
      const body = await readJsonBody(request)
      if (body === null) return fail('请求体不是合法 JSON')

      let target = null
      if (body.channelId) {
        const channel = store.state.channels.find((c) => c.id === String(body.channelId))
        if (!channel) return fail('渠道不存在', 404)
        target = channel
      } else if (body.baseUrl) {
        target = {
          id: 'draft',
          name: String(body.name ?? 'draft'),
          protocol: String(body.protocol ?? 'openai'),
          baseUrl: String(body.baseUrl),
          mapping: body.mapping && typeof body.mapping === 'object' ? body.mapping : {},
          timeoutMs: Number(body.timeoutMs) || 300_000,
        }
      } else {
        return fail('需要 channelId 或 baseUrl')
      }

      // 密钥优先级：请求体里临时给的 > 这个渠道自己的引用（channelId 时）/ 请求体声明的引用 > 全局那把
      let apiKey = body.apiKey ? String(body.apiKey) : null
      if (!apiKey) {
        if (body.channelId) {
          apiKey = (await readChannelKey(ctx, target)).value
        } else {
          const ref = String(body.credentialRef ?? '').trim()
          apiKey = ref ? (await readChannelKey(ctx, { credentialRef: ref })).value : await readApiKey(ctx)
        }
      }
      const result = await probeChannel({
        id: target.id,
        name: target.name,
        protocol: target.protocol,
        baseUrl: target.baseUrl,
        apiKey,
        mapping: target.mapping ?? {},
        timeoutMs: target.timeoutMs ?? 300_000,
      })
      return json({ ok: result.ok, detail: result.detail, models: result.models ?? [] })
    }

    const testMatch = /^\/ai-studio\/channels\/([^/]+)\/test$/.exec(p)
    if (testMatch && method === 'POST') {
      const channel = store.state.channels.find((c) => c.id === testMatch[1])
      if (!channel) return fail('渠道不存在', 404)
      const apiKey = (await readChannelKey(ctx, channel)).value
      const result = await probeChannel({
        id: channel.id,
        name: channel.name,
        protocol: channel.protocol,
        baseUrl: channel.baseUrl,
        apiKey,
        mapping: channel.mapping ?? {},
        timeoutMs: channel.timeoutMs ?? 300_000,
      })
      return json({ ok: result.ok, detail: result.detail, models: result.models ?? [] })
    }

    const deleteMatch = /^\/ai-studio\/channels\/([^/]+)$/.exec(p)
    if (deleteMatch && method === 'DELETE') {
      const index = store.state.channels.findIndex((c) => c.id === deleteMatch[1])
      if (index < 0) return fail('渠道不存在', 404)
      const [removed] = store.state.channels.splice(index, 1)

      // 清理密钥要按引用分别判断，而且是「没人再用这个引用」才清：
      //  - 全局那把：只有删掉**最后一个**渠道才清（删 A 不该让 B 变成没密钥）；
      //  - 渠道自建引用（AI_STUDIO_*）：没有其它渠道还指着它就清；
      //  - 复用 dsh 的引用（如 CXTS2_API_KEY）：**永远不碰**，那是 dsh 自己的 provider 密钥。
      const removedRef = channelKeyRef(removed)
      const stillUsed = store.state.channels.some((c) => channelKeyRef(c) === removedRef)
      if (!stillUsed) {
        if (removedRef === API_KEY_REF) {
          if (store.state.channels.length === 0) await clearRef(ctx, API_KEY_REF)
        } else {
          await clearRef(ctx, removedRef)
        }
      }
      store.save()
      return json({ ok: true })
    }

    if (p === '/ai-studio/models' && method === 'POST') {
      const body = await readJsonBody(request)
      if (body === null) return fail('请求体不是合法 JSON')
      if (!body.code || !body.moduleCode || !body.kind) return fail('模型 code、所属模块、类型必填')

      let model = store.state.models.find((m) => m.code === body.code)
      if (!model) {
        model = { code: String(body.code), createdAt: new Date().toISOString() }
        store.state.models.push(model)
      }
      model.displayName = String(body.displayName ?? body.code)
      model.moduleCode = String(body.moduleCode)
      model.kind = String(body.kind)
      model.channelId = body.channelId ?? null
      model.capabilities = body.capabilities && typeof body.capabilities === 'object' ? body.capabilities : {}
      model.creditCost = Number(body.creditCost) || 0
      model.creditUnit = String(body.creditUnit ?? 'per_call')
      model.enabled = body.enabled !== false
      store.save()
      return json({ ok: true, code: model.code })
    }

    const modelDeleteMatch = /^\/ai-studio\/models\/(.+)$/.exec(p)
    if (modelDeleteMatch && method === 'DELETE') {
      const index = store.state.models.findIndex((m) => m.code === decodeURIComponent(modelDeleteMatch[1]))
      if (index < 0) return fail('模型不存在', 404)
      store.state.models.splice(index, 1)
      store.save()
      return json({ ok: true })
    }

    if (p === '/ai-studio/generate' && method === 'POST') {
      const body = await readJsonBody(request)
      if (body === null) return fail('请求体不是合法 JSON')
      try {
        const task = await submitTask(ctx, store, {
          moduleCode: body.moduleCode,
          categoryId: body.categoryId ?? null,
          modelCode: body.modelCode,
          prompt: body.prompt,
          params: body.params ?? {},
          inputAssets: Array.isArray(body.inputAssets) ? body.inputAssets : [],
        })
        return json({ ok: true, taskId: task.id, status: task.status })
      } catch (error) {
        // 带上 taskId：失败的任务已经在库里，面板据此显示失败卡片
        return json(
          { ok: false, error: String(error?.message ?? error), taskId: error?.taskId ?? null },
          400,
        )
      }
    }

    if (p === '/ai-studio/tasks' && method === 'GET') {
      const limit = Math.min(Number(url.searchParams.get('limit')) || 30, 100)
      const moduleCode = url.searchParams.get('module')
      const items = store.state.tasks
        .filter((t) => !moduleCode || t.moduleCode === moduleCode)
        .slice(0, limit)
      return json({ items })
    }

    const taskMatch = /^\/ai-studio\/task\/([^/]+)$/.exec(p)
    if (taskMatch && method === 'GET') {
      const task = store.state.tasks.find((t) => t.id === taskMatch[1])
      if (!task) return fail('任务不存在', 404)
      return json({ task })
    }

    const cancelMatch = /^\/ai-studio\/task\/([^/]+)\/cancel$/.exec(p)
    if (cancelMatch && method === 'POST') {
      const task = store.state.tasks.find((t) => t.id === cancelMatch[1])
      if (!task) return fail('任务不存在', 404)
      if (task.status === 'succeeded') return fail('任务已完成，无法取消')
      if (task.status !== 'canceled' && task.status !== 'failed') {
        task.status = 'canceled'
        task.finishedAt = new Date().toISOString()
        store.save()
      }
      return json({ ok: true })
    }

    if (p === '/ai-studio/works' && method === 'GET') {
      const limit = Math.min(Number(url.searchParams.get('limit')) || 30, 100)
      const kind = url.searchParams.get('kind')
      const items = store.state.works
        .filter((w) => !kind || w.kind === kind)
        .slice(0, limit)
        .map((w) => ({
          id: w.id,
          kind: w.kind,
          taskId: w.taskId,
          moduleCode: w.moduleCode,
          createdAt: w.createdAt,
          mimeType: w.mimeType,
          width: w.width,
          height: w.height,
          text: w.text ?? null,
          url: w.file ? `/ai-studio/works/${w.id}/raw` : (w.remoteUrl ?? null),
        }))
      return json({ items })
    }

    const rawMatch = /^\/ai-studio\/works\/([^/]+)\/(raw|download)$/.exec(p)
    if (rawMatch && (method === 'GET' || method === 'HEAD')) {
      const work = store.state.works.find((w) => w.id === rawMatch[1])
      if (!work) return new Response('Not Found', { status: 404 })
      const asAttachment = rawMatch[2] === 'download'
      const fileName = workFileName(work)

      // 文案作品没有二进制文件，正文就是产物：按 .txt 给出去
      if (!work.file) {
        if (work.text) {
          const headers = {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
          };
          if (asAttachment) headers['content-disposition'] = contentDisposition(fileName);
          return new Response(work.text, { headers });
        }
        if (work.remoteUrl) return Response.redirect(work.remoteUrl, 302);
        return new Response('该作品没有可下载的内容', { status: 404 })
      }
      try {
        const buffer = fs.readFileSync(path.join(store.assetDir, work.file))
        const headers = {
          'content-type': work.mimeType ?? 'application/octet-stream',
          // 下载要能带文件名；预览则允许长缓存（文件名带内容 id，不会被覆盖）
          'cache-control': asAttachment ? 'no-store' : 'private, max-age=31536000, immutable',
        };
        if (asAttachment) headers['content-disposition'] = contentDisposition(fileName);
        return new Response(buffer, { headers })
      } catch {
        return new Response('产物文件已丢失', { status: 404 })
      }
    }

    /**
     * 保存到磁盘：把作品复制一份到数据目录下的 exports/，并返回绝对路径。
     *
     * 与「下载」的分工：下载走浏览器自己的下载目录；保存是「落到这台机器的固定位置」，
     * 面板会把绝对路径显示出来（可复制），方便再去资源管理器里找。
     */
    const saveMatch = /^\/ai-studio\/works\/([^/]+)\/save$/.exec(p)
    if (saveMatch && method === 'POST') {
      const work = store.state.works.find((w) => w.id === saveMatch[1])
      if (!work) return fail('作品不存在', 404)
      const exportDir = path.join(dataDir, 'exports')
      try {
        fs.mkdirSync(exportDir, { recursive: true })
      } catch (error) {
        return fail(`无法创建导出目录：${String(error?.message ?? error)}`, 500)
      }
      const target = path.join(exportDir, workFileName(work))
      try {
        if (work.file) {
          const source = path.join(store.assetDir, work.file)
          if (!fs.existsSync(source)) return fail('产物文件已丢失', 410)
          // 同名就覆盖：文件名里带了作品 id，不会撞上别的作品
          fs.copyFileSync(source, target)
        } else if (work.text) {
          fs.writeFileSync(target, work.text, 'utf8')
        } else if (work.remoteUrl) {
          return fail('这个作品只有远端链接（当初转存失败），请用「下载」直接取远端文件', 409)
        } else {
          return fail('这个作品没有可保存的内容', 404)
        }
        const stat = fs.statSync(target)
        return json({ ok: true, path: target, bytes: stat.size, fileName: path.basename(target) })
      } catch (error) {
        return fail(`保存失败：${String(error?.message ?? error)}`, 500)
      }
    }

    if (p === '/ai-studio/_debug/store' && method === 'GET') {
      // 只读排障口：落点、两侧的时间戳、KV 里实际有几条记录
      return json(await store.probe())
    }

    /**
     * 面板偏好（上次选的模块 / 模型 / 分类 / 尺寸）。
     *
     * 为什么放 Host 而不是只靠浏览器 localStorage：那是「这台浏览器」的状态，
     * 隐私模式、被策略禁用、或换了浏览器就全都丢了。放这里跟着插件数据走，
     * 客户端再拿它当权威值、localStorage 只当首屏缓存。
     */
    if (p === '/ai-studio/prefs' && method === 'GET') {
      const items = {}
      for (const row of store.state.prefs ?? []) {
        if (row && typeof row.id === 'string' && typeof row.value === 'string' && row.value) {
          items[row.id] = row.value
        }
      }
      return json({ items })
    }

    if (p === '/ai-studio/prefs' && method === 'POST') {
      const body = await readJsonBody(request)
      if (body === null) return fail('请求体不是合法 JSON')
      const key = String(body.key ?? '').trim()
      if (!/^[A-Za-z0-9:_\-. ]{1,120}$/.test(key)) return fail('偏好键不合法（1~120 个字符）')
      const value = body.value === null || body.value === undefined ? '' : String(body.value)
      if (value.length > 500) return fail('偏好值过长（上限 500 字符）')

      store.state.prefs = Array.isArray(store.state.prefs) ? store.state.prefs : []
      const index = store.state.prefs.findIndex((row) => row && row.id === key)
      if (value) {
        if (index >= 0) store.state.prefs[index].value = value
        else store.state.prefs.push({ id: key, value })
      } else if (index >= 0) {
        // 空值 = 删除这条偏好
        store.state.prefs.splice(index, 1)
      }
      store.save()
      return json({ ok: true, key, value })
    }

    if (p === '/ai-studio/status' && method === 'GET') {
      return json({
        ok: true,
        dataDir,
        // 落点自证：mode=kv 说明用的是宿主 storage 的 KV 形态，file 说明退回了 JSON 镜像
        store: store.mode,
        loadedFrom: store.loadedFrom,
        loadReason: store.loadReason,
        storageBackend: store.storageBackend,
        storageUnit: store.storageUnit,
        storageReason: store.storageReason,
        storageBackends: store.storageBackends,
        storageError: store.storageError,
        channels: store.state.channels.length,
        models: store.state.models.filter((m) => m.enabled).length,
        tasks: store.state.tasks.length,
        works: store.state.works.length,
      })
    }

    return fail('没有这个接口', 404)
  }
}

/* ------------------------------------------------------------------ *
 * 工具（Agent 用）
 * ------------------------------------------------------------------ */

/**
 * 工具用「裸 ToolDefinition」注册，不经过 defineTool()。
 *
 * 原因见文件顶部：defineTool 来自 @deepseek-ai/dsh-tools，本插件解析不到那个包。
 * 裸定义的契约（已查证）：
 *   { name, description, parameters: <raw JSON Schema>, output: { schema, render }, execute }
 * 其中 `output` 是**必填**的，缺了会在注册时抛 TypeError；`execute` 返回的是
 * `output.schema` 声明的那个值，模型看到的内容由 `output.render(args, value)` 产出。
 */
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
}

function registerTools(ctx, store) {
  ctx.effect(() => ctx.tools.register({
    name: 'studio_generate',
    description:
      '用 AI 创作台生成图片、文案或视频。图片与视频是异步的，会返回任务 id，用 studio_task_status 查询结果；'
      + '文案同步返回正文。模型名必须是创作台里已启用的模型；用 studio_list_models 查看可用模型。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        module: { type: 'string', description: '模块 code：image（图片）、copy（文案）或 video（视频）。' },
        model: { type: 'string', description: '模型 code，例如 deepseek-flash。' },
        prompt: { type: 'string', description: '创作描述。越具体越好。' },
        categoryId: { type: 'string', description: '可选的场景分类 id，会套用该场景预置的画风与质感要求。' },
        width: { type: 'integer', description: '图片/视频宽度。图片必须是 16 的整数倍，默认 1024；视频默认 1280。' },
        height: { type: 'integer', description: '图片/视频高度。图片必须是 16 的整数倍，默认 1024；视频默认 720。' },
        count: { type: 'integer', description: '生成张数（图片适用），默认 1。' },
      },
      required: ['module', 'model', 'prompt'],
    },
    output: TEXT_OUTPUT,
    async execute(args) {
      // 产物类型以**模型**为准，不从 module 猜：
      // 同一模块下也可能挂不同 kind 的模型，猜错就会给视频任务塞图片参数
      const model = store.state.models.find((m) => m.code === args.model && m.enabled)
      const kind = model ? model.kind : (args.module === 'copy' ? 'text' : 'image')
      const params = kind === 'image'
        ? { width: args.width ?? 1024, height: args.height ?? 1024, count: args.count ?? 1 }
        : kind === 'video'
          ? { width: args.width ?? 1280, height: args.height ?? 720, count: 1 }
          : {}
      const task = await submitTask(ctx, store, {
        moduleCode: args.module,
        categoryId: args.categoryId ?? null,
        modelCode: args.model,
        prompt: args.prompt,
        params,
        inputAssets: [],
      })
      const kindZh = kind === 'image' ? '图片' : kind === 'video' ? '视频' : '文案'
      if (task.status === 'succeeded') {
        const text = (task.outputAssets ?? []).find((a) => a.kind === 'text')?.text
        return text ? `生成完成。内容如下：\n\n${text}` : `生成完成，产物已存入作品库（任务 ${task.id}）。`
      }
      if (task.status === 'failed') return `生成失败：${task.error}`
      return `已提交任务 ${task.id}（${kindZh}）。`
        + `${kindZh}通常需要十几秒到几分钟，请稍后用 studio_task_status 传入这个任务 id 查询结果。`
    },
  }), 'ai-studio: tool studio_generate')

  ctx.effect(() => ctx.tools.register({
    name: 'studio_task_status',
    description: '查询 AI 创作台里某个生成任务的状态与结果。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: 'studio_generate 返回的任务 id。' },
      },
      required: ['taskId'],
    },
    output: TEXT_OUTPUT,
    async execute(args) {
      const task = store.state.tasks.find((t) => t.id === args.taskId)
      if (!task) return `找不到任务 ${args.taskId}。`
      if (task.status === 'failed') return `任务失败：${task.error}`
      if (task.status === 'canceled') return '任务已取消。'
      if (task.status !== 'succeeded') {
        return `任务仍在进行中（状态 ${task.status}，进度 ${task.progress ?? 0}%）。请稍后再查。`
      }
      const lines = [`任务已完成（${task.modelCode}）。`]
      for (const asset of task.outputAssets ?? []) {
        if (asset.kind === 'text' && asset.text) lines.push('', asset.text)
        else if (asset.url) lines.push(`- ${asset.kind}：${asset.url}`)
      }
      return lines.join('\n')
    },
  }), 'ai-studio: tool studio_task_status')

  ctx.effect(() => ctx.tools.register({
    name: 'studio_list_models',
    description: '列出 AI 创作台里已启用的模型，用于 studio_generate。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: TEXT_OUTPUT,
    async execute() {
      const enabled = store.state.models.filter((m) => m.enabled)
      if (enabled.length === 0) {
        return '创作台里还没有启用任何模型。请先在 Web 界面的「AI 创作台」面板中添加上游聚合站渠道与模型。'
      }
      return enabled
        .map((m) => `- ${m.code}（${m.displayName}）模块 ${m.moduleCode}，类型 ${m.kind}`)
        .join('\n')
    },
  }), 'ai-studio: tool studio_list_models')
}

/* ------------------------------------------------------------------ *
 * 插件入口
 * ------------------------------------------------------------------ */

export async function apply(ctx, config) {
  const dataDir = resolveDataDir()
  const store = await createStore(ctx, dataDir)
  store.state.maxWorks = MAX_WORKS

  // 启动时自愈：assets 里有文件却没有作品记录的，补登记回来后作品库就不会「少东西」
  try {
    const recovered = repairWorksFromAssets(store)
    if (recovered > 0) ctx.logger?.warn?.(`AI 创作台：从 assets 补回了 ${recovered} 件丢失记录的作品`)
  } catch { /* 自愈失败不影响启动 */ }

  // 路由：一个前缀路由内部按 pathname 分发，避免多条注册带来的碰撞风险。
  // 刻意不用 /api 前缀 —— 那是 DSH 自己的 RPC 通道。
  const handle = createRoutes(ctx, store, dataDir)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/ai-studio',
    /**
     * 用 handler（原生 req/res）而不是 resource。
     * 实测：resource 形式只服务 GET/HEAD，POST 得到 405 Allow: GET, HEAD；
     * 而创作台要提交任务、改配置，必须能写。适配层把原生 req/res 转成标准
     * Request/Response，让下面的路由实现保持 fetch 风格。
     */
    handler: async (req, res) => {
      try {
        const request = await toFetchRequest(req)
        const url = new URL(request.url)
        await writeFetchResponse(res, await handle(request, url))
      } catch (error) {
        await writeFetchResponse(res, fail(`内部错误：${String(error?.message ?? error)}`, 500))
      }
    },
  }), 'ai-studio: routes')

  registerTools(ctx, store)

  // 轮询器：交给 ctx.effect 管生命周期，插件卸载即停止
  ctx.effect(() => {
    const handle = setInterval(() => {
      pollOnce(ctx, store).catch(() => { /* 轮询异常不能拖垮宿主 */ })
    }, POLL_INTERVAL_MS)
    handle.unref?.()
    return () => clearInterval(handle)
  }, 'ai-studio: poller')

  // 卸载/退出前把未落盘的改动写下去，并交还 storage 的单元。
  // close() 自己会先等排队的 KV 写入落地再关单元，所以这里不必 await
  // （disposer 能不能等 promise 是实现细节，不该依赖它）。
  ctx.effect(() => () => {
    store.flush()
    void store.close()
  }, 'ai-studio: flush store')

  ctx.logger?.info?.(`AI 创作台已就绪：数据目录 ${dataDir}（落点 ${store.mode}/${store.loadedFrom}，storage 探测 ${store.storageReason}${store.storageBackend ? ` via ${store.storageBackend}` : ''}），渠道 ${store.state.channels.length} 个，模型 ${store.state.models.length} 个`)
}
