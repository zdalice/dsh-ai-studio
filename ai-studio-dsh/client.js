/**
 * AI 创作台 · Client 半边（浏览器侧）
 *
 * 这里只做「界面」：模块/分类/尺寸浏览、表单、任务轮询、结果与作品库。
 * 真正的模型调用、渠道密钥、任务落库都在 Host 半边（index.js + lib/*）里，
 * 浏览器只跟同源的 /ai-studio/* 打交道，所以不需要 remote、也不碰任何密钥。
 *
 * 几个刻意的选择：
 * - React 从 DSH 的浏览器模块表取（require('react')），不引 CDN、不装第二份 React；
 * - 控件全部手写，不 require 任何 DSH client 包（那些包不在浏览器模块表里，引了会崩）；
 * - 配色是面板自己的蓝白调色板（`.as-root` 上的 --as-* 变量），不覆盖宿主令牌；
 *   深色跟随宿主的 colorScheme（见 apply 里的 theme 订阅与 data-scheme）；
 * - 分类树是递归渲染的，因为 image 模块有「AI 出图 → 电商平台 → 商品主图」三层，
 *   而其它模块只有两层，写死层数迟早会被后台新配的分类打破。
 */
window.__ModuleLoader__.load({
  id: '@local/ai-studio',
  factory(require) {
    // React 由浏览器模块表提供；不要 import、不要装包、不要引 CDN。
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useMemo = React.useMemo
    const useCallback = React.useCallback

    /** 全局唯一的 locale 命名空间；同一个 (ns, locale) 重复注册会抛错，所以名字要够独特 */
    const NS = 'aiStudio'
    /** Host 半边挂载的所有接口都在这个前缀下 */
    const API_BASE = '/ai-studio'
    /** 任务状态轮询间隔：3 秒，够快也不至于把接口打爆 */
    const POLL_INTERVAL_MS = 3000
    /** 创作描述上限：跟 Host 侧校验保持一致 */
    const PROMPT_MAX = 5000

    /* ================================================================ *
     * 词典
     * 必须内联在 client.js 里：locale/*.json 是给插件管理器读的展示元数据，
     * 不是运行时词典，浏览器侧拿不到它。
     * ================================================================ */

    const DICT_ZH = {
      panel: 'AI 创作台',
      subtitle: '挑模块、选尺寸，写下描述就能出图、出稿、出片',
      modules: '创作模块',
      categories: '分类',
      allCategories: '全部',
      sizes: '尺寸与比例',
      model: '模型',
      modelPlaceholder: '请选择模型',
      count: '生成数量',
      prompt: '创作描述',
      promptPlaceholder: '想做什么？越具体越好。比如：一只戴草帽的橘猫蹲在木窗台上，午后逆光，胶片质感',
      promptLimit: '最多 {max} 字',
      promptCounter: '{count} / {max}',
      generate: '开始生成',
      generating: '提交中…',
      generateBusy: '已有任务在生成，先取消或等它结束',
      cancelTask: '取消任务',
      canceling: '取消中…',
      task: '当前任务',
      taskProgress: '进度 {percent}%',
      statusPending: '排队中',
      statusRunning: '生成中',
      statusSucceeded: '已完成',
      statusFailed: '失败',
      statusCanceled: '已取消',
      result: '生成结果',
      resultEmpty: '结果会出现在这里',
      gallery: '作品库',
      galleryCount: '共 {count} 件',
      refresh: '刷新',
      retry: '重试',
      copy: '复制',
      copied: '已复制',
      copyFailed: '复制失败，请手动选中文本',
      preview: '看大图',
      close: '关闭',
      kindImage: '图片',
      kindVideo: '视频',
      kindText: '文案',
      loading: '加载中…',
      emptyModules: '还没有可用的创作模块',
      emptyModulesHint: '点右上角的「设置」配置上游渠道与模型，然后刷新',
      emptyTree: '这个模块还没有配置分类',
      emptySizes: '该分类没有预设尺寸，将按模型默认规格生成',
      emptyModels: '还没有配置模型渠道',
      emptyModelsHint: '点右上角的「设置」，添加一个上游聚合站渠道并启用模型',
      goToSettings: '去设置',
      unsupportedModule: '「{name}」这一版还生成不了，先选图片 / 文案 / 视频模块',
      unsupportedBadge: '暂不支持生成',
      emptyWorks: '作品库还是空的',
      emptyWorksHint: '生成成功的图片、文案和视频会出现在这里',
      download: '下载',
      saveToDisk: '保存到磁盘',
      saveShort: '保存',
      saving: '保存中…',
      savedTo: '已保存：{path}',
      copyPath: '复制路径',
      pathCopied: '路径已复制',
      saveOk: '已保存到 {path}',
      filterAll: '全部',
      filterLabel: '按类型筛选作品',
      promptRequired: '先写下你的创作描述',
      modelRequired: '先选一个模型',
      assetNoUrl: '这个产物没有可访问的地址',
      networkError: '网络异常，确认 Host 插件已启动后重试',
      badResponse: '服务返回了非 JSON 内容（HTTP {status}）',
      httpError: '请求失败（HTTP {status}）',
      generateFailed: '提交生成任务失败',
      listFailed: '加载失败',
      pollGaveUp: '任务长时间没有结束，已停止自动刷新；可在作品库里确认结果',
      endpointHint: '接口：{endpoint}',

      /* --- 设置视图：通用 --- */
      settings: '设置',
      backToStudio: '返回创作台',
      settingsSubtitle: '配置上游聚合站的 Base URL 与 API Key，并管理可用的模型',
      cancel: '取消',
      save: '保存',
      saving: '保存中…',
      deleteAction: '删除',
      deleteBusy: '删除中…',
      deleteConfirm: '确认删除？',
      deleteConfirmYes: '确认删除',
      actionsColumn: '操作',
      statusColumn: '状态',
      enabledLabel: '启用',
      enabledOn: '已启用',
      enabledOff: '已停用',

      /* --- 设置视图：渠道 --- */
      channels: '上游渠道',
      channelsHint: '上游聚合站；API Key 存在 DSH 凭证库，面板只显示掩码',
      channelAdd: '新增渠道',
      channelNew: '新建渠道',
      channelEdit: '编辑渠道',
      channelEditBtn: '编辑',
      channelName: '名称',
      channelProtocol: '协议',
      protocolOpenai: 'OpenAI 兼容',
      protocolGemini: 'Gemini',
      protocolCustom: '自定义',
      protocolMock: '本地自测（mock）',
      channelBaseUrl: 'Base URL',
      channelBaseUrlHint: '聚合站的接口根地址，例如 https://api.example.com/v1',
      channelApiKey: 'API Key',
      channelApiKeyHint: '留空则保持不变',
      channelApiKeyGlobal: 'API Key 由 DSH 凭证库保存',
      channelCredentialRef: '凭证引用（可选）',
      channelCredentialRefHint: '填一个 DSH 里已存在的凭证名（例如 CXTS2_API_KEY），这个渠道就用自己的那把钥匙；留空 = 用全局密钥',
      channelApiKeyCurrent: '当前密钥：{masked}',
      channelApiKeyNone: '未配置',
      channelApiKeyClear: '清空密钥',
      channelApiKeyClearOn: '已标记清空，保存后生效',
      channelApiKeyMissing: '还没有配置 API Key：需要密钥的渠道在配置前无法生成（免密钥的渠道不受影响）',
      channelModels: '模型名列表',
      channelModelsHint: '每行一个上游模型名；留空则作为兜底渠道',
      channelModelPlaceholder: '例如 zhipu/glm-5.3',
      channelModelAdd: '添加一行',
      channelModelRemove: '移除',
      channelTimeout: '超时（毫秒）',
      channelTimeoutHint: '毫秒，默认 300000',
      channelTimeoutInvalid: '超时必须是大于 0 的数字（毫秒）',
      channelNameRequired: '请填写渠道名称',
      channelBaseUrlRequired: '请填写 Base URL',
      channelMappingKept: '已有的 mapping（模型别名映射）会原样保留，不会被这次编辑清空',
      channelDeleteHint: '删除最后一个渠道时会一起清空已保存的上游密钥（所有渠道共用一把）',
      channelTest: '测试连接',
      channelTesting: '测试中…',
      channelTestHint: '测试使用已保存的配置与密钥，改动后请先保存再测试',
      channelTestOk: '测试成功',
      channelTestBad: '测试失败',
      channelTestModels: '上游返回 {count} 个模型',
      channelTestFill: '一键填入模型列表',
      channelSaved: '渠道已保存',
      channelDeleted: '渠道已删除',
      channelEmpty: '还没有配置任何上游渠道',
      channelEmptyHint: '没有可用渠道时，创作台提交不了任何生成任务',
      keyColumn: '密钥',
      channelKeyByRef: '此渠道用凭证引用 {ref}，密钥不在这里改',
      channelCredentialRefGlobal: '全局',

      /* --- 设置视图：获取可用模型 --- */
      probe: '获取可用模型',
      probing: '获取中…',
      probeHint: '向上游要一份模型名列表，顺便确认地址与密钥是否通',
      probeTitle: '可用模型（{count}）',
      probeEmpty: '上游没有返回模型列表（有些站点不提供模型列表接口）',
      probeNeedBaseUrl: '先填 Base URL 再获取',
      probeAll: '全选',
      probeNone: '全不选',
      probeImport: '导入选中（{count}）',
      probeImporting: '导入中…',
      probeExisting: '已存在',
      probeGuessHint: '模块与类型是按模型名猜的，导入前请按上游文档核对；视频模型还要求上游提供草稿接口，本版可能报错',
      probeImported: '已导入 {count} 个模型',
      probeImportFailed: '导入失败',
      probeSelectedAll: '已选中 {count} 个',
      probeAllExisting: '这些模型都已经添加过了',
      probeNeedSave: '渠道还没保存：先「保存」，导入的模型才能挂到这个渠道上',

      /* --- 设置视图：模型 --- */
      modelsManage: '模型管理',
      modelsHint: 'code 要与上游模型名逐字一致',
      modelAdd: '新增模型',
      modelNew: '新建模型',
      modelEdit: '编辑模型',
      modelEditBtn: '编辑',
      modelCode: '模型 code',
      modelCodeHint: '要和上游真实模型名逐字一致，可以包含斜杠，例如 zhipu/glm-5.3',
      modelCodeLocked: 'code 是主键，编辑时不能改名；要换名请删除后新建',
      modelCodeRequired: '请填写模型 code',
      modelCodePlaceholder: 'zhipu/glm-5.3',
      modelDisplayName: '显示名',
      modelModule: '所属模块',
      modelModuleRequired: '请选择所属模块',
      modelModulePlaceholder: '请选择模块',
      modelKind: '类型',
      modelKindRequired: '请选择类型',
      modelChannel: '绑定渠道',
      modelChannelAuto: '按模型名自动路由',
      modelChannelHint: '留空 = 按模型名自动路由（先精确匹配，再退回兜底渠道）',
      modelCapabilities: '能力参数（capabilities）',
      modelCapabilitiesHint: 'JSON：maxCount / sizes 等，留空即 {}',
      modelCapabilitiesInvalid: 'capabilities 必须是合法的 JSON 对象',
      modelCapabilitiesPlaceholder: '{"maxCount":4,"sizes":["1024x1024"],"durations":[5]}',
      modelCreditCost: '计费点数',
      modelCreditUnit: '计费单位',
      modelCreditUnitPlaceholder: 'per_call',
      modelCreditColumn: '计费',
      modelSaved: '模型已保存',
      modelSavedHidden: '模型已保存，但它处于停用状态，Host 的列表接口没有返回它',
      modelDeleted: '模型已删除',
      modelsEmpty: '还没有配置任何模型',
      modelsEmptyHint: '先添加渠道，再添加模型，创作台才能提交生成',
    }

    const DICT_EN = {
      panel: 'AI Studio',
      subtitle: 'Pick a module and a size, describe it, and get images, copy or video',
      modules: 'Modules',
      categories: 'Categories',
      allCategories: 'All',
      sizes: 'Size & ratio',
      model: 'Model',
      modelPlaceholder: 'Choose a model',
      count: 'Count',
      prompt: 'Prompt',
      promptPlaceholder: 'What do you want? The more specific the better. E.g. an orange cat in a straw hat on a wooden windowsill, backlit afternoon, film look',
      promptLimit: 'Up to {max} characters',
      promptCounter: '{count} / {max}',
      generate: 'Generate',
      generating: 'Submitting…',
      generateBusy: 'A task is already running — cancel it or wait',
      cancelTask: 'Cancel task',
      canceling: 'Cancelling…',
      task: 'Current task',
      taskProgress: '{percent}% done',
      statusPending: 'Queued',
      statusRunning: 'Running',
      statusSucceeded: 'Succeeded',
      statusFailed: 'Failed',
      statusCanceled: 'Canceled',
      result: 'Result',
      resultEmpty: 'The result will show up here',
      gallery: 'Library',
      galleryCount: '{count} items',
      refresh: 'Refresh',
      retry: 'Retry',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed, please select the text manually',
      preview: 'View',
      close: 'Close',
      kindImage: 'Image',
      kindVideo: 'Video',
      kindText: 'Copy',
      loading: 'Loading…',
      emptyModules: 'No creative modules yet',
      emptyModulesHint: 'Open Settings (top right) to configure an upstream channel and models, then refresh',
      emptyTree: 'This module has no categories yet',
      emptySizes: 'No preset size for this category; the model default will be used',
      emptyModels: 'No model channel configured yet',
      emptyModelsHint: 'Open Settings (top right), add an upstream gateway channel and enable a model',
      goToSettings: 'Open settings',
      unsupportedModule: '“{name}” cannot generate yet — pick the image, copy or video module',
      unsupportedBadge: 'Generation not supported yet',
      emptyWorks: 'The library is empty',
      emptyWorksHint: 'Images, copy and video you generate will appear here',
      download: 'Download',
      saveToDisk: 'Save to disk',
      saveShort: 'Save',
      saving: 'Saving…',
      savedTo: 'Saved: {path}',
      copyPath: 'Copy path',
      pathCopied: 'Path copied',
      saveOk: 'Saved to {path}',
      filterAll: 'All',
      filterLabel: 'Filter works by type',
      promptRequired: 'Write your prompt first',
      modelRequired: 'Choose a model first',
      assetNoUrl: 'This asset has no accessible URL',
      networkError: 'Network error — make sure the Host plugin is running',
      badResponse: 'The service returned non-JSON content (HTTP {status})',
      httpError: 'Request failed (HTTP {status})',
      generateFailed: 'Failed to submit the generation task',
      listFailed: 'Failed to load',
      pollGaveUp: 'The task did not finish for a long time; auto-refresh stopped — check the library for the result',
      endpointHint: 'Endpoint: {endpoint}',

      /* --- Settings view: shared --- */
      settings: 'Settings',
      backToStudio: 'Back to studio',
      settingsSubtitle: 'Configure the upstream gateway Base URL and API key, and manage available models',
      cancel: 'Cancel',
      save: 'Save',
      saving: 'Saving…',
      deleteAction: 'Delete',
      deleteBusy: 'Deleting…',
      deleteConfirm: 'Delete this?',
      deleteConfirmYes: 'Confirm delete',
      actionsColumn: 'Actions',
      statusColumn: 'Status',
      enabledLabel: 'Enabled',
      enabledOn: 'Enabled',
      enabledOff: 'Disabled',

      /* --- Settings view: channels --- */
      channels: 'Upstream channels',
      channelsHint: 'Upstream gateway; the key lives in DSH credentials, only a mask is shown',
      channelAdd: 'Add channel',
      channelNew: 'New channel',
      channelEdit: 'Edit channel',
      channelEditBtn: 'Edit',
      channelName: 'Name',
      channelProtocol: 'Protocol',
      protocolOpenai: 'OpenAI compatible',
      protocolGemini: 'Gemini',
      protocolCustom: 'Custom',
      protocolMock: 'Local self-test (mock)',
      channelBaseUrl: 'Base URL',
      channelBaseUrlHint: 'Root URL of the gateway, e.g. https://api.example.com/v1',
      channelApiKey: 'API Key',
      channelApiKeyHint: 'Leave blank to keep the current key',
      channelApiKeyGlobal: 'The key is stored by DSH credentials',
      channelCredentialRef: 'Credential ref (optional)',
      channelCredentialRefHint: 'An existing DSH credential name (e.g. CXTS2_API_KEY); this channel then uses its own key. Empty = the global key',
      channelApiKeyCurrent: 'Current key: {masked}',
      channelApiKeyNone: 'Not configured',
      channelApiKeyClear: 'Clear key',
      channelApiKeyClearOn: 'Marked for clearing, takes effect on save',
      channelApiKeyMissing: 'No API key configured yet; any channel except mock cannot generate until a key is set',
      channelModels: 'Model names',
      channelModelsHint: 'One upstream model name per line; empty makes this the fallback',
      channelModelPlaceholder: 'e.g. zhipu/glm-5.3',
      channelModelAdd: 'Add row',
      channelModelRemove: 'Remove',
      channelTimeout: 'Timeout (ms)',
      channelTimeoutHint: 'Milliseconds, default 300000',
      channelTimeoutInvalid: 'Timeout must be a number greater than 0 (milliseconds)',
      channelNameRequired: 'Enter a channel name',
      channelBaseUrlRequired: 'Enter the Base URL',
      channelMappingKept: 'An existing mapping (model alias map) is carried through unchanged and is not wiped by this edit',
      channelDeleteHint: 'Deleting the last channel also clears the saved upstream key (all channels share one)',
      channelTest: 'Test connection',
      channelTesting: 'Testing…',
      channelTestHint: 'The test uses the saved configuration and key; save your edits before testing',
      channelTestOk: 'Test succeeded',
      channelTestBad: 'Test failed',
      channelTestModels: 'Upstream returned {count} models',
      channelTestFill: 'Fill model list',
      channelSaved: 'Channel saved',
      channelDeleted: 'Channel deleted',
      channelEmpty: 'No upstream channel configured yet',
      channelEmptyHint: 'Without a usable channel, the studio cannot submit any generation task',
      keyColumn: 'Key',
      channelKeyByRef: 'This channel uses credential ref {ref}; the key is not edited here',
      channelCredentialRefGlobal: 'global',

      /* --- Settings view: fetch available models --- */
      probe: 'Fetch available models',
      probing: 'Fetching…',
      probeHint: 'Ask the upstream for its model list and confirm the URL and key work',
      probeTitle: 'Available models ({count})',
      probeEmpty: 'The upstream returned no model list (some gateways do not expose one)',
      probeNeedBaseUrl: 'Fill in the Base URL first',
      probeAll: 'Select all',
      probeNone: 'Select none',
      probeImport: 'Import selected ({count})',
      probeImporting: 'Importing…',
      probeExisting: 'already added',
      probeGuessHint: 'Module and kind are guessed from the model name — check them against the upstream docs; video models also need a draft API and may fail in this version',
      probeImported: 'Imported {count} models',
      probeImportFailed: 'Import failed',
      probeSelectedAll: '{count} selected',
      probeAllExisting: 'All of these are already added',
      probeNeedSave: 'The channel is not saved yet — save it first so the imported models can attach to it',

      /* --- Settings view: models --- */
      modelsManage: 'Model management',
      modelsHint: 'The code must match the upstream model name exactly',
      modelAdd: 'Add model',
      modelNew: 'New model',
      modelEdit: 'Edit model',
      modelEditBtn: 'Edit',
      modelCode: 'Model code',
      modelCodeHint: 'Must match the upstream model name character for character; slashes are allowed, e.g. zhipu/glm-5.3',
      modelCodeLocked: 'The code is the primary key and cannot be renamed; delete and re-add to change it',
      modelCodeRequired: 'Enter the model code',
      modelCodePlaceholder: 'zhipu/glm-5.3',
      modelDisplayName: 'Display name',
      modelModule: 'Module',
      modelModuleRequired: 'Pick a module',
      modelModulePlaceholder: 'Choose a module',
      modelKind: 'Kind',
      modelKindRequired: 'Pick a kind',
      modelChannel: 'Bound channel',
      modelChannelAuto: 'Auto-route by model name',
      modelChannelHint: 'Empty = auto-route (exact match first, then the fallback channel)',
      modelCapabilities: 'Capabilities',
      modelCapabilitiesHint: 'JSON: maxCount / sizes etc.; empty means {}',
      modelCapabilitiesInvalid: 'capabilities must be a valid JSON object',
      modelCapabilitiesPlaceholder: '{"maxCount":4,"sizes":["1024x1024"],"durations":[5]}',
      modelCreditCost: 'Credit cost',
      modelCreditUnit: 'Credit unit',
      modelCreditUnitPlaceholder: 'per_call',
      modelCreditColumn: 'Credits',
      modelSaved: 'Model saved',
      modelSavedHidden: 'Model saved, but it is disabled, so the Host list endpoint did not return it',
      modelDeleted: 'Model deleted',
      modelsEmpty: 'No model configured yet',
      modelsEmptyHint: 'Add a channel first, then a model, so the studio can submit generations',
    }

    /* ================================================================ *
     * 小工具
     * ================================================================ */

    /** 把 {name} 占位替换成实参；t 由框架注入，这里只做纯字符串处理 */
    function format(template, params) {
      let out = template === undefined || template === null ? '' : String(template)
      if (!params) return out
      Object.keys(params).forEach((key) => {
        out = out.split('{' + key + '}').join(String(params[key]))
      })
      return out
    }

    /** 用词典造一个 t：组件里拿不到框架注入的 t 时兜底，保证不白屏 */
    function makeT(dict) {
      return (key, params) => format(dict[key] === undefined ? key : dict[key], params)
    }

    const fallbackT = makeT(DICT_ZH)

    function pickT(props) {
      return props && typeof props.t === 'function' ? props.t : fallbackT
    }

    /**
     * 带 code 的错误：信息本身要跟随语言，所以抛出的是「词典 key + 参数」，
     * 由组件用 t 翻译；服务端返回的原文则作为 detail 原样展示。
     */
    function apiError(code, params, detail) {
      const error = new Error(detail || code)
      error.code = code
      error.params = params || null
      if (detail) error.detail = detail
      return error
    }

    function describe(error, t) {
      if (!error) return ''
      if (error.code && (DICT_ZH[error.code] || DICT_EN[error.code])) {
        const text = t(error.code, error.params)
        return error.detail ? text + '：' + error.detail : text
      }
      if (error.message) return String(error.message)
      return String(error)
    }

    /** 列表接口统一返回 { items: [...] }，这里容错：不是数组就当空 */
    function listOf(data) {
      return data && Array.isArray(data.items) ? data.items : []
    }

    /* ---------------- 本地偏好（记住上次的选择） ----------------
     * 权威值是 **Host** 的 `/ai-studio/prefs`：跟着插件数据走，换浏览器、隐私模式都不丢。
     * localStorage 只是首屏缓存——面板刚打开时先拿它秒回上次的选择，
     * 等 `/prefs` 回来再以服务端值纠正。两边都失败也只是「没记住」，不影响使用。
     */
    const PREF_PREFIX = 'ai-studio:'

    function readPref(key) {
      try {
        const value = window.localStorage.getItem(PREF_PREFIX + key)
        return typeof value === 'string' ? value : ''
      } catch {
        return ''
      }
    }

    function writePref(key, value) {
      try {
        if (value) window.localStorage.setItem(PREF_PREFIX + key, String(value))
        else window.localStorage.removeItem(PREF_PREFIX + key)
      } catch { /* 存不下就算了，服务端还有一份 */ }
    }

    /**
     * 所有 fetch 都走这里，一次处理三种坏情况：
     * 网络断了（fetch reject）、HTTP 非 200、返回体不是 JSON。
     */
    async function apiRequest(pathname, options) {
      const opts = options || {}
      const init = { method: opts.method || 'GET', headers: { Accept: 'application/json' } }
      if (opts.body !== undefined) {
        init.method = opts.method || 'POST'
        init.headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(opts.body)
      }

      let response
      try {
        response = await fetch(API_BASE + pathname, init)
      } catch (cause) {
        throw apiError('networkError', null, cause && cause.message ? cause.message : undefined)
      }

      let text = ''
      try {
        text = await response.text()
      } catch (cause) {
        text = ''
      }

      let data
      if (text) {
        try {
          data = JSON.parse(text)
        } catch (cause) {
          data = undefined // 网关错误页之类的 HTML
        }
      }

      if (!response.ok) {
        const detail = data && typeof data.error === 'string' ? data.error : undefined
        const error = apiError('httpError', { status: response.status }, detail)
        // 4xx 的响应体里可能带着 taskId（Host 会把失败的任务记下来再报错），
        // 面板需要它才能把那张失败卡片显示出来，所以整份 body 挂在错误上
        error.body = data && typeof data === 'object' ? data : null
        throw error
      }
      if (data === undefined) throw apiError('badResponse', { status: response.status })
      return data
    }

    /**
     * 尺寸预设 → 接口 params。刻意按「预设里有什么字段」判断模块类型，
     * 而不是拿模块 code 去 if/else：后台随时可能加模块，code 靠不住。
     * 有像素或时长 = 图片/视频；只有 tier（short/standard/long）= 文案篇幅。
     */
    /**
     * 文案三档的 token 上限。
     *
     * 这是**上限**而不是目标长度：普通模型写够就停，所以放宽上限不会让它啰嗦。
     * 但推理型模型（正文在 reasoning_content 里那种）会先花掉一大截预算做推理，
     * 上限太小就会出现「正文是空的、finish_reason=length」。
     * 早先的 800 就是这么把「短文案」变成必然失败的。
     */
    const COPY_TOKENS_BY_TIER = { short: 2000, standard: 4000, long: 8000 }

    function buildParams(size, count) {
      if (!size) return undefined
      const hasPixels = typeof size.width === 'number' || typeof size.height === 'number'
      const isVideo = typeof size.durationSec === 'number'

      if (!hasPixels && !isVideo) {
        const tier = typeof size.tier === 'string' ? size.tier : ''
        return COPY_TOKENS_BY_TIER[tier] ? { maxTokens: COPY_TOKENS_BY_TIER[tier] } : undefined
      }

      const params = {}
      if (typeof size.width === 'number') params.width = size.width
      if (typeof size.height === 'number') params.height = size.height
      if (hasPixels) params.count = count
      if (isVideo) params.durationSec = size.durationSec
      if (typeof size.aspectRatio === 'string' && size.aspectRatio) params.aspectRatio = size.aspectRatio
      // video 的 tier 是 360p/720p/1080p；image 的 tier 是「通用方图」这种给人看的标签，不能当分辨率
      if (isVideo && typeof size.tier === 'string' && size.tier) params.resolution = size.tier
      return params
    }

    /** 进度条百分比：接口没写清 progress 是 0~1 还是 0~100，两种都兼容 */
    function progressPercent(task) {
      if (!task) return 0
      if (task.status === 'succeeded') return 100
      const raw = Number(task.progress)
      if (!isFinite(raw) || raw <= 0) return 0
      const percent = raw <= 1 ? raw * 100 : raw
      return Math.max(0, Math.min(100, Math.round(percent)))
    }

    function statusKeyOf(status) {
      if (status === 'pending') return 'statusPending'
      if (status === 'succeeded') return 'statusSucceeded'
      if (status === 'failed') return 'statusFailed'
      if (status === 'canceled') return 'statusCanceled'
      return 'statusRunning'
    }

    function isTaskActive(task) {
      return !!task && (task.status === 'pending' || task.status === 'running')
    }

    function formatTime(value) {
      if (!value) return ''
      const date = new Date(value)
      if (isNaN(date.getTime())) return ''
      const pad = (n) => (n < 10 ? '0' + n : String(n))
      return (
        date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
        ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
      )
    }

    /** 在任意深度的分类树里按 id 找节点（递归，不假设层数） */
    function findNode(items, id) {
      if (!Array.isArray(items) || !id) return null
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (!item) continue
        if (item.id === id) return item
        const hit = findNode(item.children, id)
        if (hit) return hit
      }
      return null
    }

    /** 选中面板的接口前缀，出错时直接显示出来，省得对着空页面猜 */
    function endpointOf(apiBase, suffix) {
      return (apiBase || API_BASE) + suffix
    }

    /** 复制文本：优先用剪贴板 API，被拒（非 https / 无权限）时退回 execCommand */
    function copyToClipboard(text, host) {
      const value = text === undefined || text === null ? '' : String(text)
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          return navigator.clipboard.writeText(value).then(
            () => true,
            () => legacyCopy(value, host)
          )
        }
      } catch (cause) {
        // 继续走兜底路径
      }
      return Promise.resolve(legacyCopy(value, host))
    }

    /**
     * 兜底复制：`navigator.clipboard` 不可用时用一次性 textarea + execCommand。
     *
     * 这个 textarea **临时挂在面板自己的根节点下**，不挂 document.body：
     * 往别人（宿主）的 DOM 上追加节点是插件不该做的事，而且这里本来就有现成的容器。
     */
    function legacyCopy(value, host) {
      try {
        if (typeof document === 'undefined') return false
        const parent = host && host.appendChild ? host : null
        if (!parent) return false
        const area = document.createElement('textarea')
        area.value = value
        area.setAttribute('readonly', 'readonly')
        area.setAttribute('aria-hidden', 'true')
        area.style.position = 'absolute'
        area.style.left = '-9999px'
        area.style.top = '0'
        parent.appendChild(area)
        area.select()
        const ok = document.execCommand ? document.execCommand('copy') : false
        parent.removeChild(area)
        return !!ok
      } catch (cause) {
        return false
      }
    }

    /* ================================================================ *
     * 设置视图的小工具
     *
     * 这一块只跟 /ai-studio/channels 与 /ai-studio/models 打交道，
     * 有两处接口语义必须在代码里显式照顾，不能靠「字段没填就不发」的直觉：
     * 1) POST /channels 的 apiKey：undefined = 不改动，'' = 清空，其它 = 覆盖。
     *    所以「用户没输入密钥」时，apiKey 这个键根本不能出现在请求体里。
     * 2) POST /channels 的 mapping / POST /models 的 creditCost 等字段，
     *    Host 侧在缺字段时会写成默认值（{} 与 0），等于把已有配置清空，
     *    因此编辑时要把原值原样带回请求体。
     * ================================================================ */

    /** 协议与类型的候选值：下拉框和显示都从这里来 */
    const PROTOCOLS = ['openai', 'gemini', 'custom', 'mock']
    const KINDS = ['image', 'text', 'video']

    /** 值 → 词典 key；识别不了的值原样显示，后台加协议也不会露出空白 */
    const PROTOCOL_LABEL_KEYS = {
      openai: 'protocolOpenai',
      gemini: 'protocolGemini',
      custom: 'protocolCustom',
      mock: 'protocolMock',
    }

    const KIND_LABEL_KEYS = { image: 'kindImage', text: 'kindText', video: 'kindVideo' }

    function protocolLabel(t, value) {
      const key = PROTOCOL_LABEL_KEYS[value]
      return key ? t(key) : textOf(value)
    }

    function kindLabel(t, value) {
      const key = KIND_LABEL_KEYS[value]
      return key ? t(key) : textOf(value)
    }

    function textOf(value) {
      return value === undefined || value === null ? '' : String(value)
    }

    /** 超时默认值：跟 Host 侧的 300_000 保持一致 */
    const DEFAULT_TIMEOUT_MS = 300000

    /** 新增渠道时的空表单；id 为空即「新增」 */
    function emptyChannelForm() {
      return {
        id: '',
        name: '',
        protocol: 'openai',
        baseUrl: '',
        apiKey: '',
        models: [''],
        enabled: true,
        timeoutMs: String(DEFAULT_TIMEOUT_MS),
        mapping: null,
        apiKeyMasked: '',
        // 留空 = 用全局那把钥匙；填了就是「这个渠道用这个凭证引用」
        credentialRef: '',
        clearKey: false,
      }
    }

    /**
     * 已有渠道 → 表单。apiKey 永远是空字符串：这是「留空 = 保持不变」的载体，
     * 明文密钥从不回显，只把掩码带进来给提示文案用。
     */
    function channelFormOf(channel) {
      const item = channel || {}
      return {
        id: textOf(item.id),
        name: textOf(item.name),
        protocol: textOf(item.protocol) || 'openai',
        baseUrl: textOf(item.baseUrl),
        apiKey: '',
        models: Array.isArray(item.models) && item.models.length > 0 ? item.models.map(textOf) : [''],
        enabled: item.enabled !== false,
        timeoutMs: String(
          typeof item.timeoutMs === 'number' && item.timeoutMs > 0 ? item.timeoutMs : DEFAULT_TIMEOUT_MS
        ),
        // 原样带回：Host 的 POST 缺 mapping 时会写成 {}，那就把已有别名映射清空了
        mapping: item.mapping && typeof item.mapping === 'object' ? item.mapping : {},
        apiKeyMasked: textOf(item.apiKeyMasked),
        credentialRef: textOf(item.credentialRef),
        clearKey: false,
      }
    }

    function emptyModelForm(moduleCode) {
      return {
        code: '',
        displayName: '',
        moduleCode: textOf(moduleCode),
        kind: 'image',
        channelId: '',
        enabled: true,
        capabilitiesText: '',
        creditCost: '',
        creditUnit: 'per_call',
      }
    }

    /** 已有模型 → 表单；capabilities 用格式化 JSON 文本回填，方便直接改 */
    function modelFormOf(model) {
      const item = model || {}
      const caps = item.capabilities && typeof item.capabilities === 'object' ? item.capabilities : null
      return {
        code: textOf(item.code),
        displayName: textOf(item.displayName),
        moduleCode: textOf(item.moduleCode),
        kind: textOf(item.kind) || 'image',
        channelId: textOf(item.channelId),
        enabled: item.enabled !== false,
        capabilitiesText: caps && Object.keys(caps).length > 0 ? JSON.stringify(caps, null, 2) : '',
        creditCost: item.creditCost === undefined || item.creditCost === null ? '' : textOf(item.creditCost),
        creditUnit: textOf(item.creditUnit) || 'per_call',
      }
    }

    /**
     * capabilities 文本域 → 对象。
     * 返回 { value } 或 { error }：error 是 JSON 语法细节（可能为空串，代表「不是对象」），
     * 展示文案统一由调用方用词典翻译。
     */
    function parseCapabilities(text) {
      const raw = textOf(text).trim()
      if (!raw) return { value: {} }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch (cause) {
        return { error: cause && cause.message ? String(cause.message) : '' }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '' }
      return { value: parsed }
    }

    /** 渠道下拉的显示名：优先 name，退回 id */
    function channelNameOf(items, channelId) {
      const id = textOf(channelId)
      if (!id) return ''
      const hit = (Array.isArray(items) ? items : []).filter((item) => item && textOf(item.id) === id)[0]
      return hit ? textOf(hit.name) || id : id
    }

    function moduleNameOf(items, moduleCode) {
      const code = textOf(moduleCode)
      if (!code) return ''
      const hit = (Array.isArray(items) ? items : []).filter((item) => item && textOf(item.code) === code)[0]
      return hit ? textOf(hit.name) || code : code
    }

    /* ================================================================ *
     * 样式：只用主题令牌，卸载即随 <style> 一起消失
     *
     * 令牌白名单＝实时 `Theme.listTokens` 返回的那一组，别自己造名字：
     *   bg-base / bg-layer-1 / bg-layer-2 / bg-overlay
     *   border-l1 / border-l2 / brand-primary
     *   label-primary / label-secondary
     *   state-error-primary / state-idle-primary / state-success-primary /
     *   state-warn-primary / specific-sidebar-fill
     * 两条实测出来的坑（值是从这个 build 的 alias 层里读出来的）：
     *   1) bg-base / bg-layer-1 / bg-layer-2 指向**同一个**静态色（浅色下都是 #fff），
     *      所以「抬高一层」在这个主题里不成立：要区分面只能靠 border-l2 或 bg-overlay。
     *   2) border-l1 是 4% 黑，当悬停底色/进度槽/分隔线在白底上等于看不见；
     *      这些位置一律用 border-l2（10%）或 bg-overlay（#e9ecf2）。
     * 没有「tertiary 文字」这类令牌，需要更弱的层级就用字号和 label-secondary，
     * 不要用 opacity 压暗正文（会把 5.9:1 压到 AA 以下）。
     * 写进白名单之外的名字不会报错，只会被浏览器丢掉，表现为样式静默失效。
     * ================================================================ */

    const CSS = [
      /*
       * 蓝白配色：面板自己的一套调色板（`--as-*`），只在 `.as-root` 作用域生效，
       * 不去覆盖宿主的主题令牌（那会影响整个 DSH）。
       * 深色跟随宿主：apply 里读 ctx.theme 的 colorScheme 并订阅 theme/change，
       * 结果写到根节点的 data-scheme 上，下面两组变量各管一种。
       */
      '.as-root{--as-brand:#2563eb;--as-brand-strong:#1d4ed8;--as-brand-soft:#eff6ff;--as-brand-ring:rgba(37,99,235,.35);--as-surface:#ffffff;--as-surface-2:#f7faff;--as-surface-3:#eef4ff;--as-overlay:#e6efff;--as-line:#e3ebf7;--as-line-strong:#c8d8ef;--as-text:#0f1c33;--as-text-2:#5a6b85;--as-danger:#dc2626;--as-success:#0f766e;--as-shadow:0 1px 2px rgba(15,28,51,.06),0 8px 24px -12px rgba(37,99,235,.25);'
        + 'position:relative;display:flex;flex-direction:column;gap:12px;height:100%;min-height:360px;padding:16px;box-sizing:border-box;font-size:13px;line-height:1.6;color:var(--as-text);background:var(--as-surface)}',
      '.as-root[data-scheme="dark"]{--as-brand:#60a5fa;--as-brand-strong:#93c5fd;--as-brand-soft:#12233d;--as-brand-ring:rgba(96,165,250,.4);--as-surface:#0b1220;--as-surface-2:#111a2b;--as-surface-3:#16223a;--as-overlay:#1b2a45;--as-line:#22304a;--as-line-strong:#33456a;--as-text:#e6edf8;--as-text-2:#9db0cc;--as-danger:#f87171;--as-success:#34d399;--as-shadow:0 1px 2px rgba(0,0,0,.4),0 8px 24px -12px rgba(0,0,0,.6)}',
      '.as-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}',
      '.as-title{margin:0;font-size:16px;font-weight:600;color:var(--as-text)}',
      '.as-subtitle{margin:2px 0 0;font-size:12px;color:var(--as-text-2)}',
      '.as-body{display:flex;flex:1 1 auto;min-height:0;gap:12px}',
      '.as-side{flex:0 0 252px;min-width:0;display:flex;flex-direction:column;gap:14px;padding:12px;overflow:auto;background:var(--as-surface-2);border:1px solid var(--as-line-strong);border-radius:10px}',
      '.as-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:12px;padding:12px;overflow:auto;background:var(--as-surface-2);border:1px solid var(--as-line-strong);border-radius:10px}',
      // 窄窗口把左右两栏摞起来，而不是把右栏挤成一条
      '@media (max-width:820px){.as-body{flex-direction:column}.as-side{flex:0 0 auto}}',
      '.as-block{display:flex;flex-direction:column;gap:8px}',
      '.as-block-title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:600;color:var(--as-text-2)}',
      '.as-hint{font-size:12px;color:var(--as-text-2)}',
      '.as-seg{display:flex;flex-wrap:wrap;gap:6px}',
      '.as-seg-btn{padding:4px 10px;font:inherit;font-size:12px;border-radius:999px;border:1px solid var(--as-line-strong);background:transparent;color:var(--as-text-2);cursor:pointer}',
      // 悬停底色用 border-l2（10% 黑）；border-l1 只有 4%，在白底上等于看不见
      '.as-seg-btn:hover{background:var(--as-line-strong);color:var(--as-text)}',
      '.as-seg-btn.is-active{background:var(--as-brand);border-color:var(--as-brand);color:var(--as-surface)}',
      '.as-seg-btn.is-unsupported{opacity:.6}',
      '.as-seg-tag{margin-left:6px;font-size:10px}',
      '.as-tree{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:1px}',
      '.as-tree-child{margin-left:10px;padding-left:8px;border-left:1px solid var(--as-line-strong)}',
      '.as-tree-btn{display:flex;align-items:center;gap:6px;width:100%;padding:3px 6px;font:inherit;font-size:12px;text-align:left;border:0;border-radius:6px;background:transparent;color:var(--as-text-2);cursor:pointer}',
      '.as-tree-btn:hover{background:var(--as-line-strong);color:var(--as-text)}',
      // bg-base / bg-layer-1 / bg-layer-2 在这个主题里是同一个静态色（#fff），
      // 用 bg-layer-2 做选中底色等于没做；bg-overlay（#e9ecf2）才是真正另一个色
      '.as-tree-btn.is-active{background:var(--as-overlay);color:var(--as-text);font-weight:600}',
      '.as-tree-dot{flex:0 0 auto;width:4px;height:4px;border-radius:50%;background:var(--as-text-2);opacity:.55}',
      '.as-tree-btn.is-active .as-tree-dot{background:var(--as-brand);opacity:1}',
      '.as-chips{display:flex;flex-wrap:wrap;gap:6px}',
      '.as-chip{padding:4px 8px;font:inherit;font-size:12px;text-align:left;border:1px solid var(--as-line-strong);border-radius:8px;background:transparent;color:var(--as-text-2);cursor:pointer}',
      '.as-chip:hover{background:var(--as-line-strong)}',
      '.as-chip.is-active{background:var(--as-overlay);border-color:var(--as-brand);color:var(--as-text);box-shadow:inset 0 0 0 1px var(--as-brand)}',
      '.as-chip small{display:block;font-size:10px;color:var(--as-text-2)}',
      '.as-row{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap}',
      '.as-field{display:flex;flex-direction:column;gap:2px;flex:1 1 180px;min-width:0}',
      '.as-label{font-size:12px;color:var(--as-text-2)}',
      '.as-select,.as-input,.as-textarea{width:100%;box-sizing:border-box;font:inherit;font-size:13px;color:var(--as-text);background:var(--as-surface-3);border:1px solid var(--as-line-strong);border-radius:8px;padding:6px 8px}',
      '.as-input:disabled{opacity:.6;cursor:not-allowed}',
      '.as-textarea{min-height:104px;resize:vertical;line-height:1.6}',
      '.as-textarea::placeholder,.as-input::placeholder{color:var(--as-text-2);opacity:.7}',
      '.as-select:focus-visible,.as-input:focus-visible,.as-textarea:focus-visible,.as-check input:focus-visible,.as-seg-btn:focus-visible,.as-chip:focus-visible,.as-tree-btn:focus-visible,.as-primary:focus-visible,.as-ghost:focus-visible,.as-danger:focus-visible,.as-copy:focus-visible,.as-work:focus-visible{outline:2px solid var(--as-brand);outline-offset:1px}',
      '.as-primary{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 18px;font:inherit;font-size:13px;font-weight:600;border:0;border-radius:8px;color:var(--as-surface);background:var(--as-brand);cursor:pointer}',
      '.as-primary:hover:not(:disabled){background:var(--as-brand);opacity:.88}',
      '.as-primary:disabled{opacity:.5;cursor:not-allowed}',
      '.as-ghost{padding:4px 10px;font:inherit;font-size:12px;border:1px solid var(--as-line-strong);border-radius:8px;background:transparent;color:var(--as-text-2);cursor:pointer}',
      '.as-ghost:hover{background:var(--as-line-strong);color:var(--as-text)}',
      '.as-ghost:disabled{opacity:.5;cursor:not-allowed}',
      '.as-error{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;font-size:12px;min-width:0;border:1px solid var(--as-danger);border-radius:8px;color:var(--as-danger)}',
      // 上游原始报错可能是一长串没有空格的 token，必须允许它换行，否则整行被撑宽
      '.as-error>span:first-child{flex:1 1 auto;min-width:0;word-break:break-word}',
      '.as-task{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--as-line-strong);border-radius:10px;background:var(--as-surface-3)}',
      '.as-task-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.as-status{font-size:12px;font-weight:600;color:var(--as-text-2)}',
      '.as-status.is-ok{color:var(--as-success)}',
      '.as-status.is-bad{color:var(--as-danger)}',
      '.as-progress{height:6px;border-radius:999px;background:var(--as-line-strong);overflow:hidden}',
      '.as-progress-bar{height:100%;border-radius:999px;background:var(--as-brand);transition:width .3s ease}',
      '.as-meta{font-size:12px;color:var(--as-text-2);word-break:break-word}',
      '.as-results{display:flex;flex-wrap:wrap;gap:10px}',
      '.as-asset{position:relative;border:1px solid var(--as-line-strong);border-radius:10px;overflow:hidden;background:var(--as-surface-3)}',
      '.as-asset-media{display:block;max-width:100%;max-height:320px}',
      '.as-pre{margin:0;max-width:min(100%,720px);max-height:320px;overflow:auto;padding:10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.7;white-space:pre-wrap;word-break:break-word;color:var(--as-text);background:var(--as-surface-3)}',
      '.as-copy{position:absolute;top:6px;right:6px;padding:2px 8px;font:inherit;font-size:11px;border:1px solid var(--as-line-strong);border-radius:6px;background:var(--as-overlay);color:var(--as-text-2);cursor:pointer}',
      '.as-copy:hover{color:var(--as-text)}',
      '.as-gallery-wrap{flex:0 0 auto;display:flex;flex-direction:column;gap:8px;padding:10px 12px;overflow:hidden;background:var(--as-surface-2);border:1px solid var(--as-line-strong);border-radius:10px}',
      '.as-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:10px;max-height:300px;overflow:auto;padding-right:2px}',
      // 一格 = 媒体 + 动作条 + 「已保存」提示；格子本身仍是按钮，动作条是它的兄弟节点
      '.as-work-cell{position:relative;display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.as-work{position:relative;display:flex;align-items:center;justify-content:center;width:100%;padding:0;font:inherit;aspect-ratio:1/1;overflow:hidden;border:1px solid var(--as-line-strong);border-radius:8px;background:var(--as-surface-3);color:var(--as-text-2)}',
      '.as-work.is-zoomable{cursor:zoom-in}',
      '.as-work:hover{border-color:var(--as-brand)}',
      '.as-work img,.as-work video{width:100%;height:100%;object-fit:cover;display:block}',
      '.as-work-media{position:relative;display:block;width:100%;height:100%}',
      // 视频格上的播放角标：有了它才看得出这一格能点开看片
      '.as-play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:26px;height:26px;display:flex;align-items:center;justify-content:center;padding-left:2px;font-size:11px;line-height:1;border-radius:50%;background:var(--as-overlay);color:var(--as-text);border:1px solid var(--as-line-strong)}',
      '.as-work-actions{display:flex;gap:4px}',
      '.as-work-act{flex:1 1 0;min-width:0;padding:2px 0;font:inherit;font-size:11px;text-align:center;text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--as-line-strong);border-radius:6px;background:transparent;color:var(--as-brand);cursor:pointer}',
      '.as-work-act:hover{background:var(--as-brand-soft);border-color:var(--as-brand)}',
      '.as-work-act:disabled{opacity:.55;cursor:not-allowed}',
      '.as-work-saved{display:flex;align-items:center;gap:4px;min-width:0;font-size:10px;color:var(--as-success)}',
      '.as-work-saved-path{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left}',
      '.as-work-text{width:100%;height:100%;padding:6px;box-sizing:border-box;overflow:hidden;font-size:11px;line-height:1.5;color:var(--as-text-2)}',
      '.as-overlay{position:absolute;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--as-overlay)}',
      '.as-overlay-media{max-width:min(92vw,1200px);max-height:86vh;border:1px solid var(--as-line-strong);border-radius:10px;background:var(--as-surface)}',
      '.as-overlay-close{position:absolute;top:18px;right:22px}',

      /* --- 设置视图：卡片、表格、表单 --- */
      '.as-head-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto}',
      '.as-settings{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:8px;overflow:auto}',
      '.as-section{display:flex;flex-direction:column;gap:8px;padding:10px;background:var(--as-surface-2);border:1px solid var(--as-line-strong);border-radius:10px}',
      // 表单与导入面板共用同一个「面」，只是内部排布不同
      '.as-panel{padding:10px;background:var(--as-surface-3);border:1px solid var(--as-line-strong);border-radius:10px}',
      // 表单用网格：短字段自动并排，整行的块（标题/行/动作/提示）跨所有列。
      // 以前是纯纵向 flex，每个字段各占一行，设置页就长得离谱。
      '.as-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr));gap:6px 10px;align-items:start}',
      '.as-form>.as-block-title,.as-form>.as-row,.as-form>.as-actions,.as-form>.as-hint,.as-form>.as-note,.as-form>.as-error,.as-form>.as-list{grid-column:1/-1}',
      '.as-table-wrap{overflow:auto;border:1px solid var(--as-line-strong);border-radius:10px;background:var(--as-surface)}',
      '.as-table{width:100%;border-collapse:collapse;font-size:12px}',
      '.as-table th{position:sticky;top:0;padding:4px 8px;text-align:left;font-weight:600;white-space:nowrap;color:var(--as-text-2);background:var(--as-overlay);border-bottom:1px solid var(--as-line-strong)}',
      '.as-table td{padding:4px 8px;vertical-align:top;word-break:break-word;color:var(--as-text);border-bottom:1px solid var(--as-line-strong)}',
      '.as-table tr:last-child td{border-bottom:0}',
      '.as-table-actions{display:flex;align-items:center;gap:4px;flex-wrap:wrap}',
      '.as-mask{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--as-text-2)}',
      '.as-pill{display:inline-block;padding:1px 8px;font-size:11px;border-radius:999px;border:1px solid var(--as-line-strong);color:var(--as-text-2)}',
      '.as-pill.is-on{color:var(--as-success);border-color:var(--as-success)}',
      '.as-pill.is-off{color:var(--as-text-2);border-color:var(--as-line-strong)}',
      '.as-field.is-wide{grid-column:1/-1;flex:1 1 100%}',
      // 能力 JSON 的输入框不用这么高，短一点省一屏
      '.as-textarea.is-short{min-height:64px}',
      '.as-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--as-text-2);cursor:pointer}',
      '.as-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.as-list{display:flex;flex-direction:column;gap:6px}',
      '.as-list-row{display:flex;align-items:center;gap:6px}',
      '.as-note{padding:6px 8px;font-size:12px;border:1px solid var(--as-line-strong);border-radius:8px;color:var(--as-text-2);background:var(--as-surface-3)}',
      '.as-note.is-ok{border-color:var(--as-success);color:var(--as-success)}',
      '.as-note.is-bad{border-color:var(--as-danger);color:var(--as-danger)}',
      '.as-ghost.is-active{border-color:var(--as-brand);color:var(--as-text)}',
      '.as-danger{padding:4px 10px;font:inherit;font-size:12px;border:1px solid var(--as-danger);border-radius:8px;background:transparent;color:var(--as-danger);cursor:pointer}',
      '.as-danger:hover:not(:disabled){background:var(--as-line-strong)}',
      '.as-danger:disabled{opacity:.5;cursor:not-allowed}',

      /* --- 获取可用模型：导入面板 --- */
      '.as-import{display:flex;flex-direction:column;gap:6px}',
      '.as-import-list{display:flex;flex-direction:column;gap:4px;max-height:300px;overflow:auto}',
      // 名字列可伸缩并允许断行（zhipu/glm-5.3 这种带斜杠的长名字不能撑破布局）
      '.as-import-row{display:grid;grid-template-columns:minmax(0,1fr) auto 132px 104px;gap:6px;align-items:center}',
      '.as-import-row>.as-check{min-width:0}',
      '.as-import-row .as-mask{overflow-wrap:anywhere}',
    ].join('\n')

    /* ================================================================ *
     * 侧边栏图标
     * owner props 是 { size, active }；用 currentColor 继承侧栏文字色，
     * 浅色/深色主题都不用额外判断。
     * ================================================================ */

    function StudioIcon(props) {
      const size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 20
      const active = !!(props && props.active)
      const stroke = active ? 1.8 : 1.4
      const opacity = active ? 1 : 0.72
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          xmlns: 'http://www.w3.org/2000/svg',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        // 画框 + 山脊 + 太阳：一眼能看出是「出图/创作」
        h('rect', {
          x: 3, y: 3, width: 18, height: 18, rx: 4.5,
          stroke: 'currentColor', strokeWidth: stroke, opacity: opacity,
        }),
        h('path', {
          d: 'M7.6 15.4l3.1-3.7 2.4 2.7 1.9-2.1 2.5 3.1',
          stroke: 'currentColor', strokeWidth: stroke, strokeLinecap: 'round',
          strokeLinejoin: 'round', opacity: opacity,
        }),
        h('circle', { cx: 9.1, cy: 8.6, r: 1.5, fill: 'currentColor', opacity: opacity })
      )
    }

    /* ================================================================ *
     * 通用小组件
     * ================================================================ */

    /**
     * 空态。`action` 是可选的一个按钮——空态最要紧的是告诉用户**下一步点哪里**，
     * 所以「还没有模型」这类空态必须能一键跳到设置，而不是只说一句「请先配置」。
     */
    function EmptyState(props) {
      return h(
        'div',
        { className: 'as-hint' },
        h('div', null, props.title || ''),
        props.hint ? h('div', null, props.hint) : null,
        props.action
          ? h(
              'div',
              { className: 'as-actions', style: { marginTop: '8px' } },
              h('button', { type: 'button', className: 'as-ghost', onClick: props.action.onClick }, props.action.label)
            )
          : null,
        props.endpoint ? h('div', { className: 'as-meta' }, props.endpoint) : null
      )
    }

    function ErrorNote(props) {
      const t = pickT(props)
      return h(
        'div',
        { className: 'as-error', role: 'alert' },
        h('span', null, props.message || t('listFailed')),
        props.onRetry
          ? h('button', { type: 'button', className: 'as-ghost', onClick: props.onRetry }, t('retry'))
          : null
      )
    }

    /** 分类树：递归渲染，任意深度都不会被截断 */
    function CategoryTree(props) {
      const items = Array.isArray(props.items) ? props.items : []
      if (items.length === 0) return null
      const depth = typeof props.depth === 'number' ? props.depth : 0
      return h(
        'ul',
        { className: depth === 0 ? 'as-tree' : 'as-tree as-tree-child' },
        items.map((item, index) => {
          if (!item) return null
          const children = Array.isArray(item.children) ? item.children : []
          const isActive = !!props.selectedId && props.selectedId === item.id
          return h(
            'li',
            { key: String(item.id || item.slug || item.name || index) },
            h(
              'button',
              {
                type: 'button',
                className: isActive ? 'as-tree-btn is-active' : 'as-tree-btn',
                onClick: () => props.onSelect(item),
                title: item.description || item.name || '',
              },
              h('span', { className: 'as-tree-dot', 'aria-hidden': 'true' }),
              h('span', { className: 'as-tree-name' }, item.name || item.slug || '')
            ),
            children.length > 0
              ? h(CategoryTree, {
                  items: children,
                  depth: depth + 1,
                  selectedId: props.selectedId,
                  onSelect: props.onSelect,
                })
              : null
          )
        })
      )
    }

    function sizeTitle(size) {
      if (!size) return ''
      const parts = []
      if (typeof size.width === 'number' && typeof size.height === 'number') {
        parts.push(size.width + '×' + size.height)
      }
      if (size.aspectRatio) parts.push(size.aspectRatio)
      if (typeof size.durationSec === 'number') parts.push(size.durationSec + 's')
      // 文案档位把 token 上限显示出来：推理型模型会因为上限太小而返回空正文，
      // 用户至少能看见「短文案 = 2000 token」这个事实
      const tokens = COPY_TOKENS_BY_TIER[typeof size.tier === 'string' ? size.tier : '']
      if (parts.length === 0 && tokens) parts.push('≤' + tokens + ' token')
      return parts.join(' · ')
    }

    function SizeChips(props) {
      const items = Array.isArray(props.items) ? props.items : []
      if (items.length === 0) return null
      return h(
        'div',
        { className: 'as-chips' },
        items.map((size, index) => {
          if (!size) return null
          const isActive = !!props.selectedId && props.selectedId === size.id
          const sub = sizeTitle(size)
          const label = size.label || sub || String(index + 1)
          return h(
            'button',
            {
              key: String(size.id || label),
              type: 'button',
              className: isActive ? 'as-chip is-active' : 'as-chip',
              onClick: () => props.onSelect(size),
              title: sub || label,
            },
            h('span', null, label),
            sub && sub !== label ? h('small', null, sub) : null
          )
        })
      )
    }

    /** 任务卡片：状态 + 进度条 + 参数摘要 + 失败原因 */
    function TaskCard(props) {
      const t = pickT(props)
      const task = props.task
      if (!task) return null
      const percent = progressPercent(task)
      const tone = task.status === 'succeeded' ? ' is-ok' : task.status === 'failed' ? ' is-bad' : ''
      const active = isTaskActive(task)
      const params = task.params && typeof task.params === 'object' ? task.params : null

      return h(
        'div',
        { className: 'as-task' },
        h(
          'div',
          { className: 'as-task-head' },
          h(
            'span',
            null,
            h('span', { className: 'as-status' + tone }, t(statusKeyOf(task.status))),
            h('span', { className: 'as-meta' }, ' · ' + t('taskProgress', { percent: percent }))
          ),
          active && props.onCancel
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'as-ghost',
                  disabled: !!props.canceling,
                  onClick: props.onCancel,
                },
                props.canceling ? t('canceling') : t('cancelTask')
              )
            : null
        ),
        h('div', { className: 'as-progress' }, h('div', { className: 'as-progress-bar', style: { width: percent + '%' } })),
        h('div', { className: 'as-meta' }, t('model') + '：' + (task.modelCode || '—')),
        params && Object.keys(params).length > 0 ? h('div', { className: 'as-meta' }, JSON.stringify(params)) : null,
        task.prompt ? h('div', { className: 'as-meta' }, String(task.prompt)) : null,
        task.error ? h('div', { className: 'as-error' }, h('span', null, String(task.error))) : null
      )
    }

    /**
     * 单个产物。注意：文案类产物的 url 可能是空的，内容在 text 里，
     * 所以不能一律按 <img src> 渲染。
     */
    function AssetView(props) {
      const t = pickT(props)
      const asset = props.asset || {}
      const kind = asset.kind || 'text'
      const assetKey = props.assetKey

      if (kind === 'image' || kind === 'video') {
        if (!asset.url) {
          return h('div', { className: 'as-asset' }, h('div', { className: 'as-hint', style: { padding: '12px' } }, t('assetNoUrl')))
        }
        return h(
          'div',
          { className: 'as-asset' },
          kind === 'image'
            ? h('img', {
                className: 'as-asset-media',
                src: asset.url,
                alt: '',
                onClick: () => props.onPreview({ url: asset.url, kind: 'image' }),
              })
            : h('video', { className: 'as-asset-media', src: asset.url, controls: true, preload: 'metadata' }),
          kind === 'image'
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'as-copy',
                  onClick: () => props.onPreview({ url: asset.url, kind: 'image' }),
                },
                t('preview')
              )
            : null
        )
      }

      const text = typeof asset.text === 'string' && asset.text ? asset.text : asset.url || ''
      const notice = props.notice
      const label = notice && notice.key === assetKey ? (notice.ok ? t('copied') : t('copyFailed')) : t('copy')
      return h(
        'div',
        { className: 'as-asset', style: { width: '100%' } },
        h('button', { type: 'button', className: 'as-copy', onClick: () => props.onCopy(assetKey, text) }, label),
        h('pre', { className: 'as-pre' }, text || t('assetNoUrl'))
      )
    }

    function ResultArea(props) {
      const t = pickT(props)
      const task = props.task
      const assets = task && Array.isArray(task.outputAssets) ? task.outputAssets : []

      if (assets.length === 0) {
        return h('div', { className: 'as-block' },
          h('div', { className: 'as-block-title' }, h('span', null, t('result'))),
          h(EmptyState, { title: t('resultEmpty') })
        )
      }

      return h(
        'div',
        { className: 'as-block' },
        h('div', { className: 'as-block-title' }, h('span', null, t('result'))),
        h(
          'div',
          { className: 'as-results' },
          assets.map((asset, index) =>
            h(AssetView, {
              key: 'asset-' + index,
              asset: asset,
              assetKey: 'asset-' + index,
              notice: props.notice,
              onPreview: props.onPreview,
              onCopy: props.onCopy,
            })
          )
        )
      )
    }

    /** 作品类型 → 翻好的名字；不要把 kind 码（image/video/text）直接摆给用户看 */
    function kindLabel(t, kind) {
      if (kind === 'video') return t('kindVideo')
      if (kind === 'text') return t('kindText')
      return t('kindImage')
    }

    /**
     * 作品格。媒体区点开预览；右上角浮出两个动作：
     *   ↓ 下载 —— 走同源 /works/:id/download，浏览器自己存到下载目录；
     *   ⤓ 保存 —— Host 复制一份到数据目录的 exports/，返回绝对路径，面板显示出来。
     * 动作按钮放在媒体元素旁边而不是里面：格子整体是个 <button> 的话，
     * 里面再嵌按钮既不合规范、点击也会互相吞事件。
     */
    function WorkItem(props) {
      const t = pickT(props)
      const item = props.item || {}
      const kind = item.kind || 'image'
      const id = String(item.id || '')
      // 转存到本地的作品走同源 raw 路由；下载降级时 Host 会给一个远端 url，
      // 那种作品没有本地文件、raw 路由必然 404，所以要以接口给的 url 为准
      const local = endpointOf(API_BASE, '/works/' + encodeURIComponent(id) + '/raw')
      const url = typeof item.url === 'string' && item.url ? item.url : local
      const downloadUrl = endpointOf(API_BASE, '/works/' + encodeURIComponent(id) + '/download')
      const stamp = formatTime(item.createdAt)
      const title = (stamp ? stamp + ' · ' : '') + kindLabel(t, kind)
      const open = () =>
        props.onPreview({ url: url, kind: kind === 'video' ? 'video' : 'image' })
      const saving = props.savingId === id
      const saved = props.saved && props.saved.id === id ? props.saved : null

      /** 保存成功后显示绝对路径（可复制）——不然用户只知道「保存了」，不知道存哪了 */
      const savedNode = saved
        ? h(
            'div',
            { className: 'as-work-saved', title: saved.path },
            h('span', { className: 'as-work-saved-path' }, t('savedTo', { path: saved.path })),
            h(
              'button',
              {
                type: 'button',
                className: 'as-work-act',
                onClick: (event) => {
                  event.stopPropagation()
                  props.onCopyPath(saved.path)
                },
              },
              t('copyPath')
            )
          )
        : null

      const actions = h(
        'div',
        { className: 'as-work-actions' },
        h(
          'a',
          {
            className: 'as-work-act',
            href: downloadUrl,
            // download 只对同源生效；Host 那边也带了 Content-Disposition 兜底
            download: '',
            title: t('download'),
            'aria-label': t('download') + ' ' + title,
            onClick: (event) => event.stopPropagation(),
          },
          '↓ ' + t('download')
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'as-work-act',
            title: t('saveToDisk'),
            'aria-label': t('saveToDisk') + ' ' + title,
            disabled: saving,
            onClick: (event) => {
              event.stopPropagation()
              props.onSave(item)
            },
          },
          saving ? t('saving') : '⤓ ' + t('saveShort')
        )
      )

      let media
      if (kind === 'image') {
        media = h('img', { src: url, alt: '', loading: 'lazy' })
      } else if (kind === 'video') {
        // 视频格不放 controls（92px 的格子里点不中），真正的播放器在遮罩层里
        media = h(
          'span',
          { className: 'as-work-media' },
          h('video', { src: url, muted: true, preload: 'metadata' }),
          h('span', { className: 'as-play', 'aria-hidden': 'true' }, '▶')
        )
      } else {
        const text = typeof item.text === 'string' ? item.text : ''
        media = h('div', { className: 'as-work-text' }, text.slice(0, 140))
      }

      // 文案作品没有可预览的画面：点它只会得到一张裂图，所以做成普通块，
      // 想拿走内容就用下面的「下载 / 保存」（.txt）
      if (kind === 'text') {
        return h(
          'div',
          { className: 'as-work-cell' },
          h('div', { className: 'as-work', title: (typeof item.text === 'string' ? item.text : '') || title }, media),
          actions,
          saved ? savedNode : null
        )
      }

      return h(
        'div',
        { className: 'as-work-cell' },
        h(
          'button',
          {
            type: 'button',
            className: 'as-work is-zoomable',
            title: title,
            'aria-label': t('preview') + ' ' + title,
            onClick: open,
          },
          media
        ),
        actions,
        saved ? savedNode : null
      )
    }

    /** 作品库类型筛选：全部 / 图片 / 文案 / 视频 */
    const WORK_FILTERS = [
      { id: 'all', labelKey: 'filterAll' },
      { id: 'image', labelKey: 'kindImage' },
      { id: 'text', labelKey: 'kindText' },
      { id: 'video', labelKey: 'kindVideo' },
    ]

    function WorksGallery(props) {
      const t = pickT(props)
      const items = Array.isArray(props.items) ? props.items : []
      const state = props.state

      let body
      if (state === 'loading') body = h('div', { className: 'as-hint' }, t('loading'))
      else if (items.length === 0) body = h(EmptyState, { title: t('emptyWorks'), hint: t('emptyWorksHint') })
      else {
        body = h(
          'div',
          { className: 'as-gallery' },
          items.map((item, index) =>
            h(WorkItem, {
              key: String((item && item.id) || index),
              item: item,
              t: t,
              savingId: props.savingId,
              saved: props.saved,
              onPreview: props.onPreview,
              onSave: props.onSave,
              onCopyPath: props.onCopyPath,
            })
          )
        )
      }

      return h(
        'section',
        { className: 'as-gallery-wrap' },
        h(
          'div',
          { className: 'as-block-title' },
          h(
            'span',
            null,
            t('gallery') + (items.length > 0 ? '（' + t('galleryCount', { count: items.length }) + '）' : ''),
            // 已有内容再刷新时，保留旧图并显示「加载中…」，不要整块闪空
            state === 'refreshing' ? h('span', { className: 'as-meta' }, ' ' + t('loading')) : null
          ),
          h(
            'span',
            { className: 'as-actions' },
            // 类型筛选：作品一多，先按类型缩小范围比翻页有用
            h(
              'span',
              { className: 'as-seg', role: 'group', 'aria-label': t('filterLabel') },
              WORK_FILTERS.map((filter) =>
                h(
                  'button',
                  {
                    key: filter.id,
                    type: 'button',
                    className: props.filter === filter.id ? 'as-seg-btn is-active' : 'as-seg-btn',
                    'aria-pressed': props.filter === filter.id ? 'true' : 'false',
                    onClick: () => props.onFilter(filter.id),
                  },
                  t(filter.labelKey)
                )
              )
            ),
            h('button', { type: 'button', className: 'as-ghost', onClick: props.onRefresh }, t('refresh'))
          )
        ),
        state === 'error' ? h(ErrorNote, { message: props.error, onRetry: props.onRefresh }) : null,
        props.notice ? h(StatusNote, { tone: props.notice.ok ? 'ok' : 'bad' }, props.notice.text) : null,
        body
      )
    }

    /**
     * 遮罩预览：不引第三方 lightbox，Esc / 点背景 / 点关闭都能退出。
     * `preview` 是 `{ url, kind }`——视频必须在这里才能真正播放，
     * 作品格里那个 <video> 只是缩略图。
     */
    function PreviewOverlay(props) {
      const t = pickT(props)
      const view = props.preview && typeof props.preview === 'object' ? props.preview : { url: props.preview, kind: 'image' }
      const url = typeof view.url === 'string' ? view.url : ''
      const isVideo = view.kind === 'video'
      const closeRef = React.useRef(null)

      // 打开时把焦点交给关闭按钮，关掉再还给原来那个元素：
      // 否则键盘用户 Tab 会跑到遮罩后面的页面上
      useEffect(() => {
        const previous = typeof document !== 'undefined' ? document.activeElement : null
        if (closeRef.current && closeRef.current.focus) closeRef.current.focus()
        return () => {
          try { if (previous && previous.focus) previous.focus() } catch { /* 元素已经不在 DOM 里 */ }
        }
      }, [])

      if (!url) return null
      return h(
        'div',
        {
          className: 'as-overlay',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('preview'),
          onClick: props.onClose,
        },
        isVideo
          ? h('video', {
              src: url,
              className: 'as-overlay-media',
              controls: true,
              autoPlay: true,
              onClick: (event) => event.stopPropagation(),
            })
          : h('img', {
              src: url,
              alt: '',
              className: 'as-overlay-media',
              onClick: (event) => event.stopPropagation(),
            }),
        h(
          'button',
          { type: 'button', ref: closeRef, className: 'as-ghost as-overlay-close', onClick: props.onClose },
          t('close')
        )
      )
    }

    /* ================================================================ *
     * 设置视图：渠道与模型配置
     *
     * 组件只通过 props 拿能力（SettingsView 从 StudioPage 接过来），
     * 没有 ctx、没有 remote，所有写操作都走同一个 apiRequest。
     * ================================================================ */

    /** 表单里的一格：标签 + 控件 + 可选提示 */
    function FormField(props) {
      return h(
        'div',
        { className: props.wide ? 'as-field is-wide' : 'as-field' },
        h('span', { className: 'as-label' }, props.label || ''),
        props.children,
        props.hint ? h('span', { className: 'as-hint' }, props.hint) : null
      )
    }

    /** 中性提示条；tone 为 ok/bad 时换成成功/失败配色 */
    function StatusNote(props) {
      const tone = props.tone === 'ok' || props.tone === 'bad' ? ' is-' + props.tone : ''
      return h('div', { className: 'as-note' + tone, role: props.tone === 'bad' ? 'alert' : null }, props.children)
    }

    /** 「删除 + 行内二次确认」：点了删除只是展开确认，只有点「确认删除」才回调 onConfirm */
    function DeleteConfirm(props) {
      const t = pickT(props)
      if (!props.pending) {
        return h(
          'button',
          { type: 'button', className: 'as-danger', disabled: !!props.disabled, onClick: props.onAsk },
          t('deleteAction')
        )
      }
      return h(
        'span',
        { className: 'as-actions' },
        h('span', { className: 'as-hint' }, t('deleteConfirm')),
        h(
          'button',
          { type: 'button', className: 'as-danger', disabled: !!props.busy, onClick: props.onConfirm },
          props.busy ? t('deleteBusy') : t('deleteConfirmYes')
        ),
        h(
          'button',
          { type: 'button', className: 'as-ghost', disabled: !!props.busy, onClick: props.onCancel },
          t('cancel')
        )
      )
    }

    /** 渠道的模型名列表：一行一个输入框，可增可删 */
    /**
     * 按模型名猜「模块 + 类型」。
     *
     * 这只是给导入面板一个省事的默认值，猜错代价很小（两个下拉框就在旁边），
     * 但**猜的方向要保守**：视频这条路依赖上游的草稿接口，本版很可能报错，
     * 所以只有名字明确像视频模型时才猜 video；其余一律先当文案处理。
     */
    function guessModelMeta(code) {
      const name = String(code || '').toLowerCase()
      if (/(seedance|minimax|veo|kling|wan[0-9.]|sora|hailuo|pika|runway|vidu|luma|video)/.test(name)) {
        return { moduleCode: 'video', kind: 'video' }
      }
      if (/(image|flux|dall|seedream|kolors|midjourney|stable-?diffusion|sd[-_]?[0-9x]|nano-?banana|gpt-image|imagen)/.test(name)) {
        return { moduleCode: 'image', kind: 'image' }
      }
      return { moduleCode: 'copy', kind: 'text' }
    }

    function StringListEditor(props) {
      const t = pickT(props)
      const items = Array.isArray(props.items) ? props.items : []
      return h(
        'div',
        { className: 'as-list' },
        items.map((value, index) =>
          h(
            'div',
            { className: 'as-list-row', key: 'model-name-' + index },
            h('input', {
              className: 'as-input',
              type: 'text',
              value: value,
              placeholder: t('channelModelPlaceholder'),
              'aria-label': t('channelModels'),
              onChange: (event) => props.onChange(index, textOf(event.target.value)),
            }),
            h(
              'button',
              { type: 'button', className: 'as-ghost', onClick: () => props.onRemove(index) },
              t('channelModelRemove')
            )
          )
        ),
        h('button', { type: 'button', className: 'as-ghost', onClick: props.onAdd }, t('channelModelAdd'))
      )
    }

    /**
     * 渠道表单。密钥输入框永远是「新密钥」：
     * 留空 = 请求体里不带 apiKey = 不改动已保存的密钥；勾「清空密钥」才会发 apiKey:''。
     */
    function ChannelForm(props) {
      const t = pickT(props)
      const form = props.form || emptyChannelForm()
      const test = props.test
      const editing = !!form.id
      const masked = textOf(form.apiKeyMasked).trim()
      const patch = (fields) => props.onChange(Object.assign({}, form, fields))

      // 数据里出现了下拉框没有的协议时，补一个选项，避免选择框显示为空
      const protocolOptions = PROTOCOLS.indexOf(form.protocol) >= 0 ? PROTOCOLS : PROTOCOLS.concat([form.protocol])

      let testNode = null
      if (test && test.loading) {
        testNode = h(StatusNote, null, t('channelTesting'))
      } else if (test && test.result) {
        const models = Array.isArray(test.result.models) ? test.result.models : []
        testNode = h(
          StatusNote,
          { tone: test.result.ok ? 'ok' : 'bad' },
          h(
            'div',
            null,
            (test.result.ok ? t('channelTestOk') : t('channelTestBad')) + '：' + textOf(test.result.detail)
          ),
          models.length > 0
            ? h(
                'div',
                { className: 'as-actions' },
                h('span', { className: 'as-meta' }, t('channelTestModels', { count: models.length })),
                h(
                  'button',
                  { type: 'button', className: 'as-ghost', onClick: () => props.onFillModels(models) },
                  t('channelTestFill')
                )
              )
            : null,
          models.length > 0 ? h('div', { className: 'as-meta' }, models.join('、')) : null
        )
      }

      return h(
        'div',
        { className: 'as-panel as-form' },
        h('div', { className: 'as-block-title' }, h('span', null, editing ? t('channelEdit') : t('channelNew'))),
        h(
          'div',
          { className: 'as-row' },
          h(
            FormField,
            { label: t('channelName') },
            h('input', {
              className: 'as-input',
              type: 'text',
              value: form.name,
              'aria-label': t('channelName'),
              onChange: (event) => patch({ name: textOf(event.target.value) }),
            })
          ),
          h(
            FormField,
            { label: t('channelProtocol') },
            h(
              'select',
              {
                className: 'as-select',
                value: form.protocol,
                'aria-label': t('channelProtocol'),
                onChange: (event) => patch({ protocol: textOf(event.target.value) }),
              },
              protocolOptions.map((value) => h('option', { key: value, value: value }, protocolLabel(t, value)))
            )
          ),
          h(
            FormField,
            { label: t('channelTimeout'), hint: t('channelTimeoutHint') },
            h('input', {
              className: 'as-input',
              type: 'number',
              min: 1000,
              step: 1000,
              value: form.timeoutMs,
              'aria-label': t('channelTimeout'),
              onChange: (event) => patch({ timeoutMs: textOf(event.target.value) }),
            })
          )
        ),
        h(
          FormField,
          { label: t('channelBaseUrl'), hint: t('channelBaseUrlHint') },
          h('input', {
            className: 'as-input',
            type: 'text',
            value: form.baseUrl,
            placeholder: 'https://api.example.com/v1',
            'aria-label': t('channelBaseUrl'),
            onChange: (event) => patch({ baseUrl: textOf(event.target.value) }),
          })
        ),
        h(
          'label',
          { className: 'as-check' },
          h('input', {
            type: 'checkbox',
            checked: !!form.enabled,
            onChange: (event) => patch({ enabled: !!event.target.checked }),
          }),
          h('span', null, t('enabledLabel'))
        ),
        // 密钥这一格天生就高（说明 + 现有掩码 + 清空按钮），让它独占整行
        h(
          'div',
          { className: 'as-field is-wide' },
          h('span', { className: 'as-label' }, t('channelApiKey')),
          h('input', {
            className: 'as-input',
            type: 'text',
            value: form.apiKey,
            autoComplete: 'off',
            disabled: !!textOf(form.credentialRef).trim(),
            'aria-label': t('channelApiKey'),
            // 输入新密钥即取消「清空」标记
            onChange: (event) => patch({ apiKey: textOf(event.target.value), clearKey: false }),
          }),
          h(
            'span',
            { className: 'as-hint' },
            textOf(form.credentialRef).trim()
              ? t('channelKeyByRef', { ref: textOf(form.credentialRef).trim() })
              : t('channelApiKeyGlobal') + '；' + t('channelApiKeyHint'),
            editing && !textOf(form.credentialRef).trim()
              ? h('span', { className: masked ? 'as-mask' : '' }, ' · ' + t('channelApiKeyCurrent', { masked: masked || t('channelApiKeyNone') }))
              : null,
            editing && !textOf(form.credentialRef).trim()
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: form.clearKey ? 'as-ghost is-active' : 'as-ghost',
                    onClick: () => patch({ clearKey: !form.clearKey, apiKey: '' }),
                  },
                  form.clearKey ? t('channelApiKeyClearOn') : t('channelApiKeyClear')
                )
              : null
          )
        ),
        // 凭证引用：复用 DSH 里已经存好的密钥（例如 dsh provider 的 CXTS2_API_KEY），
        // 这样「同一家聚合站的两个账号」各自一把钥匙，不用把密钥再抄一遍
        h(
          FormField,
          { label: t('channelCredentialRef'), hint: t('channelCredentialRefHint'), wide: true },
          h('input', {
            className: 'as-input',
            type: 'text',
            value: form.credentialRef,
            placeholder: 'CXTS2_API_KEY',
            autoComplete: 'off',
            'aria-label': t('channelCredentialRef'),
            onChange: (event) => patch({ credentialRef: textOf(event.target.value).trim(), clearKey: false }),
          })
        ),
        h(
          FormField,
          { label: t('channelModels'), hint: t('channelModelsHint'), wide: true },
          h(StringListEditor, {
            items: form.models,
            onChange: (index, value) => {
              const next = form.models.slice()
              next[index] = value
              patch({ models: next })
            },
            onAdd: () => patch({ models: form.models.concat(['']) }),
            onRemove: (index) => {
              const next = form.models.slice()
              next.splice(index, 1)
              patch({ models: next.length > 0 ? next : [''] })
            },
          })
        ),
        editing ? h('div', { className: 'as-hint' }, t('channelMappingKept')) : null,
        testNode,
        h(
          'div',
          { className: 'as-actions' },
          h(
            'button',
            { type: 'button', className: 'as-primary', disabled: !!props.saving, onClick: props.onSubmit },
            props.saving ? t('saving') : t('save')
          ),
          // 「获取可用模型」不需要先保存：地址与密钥都在这儿/凭证库里，探一次就能确认通不通
          h(
            'button',
            {
              type: 'button',
              className: 'as-ghost',
              disabled: !!props.saving || !!(test && test.loading) || !!props.probing,
              title: t('probeHint'),
              onClick: props.onProbe,
            },
            props.probing ? t('probing') : t('probe')
          ),
          editing
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'as-ghost',
                  disabled: !!props.saving || !!(test && test.loading),
                  onClick: props.onTest,
                },
                test && test.loading ? t('channelTesting') : t('channelTest')
              )
            : null,
          h(
            'button',
            { type: 'button', className: 'as-ghost', disabled: !!props.saving, onClick: props.onCancel },
            t('cancel')
          )
        ),
        editing ? h('div', { className: 'as-hint' }, t('channelTestHint')) : null
      )
    }

    function ChannelRow(props) {
      const t = pickT(props)
      const item = props.item || {}
      const id = textOf(item.id)
      const masked = textOf(item.apiKeyMasked).trim()
      return h(
        'tr',
        null,
        // 渠道 id 只作排障用，放进 title 而不占一行——表格高度省一半
        h('td', null, h('div', { title: id }, textOf(item.name) || '—')),
        h('td', null, protocolLabel(t, item.protocol) || '—'),
        h('td', { className: 'as-meta' }, textOf(item.baseUrl) || '—'),
        h('td', null, h('span', { className: masked ? 'as-mask' : 'as-hint' }, masked || t('channelApiKeyNone'))),
        // 渠道行显示「用的是哪个凭证引用」，否则同一把全局密钥看不出区别
        h(
          'td',
          { className: 'as-meta' },
          textOf(item.credentialRef) || t('channelCredentialRefGlobal')
        ),
        h(
          'td',
          null,
          h(
            'span',
            { className: item.enabled === false ? 'as-pill is-off' : 'as-pill is-on' },
            item.enabled === false ? t('enabledOff') : t('enabledOn')
          )
        ),
        h(
          'td',
          null,
          h(
            'div',
            { className: 'as-table-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'as-ghost',
                disabled: !!props.probing,
                title: t('probeHint'),
                onClick: () => props.onProbe(id),
              },
              props.probing ? t('probing') : t('probe')
            ),
            h(
              'button',
              { type: 'button', className: 'as-ghost', onClick: () => props.onEdit(item) },
              t('channelEditBtn')
            ),
            h(DeleteConfirm, {
              pending: !!props.pending,
              busy: !!props.busy,
              onAsk: () => props.onAskDelete(id),
              onConfirm: () => props.onConfirmDelete(id),
              onCancel: props.onCancelDelete,
            })
          ),
          props.pending ? h('div', { className: 'as-hint' }, t('channelDeleteHint')) : null
        )
      )
    }

    function ChannelSection(props) {
      const t = pickT(props)
      const items = Array.isArray(props.items) ? props.items : []

      let body
      if (props.state === 'loading') {
        body = h('div', { className: 'as-hint' }, t('loading'))
      } else if (props.state === 'error') {
        body = h(ErrorNote, { message: describe(props.error, t), onRetry: props.onRefresh })
      } else if (items.length === 0) {
        body = h(EmptyState, { title: t('channelEmpty'), hint: t('channelEmptyHint') })
      } else {
        body = h(
          'div',
          { className: 'as-table-wrap' },
          h(
            'table',
            { className: 'as-table' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, t('channelName')),
                h('th', null, t('channelProtocol')),
                h('th', null, t('channelBaseUrl')),
                h('th', null, t('keyColumn')),
                h('th', null, t('channelCredentialRef')),
                h('th', null, t('statusColumn')),
                h('th', null, t('actionsColumn'))
              )
            ),
            h(
              'tbody',
              null,
              items.map((item, index) =>
                h(ChannelRow, {
                  key: textOf(item && item.id) || 'channel-' + index,
                  item: item,
                  pending: !!props.pendingDelete && textOf(item && item.id) === props.pendingDelete,
                  busy: !!props.deletingId && textOf(item && item.id) === props.deletingId,
                  probing: !!props.probingId && textOf(item && item.id) === props.probingId,
                  onEdit: props.onEdit,
                  onProbe: props.onProbe,
                  onAskDelete: props.onAskDelete,
                  onConfirmDelete: props.onConfirmDelete,
                  onCancelDelete: props.onCancelDelete,
                })
              )
            )
          )
        )
      }

      return h(
        'section',
        { className: 'as-section' },
        h(
          'div',
          { className: 'as-block-title' },
          h('span', null, t('channels')),
          h(
            'span',
            { className: 'as-actions' },
            h('button', { type: 'button', className: 'as-ghost', onClick: props.onRefresh }, t('refresh')),
            h('button', { type: 'button', className: 'as-ghost', onClick: props.onAdd }, t('channelAdd'))
          )
        ),
        h('div', { className: 'as-hint' }, t('channelsHint')),
        props.state === 'ready' && props.apiKeyConfigured === false
          ? h(StatusNote, { tone: 'bad' }, t('channelApiKeyMissing'))
          : null,
        props.actionError ? h(ErrorNote, { message: describe(props.actionError, t) }) : null,
        props.notice ? h(StatusNote, { tone: 'ok' }, t(props.notice)) : null,
        props.importedCount > 0
          ? h(StatusNote, { tone: 'ok' }, t('probeImported', { count: props.importedCount }))
          : null,
        props.probe && props.probe.loading ? h(StatusNote, null, t('probing')) : null,
        // 表单与导入面板都放在列表**上面**：
        // 以前点「新增渠道」表单长在表格下面，渠道一多就得往下滚才看得见，像没反应
        props.form
          ? h(ChannelForm, {
              form: props.form,
              test: props.test,
              probing: props.probingId === 'draft',
              saving: props.saving,
              onChange: props.onFormChange,
              onSubmit: props.onSubmit,
              onTest: props.onTest,
              onProbe: props.onProbeDraft,
              onCancel: props.onCancelForm,
              onFillModels: props.onFillModels,
            })
          : null,
        props.probe && !props.probe.loading
          ? h(ModelImportPanel, {
              result: props.probe.result,
              channelId: textOf(props.probe.target && props.probe.target.channelId),
              existingCodes: props.models.map((item) => textOf(item && item.code)),
              modules: props.modules,
              importing: props.importing,
              onImport: props.onImport,
              onClose: props.onCloseProbe,
            })
          : null,
        body
      )
    }

    /**
     * 模型表单。编辑时 code 只读：Host 的 POST 以 code 为主键，
     * 改名不是「改名」而是「又建了一个」，所以干脆不给改。
     */
    function ModelForm(props) {
      const t = pickT(props)
      const form = props.form || emptyModelForm('')
      const channels = Array.isArray(props.channels) ? props.channels : []
      const modules = Array.isArray(props.modules) ? props.modules : []
      const editing = !!props.editing
      const patch = (fields) => props.onChange(Object.assign({}, form, fields))
      const caps = parseCapabilities(form.capabilitiesText)

      return h(
        'div',
        { className: 'as-panel as-form' },
        h('div', { className: 'as-block-title' }, h('span', null, editing ? t('modelEdit') : t('modelNew'))),
        h(
          'div',
          { className: 'as-row' },
          h(
            FormField,
            { label: t('modelCode'), hint: editing ? t('modelCodeLocked') : t('modelCodeHint') },
            h('input', {
              className: 'as-input',
              type: 'text',
              value: form.code,
              disabled: editing,
              placeholder: t('modelCodePlaceholder'),
              'aria-label': t('modelCode'),
              onChange: (event) => patch({ code: textOf(event.target.value) }),
            })
          ),
          h(
            FormField,
            { label: t('modelDisplayName') },
            h('input', {
              className: 'as-input',
              type: 'text',
              value: form.displayName,
              placeholder: form.code,
              'aria-label': t('modelDisplayName'),
              onChange: (event) => patch({ displayName: textOf(event.target.value) }),
            })
          )
        ),
        h(
          'div',
          { className: 'as-row' },
          modules.length === 0
            ? h(
                FormField,
                { label: t('modelModule') },
                h(ErrorNote, { message: t('emptyModules'), onRetry: props.onReloadModules })
              )
            : h(
                FormField,
                { label: t('modelModule') },
                h(
                  'select',
                  {
                    className: 'as-select',
                    value: form.moduleCode,
                    'aria-label': t('modelModule'),
                    onChange: (event) => patch({ moduleCode: textOf(event.target.value) }),
                  },
                  h('option', { value: '' }, t('modelModulePlaceholder')),
                  modules.map((item, index) => {
                    const code = textOf(item && item.code)
                    return h('option', { key: code || 'module-' + index, value: code }, textOf(item && item.name) || code)
                  })
                )
              ),
          h(
            FormField,
            { label: t('modelKind') },
            h(
              'select',
              {
                className: 'as-select',
                value: form.kind,
                'aria-label': t('modelKind'),
                onChange: (event) => patch({ kind: textOf(event.target.value) }),
              },
              KINDS.map((value) => h('option', { key: value, value: value }, kindLabel(t, value)))
            )
          )
        ),
        h(
          FormField,
          { label: t('modelChannel'), hint: t('modelChannelHint') },
          h(
            'select',
            {
              className: 'as-select',
              value: form.channelId,
              'aria-label': t('modelChannel'),
              onChange: (event) => patch({ channelId: textOf(event.target.value) }),
            },
            h('option', { value: '' }, t('modelChannelAuto')),
            channels.map((item, index) => {
              const id = textOf(item && item.id)
              return h('option', { key: id || 'channel-' + index, value: id }, textOf(item && item.name) || id)
            })
          )
        ),
        h(
          FormField,
          { label: t('modelCapabilities'), hint: t('modelCapabilitiesHint'), wide: true },
          h('textarea', {
            className: 'as-textarea is-short',
            value: form.capabilitiesText,
            placeholder: t('modelCapabilitiesPlaceholder'),
            'aria-label': t('modelCapabilities'),
            onChange: (event) => patch({ capabilitiesText: textOf(event.target.value) }),
          }),
          caps.error !== undefined
            ? h(StatusNote, { tone: 'bad' }, t('modelCapabilitiesInvalid') + (caps.error ? '：' + caps.error : ''))
            : null
        ),
        h(
          'div',
          { className: 'as-row' },
          h(
            FormField,
            { label: t('modelCreditCost') },
            h('input', {
              className: 'as-input',
              type: 'number',
              min: 0,
              step: 1,
              value: form.creditCost,
              'aria-label': t('modelCreditCost'),
              onChange: (event) => patch({ creditCost: textOf(event.target.value) }),
            })
          ),
          h(
            FormField,
            { label: t('modelCreditUnit') },
            h('input', {
              className: 'as-input',
              type: 'text',
              value: form.creditUnit,
              placeholder: t('modelCreditUnitPlaceholder'),
              'aria-label': t('modelCreditUnit'),
              onChange: (event) => patch({ creditUnit: textOf(event.target.value) }),
            })
          ),
          h(
            'label',
            { className: 'as-check' },
            h('input', {
              type: 'checkbox',
              checked: !!form.enabled,
              onChange: (event) => patch({ enabled: !!event.target.checked }),
            }),
            h('span', null, t('enabledLabel'))
          )
        ),
        h(
          'div',
          { className: 'as-actions' },
          h(
            'button',
            { type: 'button', className: 'as-primary', disabled: !!props.saving, onClick: props.onSubmit },
            props.saving ? t('saving') : t('save')
          ),
          h(
            'button',
            { type: 'button', className: 'as-ghost', disabled: !!props.saving, onClick: props.onCancel },
            t('cancel')
          )
        )
      )
    }

    /**
     * 「获取可用模型」的结果面板：勾选上游返回的模型名，逐个变成创作台的模型。
     *
     * 为什么要用户勾而不是全自动导入：上游返回的是**模型名**，而创作台还需要知道
     * 它属于哪个模块、产出什么类型，这两件事上游的 /v1/models 不告诉你。
     * 所以这里给出按名字猜的默认值 + 两个可改的下拉框，把决定权留给用户，
     * 而不是替他猜错了再让他去模型列表里逐条改。
     */
    function ModelImportPanel(props) {
      const t = pickT(props)
      const result = props.result || {}
      const names = Array.isArray(result.models) ? result.models : []
      const existing = Array.isArray(props.existingCodes) ? props.existingCodes : []
      const modules = Array.isArray(props.modules) ? props.modules : []
      const [rows, setRows] = useState([])

      // 每次探测结果变了就重建行：已有的勾不动，没有的默认勾上
      useEffect(() => {
        setRows(
          names.map((value) => {
            const code = textOf(value)
            const already = existing.indexOf(code) >= 0
            const guess = guessModelMeta(code)
            return {
              code: code,
              moduleCode: guess.moduleCode,
              kind: guess.kind,
              checked: !already,
              existing: already,
            }
          })
        )
        // existing 故意不进依赖：它每次渲染都是新数组，会让这个 effect 反复重建用户的选择
        // eslint-disable-next-line
      }, [result])

      const chosen = rows.filter((row) => row.checked && !row.existing)
      const canImport = chosen.length > 0 && !props.importing && props.channelId

      const toggle = (index) =>
        setRows((prev) => prev.map((row, i) => (i === index ? Object.assign({}, row, { checked: !row.checked }) : row)))
      const toggleAll = (value) =>
        setRows((prev) => prev.map((row) => (row.existing ? row : Object.assign({}, row, { checked: value }))))
      const patchRow = (index, fields) =>
        setRows((prev) => prev.map((row, i) => (i === index ? Object.assign({}, row, fields) : row)))

      return h(
        'div',
        { className: 'as-panel as-import' },
        h(
          'div',
          { className: 'as-block-title' },
          h('span', null, t('probeTitle', { count: rows.length })),
          h(
            'span',
            { className: 'as-actions' },
            rows.length > 0
              ? h('button', { type: 'button', className: 'as-ghost', onClick: () => toggleAll(true) }, t('probeAll'))
              : null,
            rows.length > 0
              ? h('button', { type: 'button', className: 'as-ghost', onClick: () => toggleAll(false) }, t('probeNone'))
              : null,
            h('button', { type: 'button', className: 'as-ghost', onClick: props.onClose }, t('close'))
          )
        ),
        // 上游的原始说法（含 HTTP 状态）——失败时这行是唯一的线索，不能省
        h('div', { className: result.ok ? 'as-hint' : 'as-note is-bad' }, textOf(result.detail)),
        rows.length === 0 ? h('div', { className: 'as-hint' }, t('probeEmpty')) : null,
        rows.length > 0 ? h('div', { className: 'as-hint' }, t('probeGuessHint')) : null,
        props.channelId
          ? null
          : h('div', { className: 'as-note is-bad' }, t('probeNeedSave')),
        rows.length > 0
          ? h(
              'div',
              { className: 'as-import-list' },
              rows.map((row, index) =>
                h(
                  'div',
                  { className: 'as-import-row', key: row.code },
                  h(
                    'label',
                    { className: 'as-check', title: row.code },
                    h('input', {
                      type: 'checkbox',
                      checked: row.checked,
                      disabled: row.existing,
                      'aria-label': row.code,
                      onChange: () => toggle(index),
                    }),
                    h('span', { className: 'as-mask' }, row.code)
                  ),
                  row.existing ? h('span', { className: 'as-pill is-off' }, t('probeExisting')) : h('span', null),
                  h(
                    'select',
                    {
                      className: 'as-select',
                      value: row.moduleCode,
                      disabled: row.existing,
                      'aria-label': t('modelModule'),
                      onChange: (event) => patchRow(index, { moduleCode: textOf(event.target.value) }),
                    },
                    modules.map((item, i) =>
                      h(
                        'option',
                        { key: textOf(item && item.code) || 'module-' + i, value: textOf(item && item.code) },
                        textOf(item && item.name) || textOf(item && item.code)
                      )
                    )
                  ),
                  h(
                    'select',
                    {
                      className: 'as-select',
                      value: row.kind,
                      disabled: row.existing,
                      'aria-label': t('modelKind'),
                      onChange: (event) => patchRow(index, { kind: textOf(event.target.value) }),
                    },
                    KINDS.map((value) => h('option', { key: value, value: value }, kindLabel(t, value)))
                  )
                )
              )
            )
          : null,
        h(
          'div',
          { className: 'as-actions' },
          h(
            'button',
            { type: 'button', className: 'as-primary', disabled: !canImport, onClick: () => props.onImport(chosen) },
            props.importing ? t('probeImporting') : t('probeImport', { count: chosen.length })
          ),
          rowHint(t, rows, chosen)
        )
      )
    }

    /** 导入按钮旁边的那句小字：说明当前选中几个、或者为什么不给导入 */
    function rowHint(t, rows, chosen) {
      const total = rows.filter((row) => !row.existing).length
      if (total === 0 && rows.length > 0) return h('span', { className: 'as-hint' }, t('probeAllExisting'))
      return h('span', { className: 'as-hint' }, t('probeSelectedAll', { count: chosen.length }))
    }

    function ModelRow(props) {
      const t = pickT(props)
      const item = props.item || {}
      const code = textOf(item.code)
      const channelId = textOf(item.channelId)
      // 消耗要带单位，否则会渲染成「10per_call」
      const cost = Number(item.creditCost) > 0
        ? textOf(item.creditCost) + ' ' + textOf(item.creditUnit)
        : '—'
      return h(
        'tr',
        null,
        h('td', null, h('span', { className: 'as-mask' }, code)),
        h('td', null, textOf(item.displayName) || '—'),
        h('td', null, moduleNameOf(props.modules, item.moduleCode) || '—'),
        h('td', null, kindLabel(t, item.kind) || '—'),
        h(
          'td',
          { className: 'as-hint' },
          channelId ? channelNameOf(props.channels, channelId) || channelId : t('modelChannelAuto')
        ),
        h('td', { className: 'as-meta' }, cost),
        h(
          'td',
          null,
          h(
            'span',
            { className: item.enabled === false ? 'as-pill is-off' : 'as-pill is-on' },
            item.enabled === false ? t('enabledOff') : t('enabledOn')
          )
        ),
        h(
          'td',
          null,
          h(
            'div',
            { className: 'as-table-actions' },
            h('button', { type: 'button', className: 'as-ghost', onClick: () => props.onEdit(item) }, t('modelEditBtn')),
            h(DeleteConfirm, {
              pending: !!props.pending,
              busy: !!props.busy,
              onAsk: () => props.onAskDelete(code),
              onConfirm: () => props.onConfirmDelete(code),
              onCancel: props.onCancelDelete,
            })
          )
        )
      )
    }

    function ModelSection(props) {
      const t = pickT(props)
      const items = Array.isArray(props.items) ? props.items : []

      let body
      if (props.state === 'loading') {
        body = h('div', { className: 'as-hint' }, t('loading'))
      } else if (props.state === 'error') {
        body = h(ErrorNote, { message: describe(props.error, t), onRetry: props.onRefresh })
      } else if (items.length === 0) {
        body = h(EmptyState, { title: t('modelsEmpty'), hint: t('modelsEmptyHint') })
      } else {
        body = h(
          'div',
          { className: 'as-table-wrap' },
          h(
            'table',
            { className: 'as-table' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, t('modelCode')),
                h('th', null, t('modelDisplayName')),
                h('th', null, t('modelModule')),
                h('th', null, t('modelKind')),
                h('th', null, t('modelChannel')),
                h('th', null, t('modelCreditColumn')),
                h('th', null, t('statusColumn')),
                h('th', null, t('actionsColumn'))
              )
            ),
            h(
              'tbody',
              null,
              items.map((item, index) =>
                h(ModelRow, {
                  key: textOf(item && item.code) || 'model-' + index,
                  item: item,
                  modules: props.modules,
                  channels: props.channels,
                  pending: !!props.pendingDelete && textOf(item && item.code) === props.pendingDelete,
                  busy: !!props.deletingCode && textOf(item && item.code) === props.deletingCode,
                  onEdit: props.onEdit,
                  onAskDelete: props.onAskDelete,
                  onConfirmDelete: props.onConfirmDelete,
                  onCancelDelete: props.onCancelDelete,
                })
              )
            )
          )
        )
      }

      return h(
        'section',
        { className: 'as-section' },
        h(
          'div',
          { className: 'as-block-title' },
          h('span', null, t('modelsManage')),
          h(
            'span',
            { className: 'as-actions' },
            h('button', { type: 'button', className: 'as-ghost', onClick: props.onRefresh }, t('refresh')),
            h('button', { type: 'button', className: 'as-ghost', onClick: props.onAdd }, t('modelAdd'))
          )
        ),
        h('div', { className: 'as-hint' }, t('modelsHint')),
        props.actionError ? h(ErrorNote, { message: describe(props.actionError, t) }) : null,
        props.notice ? h(StatusNote, { tone: 'ok' }, t(props.notice)) : null,
        // 同渠道段：表单放列表上面，点「新增模型」立刻能看见
        props.form
          ? h(ModelForm, {
              form: props.form,
              editing: props.editing,
              saving: props.saving,
              channels: props.channels,
              modules: props.modules,
              onChange: props.onFormChange,
              onSubmit: props.onSubmit,
              onCancel: props.onCancelForm,
              onReloadModules: props.onReloadModules,
            })
          : null,
        body
      )
    }

    /**
     * 设置视图容器：自己管渠道与模型两份列表状态。
     * 刷新统一靠 tick 自增，跟主面板里「重试」的做法一致。
     */
    function SettingsView(props) {
      const t = pickT(props)

      /* --- 渠道 --- */
      const [channelsTick, setChannelsTick] = useState(0)
      const [channels, setChannels] = useState([])
      const [channelsState, setChannelsState] = useState('loading')
      const [channelsError, setChannelsError] = useState(null)
      const [apiKeyConfigured, setApiKeyConfigured] = useState(false)
      const [channelActionError, setChannelActionError] = useState(null)
      const [channelNotice, setChannelNotice] = useState('')
      const [channelForm, setChannelForm] = useState(null)
      const [channelSaving, setChannelSaving] = useState(false)
      const [channelTest, setChannelTest] = useState(null)
      const [pendingChannelDelete, setPendingChannelDelete] = useState('')
      const [deletingChannelId, setDeletingChannelId] = useState('')

      /* --- 获取可用模型（渠道 → 模型导入） --- */
      /** null = 面板关着；否则 { target, loading, result } */
      const [probe, setProbe] = useState(null)
      const [probingId, setProbingId] = useState('')
      const [importing, setImporting] = useState(false)
      const [importedCount, setImportedCount] = useState(0)

      /* --- 模型 --- */
      const [modelsTick, setModelsTick] = useState(0)
      const [models, setModels] = useState([])
      const [modelsState, setModelsState] = useState('loading')
      const [modelsError, setModelsError] = useState(null)
      const [modelActionError, setModelActionError] = useState(null)
      const [modelNotice, setModelNotice] = useState('')
      const [modelForm, setModelForm] = useState(null)
      const [modelEditing, setModelEditing] = useState(false)
      const [modelSaving, setModelSaving] = useState(false)
      const [pendingModelDelete, setPendingModelDelete] = useState('')
      const [deletingModelCode, setDeletingModelCode] = useState('')
      const [savedModelCode, setSavedModelCode] = useState('')

      useEffect(() => {
        let alive = true
        setChannelsState((prev) => (prev === 'ready' ? 'refreshing' : 'loading'))
        setChannelsError(null)
        apiRequest('/channels')
          .then((data) => {
            if (!alive) return
            setChannels(listOf(data))
            // 密钥是全局一把，接口用 apiKeyConfigured 告诉我们配没配
            setApiKeyConfigured(!!(data && data.apiKeyConfigured))
            setChannelsState('ready')
          })
          .catch((error) => {
            if (!alive) return
            setChannelsError(error)
            setChannelsState('error')
          })
        return () => {
          alive = false
        }
      }, [channelsTick])

      useEffect(() => {
        let alive = true
        setModelsState((prev) => (prev === 'ready' ? 'refreshing' : 'loading'))
        setModelsError(null)
        apiRequest('/models?all=1')
          .then((data) => {
            if (!alive) return
            const items = listOf(data)
            setModels(items)
            setModelsState('ready')
            setModelNotice((prev) => {
              if (!savedModelCode) return prev
              const hit = items.some((item) => item && textOf(item.code) === savedModelCode)
              return hit ? prev : 'modelSavedHidden'
            })
          })
          .catch((error) => {
            if (!alive) return
            setModelsError(error)
            setModelsState('error')
          })
        return () => {
          alive = false
        }
      }, [modelsTick, savedModelCode])

      /* ---------------- 渠道操作 ---------------- */

      const openNewChannel = useCallback(() => {
        setChannelForm(emptyChannelForm())
        setChannelActionError(null)
        setChannelTest(null)
        setChannelNotice('')
      }, [])

      const openEditChannel = useCallback((item) => {
        setChannelForm(channelFormOf(item))
        setChannelActionError(null)
        setChannelTest(null)
        setChannelNotice('')
      }, [])

      const closeChannelForm = useCallback(() => {
        setChannelForm(null)
        setChannelActionError(null)
        setChannelTest(null)
      }, [])

      const submitChannel = useCallback(() => {
        const form = channelForm
        if (!form) return
        let body = null
        try {
          const name = textOf(form.name).trim()
          const baseUrl = textOf(form.baseUrl).trim()
          const timeout = Number(textOf(form.timeoutMs).trim())
          if (!name) throw apiError('channelNameRequired')
          if (!baseUrl) throw apiError('channelBaseUrlRequired')
          if (!isFinite(timeout) || timeout <= 0) throw apiError('channelTimeoutInvalid')

          body = {
            name: name,
            protocol: textOf(form.protocol) || 'openai',
            baseUrl: baseUrl,
            models: (Array.isArray(form.models) ? form.models : []).map((value) => textOf(value).trim()).filter(Boolean),
            enabled: !!form.enabled,
            timeoutMs: timeout,
          }
          if (form.id) {
            body.id = form.id
            // 缺 mapping 时 Host 会写成 {}，等于清空已有别名映射，所以原样带回
            body.mapping = form.mapping && typeof form.mapping === 'object' ? form.mapping : {}
          }
          // 凭证引用：总是显式带上（'' = 退回全局那把），否则删不掉已填的引用
          body.credentialRef = textOf(form.credentialRef).trim()
          // 密钥语义：'' = 清空；非空 = 覆盖；键不存在 = 不改动
          const key = textOf(form.apiKey).trim()
          if (form.clearKey) body.apiKey = ''
          else if (key) body.apiKey = key
        } catch (error) {
          setChannelActionError(error)
          return
        }

        setChannelSaving(true)
        setChannelActionError(null)
        apiRequest('/channels', { method: 'POST', body: body })
          .then(() => {
            setChannelForm(null)
            setChannelTest(null)
            setChannelNotice('channelSaved')
            setChannelsTick((n) => n + 1)
          })
          .catch((error) => setChannelActionError(error))
          .then(() => setChannelSaving(false))
      }, [channelForm])

      const testChannel = useCallback(() => {
        const form = channelForm
        if (!form || !form.id) return
        setChannelActionError(null)
        setChannelTest({ id: form.id, loading: true, result: null })
        apiRequest('/channels/' + encodeURIComponent(form.id) + '/test', { method: 'POST' })
          .then((data) => {
            setChannelTest({
              id: form.id,
              loading: false,
              result: {
                // 接口用 200 + ok:false 表示「连不上」，不是 HTTP 错误
                ok: !!(data && data.ok),
                detail: data && data.detail !== undefined && data.detail !== null ? String(data.detail) : '',
                models:
                  data && Array.isArray(data.models)
                    ? data.models.map((value) => textOf(value)).filter(Boolean)
                    : [],
              },
            })
          })
          .catch((error) => {
            setChannelTest({ id: form.id, loading: false, result: { ok: false, detail: describe(error, t), models: [] } })
          })
      }, [channelForm, t])

      const fillChannelModels = useCallback(
        (models) => {
          setChannelForm((prev) =>
            prev ? Object.assign({}, prev, { models: (Array.isArray(models) ? models : []).map(textOf) }) : prev
          )
        },
        []
      )

      /**
       * 获取上游可用模型。
       *
       * `target` 就是发给 Host 的请求体：`{ channelId }`（渠道行上的按钮）
       * 或 `{ baseUrl, protocol, name }`（表单上的按钮，地址还没保存也能先探）。
       * Host 侧用凭证库里那把全局密钥，所以这里不传 apiKey。
       */
      const runProbe = useCallback(
        (target) => {
          setChannelActionError(null)
          setImportedCount(0)
          setProbe({ target: target, loading: true, result: null })
          // 表单探测用 'draft' 当标记：新渠道还没有 id，但按钮也要能显示「获取中…」
          setProbingId(target && target.channelId ? textOf(target.channelId) : 'draft')
          apiRequest('/probe', { method: 'POST', body: target })
            .then((data) => {
              setProbe({
                target: target,
                loading: false,
                result: {
                  // 接口用 200 + ok:false 表示「连不上」，不是 HTTP 错误
                  ok: !!(data && data.ok),
                  detail: data && data.detail !== undefined && data.detail !== null ? String(data.detail) : '',
                  models:
                    data && Array.isArray(data.models)
                      ? data.models.map((value) => textOf(value)).filter(Boolean)
                      : [],
                },
              })
            })
            .catch((error) => {
              setProbe({
                target: target,
                loading: false,
                result: { ok: false, detail: describe(error, t), models: [] },
              })
            })
            .then(() => setProbingId(''))
        },
        [t]
      )

      /** 表单上的入口：地址还没保存也能探，但必须先有 Base URL */
      const probeFromForm = useCallback(() => {
        const form = channelForm
        if (!form) return
        const baseUrl = textOf(form.baseUrl).trim()
        if (!baseUrl) {
          setChannelActionError(apiError('probeNeedBaseUrl'))
          return
        }
        runProbe({
          baseUrl: baseUrl,
          protocol: textOf(form.protocol) || 'openai',
          name: textOf(form.name).trim() || 'draft',
        })
      }, [channelForm, runProbe])

      /** 列表上的入口：用已保存的渠道（这样导入的模型能挂上 channelId） */
      const probeFromRow = useCallback(
        (id) => {
          if (!id) return
          setProbe(null)
          runProbe({ channelId: textOf(id) })
        },
        [runProbe]
      )

      /**
       * 逐个导入选中项。
       * 不用 Promise.all：一次失败不该让整批静默丢掉，而且要能说清是哪个模型失败。
       */
      const importModels = useCallback(
        (rows) => {
          const list = Array.isArray(rows) ? rows : []
          const channelId = textOf(probe && probe.target && probe.target.channelId)
          if (list.length === 0 || !channelId) return

          setImporting(true)
          setModelActionError(null)
          setImportedCount(0)
          const failures = []
          let done = 0

          const step = (index) => {
            if (index >= list.length) {
              setImporting(false)
              setImportedCount(done)
              setModelsTick((n) => n + 1)
              setChannelsTick((n) => n + 1)
              if (failures.length) setModelActionError(apiError('probeImportFailed', null, failures.join('；')))
              else setProbe(null)
              return
            }
            const row = list[index]
            apiRequest('/models', {
              method: 'POST',
              body: {
                code: row.code,
                displayName: row.code,
                moduleCode: row.moduleCode,
                kind: row.kind,
                // 明确挂到探过的渠道上：否则「兜底渠道」规则可能把请求路由到别的渠道
                channelId: channelId,
                capabilities: {},
                creditCost: 0,
                creditUnit: 'per_call',
                enabled: true,
              },
            })
              .then(() => {
                done += 1
              })
              .catch((error) => {
                failures.push(row.code + '：' + describe(error, t))
              })
              .then(() => step(index + 1))
          }
          step(0)
        },
        [probe, t]
      )

      const deleteChannel = useCallback((id) => {
        setDeletingChannelId(id)
        setChannelActionError(null)
        apiRequest('/channels/' + encodeURIComponent(id), { method: 'DELETE' })
          .then(() => {
            setPendingChannelDelete('')
            setChannelNotice('channelDeleted')
            setChannelsTick((n) => n + 1)
          })
          .catch((error) => setChannelActionError(error))
          .then(() => setDeletingChannelId(''))
      }, [])

      /* ---------------- 模型操作 ---------------- */

      const openNewModel = useCallback(() => {
        const first = Array.isArray(props.modules) && props.modules.length > 0 ? props.modules[0] : null
        setModelForm(emptyModelForm(first && first.code ? first.code : ''))
        setModelEditing(false)
        setModelActionError(null)
        setModelNotice('')
      }, [props.modules])

      const openEditModel = useCallback((item) => {
        setModelForm(modelFormOf(item))
        setModelEditing(true)
        setModelActionError(null)
        setModelNotice('')
      }, [])

      const closeModelForm = useCallback(() => {
        setModelForm(null)
        setModelEditing(false)
        setModelActionError(null)
      }, [])

      const submitModel = useCallback(() => {
        const form = modelForm
        if (!form) return
        let body = null
        try {
          const code = textOf(form.code).trim()
          const moduleCode = textOf(form.moduleCode).trim()
          const kind = textOf(form.kind).trim()
          if (!code) throw apiError('modelCodeRequired')
          if (!moduleCode) throw apiError('modelModuleRequired')
          if (!kind) throw apiError('modelKindRequired')
          const caps = parseCapabilities(form.capabilitiesText)
          if (caps.error !== undefined) throw apiError('modelCapabilitiesInvalid', null, caps.error || undefined)
          const cost = Number(textOf(form.creditCost).trim())
          body = {
            code: code,
            displayName: textOf(form.displayName).trim() || code,
            moduleCode: moduleCode,
            kind: kind,
            // 空字符串会让 Host 存下 ''，语义上不如 null 干净
            channelId: textOf(form.channelId).trim() || null,
            capabilities: caps.value,
            creditCost: isFinite(cost) && cost > 0 ? cost : 0,
            creditUnit: textOf(form.creditUnit).trim() || 'per_call',
            enabled: !!form.enabled,
          }
        } catch (error) {
          setModelActionError(error)
          return
        }

        setModelSaving(true)
        setModelActionError(null)
        apiRequest('/models', { method: 'POST', body: body })
          .then(() => {
            setModelForm(null)
            setModelEditing(false)
            setSavedModelCode(body.code)
            setModelNotice('modelSaved')
            setModelsTick((n) => n + 1)
          })
          .catch((error) => setModelActionError(error))
          .then(() => setModelSaving(false))
      }, [modelForm])

      const deleteModel = useCallback((code) => {
        setDeletingModelCode(code)
        setModelActionError(null)
        // code 允许含斜杠（zhipu/glm-5.3），路径段必须编码
        apiRequest('/models/' + encodeURIComponent(code), { method: 'DELETE' })
          .then(() => {
            setPendingModelDelete('')
            setModelNotice('modelDeleted')
            setModelsTick((n) => n + 1)
          })
          .catch((error) => setModelActionError(error))
          .then(() => setDeletingModelCode(''))
      }, [])

      return h(
        'div',
        { className: 'as-settings' },
        h(ChannelSection, {
          items: channels,
          models: models,
          modules: props.modules,
          state: channelsState,
          error: channelsError,
          actionError: channelActionError,
          notice: channelNotice,
          apiKeyConfigured: apiKeyConfigured,
          form: channelForm,
          test: channelTest,
          saving: channelSaving,
          pendingDelete: pendingChannelDelete,
          deletingId: deletingChannelId,
          probe: probe,
          probingId: probingId,
          importing: importing,
          importedCount: importedCount,
          onRefresh: () => setChannelsTick((n) => n + 1),
          onAdd: openNewChannel,
          onEdit: openEditChannel,
          onFormChange: setChannelForm,
          onSubmit: submitChannel,
          onTest: testChannel,
          onProbeDraft: probeFromForm,
          onProbe: probeFromRow,
          onImport: importModels,
          onCloseProbe: () => setProbe(null),
          onCancelForm: closeChannelForm,
          onFillModels: fillChannelModels,
          onAskDelete: setPendingChannelDelete,
          onConfirmDelete: deleteChannel,
          onCancelDelete: () => setPendingChannelDelete(''),
        }),
        h(ModelSection, {
          items: models,
          state: modelsState,
          error: modelsError,
          actionError: modelActionError,
          notice: modelNotice,
          modules: props.modules,
          channels: channels,
          form: modelForm,
          editing: modelEditing,
          saving: modelSaving,
          pendingDelete: pendingModelDelete,
          deletingCode: deletingModelCode,
          onRefresh: () => setModelsTick((n) => n + 1),
          onAdd: openNewModel,
          onEdit: openEditModel,
          onFormChange: setModelForm,
          onSubmit: submitModel,
          onCancelForm: closeModelForm,
          onAskDelete: setPendingModelDelete,
          onConfirmDelete: deleteModel,
          onCancelDelete: () => setPendingModelDelete(''),
          onReloadModules: props.onReloadModules,
        })
      )
    }

    /* ================================================================ *
     * 主面板
     * ================================================================ */

    function StudioPage(props) {
      const t = pickT(props)
      const apiBase = (props && props.apiBase) || API_BASE

      // 两个视图：'studio' 出图出稿，'settings' 配渠道与模型
      const [view, setView] = useState('studio')

      const [modulesTick, setModulesTick] = useState(0)
      const [modules, setModules] = useState([])
      const [modulesState, setModulesState] = useState('loading')
      const [modulesError, setModulesError] = useState(null)

      const [moduleCode, setModuleCode] = useState('')

      const [treeTick, setTreeTick] = useState(0)
      // 偏好（上次选的模块/模型/分类/尺寸）。null = 还没从 Host 拿到。
      const [prefs, setPrefs] = useState(null)

      const [tree, setTree] = useState([])
      const [treeState, setTreeState] = useState('idle')
      const [treeError, setTreeError] = useState(null)
      const [categoryId, setCategoryId] = useState('')

      const [sizesTick, setSizesTick] = useState(0)
      const [sizes, setSizes] = useState([])
      const [sizesState, setSizesState] = useState('idle')
      const [sizesError, setSizesError] = useState(null)
      const [sizeId, setSizeId] = useState('')
      const [count, setCount] = useState(1)

      const [modelsTick, setModelsTick] = useState(0)
      const [models, setModels] = useState([])
      const [modelsState, setModelsState] = useState('idle')
      const [modelsError, setModelsError] = useState(null)
      const [modelCode, setModelCode] = useState('')

      const [prompt, setPrompt] = useState('')
      const [submitting, setSubmitting] = useState(false)
      const [submitError, setSubmitError] = useState(null)

      const [task, setTask] = useState(null)
      const [pollError, setPollError] = useState(null)
      const [canceling, setCanceling] = useState(false)

      const [worksTick, setWorksTick] = useState(0)
      const [works, setWorks] = useState([])
      const [worksState, setWorksState] = useState('loading')
      const [worksError, setWorksError] = useState(null)
      // 作品库的筛选 / 保存状态：savingId 是正在落盘的哪一件，saved 是刚保存成功的那件
      const [worksFilter, setWorksFilter] = useState('all')
      const [savingWorkId, setSavingWorkId] = useState('')
      const [savedWork, setSavedWork] = useState(null)
      const [worksNotice, setWorksNotice] = useState(null)

      const [preview, setPreview] = useState(null)
      const [notice, setNotice] = useState(null)
      const rootRef = React.useRef(null)

      const taskId = task && task.id ? String(task.id) : ''
      const taskActive = isTaskActive(task)

      /*
       * 刷新后把最近一次任务捡回来。
       * 没有这一步，按 F5 之后「生成结果」就空了——任务其实还在 Host 的库里，
       * 用户刚出的那条视频却像丢了。只认 6 小时以内（或还在跑）的那一条，
       * 免得一周后进面板迎面撞上一张陈年旧卡片。
       */
      useEffect(() => {
        let alive = true
        apiRequest('/tasks?limit=1')
          .then((data) => {
            if (!alive) return
            const latest = listOf(data)[0] || null
            if (!latest) return
            const created = Date.parse(String(latest.createdAt ?? ''))
            const fresh = Number.isFinite(created) && Date.now() - created < 6 * 60 * 60 * 1000
            if (fresh || isTaskActive(latest)) setTask((prev) => prev || latest)
          })
          .catch(() => { /* 拿不到历史任务不影响创作 */ })
        return () => {
          alive = false
        }
      }, [])

      /* --- 偏好：先读 Host，读不到再退回 localStorage（首屏缓存） --- */
      useEffect(() => {
        let alive = true
        apiRequest('/prefs')
          .then((data) => {
            if (!alive) return
            const items = data && data.items && typeof data.items === 'object' ? data.items : {}
            setPrefs(items)
            // 顺手把服务端值写进本地缓存，下次首屏更快
            for (const key of Object.keys(items)) {
              if (typeof items[key] === 'string') writePref(key, items[key])
            }
          })
          .catch(() => {
            // Host 读不到就用本地缓存：功能照旧，只是少了跨浏览器同步
            if (alive) setPrefs({})
          })
        return () => {
          alive = false
        }
      }, [])

      /** 读一个偏好：Host 的值优先，没有再退回本地缓存 */
      const prefGet = useCallback((key) => {
        if (prefs && typeof prefs[key] === 'string' && prefs[key]) return prefs[key]
        return readPref(key)
      }, [prefs])

      /** 写偏好：同时更新内存、本地缓存与服务端 */
      const prefSet = useCallback((key, value) => {
        setPrefs((prev) => Object.assign({}, prev || {}, { [key]: value }))
        writePref(key, value)
        apiRequest('/prefs', { method: 'POST', body: { key: key, value: value } })
          .catch(() => { /* 服务端写失败也不影响本地记忆 */ })
      }, [])

      /* --- 模块：偏好到位后再拉，避免「先按默认模块拉一遍再跳」的闪动 --- */
      useEffect(() => {
        if (prefs === null) return undefined
        let alive = true
        setModulesState('loading')
        setModulesError(null)
        apiRequest('/modules')
          .then((data) => {
            if (!alive) return
            const items = listOf(data)
            setModules(items)
            setModulesState('ready')
            // 优先回到上次用的模块；那个模块没了才退回第一个
            setModuleCode((prev) => {
              if (prev) return prev
              const saved = prefGet('lastModule')
              if (saved && items.some((item) => item && textOf(item.code) === saved)) return saved
              return items[0] && items[0].code ? String(items[0].code) : ''
            })
          })
          .catch((error) => {
            if (!alive) return
            setModules([])
            setModulesError(error)
            setModulesState('error')
          })
        return () => {
          alive = false
        }
      }, [modulesTick, prefs, prefGet])

      /* --- 换模块：分类树和模型都跟着重建，旧选择清空 --- */
      useEffect(() => {
        if (!moduleCode) {
          setTree([])
          setTreeState('idle')
          setCategoryId('')
          return undefined
        }
        let alive = true
        setCategoryId('')
        setTreeState('loading')
        setTreeError(null)
        prefSet('lastModule', moduleCode)
        apiRequest('/tree?module=' + encodeURIComponent(moduleCode))
          .then((data) => {
            if (!alive) return
            const items = listOf(data)
            setTree(items)
            setTreeState('ready')
            // 恢复该模块上次选的分类（分类被删了就退回「全部」）
            const savedCategory = prefGet('category:' + moduleCode)
            if (savedCategory && findNode(items, savedCategory)) setCategoryId(savedCategory)
          })
          .catch((error) => {
            if (!alive) return
            setTree([])
            setTreeError(error)
            setTreeState('error')
          })
        return () => {
          alive = false
        }
      }, [moduleCode, treeTick])

      useEffect(() => {
        if (!moduleCode) {
          setModels([])
          setModelsState('idle')
          setModelCode('')
          return undefined
        }
        let alive = true
        setModelsState('loading')
        setModelsError(null)
        apiRequest('/models?module=' + encodeURIComponent(moduleCode))
          .then((data) => {
            if (!alive) return
            const items = listOf(data)
            setModels(items)
            setModelsState('ready')
            // 优先回到这个模块上次选的模型；它被删/停用了才退回第一个
            const saved = prefGet('model:' + moduleCode)
            const hit = (code) => (items.some((item) => item && textOf(item.code) === code) ? code : '')
            const pick = hit(saved) || (items.length > 0 && items[0].code ? String(items[0].code) : '')
            setModelCode(pick)
            // 把「当前生效的选择」也记下来：用户可能从没点过下拉框（一直是自动选中的第一个），
            // 只在 onChange 里记会导致「看起来记住了、刷新又变回去」
            if (pick && pick !== saved) prefSet('model:' + moduleCode, pick)
          })
          .catch((error) => {
            if (!alive) return
            setModels([])
            setModelsError(error)
            setModelsState('error')
          })
        return () => {
          alive = false
        }
      }, [moduleCode, modelsTick])

      /* --- 尺寸：模块级和分类级都从同一个接口拿，categoryId 为空就是模块级 --- */
      useEffect(() => {
        if (!moduleCode) {
          setSizes([])
          setSizesState('idle')
          setSizeId('')
          return undefined
        }
        let alive = true
        setSizesState('loading')
        setSizesError(null)
        const query =
          '/sizes?module=' + encodeURIComponent(moduleCode) +
          (categoryId ? '&categoryId=' + encodeURIComponent(categoryId) : '')
        apiRequest(query)
          .then((data) => {
            if (!alive) return
            const items = listOf(data)
            setSizes(items)
            setSizesState('ready')

            /*
             * 选哪个尺寸：**分类自带的比例优先**。
             * 选了「商品主图」就自动是 1:1、「小红书封面」自动是 3:4 —— 用户不用再挑。
             * 分类没有专属比例（例如「自由出图」）时，才用模块级默认值 / 上次选过的那个。
             */
            const own = items.filter((item) => item && !item.moduleLevel)
            const pool = own.length > 0 ? own : items
            const preferred =
              pool.filter((item) => item && item.isDefault)[0]
              || pool[0]
              || items[0]
            const nextId = preferred && preferred.id ? String(preferred.id) : ''
            const saved = prefGet('size:' + moduleCode + ':' + (categoryId || '-'))
            const savedHit = items.filter((item) => item && String(item.id) === saved)[0]

            const effective = own.length > 0 ? nextId : (savedHit ? String(savedHit.id) : nextId)
            setSizeId((prev) => {
              // 分类有专属比例：直接套用分类的默认值（这就是「自动匹配」）
              if (own.length > 0) return nextId
              // 没有专属比例：保留用户在这个作用域下选过的那个
              if (savedHit) return String(savedHit.id)
              if (prev && items.some((item) => item && String(item.id) === prev)) return prev
              return nextId
            })
            // 自动选中的尺寸也落盘，下次同样能回到它
            const sizeKey = 'size:' + moduleCode + ':' + (categoryId || '-')
            if (effective && effective !== saved) prefSet(sizeKey, effective)
          })
          .catch((error) => {
            if (!alive) return
            setSizes([])
            setSizesError(error)
            setSizesState('error')
          })
        return () => {
          alive = false
        }
      }, [moduleCode, categoryId, sizesTick])

      /* --- 作品库 --- */
      useEffect(() => {
        let alive = true
        setWorksState((prev) => (prev === 'ready' ? 'refreshing' : 'loading'))
        setWorksError(null)
        // 取满一页：筛选在本地做，切类型不用再打一次接口
        const query = worksFilter === 'all' ? '/works?limit=60' : '/works?limit=60&kind=' + encodeURIComponent(worksFilter)
        apiRequest(query)
          .then((data) => {
            if (!alive) return
            setWorks(listOf(data))
            setWorksState('ready')
          })
          .catch((error) => {
            if (!alive) return
            setWorksError(error)
            setWorksState('error')
          })
        return () => {
          alive = false
        }
      }, [worksTick, worksFilter])

      /* --- 保存作品到磁盘：拿到绝对路径后显示出来（可复制） --- */
      const saveWork = useCallback((item) => {
        const id = textOf(item && item.id)
        if (!id) return
        setSavingWorkId(id)
        setWorksNotice(null)
        apiRequest('/works/' + encodeURIComponent(id) + '/save', { method: 'POST' })
          .then((data) => {
            const savedPath = textOf(data && data.path)
            setSavedWork({ id: id, path: savedPath })
            setWorksNotice({ ok: true, text: t('saveOk', { path: savedPath }) })
          })
          .catch((error) => {
            setWorksNotice({ ok: false, text: describe(error, t) })
          })
          .then(() => setSavingWorkId(''))
      }, [t])

      const copySavedPath = useCallback((pathText) => {
        copyToClipboard(pathText, rootRef.current).then(
          (ok) => setWorksNotice({ ok: !!ok, text: ok ? t('pathCopied') : t('copyFailed') }),
          () => setWorksNotice({ ok: false, text: t('copyFailed') })
        )
      }, [t])

      /*
       * 任务轮询：只在 pending/running 时开定时器。
       * 依赖里放的是「任务 id + 是否活跃」，而不是整个 task 对象——
       * 否则每次轮询回来都会重建定时器，变成响应驱动而不是 3 秒一次。
       * cleanup 里必须 clearInterval：组件卸载后还在打接口是最典型的泄漏。
       */
      useEffect(() => {
        if (!taskId || !taskActive) return undefined
        let alive = true
        let attempts = 0
        // 上限兜底：Host 自己也有 taskTimeoutSec，但面板不能假设对面一定会收尾，
        // 否则页面开着就会每 3 秒打一次接口到天荒地老（200 × 3s ≈ 10 分钟）
        const MAX_ATTEMPTS = 200
        const timer = setInterval(() => {
          // 页面在后台时不轮询：既省接口也不影响回来时的下一次拉取
          if (typeof document !== 'undefined' && document.hidden) return
          if (attempts >= MAX_ATTEMPTS) {
            clearInterval(timer)
            setPollError(apiError('pollGaveUp'))
            return
          }
          attempts += 1
          apiRequest('/task/' + encodeURIComponent(taskId))
            .then((data) => {
              if (!alive) return
              const next = data && data.task ? data.task : null
              if (!next) return
              setPollError(null)
              setTask(next)
              if (next.status === 'succeeded') {
                // 出片成功顺手刷新作品库
                setWorksTick((n) => n + 1)
              }
            })
            .catch((error) => {
              if (!alive) return
              setPollError(error)
            })
        }, POLL_INTERVAL_MS)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [taskId, taskActive])

      /* --- 复制提示 1.8 秒后自动消失 --- */
      useEffect(() => {
        if (!notice) return undefined
        const timer = setTimeout(() => setNotice(null), 1800)
        return () => clearTimeout(timer)
      }, [notice])

      /* --- 看大图时按 Esc 关闭 --- */      useEffect(() => {
        if (!preview) return undefined
        if (typeof document === 'undefined' || !document.addEventListener) return undefined
        const onKeyDown = (event) => {
          if (event && event.key === 'Escape') setPreview(null)
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [preview])

      const selectedSize = useMemo(
        () => sizes.filter((item) => item && String(item.id) === sizeId)[0] || null,
        [sizes, sizeId]
      )
      const selectedCategory = useMemo(() => findNode(tree, categoryId), [tree, categoryId])
      const activeModule = useMemo(
        () => modules.filter((item) => item && String(item.code) === moduleCode)[0] || null,
        [modules, moduleCode]
      )
      // 有像素尺寸的模块（图片/视频）才问「生成数量」
      const usesCount = !!(selectedSize && (typeof selectedSize.width === 'number' || typeof selectedSize.height === 'number'))
      // Host 在 /modules 上标了 supported：catalog 里的 canvas（无限画布）还没有尺寸，
      // 也就没有模型能产出它，属于「这一版做不了」而不是「你还没配」
      const moduleUnsupported = !!(activeModule && activeModule.supported === false)

      const selectedModel = useMemo(
        () => models.filter((item) => item && textOf(item.code) === modelCode)[0] || null,
        [models, modelCode]
      )
      /**
       * 可选的「生成数量」由模型的 capabilities.maxCount 决定（缺省 4）。
       * 固定列 1/2/4 会在「一次只出一张」的渠道上骗人：用户选了 4，
       * Host 按 maxCount 悄悄夹成 1，面板上却什么都不说。
       */
      const countOptions = useMemo(() => {
        const raw = Number(selectedModel && selectedModel.capabilities && selectedModel.capabilities.maxCount)
        const max = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 4
        const allowed = [1, 2, 4].filter((value) => value <= max)
        return allowed.length > 0 ? allowed : [1]
      }, [selectedModel])

      // 换到「一次只出一张」的模型时把已选张数收回来，
      // 否则面板显示 4、Host 按 maxCount 夹成 1，用户看到的和发生的不一致
      useEffect(() => {
        if (countOptions.indexOf(count) < 0) setCount(countOptions[countOptions.length - 1] ?? 1)
      }, [countOptions, count])

      const copyAsset = useCallback((key, text) => {
        // 兜底复制要有个自家容器可用，所以把面板根节点传下去
        copyToClipboard(text, rootRef.current).then(
          (ok) => setNotice({ key: key, ok: !!ok }),
          () => setNotice({ key: key, ok: false })
        )
      }, [])

      const submit = useCallback(() => {
        const text = prompt.trim()
        if (!text) {
          setSubmitError(apiError('promptRequired'))
          return
        }
        if (!modelCode) {
          setSubmitError(apiError('modelRequired'))
          return
        }
        const body = { moduleCode: moduleCode, modelCode: modelCode, prompt: text }
        if (categoryId) body.categoryId = categoryId
        const params = buildParams(selectedSize, count)
        if (params) body.params = params

        setSubmitting(true)
        setSubmitError(null)
        setPollError(null)
        apiRequest('/generate', { method: 'POST', body: body })
          .then((data) => {
            const id = data && data.taskId ? String(data.taskId) : ''
            if (!data || data.ok === false || !id) {
              throw apiError('generateFailed', null, data && data.error ? String(data.error) : undefined)
            }
            // 接口只回 taskId，先摆一张乐观的卡片，细节交给轮询补全
            setTask({
              id: id,
              status: 'pending',
              progress: 0,
              moduleCode: moduleCode,
              modelCode: modelCode,
              kind: '',
              prompt: text,
              params: params || {},
              outputAssets: [],
              error: null,
            })
          })
          .catch((error) => {
            setSubmitError(error)
            // 提交失败时 Host 已经把任务落库成 failed 了：把那张卡片也摆出来，
            // 否则用户只看到一条红字，任务列表里却躺着一条看不见的失败记录
            const failedId = error && error.body && error.body.taskId ? String(error.body.taskId) : ''
            if (!failedId) return
            apiRequest('/task/' + encodeURIComponent(failedId))
              .then((data) => {
                if (data && data.task) setTask(data.task)
              })
              .catch(() => { /* 拿不到就只留红字 */ })
          })
          .then(() => setSubmitting(false))
      }, [prompt, moduleCode, modelCode, categoryId, selectedSize, count])

      const cancelTask = useCallback(() => {
        if (!taskId) return
        setCanceling(true)
        apiRequest('/task/' + encodeURIComponent(taskId) + '/cancel', { method: 'POST' })
          .then(() => {
            setTask((prev) => (prev ? Object.assign({}, prev, { status: 'canceled' }) : prev))
          })
          .catch((error) => setSubmitError(error))
          .then(() => setCanceling(false))
      }, [taskId])

      const canSubmit = !!moduleCode && !!modelCode && prompt.trim().length > 0 && !submitting && !taskActive && !moduleUnsupported

      /* ---------------- 左栏 ---------------- */

      let modulesBody
      if (modulesState === 'loading') modulesBody = h('div', { className: 'as-hint' }, t('loading'))
      else if (modulesState === 'error') {
        modulesBody = h(ErrorNote, {
          message: describe(modulesError, t),
          onRetry: () => setModulesTick((n) => n + 1),
        })
      } else if (modules.length === 0) {
        modulesBody = h(EmptyState, {
          title: t('emptyModules'),
          hint: t('emptyModulesHint'),
          action: { label: t('goToSettings'), onClick: () => setView('settings') },
          endpoint: t('endpointHint', { endpoint: endpointOf(apiBase, '/modules') }),
        })
      } else {
        modulesBody = h(
          'div',
          { className: 'as-seg', role: 'tablist' },
          modules.map((item, index) => {
            const code = item && item.code ? String(item.code) : ''
            const isActive = code !== '' && code === moduleCode
            const supported = !(item && item.supported === false)
            const name = (item && (item.name || item.code)) || code
            const hint = supported
              ? (item && item.description) || ''
              : t('unsupportedBadge')
            return h(
              'button',
              {
                key: code || 'module-' + index,
                type: 'button',
                role: 'tab',
                'aria-selected': isActive ? 'true' : 'false',
                className:
                  'as-seg-btn' + (isActive ? ' is-active' : '') + (supported ? '' : ' is-unsupported'),
                title: hint,
                onClick: () => setModuleCode(code),
              },
              name,
              supported ? null : h('span', { className: 'as-seg-tag' }, t('unsupportedBadge'))
            )
          })
        )
      }

      let treeBody
      if (!moduleCode) treeBody = h('div', { className: 'as-hint' }, t('emptyModules'))
      else if (treeState === 'loading') treeBody = h('div', { className: 'as-hint' }, t('loading'))
      else if (treeState === 'error') {
        // 重试靠 tick 自增：直接把同样的 moduleCode 再 set 一次不会触发 effect
        treeBody = h(ErrorNote, { message: describe(treeError, t), onRetry: () => setTreeTick((n) => n + 1) })
      } else if (tree.length === 0) treeBody = h(EmptyState, { title: t('emptyTree') })
      else {
        treeBody = h(CategoryTree, {
          items: tree,
          depth: 0,
          selectedId: categoryId,
          onSelect: (item) => {
            const next = item && item.id ? String(item.id) : ''
            setCategoryId(next)
            prefSet('category:' + moduleCode, next)
          },
        })
      }

      let sizesBody
      if (sizesState === 'loading') sizesBody = h('div', { className: 'as-hint' }, t('loading'))
      else if (sizesState === 'error') {
        sizesBody = h(ErrorNote, { message: describe(sizesError, t), onRetry: () => setSizesTick((n) => n + 1) })
      } else if (sizes.length === 0) sizesBody = h(EmptyState, { title: t('emptySizes') })
      else {
        sizesBody = h(SizeChips, {
          items: sizes,
          selectedId: sizeId,
          onSelect: (size) => {
            const next = size && size.id ? String(size.id) : ''
            setSizeId(next)
            prefSet('size:' + moduleCode + ':' + (categoryId || '-'), next)
          },
        })
      }

      const sidebar = h(
        'aside',
        { className: 'as-side' },
        h(
          'div',
          { className: 'as-block' },
          h('div', { className: 'as-block-title' }, h('span', null, t('modules'))),
          modulesBody
        ),
        h(
          'div',
          { className: 'as-block' },
          h(
            'div',
            { className: 'as-block-title' },
            h('span', null, t('categories')),
            selectedCategory ? h('span', { className: 'as-meta' }, selectedCategory.name || '') : null
          ),
          treeBody,
          tree.length > 0 && categoryId
            ? h(
                'button',
                { type: 'button', className: 'as-ghost', onClick: () => setCategoryId('') },
                t('allCategories')
              )
            : null
        ),
        h(
          'div',
          { className: 'as-block' },
          h(
            'div',
            { className: 'as-block-title' },
            h('span', null, t('sizes')),
            selectedSize ? h('span', { className: 'as-meta' }, sizeTitle(selectedSize)) : null
          ),
          sizesBody
        )
      )

      /* ---------------- 右栏 ---------------- */

      let modelsBody
      if (modelsState === 'loading') modelsBody = h('div', { className: 'as-hint' }, t('loading'))
      else if (modelsState === 'error') {
        modelsBody = h(ErrorNote, { message: describe(modelsError, t), onRetry: () => setModelsTick((n) => n + 1) })
      } else if (models.length === 0) {
        modelsBody = h(EmptyState, {
          title: t('emptyModels'),
          hint: t('emptyModelsHint'),
          // 空态里必须有一条通往设置的路，否则用户只能盯着提示猜「右上角」在哪
          action: { label: t('goToSettings'), onClick: () => setView('settings') },
        })
      } else {
        modelsBody = h(
          'select',
          {
            className: 'as-select',
            value: modelCode,
            onChange: (event) => {
              const next = textOf(event.target.value)
              setModelCode(next)
              // 记住每个模块各自的选择：下次打开直接回到这个模型
              prefSet('model:' + moduleCode, next)
            },
            'aria-label': t('model'),
          },
          h('option', { value: '' }, t('modelPlaceholder')),
          models.map((model, index) => {
            const code = model && model.code ? String(model.code) : ''
            const name = (model && (model.displayName || model.code)) || code
            // 只有真的填了消耗才显示：0 的默认值全是 "(0 per_call)"，纯噪音
            const costValue = Number(model && model.creditCost)
            const cost = Number.isFinite(costValue) && costValue > 0
              ? '（' + costValue + ' ' + (model.creditUnit || '') + '）'
              : ''
            return h('option', { key: code || 'model-' + index, value: code }, name + cost)
          })
        )
      }

      const promptBlock = h(
        'div',
        { className: 'as-block' },
        h(
          'div',
          { className: 'as-block-title' },
          h('span', null, t('prompt')),
          h('span', { className: 'as-meta', title: t('promptLimit', { max: PROMPT_MAX }) },
            t('promptCounter', { count: prompt.length, max: PROMPT_MAX }))
        ),
        h('textarea', {
          className: 'as-textarea',
          value: prompt,
          maxLength: PROMPT_MAX,
          placeholder: t('promptPlaceholder'),
          'aria-label': t('prompt'),
          onChange: (event) => setPrompt(String(event.target.value || '').slice(0, PROMPT_MAX)),
        })
      )

      const actions = h(
        'div',
        { className: 'as-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'as-primary',
            disabled: !canSubmit,
            title: taskActive ? t('generateBusy') : t('generate'),
            onClick: submit,
          },
          submitting ? t('generating') : t('generate')
        ),
        taskActive ? h('span', { className: 'as-hint' }, t('generateBusy')) : null
      )

      const main = h(
        'section',
        { className: 'as-main' },
        // 模块这一版做不了时，先说清楚，再把模型/描述/生成按钮收起来——
        // 让用户对着一个永远生成不了的模块配模型是最坏的一种引导
        moduleUnsupported
          ? h(EmptyState, {
              title: t('unsupportedModule', { name: (activeModule && (activeModule.name || activeModule.code)) || moduleCode }),
              hint: t('emptySizes'),
            })
          : h(
              'div',
              { className: 'as-row' },
              h(
                'div',
                { className: 'as-field' },
                h('span', { className: 'as-label' }, t('model')),
                modelsBody
              ),
              usesCount
                ? h(
                    'div',
                    { className: 'as-field', style: { flex: '0 0 auto' } },
                    h('span', { className: 'as-label' }, t('count')),
                    h(SizeChips, {
                      // 可选张数跟模型的 capabilities.maxCount 走：
                      // 固定给 1/2/4 会在「一次只出一张」的渠道上骗人——
                      // 用户选了 4，Host 按 maxCount 夹成 1，面板却毫无提示
                      items: countOptions.map((value) => ({ id: 'count-' + value, label: String(value) })),
                      selectedId: 'count-' + count,
                      onSelect: (item) => setCount(Number(String(item.id).replace('count-', '')) || 1),
                    })
                  )
                : null
            ),
        moduleUnsupported ? null : promptBlock,
        moduleUnsupported ? null : actions,
        submitError ? h(ErrorNote, { message: describe(submitError, t) }) : null,
        pollError ? h(ErrorNote, { message: describe(pollError, t) }) : null,
        task ? h(TaskCard, { task: task, canceling: canceling, onCancel: cancelTask }) : null,
        h(ResultArea, { task: task, notice: notice, onPreview: setPreview, onCopy: copyAsset })
      )

      return h(
        'div',
        { className: 'as-root', ref: rootRef, 'data-scheme': props.scheme === 'dark' ? 'dark' : 'light' },
        // 组件局部样式：随组件卸载一起移除，不会污染全局
        h('style', null, CSS),
        h(
          'header',
          { className: 'as-head' },
          h(
            'div',
            null,
            h('h2', { className: 'as-title' }, t('panel')),
            h(
              'p',
              { className: 'as-subtitle' },
              view === 'settings'
                ? t('settingsSubtitle')
                : activeModule && activeModule.description
                  ? activeModule.description
                  : t('subtitle')
            )
          ),
          h(
            'div',
            { className: 'as-head-actions' },
            h(
              'button',
              {
                type: 'button',
                className: view === 'settings' ? 'as-ghost is-active' : 'as-ghost',
                onClick: () => setView(view === 'settings' ? 'studio' : 'settings'),
              },
              view === 'settings' ? t('backToStudio') : t('settings')
            )
          )
        ),
        view === 'settings'
          ? h(SettingsView, {
              t: props.t,
              modules: modules,
              onReloadModules: () => setModulesTick((n) => n + 1),
            })
          : h('div', { className: 'as-body' }, sidebar, main),
        view === 'settings'
          ? null
          : h(WorksGallery, {
              items: works,
              // 原样传下去：刷新中（refreshing）也要有反馈，不然点「刷新」像没反应
              state: worksState,
              error: describe(worksError, t),
              filter: worksFilter,
              onFilter: setWorksFilter,
              savingId: savingWorkId,
              saved: savedWork,
              notice: worksNotice,
              onSave: saveWork,
              onCopyPath: copySavedPath,
              onRefresh: () => setWorksTick((n) => n + 1),
              onPreview: setPreview,
            }),
        preview ? h(PreviewOverlay, { preview: preview, onClose: () => setPreview(null) }) : null
      )
    }

    /* ================================================================ *
     * 主题方案（浅色 / 深色）
     *
     * 面板用的是自己的蓝白调色板，但深色模式必须跟着宿主走：
     * `ctx.get('theme')` 读当前 colorScheme，`theme/change` 事件跟随切换。
     * 主题服务是可选的，拿不到就当浅色——绝不能因此让面板不渲染。
     * ================================================================ */

    /** 当前方案；由 apply 里的订阅更新 */
    let currentScheme = 'light'
    /** 订阅者（面板根组件挂载时注册） */
    const schemeListeners = new Set()

    function schemeOf(snapshot) {
      return snapshot && snapshot.active && snapshot.active.colorScheme === 'dark' ? 'dark' : 'light'
    }

    /**
     * 面板外壳：把主题方案作为 data-scheme 交给 CSS，并在 theme/change 时重渲染。
     * 单独包一层是因为 StudioPage 拿不到 ctx（它只收 props）。
     */
    function StudioShell(props) {
      const [scheme, setScheme] = useState(currentScheme)
      useEffect(() => {
        setScheme(currentScheme)
        schemeListeners.add(setScheme)
        return () => {
          schemeListeners.delete(setScheme)
        }
      }, [])
      return h(StudioPage, Object.assign({}, props, { scheme: scheme }))
    }

    /* ================================================================ *
     * 插件入口
     * ================================================================ */

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // 词典内联注册；同一个 (ns, locale) 重复注册会抛错，所以只在 effect 里注册一次
        ctx.effect(
          () => ctx.locale.register(NS, { zh: DICT_ZH, en: DICT_EN }),
          'ai-studio: dictionaries'
        )
        const t = ctx.locale.bind(NS)

        // 主题：读初值 + 跟随切换。两个失败点都吞掉（老版本没有 theme 服务也要能用）。
        ctx.effect(() => {
          try {
            currentScheme = schemeOf(ctx.get('theme')?.getTheme())
          } catch {
            currentScheme = 'light'
          }
          const off = ctx.on('theme/change', (snapshot) => {
            currentScheme = schemeOf(snapshot)
            for (const listener of schemeListeners) listener(currentScheme)
          })
          return () => {
            try { off?.() } catch { /* 已随上下文回收 */ }
          }
        }, 'ai-studio: theme scheme')

        // 中央面板：key 唯一必填，'conversation' 之类的名字已经被占了
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: 'ai-studio',
              locale: NS,
              // 面板只需要知道自己被挂在哪个接口前缀下，出错时能显示出来
              inject: () => ({ apiBase: API_BASE }),
            },
            StudioShell
          )
        )

        // 侧边栏条目：id 必须等于 main 的 key，侧边栏据此选中面板；
        // label 用 thunk，切语言时会自动重新取值
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: 'ai-studio',
              order: 10,
              label: () => t('panel'),
              locale: NS,
            },
            StudioIcon
          )
        )
      },
    }
  },
})
