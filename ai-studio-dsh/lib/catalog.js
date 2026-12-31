/**
 * AI 创作台「分类树 + 尺寸预设」种子数据 —— 纯 JS 数据模块，不依赖数据库。
 *
 * ── 来源 ────────────────────────────────────────────────────────────────
 * 逐条复制自 ai-studio/apps/api/src/db/seed.ts 中的 IMAGE_MODULE / COPY_MODULE /
 * VIDEO_MODULE / CANVAS_MODULE（即 seedCatalog() 写进 modules、categories、
 * size_presets 三张表的那份数据）。name / slug / description / promptTemplate /
 * params / label / aspectRatio / width / height / tier / durationSec / isDefault
 * 全部逐字保留，没有改写、没有补充、也没有遗漏；sort 沿用源码里的 `index * 10`。
 *
 * seed.ts 里的「MOCK 自测渠道」与 mock-image-v1 / mock-copy-v1 / mock-video-v1
 * 属于渠道与模型预设（provider_channels / model_presets），不是分类数据，
 * 因此**不在**本模块内。
 *
 * ── 为什么 id 不用随机 uuid ─────────────────────────────────────────────
 * 原实现里 categories.id 是数据库 `defaultRandom()` 生成的 uuid，稳定性由数据库保证。
 * 插件是单用户的、没有数据库，而这份数据是**静态的、会被工具参数引用的配置**：
 *   · 可复现：每次加载、每台机器、每个会话得到的 id 必须完全一致，否则上一轮存下的
 *     id 下一轮就找不回来了；
 *   · 可引用：模型在工具参数里用中文场景名（"商品主图"）指定分类时，我们要能把它翻译成
 *     一个 id，并在后续调用里用同一个 id 反查；
 *   · 可读可改：用户直接编辑本文件，路径形式的 id 一眼能看出它属于哪个模块、哪条父链。
 * 所以 id 由 slug 路径拼成：`<模块 code>/<一级 slug>/<二级 slug>/...`，
 * 例如 image 模块的「商品主图」→ `image/ai-image/ecommerce/product-main`。
 * 同模块内 slug 唯一（对应 schema 的 categories_module_slug_uq 唯一索引），
 * 路径又包含全部祖先，因此 id **稳定且全局唯一**，getCategoryDetail 能直接反查。
 * 尺寸预设同理：`<作用域 id>::<label>`（作用域 id = 模块 code 或分类 id）。
 * 注意副作用：改 slug 等于改 id，引用过旧 id 的地方会失效。
 *
 * ── 单用户前提与 enabled ────────────────────────────────────────────────
 * 这里没有多租户、没有后台审核。原 schema 的 modules / categories / size_presets
 * 都有 enabled 列，插入时一律取默认值 true；本模块也统一给出 `enabled: true`，
 * 目的只是让将来"想临时停用某一项"时结构上不用再动，**不实现任何过滤逻辑**
 * （要停用就直接把那条从下面的数据里删掉）。
 *
 * ── 分类树的深度 ────────────────────────────────────────────────────────
 * schema.ts 对 categories 的原话是"用自引用支持任意深度，不写死两层"，而种子里
 * image 模块实际就是三层：AI 出图 → 电商平台 → 商品主图（其余模块两层）。
 * 因此本模块的树递归到底，children 不写死层级；breadcrumb 长度 = 该分类的 depth。
 *
 * ── 关于分类级尺寸 ──────────────────────────────────────────────────────
 * seed.ts 的 CategoryDef 允许分类自带 sizes，但种子里**一个分类级尺寸都没定义**，
 * 22 条尺寸全部挂在模块级（categoryId = null）。本模块支持在分类上写 sizes
 * （方便用户自己加），listSizesForScope 会把模块级通用与该分类专属合并返回。
 */

/**
 * 尺寸/比例预设定义（对应 size_presets 的一行）。
 * @typedef {object} SizeDef
 * @property {string} label 展示名，如 "9:16"、"竖屏 720P"
 * @property {string} [aspectRatio] 比例，如 "16:9"；纯尺寸预设可省
 * @property {number} [width]
 * @property {number} [height]
 * @property {string} [tier] 档位标记，如 "通用方图"、"720p"、"short"
 * @property {number} [durationSec] 视频时长（秒）
 * @property {boolean} [isDefault]
 */

