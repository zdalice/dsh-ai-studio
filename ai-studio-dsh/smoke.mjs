// 离线冒烟：验证 index.js / client.js 对 lib 与运行环境的假设成立。
// 不需要 DSH 在跑就能跑：node smoke.mjs
import fs from 'node:fs'
import * as catalog from './lib/catalog.js'

const fails = []
const check = (name, cond, detail = '') => {
  if (!cond) fails.push(`${name} ${detail}`)
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

// 1. 模块
const modules = catalog.listModules()
check('listModules 非空', Array.isArray(modules) && modules.length > 0, `共 ${modules.length} 个`)
const imageModule = modules.find((m) => m.code === 'image')
check('含 image 模块', Boolean(imageModule), imageModule?.name)

// 2. 分类树（image 是三层）
const tree = catalog.getCategoryTree('image')
check('getCategoryTree 返回数组', Array.isArray(tree) && tree.length > 0, `一级 ${tree.length} 个`)
const level1 = tree[0]
check('一级节点有 id/name/slug/children', Boolean(level1.id && level1.name && level1.slug && Array.isArray(level1.children)))
const level2 = level1.children?.[0]
check('二级节点存在', Boolean(level2?.id), level2?.name)
const level3 = level2?.children?.[0]
check('三级节点存在（image 确实是三层）', Boolean(level3?.id), level3?.name)

// 3. 分类详情：index.js 依赖 detail.category.promptTemplate 与 detail.category.params
const leafId = level3?.id ?? level2?.id ?? level1.id
const detail = catalog.getCategoryDetail(leafId)
check('getCategoryDetail 能取回', Boolean(detail?.category), leafId)
check('detail.category 有 name', Boolean(detail?.category?.name), detail?.category?.name)
check('detail.category.promptTemplate 字段存在（可为 null）', 'promptTemplate' in (detail?.category ?? {}),
  JSON.stringify(detail?.category?.promptTemplate ?? null))
check('detail.category.params 是对象', detail?.category?.params !== undefined && typeof detail.category.params === 'object',
  JSON.stringify(detail?.category?.params ?? null))
check('detail.breadcrumb 是数组', Array.isArray(detail?.breadcrumb), JSON.stringify(detail?.breadcrumb))
check('detail.sizes 是数组', Array.isArray(detail?.sizes), `${detail?.sizes?.length} 个`)

// 4. 分类级尺寸：listSizesForScope 对分类 id 可用
const sizes = catalog.listSizesForScope('image', null)
check('listSizesForScope(image,null) 返回模块级尺寸', Array.isArray(sizes) && sizes.length > 0, `${sizes.length} 个`)
check('尺寸含 label 与宽高字段', Boolean(sizes[0]?.label) && 'width' in sizes[0] && 'height' in sizes[0],
  JSON.stringify(sizes[0]))

// 5. shop 场景：确认「商品主图」能被找到，且它的 promptTemplate 是插件要拼接的那段
const shop = catalog.findCategoryByName('image', '商品主图')
check('findCategoryByName 找到商品主图', Boolean(shop), shop?.id)
if (shop) {
  const d2 = catalog.getCategoryDetail(shop.id)
  check('商品主图的 promptSuffix 存在', Boolean(d2?.category?.promptTemplate || d2?.category?.params?.promptSuffix),
    `template=${JSON.stringify(d2?.category?.promptTemplate ?? null)} suffix=${JSON.stringify(d2?.category?.params?.promptSuffix ?? null)}`)
}

// 6. 所有分类 id 都能被 getCategoryDetail 找回（路由与工具会来回传这个 id）
let total = 0, missing = 0
const walk = (nodes) => {
  for (const n of nodes) {
    total++
    if (!catalog.getCategoryDetail(n.id)) missing++
    if (n.children?.length) walk(n.children)
  }
}
for (const m of modules) walk(catalog.getCategoryTree(m.code))
check('所有分类 id 都能取回详情', missing === 0, `共 ${total} 个，取不回 ${missing} 个`)

// 7. gateway 的导出是函数
const gw = await import('./lib/gateway.js')
check('gateway 导出 submitGeneration/queryGeneration/probeChannel',
  typeof gw.submitGeneration === 'function' && typeof gw.queryGeneration === 'function' && typeof gw.probeChannel === 'function')

// 8. Client 半边的静态自查：这三条是「上页面才发现」的典型坑，能在离线拦下来
const clientSrc = fs.readFileSync(new URL('./client.js', import.meta.url), 'utf8')

// 8a. 样式变量自洽。
//     面板现在是自己的蓝白调色板（--as-*，定义在 .as-root 上），所以检查两件事：
//       · 用到的每个 --as-* 都真的在调色板里定义过（写错名字不报错，只会静默失效）；
//       · 不再误用 --dsw-* 名字（那套令牌在这个 build 里只有 14 个，且面板已不用它）。
const definedVars = new Set([...clientSrc.matchAll(/(--as-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
const usedVars = [...new Set([...clientSrc.matchAll(/var\((--as-[a-z0-9-]+)\)/g)].map((m) => m[1]))]
const undefinedVars = usedVars.filter((name) => !definedVars.has(name))
check('用到的 --as-* 变量都在调色板里定义过', undefinedVars.length === 0,
  `定义 ${definedVars.size} 个，使用 ${usedVars.length} 个，未定义 ${JSON.stringify(undefinedVars)}`)

const strayDsw = [...new Set([...clientSrc.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0]))]
  .filter((token) => token !== '--dsw-alias-') // 文档注释里的通配写法
check('样式不再依赖 --dsw-* 令牌', strayDsw.length === 0, JSON.stringify(strayDsw))

// 深色必须覆盖浅色的每一个变量，否则切到深色会出现白底白字
const blockVars = (marker) => {
  const start = clientSrc.indexOf(marker)
  if (start < 0) return new Set()
  const end = clientSrc.indexOf('}', start)
  return new Set([...clientSrc.slice(start, end).matchAll(/(--as-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
}
const lightVars = blockVars("'.as-root{")
const darkVars = blockVars("'.as-root[data-scheme=\"dark\"]{")
const darkMissing = [...lightVars].filter((name) => !darkVars.has(name))
check('深色调色板覆盖了浅色的全部变量', lightVars.size > 0 && darkMissing.length === 0,
  `浅色 ${lightVars.size} 个、深色 ${darkVars.size} 个，深色缺 ${JSON.stringify(darkMissing)}`)

// 8b. 不许引 DSH 的 client 包，也不许往别人 DOM 上写节点
check('client.js 不引 @deepseek-ai/* client 包', !clientSrc.includes('@deepseek-ai/dsh-client'))
check('client.js 不往 document.body 追加节点',
  !/document\.body\.(append|insert|remove)/.test(clientSrc), '')
const requires = [...new Set([...clientSrc.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((m) => m[2]))]
check('client.js 只 require("react")', requires.length === 1 && requires[0] === 'react', JSON.stringify(requires))

// 8c. 词典键对齐：zh / en 一一对应，且代码里用到的 key 都存在
const keysOf = (name) => {
  const i = clientSrc.indexOf('const ' + name + ' = {')
  if (i < 0) return null
  const body = clientSrc.slice(i, clientSrc.indexOf('\n    }', i))
  return new Set([...body.matchAll(/^\s{6}([A-Za-z][A-Za-z0-9_]*):/gm)].map((m) => m[1]))
}
const zh = keysOf('DICT_ZH')
const en = keysOf('DICT_EN')
const onlyZh = [...zh].filter((k) => !en.has(k))
const onlyEn = [...en].filter((k) => !zh.has(k))
check('zh/en 词典键一一对应', onlyZh.length === 0 && onlyEn.length === 0,
  `zh=${zh.size} en=${en.size} onlyZh=${JSON.stringify(onlyZh)} onlyEn=${JSON.stringify(onlyEn)}`)
const usedKeys = new Set([...clientSrc.matchAll(/\bt\('([A-Za-z][A-Za-z0-9_]*)'/g)].map((m) => m[1]))
const missingKeys = [...usedKeys].filter((k) => !zh.has(k))
check('代码里用到的文案 key 都在词典里', missingKeys.length === 0, JSON.stringify(missingKeys))

// 8d. main 槽位的 key 必须与侧边栏 id 相同，否则点了侧栏不出面板
const mainKey = /name: 'main',\s*\n\s*key: '([^']+)'/.exec(clientSrc)?.[1]
const sidebarId = /name: 'sidebar\.panellist',\s*\n\s*id: '([^']+)'/.exec(clientSrc)?.[1]
check('main.key 与 sidebar.panellist.id 一致', Boolean(mainKey) && mainKey === sidebarId,
  `main=${mainKey} sidebar=${sidebarId}`)

// 8e. 「获取可用模型」按名字猜模块/类型：直接跑 client.js 里那份实现，不复制一份
const guessSrc = /function guessModelMeta\(code\) \{([\s\S]*?)\n    \}/.exec(clientSrc)?.[1]
check('能取到 guessModelMeta 实现', Boolean(guessSrc), '')
if (guessSrc) {
  // eslint-disable-next-line no-new-func
  const guess = new Function('code', guessSrc)
  const guessCases = [
    ['deepseek-flash', 'copy', 'text'],
    ['zhipu/glm-5.3', 'copy', 'text'],
    ['kimi/kimi-k3', 'copy', 'text'],
    ['qwen3.8-max', 'copy', 'text'],
    ['MiniMax-H3', 'video', 'video'],
    ['seedance2.0', 'video', 'video'],
    ['flux-1.1-pro', 'image', 'image'],
    ['some-unknown-model', 'copy', 'text'],
  ]
  const wrong = guessCases
    .map(([name, moduleCode, kind]) => ({ name, hit: guess(name), moduleCode, kind }))
    .filter((c) => c.hit.moduleCode !== c.moduleCode || c.hit.kind !== c.kind)
    .map((c) => `${c.name}→${c.hit.moduleCode}/${c.hit.kind}`)
  check('名字猜测符合预期（视频只在明确像视频时才猜）', wrong.length === 0, wrong.join('; '))
}

// 9. 存储快照选择：数据丢失这种 bug 不该靠重启去试，这里把规则单测掉
const { chooseSnapshot } = await import('./index.js')
const snap = (stamp, counts) => {
  const s = { version: 1, channels: Array(counts.channels ?? 0).fill({ id: 'c' }), models: Array(counts.models ?? 0).fill({ code: 'm' }), tasks: [], works: [], prefs: [], updatedAt: stamp }
  return s
}
// KV 时间戳更新但内容更少 = 半截快照，必须回退到文件
let pick = chooseSnapshot(snap('2026-12-14T08:27:25.229Z', { channels: 2, models: 5 }), snap('2026-12-14T05:59:28.304Z', { channels: 4, models: 14 }))
check('半截 KV 快照不会盖掉完整的文件快照', pick.from === 'file' && /kv-partial/.test(pick.reason),
  `${pick.from} ${pick.reason}`)
// KV 更新且不更少 → 用 KV
pick = chooseSnapshot(snap('2026-12-14T08:27:25.229Z', { channels: 4, models: 14 }), snap('2026-12-14T05:59:28.304Z', { channels: 4, models: 14 }))
check('KV 更新且内容不更少时用 KV', pick.from === 'kv', `${pick.from} ${pick.reason}`)
// 文件更新 → 用文件
pick = chooseSnapshot(snap('2026-12-14T05:00:00.000Z', { channels: 4 }), snap('2026-12-14T06:00:00.000Z', { channels: 4 }))
check('文件更新时用文件', pick.from === 'file', `${pick.from} ${pick.reason}`)
// 只有一侧
check('只有 KV 时用 KV', chooseSnapshot(snap('2026-01-01T00:00:00Z', { channels: 1 }), null).from === 'kv', '')
check('两边都空时是 empty', chooseSnapshot(null, null).from === 'empty', '')

console.log(`\n===== 合计失败 ${fails.length} 项 =====`)
if (fails.length) { for (const f of fails) console.log('  ' + f); process.exit(1) }