/**
 * 分类定义（对应 categories 的一行）。children 递归，深度不限。
 * @typedef {object} CategoryDef
 * @property {string} name
 * @property {string} slug 同模块内唯一；决定 id
 * @property {string} [icon]
 * @property {string} [description]
 * @property {string} [promptTemplate] 可含 {input} 占位
 * @property {object} [params] CategoryParams：promptSuffix / negativePrompt / style / recommendedSize / recommendedModel
 * @property {SizeDef[]} [sizes] 仅该分类专属的尺寸（种子里没有用到）
 * @property {CategoryDef[]} [children]
 */

/**
 * 创作模块定义（对应 modules 的一行）。
 * @typedef {object} ModuleDef
 * @property {string} code
 * @property {string} name
 * @property {string} [icon]
 * @property {string} [description]
 * @property {SizeDef[]} [sizes] 模块级通用尺寸
 * @property {CategoryDef[]} categories
 */

/* ================================================================== *
 * 种子数据（照抄 seed.ts；用户想增删分类/尺寸，改这里即可）
 * ================================================================== */

/** @type {ModuleDef[]} */
const MODULES = [
  /* ---------------------------------------------------------------- *
   * 图片设计
   * 参考站为三层：功能页签 → 一级类目 → 二级场景
   * ---------------------------------------------------------------- */
  {
    code: 'image',
    name: '图片设计',
    icon: 'Picture',
    description: 'AI 出图、图片处理、图片美化与自由出图',
    // 参考站「输出规格」共 11 种比例
    sizes: [
      { label: '1:1', aspectRatio: '1:1', width: 1024, height: 1024, tier: '通用方图', isDefault: true },
      { label: '3:2', aspectRatio: '3:2', width: 1536, height: 1024, tier: '横向摄影' },
      { label: '2:3', aspectRatio: '2:3', width: 1024, height: 1536, tier: '竖向海报' },
      { label: '16:9', aspectRatio: '16:9', width: 1792, height: 1024, tier: '横版宽屏' },
      { label: '9:16', aspectRatio: '9:16', width: 1024, height: 1792, tier: '竖版全屏' },
      { label: '1:2', aspectRatio: '1:2', width: 768, height: 1536, tier: '长条竖图' },
      { label: '2:1', aspectRatio: '2:1', width: 1536, height: 768, tier: '长条横图' },
      { label: '4:3', aspectRatio: '4:3', width: 1365, height: 1024, tier: '横版展示' },
      { label: '3:4', aspectRatio: '3:4', width: 1024, height: 1365, tier: '竖版展示' },
      { label: '5:4', aspectRatio: '5:4', width: 1280, height: 1024, tier: '卡片配图' },
      { label: '4:5', aspectRatio: '4:5', width: 1024, height: 1280, tier: '社交竖图' },
      // 参考站「输出尺寸」中的固定三档（另有「跟随比例」与「自定义」两种策略）
      { label: '1024×1024', width: 1024, height: 1024, tier: '固定尺寸' },
      { label: '1792×1024 横版', width: 1792, height: 1024, tier: '固定尺寸' },
      { label: '1024×1792 竖版', width: 1024, height: 1792, tier: '固定尺寸' },
    ],
    categories: [
      {
        name: 'AI 出图',
        slug: 'ai-image',
        description: '按场景一键出图',
        children: [
          {
            name: '电商平台',
            slug: 'ecommerce',
            description: '电商平台',
            children: [
              {
                name: '商品主图',
                slug: 'product-main',
                description: '商品引流主视觉',
                promptTemplate: '{input}，商品主图，突出主体与卖点',
                params: { promptSuffix: '，商业产品摄影，影棚布光，高清细节' },
                // 分类专属尺寸：面板选中这个分类就自动套这里的默认比例，用户不用再挑
                sizes: [
                  { label: '1:1 主图', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方图', isDefault: true },
                  { label: '3:4 竖版', aspectRatio: '3:4', width: 1024, height: 1365, tier: '竖版' },
                  { label: '16:9 横版', aspectRatio: '16:9', width: 1792, height: 1024, tier: '横版' },
                ],
              },
              {
                name: '小程序分享图',
                slug: 'miniapp-share',
                description: '小程序传播配图',
                sizes: [
                  { label: '5:4 分享卡', aspectRatio: '5:4', width: 1280, height: 1024, tier: '分享卡', isDefault: true },
                  { label: '1:1 方图', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方图' },
                ],
              },
              {
                name: '商品详情图',
                slug: 'product-detail',
                description: '商品详情展示图',
                sizes: [
                  { label: '3:4 详情竖图', aspectRatio: '3:4', width: 1024, height: 1365, tier: '详情', isDefault: true },
                  { label: '1:1 方图', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方图' },
                ],
              },
              {
                name: '图片美化',
                slug: 'image-beautify',
                description: '商品图片精修处理',
                sizes: [
                  { label: '1:1 方图', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方图', isDefault: true },
                  { label: '4:3 横图', aspectRatio: '4:3', width: 1365, height: 1024, tier: '横图' },
                ],
              },
            ],
          },
          {
            name: '社交媒体',
            slug: 'social-media',
            description: '社交媒体',
            children: [
              {
                name: '头像',
                slug: 'avatar',
                description: '账号个性头像制作',
                sizes: [
                  { label: '1:1 头像', aspectRatio: '1:1', width: 1024, height: 1024, tier: '头像', isDefault: true },
                ],
              },
              {
                name: '朋友圈封面',
                slug: 'moments-cover',
                description: '朋友圈背景封面',
                sizes: [
                  { label: '4:3 封面', aspectRatio: '4:3', width: 1365, height: 1024, tier: '封面', isDefault: true },
                  { label: '16:9 宽幅', aspectRatio: '16:9', width: 1792, height: 1024, tier: '宽幅' },
                ],
              },
              {
                name: '公众号首图',
                slug: 'wechat-cover-top',
                description: '推文开篇配图',
                sizes: [
                  { label: '16:9 首图', aspectRatio: '16:9', width: 1792, height: 1024, tier: '首图', isDefault: true },
                  { label: '2:1 长横图', aspectRatio: '2:1', width: 1536, height: 768, tier: '长横图' },
                ],
              },
              {
                name: '公众号次图',
                slug: 'wechat-cover-inner',
                description: '推文内页配图',
                sizes: [
                  { label: '4:3 次图', aspectRatio: '4:3', width: 1365, height: 1024, tier: '次图', isDefault: true },
                  { label: '1:1 方图', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方图' },
                ],
              },
              {
                name: '小红书封面',
                slug: 'xhs-cover',
                description: '笔记封面图设计',
                sizes: [
                  { label: '3:4 笔记封面', aspectRatio: '3:4', width: 1024, height: 1365, tier: '笔记封面', isDefault: true },
                  { label: '1:1 方图', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方图' },
                ],
              },
              {
                name: '抖音背景图',
                slug: 'douyin-cover',
                description: '抖音主页背景',
                sizes: [
                  { label: '9:16 竖屏', aspectRatio: '9:16', width: 1024, height: 1792, tier: '竖屏', isDefault: true },
                  { label: '16:9 横版', aspectRatio: '16:9', width: 1792, height: 1024, tier: '横版' },
                ],
              },
            ],
          },
          {
            name: '行政办公',
            slug: 'office',
            description: '行政办公',
            children: [
              {
                name: '证件照',
                slug: 'id-photo',
                description: '标准证件照片生成',
                sizes: [
                  { label: '一寸竖版 3:4', aspectRatio: '3:4', width: 1024, height: 1365, tier: '证件照', isDefault: true },
                  { label: '头像方图 1:1', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方图' },
                ],
              },
              {
                name: '名片',
                slug: 'business-card',
                description: '商务个人名片设计',
                sizes: [
                  { label: '5:4 名片', aspectRatio: '5:4', width: 1280, height: 1024, tier: '名片', isDefault: true },
                  { label: '16:9 横版', aspectRatio: '16:9', width: 1792, height: 1024, tier: '横版' },
                ],
              },
              {
                name: 'PPT',
                slug: 'ppt',
                description: '演示幻灯片制作',
                sizes: [
                  { label: '16:9 宽屏', aspectRatio: '16:9', width: 1792, height: 1024, tier: '幻灯片', isDefault: true },
                  { label: '4:3 标准屏', aspectRatio: '4:3', width: 1365, height: 1024, tier: '标准屏' },
                ],
              },
              {
                name: '易拉宝',
                slug: 'roll-up-banner',
                description: '活动展架海报',
                sizes: [
                  { label: '1:2 展架', aspectRatio: '1:2', width: 768, height: 1536, tier: '展架', isDefault: true },
                  { label: '9:16 竖屏', aspectRatio: '9:16', width: 1024, height: 1792, tier: '竖屏' },
                ],
              },
              {
                name: '工作证',
                slug: 'work-badge',
                description: '企业员工证件',
                sizes: [
                  { label: '3:4 竖版', aspectRatio: '3:4', width: 1024, height: 1365, tier: '竖版', isDefault: true },
                  { label: '1:1 方版', aspectRatio: '1:1', width: 1024, height: 1024, tier: '方版' },
                ],
              },
              {
                name: 'Logo设计',
                slug: 'logo-design',
                description: '品牌标识图形创作',
                sizes: [
                  { label: '1:1 标准 Logo', aspectRatio: '1:1', width: 1024, height: 1024, tier: 'Logo', isDefault: true },
                ],
              },
            ],
          },
        ],
      },
      {
        name: '图片处理',
        slug: 'image-tools',
        description: '抠图、提取、放大与精修',
        children: [
          { name: '通用抠图', slug: 'matting-general' },
          { name: '印花抠图', slug: 'matting-pattern' },
          { name: '印花提取（标准）', slug: 'pattern-extract-basic' },
          { name: '印花提取（中阶）', slug: 'pattern-extract-pro' },
          { name: '放大变清晰', slug: 'upscale' },
          { name: '位图转矢量', slug: 'vectorize' },
          { name: '产品精修', slug: 'product-retouch' },
          { name: 'AI 生成阴影', slug: 'ai-shadow' },
        ],
      },
      {
        name: '图片美化',
        slug: 'image-polish',
        description: '人像与画质美化',
        children: [
          { name: '人像美颜', slug: 'portrait-retouch' },
          { name: '画质增强', slug: 'quality-enhance' },
        ],
      },
      {
        name: '自由出图',
        slug: 'free-image',
        description: '不套模板，直接按提示词出图',
        promptTemplate: '{input}',
        // 自由出图不限定比例：沿用模块级的全部 14 种
      },
    ],
  },

  /* ---------------------------------------------------------------- *
   * 文案生成
   * ---------------------------------------------------------------- */
  {
    code: 'copy',
    name: '文案生成',
    icon: 'EditPen',
    description: '写作工具与模板，支持流式输出',
    // 参考站以工具为主，不设图片尺寸；这里用篇幅档位表达
    sizes: [
      { label: '短文案', tier: 'short', isDefault: true },
      { label: '标准', tier: 'standard' },
      { label: '长文', tier: 'long' },
    ],
    categories: [
      {
        name: '通用工具',
        slug: 'general',
        description: '不绑定类目，任何场景都能用',
        params: { recommendedModel: 'deepseek-chat' },
        children: [
          { name: '自由写作', slug: 'free-write', description: '不套 skill，按你的要求直接写' },
          { name: '智能文案', slug: 'smart-copy', description: '一句话需求，直接出成稿' },
          { name: '产品文案', slug: 'product-copy', description: '卖点提炼与商品描述' },
          { name: '仿写文案', slug: 'rewrite', description: '保留风格，换内容重写' },
          { name: '人设文案', slug: 'persona-copy', description: '按人设口吻写内容' },
          { name: '选题广场', slug: 'topic-square', description: '按行业找热门选题' },
          { name: '多语言翻译', slug: 'translate', description: '多语言文案互译与本地化' },
          { name: 'deepseek', slug: 'deepseek-chat', description: '深度长文与专业问答' },
        ],
      },
      {
        name: '商品与转化',
        slug: 'product-conversion',
        description: '上架与转化链路，把参数变成能卖的话',
        children: [
          { name: '商品标题优化', slug: 'title-optimize', description: '生成 / 优化商品标题，兼顾搜索与点击' },
          { name: '卖点提炼', slug: 'selling-point', description: '从参数中提炼 3 大核心卖点与卖点矩阵' },
          { name: '详情页文案', slug: 'detail-copy', description: '五段式结构：痛点→方案→卖点→促单' },
          { name: '短视频 / 口播脚本', slug: 'video-script', description: '商品带货短视频脚本与前三秒钩子' },
          { name: '规格参数转人话', slug: 'spec-to-benefit', description: '把技术参数翻译成用户能懂的收益语言' },
        ],
      },
      {
        name: '营销与活动',
        slug: 'marketing',
        description: '活动、促销与节点营销',
        children: [
          { name: '促销活动文案', slug: 'promo-copy', description: '写清玩法与优惠力度，直接可发' },
          { name: '短信 / 推送文案', slug: 'sms-push', description: '短句高转化，字数受限也能说清卖点' },
          { name: '直播话术', slug: 'live-script', description: '开场、讲解、逼单、返场一套稿' },
          { name: '节日营销日历', slug: 'holiday-calendar', description: '按节点提前排期，文案一次备好' },
          { name: '福袋抽奖规则', slug: 'lucky-bag', description: '把玩法与规则写清楚，减少后续扯皮' },
        ],
      },
      {
        name: '社媒与种草',
        slug: 'social-seeding',
        description: '小红书、抖音等平台内容',
        children: [
          { name: '小红书笔记', slug: 'xhs-note', description: '标题 + 正文 + 标签，按平台调性种草' },
          { name: '抖音口播脚本', slug: 'douyin-script', description: '前三秒钩子 + 分镜节奏，能直接开拍' },
          { name: '朋友圈营销文案', slug: 'moments-copy', description: '像真人发圈，不硬广也能带转化' },
          { name: '公众号推文', slug: 'wechat-article', description: '从标题到结尾引导，一篇完整图文稿' },
          { name: '评论区 / 私信话术', slug: 'comment-reply', description: '常见提问提前备好，回复快且统一' },
        ],
      },
      {
        name: '私域与客服',
        slug: 'private-domain',
        description: '朋友圈、社群与沟通话术',
        children: [
          { name: '加微欢迎语', slug: 'welcome-msg', description: '刚加好友的第一句话，先建立信任' },
          { name: '社群运营文案', slug: 'community-ops', description: '群公告、日常互动与活动通知' },
          { name: '售前售后话术', slug: 'service-script', description: '咨询与售后场景的标准回答' },
          { name: '催付与挽回', slug: 'payment-reminder', description: '未付款与流失用户的挽回话术' },
          { name: '会员权益说明', slug: 'member-benefits', description: '把等级、权益与规则讲得清楚易懂' },
        ],
      },
      {
        name: '品牌与物料',
        slug: 'brand',
        description: '品牌调性与对外物料',
        children: [
          { name: '品牌故事', slug: 'brand-story', description: '讲清楚品牌从哪来、为谁做事' },
          { name: '店铺介绍', slug: 'shop-intro', description: '首页与详情页都能用的店铺简介' },
          { name: 'Slogan / 广告语', slug: 'slogan', description: '一句话让人记住你，多版本可挑' },
          { name: '招聘 JD', slug: 'job-description', description: '岗位职责与要求写清楚，吸引对的人' },
        ],
      },
      {
        name: '办公与通用',
        slug: 'office-copy',
        description: '日常办公与通用写作',
        children: [
          { name: '会议纪要 / 周报', slug: 'meeting-notes', description: '把散乱信息整理成条理清晰的记录' },
          { name: '工作总结', slug: 'work-summary', description: '成果、数据、问题与下步计划' },
          { name: '商务邮件', slug: 'business-email', description: '语气专业得体，主题明确' },
          { name: '公文写作', slug: 'official-doc', description: '通知、公告、请示等规范文体' },
        ],
      },
    ],
  },

  /* ---------------------------------------------------------------- *
   * 视频生成
   * ---------------------------------------------------------------- */
  {
    code: 'video',
    name: '视频生成',
    icon: 'VideoCamera',
    description: '文生视频与图生视频，异步任务可恢复',
    // 参考站「清晰度」三档
    sizes: [
      { label: '360P', tier: '360p', width: 640, height: 360, aspectRatio: '16:9', durationSec: 5, isDefault: false },
      { label: '720P', tier: '720p', width: 1280, height: 720, aspectRatio: '16:9', durationSec: 5, isDefault: true },
      { label: '1080P', tier: '1080p', width: 1920, height: 1080, aspectRatio: '16:9', durationSec: 5 },
      { label: '竖屏 720P', tier: '720p', width: 720, height: 1280, aspectRatio: '9:16', durationSec: 5 },
      { label: '竖屏 1080P', tier: '1080p', width: 1080, height: 1920, aspectRatio: '9:16', durationSec: 5 },
    ],
    categories: [
      {
        name: '文生视频',
        slug: 'text-to-video',
        description: '输入描述，生成视频',
        children: [
          { name: 'PIX', slug: 'pix-t2v', description: '文字描述驱动' },
          { name: 'KLING', slug: 'kling-t2v', description: '文字描述驱动' },
          { name: 'SEEDANCE', slug: 'seedance-t2v', description: '文字描述驱动' },
          { name: 'VEO', slug: 'veo-t2v', description: '文字描述驱动' },
          { name: 'GROK', slug: 'grok-t2v', description: '文字描述驱动' },
        ],
      },
      {
        name: '图生视频',
        slug: 'image-to-video',
        description: '上传参考图，让画面动起来',
        children: [
          { name: 'KLING', slug: 'kling-i2v', description: '参考图驱动' },
          { name: 'SEEDANCE', slug: 'seedance-i2v', description: '参考图驱动' },
          { name: 'VEO', slug: 'veo-i2v', description: '8秒' },
          { name: 'MUSE', slug: 'muse-i2v', description: '多图' },
          { name: 'GROK', slug: 'grok-i2v', description: '多图' },
        ],
      },
    ],
  },

  /* ---------------------------------------------------------------- *
   * 无限画布
   * ---------------------------------------------------------------- */
  {
    code: 'canvas',
    name: '无限画布',
    icon: 'Grid',
    description: '节点式工作流：连线编排、连续迭代',
    categories: [
      {
        name: '节点类型',
        slug: 'node-types',
        description: '画布上可添加的节点',
        children: [
          { name: '文本输入', slug: 'node-text-input', description: '待填写' },
          { name: '创意文案', slug: 'node-copy' },
          { name: '提示词助手', slug: 'node-prompt-helper' },
          { name: '生成图像', slug: 'node-image' },
        ],
      },
      {
        name: '图像节点模式',
        slug: 'image-modes',
        description: '图像节点支持的处理模式',
        children: [
          { name: '文生图', slug: 'mode-t2i' },
          { name: '文生视频', slug: 'mode-t2v' },
          { name: '智能扩图', slug: 'mode-outpaint' },
          { name: '涂抹消除', slug: 'mode-erase' },
          { name: '图生图', slug: 'mode-i2i' },
          { name: '去水印', slug: 'mode-dewatermark' },
          { name: '放大变清晰', slug: 'mode-upscale' },
        ],
      },
    ],
  },
];

/* ================================================================== *
 * 索引构建（模块加载时一次，之后全部只读查询）
 * ================================================================== */

/** 尺寸记录排序：sort 升序；sort 相同时模块级通用在前；仍相同则保持定义顺序（sort 是稳定的）。 */
function compareSizes(a, b) {
  if (a.sort !== b.sort) return a.sort - b.sort;
  if (a.moduleLevel === b.moduleLevel) return 0;
  return a.moduleLevel ? -1 : 1;
}

/**
 * 造一条尺寸记录（对应 size_presets 的一行，字段与原著 catalog/service.ts 的
 * toSizeDto 一致，另加 moduleCode / categoryId / enabled 便于插件侧直接使用）。
 * 缺省值与 seed.ts 的 `def.x ?? null` / `def.isDefault ?? false` 保持一致。
 */
function buildSize(moduleCode, categoryId, def, index) {
  const scopeId = categoryId === null ? moduleCode : categoryId;
  return {
    id: `${scopeId}::${def.label}`,
    moduleCode,
    categoryId,
    /** true 表示模块级通用预设（不属于某个具体分类），对应原先 category_id IS NULL */
    moduleLevel: categoryId === null,
    label: def.label,
    aspectRatio: def.aspectRatio ?? null,
    width: def.width ?? null,
    height: def.height ?? null,
    tier: def.tier ?? null,
    durationSec: def.durationSec ?? null,
    isDefault: def.isDefault ?? false,
    sort: index * 10,
    enabled: true,
  };
}

/**
 * 递归造分类节点。id = 模块 code + 全部祖先 slug 组成的路径。
 * @returns {object} 该分类的节点（含 children / sizes）
 */
function buildCategory(moduleCode, def, parent, index, ctx) {
  const id = parent === null ? `${moduleCode}/${def.slug}` : `${parent.id}/${def.slug}`;
  const node = {
    id,
    moduleCode,
    parentId: parent === null ? null : parent.id,
    name: def.name,
    slug: def.slug,
    icon: def.icon ?? null,
    description: def.description ?? null,
    promptTemplate: def.promptTemplate ?? null,
    params: def.params ?? {},
    sort: index * 10,
    enabled: true,
    /** 1 = 一级分类，2 = 二级 …；也等于 breadcrumb 的长度 */
    depth: parent === null ? 1 : parent.depth + 1,
    /** 仅该分类专属的尺寸（种子里没有分类级尺寸） */
    sizes: (def.sizes ?? []).map((size, i) => buildSize(moduleCode, id, size, i)).sort(compareSizes),
    children: [],
  };

  ctx.flat.push(node);
  ctx.byId.set(id, node);
  for (const [childIndex, childDef] of (def.children ?? []).entries()) {
    node.children.push(buildCategory(moduleCode, childDef, node, childIndex, ctx));
  }
  return node;
}

function buildIndex(modules) {
  const moduleList = [];
  const byModule = new Map();
  const byCategoryId = new Map();

  for (const [moduleIndex, def] of modules.entries()) {
    const module = {
      code: def.code,
      name: def.name,
      icon: def.icon ?? null,
      description: def.description ?? null,
      sort: moduleIndex * 10,
      enabled: true,
    };

    const ctx = { flat: [], byId: new Map() };
    const roots = (def.categories ?? []).map((catDef, i) => buildCategory(def.code, catDef, null, i, ctx));
    for (const [id, node] of ctx.byId) byCategoryId.set(id, node);

    byModule.set(module.code, {
      module,
      roots,
      /** 深度优先顺序，父节点一定排在子节点前面 */
      flat: ctx.flat,
      byId: ctx.byId,
      moduleSizes: (def.sizes ?? []).map((size, i) => buildSize(def.code, null, size, i)).sort(compareSizes),
    });
    moduleList.push(module);
  }

  return { moduleList, byModule, byCategoryId };
}

const INDEX = buildIndex(MODULES);

/* ================================================================== *
 * 查询函数（纯函数：不改内部状态，返回的都是新对象/新数组，调用方可随意修改）
 * ================================================================== */

/** 深拷贝 JSON 形状的值；内部数据永不外泄引用，调用方怎么改都影响不到本模块。 */
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = clone(value[key]);
    return out;
  }
  return value;
}

/** 取模块上下文；moduleCode 非法或不存在时返回 undefined。 */
function contextOf(moduleCode) {
  if (typeof moduleCode !== 'string') return undefined;
  return INDEX.byModule.get(moduleCode.trim());
}

/** 分类摘要（不含 children / sizes），getCategoryDetail 与列表用。 */
function toCategorySummary(node) {
  return {
    id: node.id,
    moduleCode: node.moduleCode,
    parentId: node.parentId,
    name: node.name,
    slug: node.slug,
    icon: node.icon,
    description: node.description,
    promptTemplate: node.promptTemplate,
    params: node.params,
    sort: node.sort,
    enabled: node.enabled,
    depth: node.depth,
  };
}

/**
 * 所有创作模块，按 sort 升序（即 seed.ts 里的定义顺序）。
 * @returns {Array<{code:string,name:string,icon:string|null,description:string|null,sort:number,enabled:boolean}>}
 */
export function listModules() {
  return clone(INDEX.moduleList);
}

/**
 * 某模块的完整分类树（一级分类数组，children 递归到叶子；叶子 children 为 []）。
 * 模块不存在（或参数不是字符串）时返回 []，不抛错。
 *
 * 节点字段：id / moduleCode / parentId / name / slug / icon / description /
 * promptTemplate / params / sort / enabled / depth / sizes / children。
 * `sizes` 是该分类**专属**的尺寸；某分类可用的完整尺寸见 listSizesForScope。
 *
 * @param {string} moduleCode 如 'image' | 'copy' | 'video' | 'canvas'
 * @returns {object[]}
 */
export function getCategoryTree(moduleCode) {
  const ctx = contextOf(moduleCode);
  return ctx ? clone(ctx.roots) : [];
}

/**
 * 某作用域下可用的尺寸预设，按 sort 升序。
 * 与原 catalog/service.ts 的 listSizesForScope 语义一致：只取「模块级通用(moduleLevel)
 * + 该分类**自己**的尺寸」，不继承父分类的尺寸。
 *   · categoryId 为空 → 只返回模块级通用尺寸；
 *   · categoryId 未知 → 只返回模块级通用尺寸（容错，不抛错）；
 *   · 同一 sort 时模块级通用排在分类专属前面。
 * 排序说明：原著 SQL 是 `ORDER BY sort, label`，种子里同一作用域的 sort 互不相同，
 * 所以这里的稳定排序结果与原著一致。
 *
 * @param {string} moduleCode
 * @param {string|null} [categoryId] 分类 id（即 getCategoryTree 里的 id），可为 null
 * @returns {object[]} 尺寸记录数组，含 id / label / aspectRatio / width / height /
 *   tier / durationSec / isDefault / sort / moduleLevel / categoryId / moduleCode / enabled
 */
export function listSizesForScope(moduleCode, categoryId) {
  const ctx = contextOf(moduleCode);
  if (!ctx) return [];

  if (categoryId === null || categoryId === undefined || categoryId === '') {
    return clone(ctx.moduleSizes);
  }

  const node = typeof categoryId === 'string' ? ctx.byId.get(categoryId.trim()) : undefined;
  if (!node) return clone(ctx.moduleSizes);

  return clone([...ctx.moduleSizes, ...node.sizes].sort(compareSizes));
}

/**
 * 分类详情。id 不存在（或不是字符串）时返回 null，不抛错。
 *
 * 返回：
 *   · category   分类本身的摘要（不含 children / sizes）
 *   · breadcrumb 从一级到该分类的**名称**数组（长度 = category.depth）
 *   · module     所属模块 { code, name, icon, description, sort, enabled }
 *   · sizes      该分类可用尺寸 = 模块级通用 + 分类专属，顺序同 listSizesForScope
 *
 * 与原著 catalog/service.ts 的差异：那里的 breadcrumb 是 [{id,name,slug}]，
 * 按需求这里给的是名称数组（便于直接 join 展示）；id/slug 都在 category 里。
 *
 * @param {string} categoryId
 * @returns {{category:object,breadcrumb:string[],module:object,sizes:object[]}|null}
 */
export function getCategoryDetail(categoryId) {
  if (typeof categoryId !== 'string') return null;
  const node = INDEX.byCategoryId.get(categoryId.trim());
  if (!node) return null;

  const ctx = INDEX.byModule.get(node.moduleCode);
  /** @type {string[]} */
  const breadcrumb = [];
  let cursor = /** @type {object|undefined} */ (node);
  while (cursor) {
    breadcrumb.unshift(cursor.name);
    cursor = cursor.parentId ? ctx.byId.get(cursor.parentId) : undefined;
  }

  return {
    category: clone(toCategorySummary(node)),
    breadcrumb,
    module: clone(ctx.module),
    sizes: listSizesForScope(node.moduleCode, node.id),
  };
}

/**
 * 按名称模糊匹配某模块下的一个分类（给工具参数用：模型直接写中文场景名）。
 * 匹配优先级：名称全等 → slug 全等 → 名称包含关键词 → 关键词包含名称（名称至少 2 字）。
 * 同优先级取深度优先顺序里的第一个（父分类在子分类之前）。
 * 找不到、模块不存在或名称不是非空字符串时返回 null，不抛错。
 *
 * 返回与 getCategoryTree 节点同形状（含 children / sizes）的副本。
 *
 * @param {string} moduleCode
 * @param {string} name 如 '商品主图'、'小红书笔记'
 * @returns {object|null}
 */
export function findCategoryByName(moduleCode, name) {
  const ctx = contextOf(moduleCode);
  if (!ctx || typeof name !== 'string') return null;

  const query = name.trim().toLowerCase();
  if (query === '') return null;

  const lower = (text) => text.toLowerCase();
  const flat = ctx.flat;

  const byName = flat.find((node) => lower(node.name) === query);
  if (byName) return clone(byName);

  const bySlug = flat.find((node) => lower(node.slug) === query);
  if (bySlug) return clone(bySlug);

  // 名称包含关键词：'抠图' → '通用抠图'
  const contains = flat.find((node) => lower(node.name).includes(query));
  if (contains) return clone(contains);

  // 关键词包含名称（名称至少 2 字，避免单字误命中）：'商品主图尺寸' → '商品主图'
  const contained = flat.find((node) => {
    const nodeName = lower(node.name);
    return nodeName.length >= 2 && query.includes(nodeName);
  });
  return contained ? clone(contained) : null;
}
