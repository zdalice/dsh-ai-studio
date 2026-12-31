/**
 * 种子数据。
 *
 * 内容以参考站（creation.d-2.cc 的「AI 创作中心」）的实际结构为基准，
 * 详见 docs/reference-site.md。数据全部落在数据库里，后台可随时增删改，
 * **这正是本项目把分类与尺寸做成配置驱动、而非前端硬编码的目的**。
 *
 * 幂等：可重复执行，后台改过的数据不会被覆盖。
 */
import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { closeDb, db } from './client';
import { runMigrations } from './migrate';
import {
  categories,
  modelPresets,
  modules,
  providerChannels,
  settings,
  sizePresets,
  users,
  type CategoryParams,
} from './schema';
import { encryptSecret, hashPassword } from '../lib/crypto';

interface SizeDef {
  label: string;
  aspectRatio?: string;
  width?: number;
  height?: number;
  tier?: string;
  durationSec?: number;
  isDefault?: boolean;
}

interface CategoryDef {
  name: string;
  slug: string;
  icon?: string;
  description?: string;
  promptTemplate?: string;
  params?: CategoryParams;
  sizes?: SizeDef[];
  children?: CategoryDef[];
}

interface ModuleDef {
  code: string;
  name: string;
  icon?: string;
  description?: string;
  sizes?: SizeDef[];
  categories: CategoryDef[];
}

/* ================================================================== *
 * 图片设计
 * 参考站为三层：功能页签 → 一级类目 → 二级场景
 * ================================================================== */

const IMAGE_MODULE: ModuleDef = {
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
            },
            { name: '小程序分享图', slug: 'miniapp-share', description: '小程序传播配图' },
            { name: '商品详情图', slug: 'product-detail', description: '商品详情展示图' },
            { name: '图片美化', slug: 'image-beautify', description: '商品图片精修处理' },
          ],
        },
        {
          name: '社交媒体',
          slug: 'social-media',
          description: '社交媒体',
          children: [
            { name: '头像', slug: 'avatar', description: '账号个性头像制作' },
            { name: '朋友圈封面', slug: 'moments-cover', description: '朋友圈背景封面' },
            { name: '公众号首图', slug: 'wechat-cover-top', description: '推文开篇配图' },
            { name: '公众号次图', slug: 'wechat-cover-inner', description: '推文内页配图' },
            { name: '小红书封面', slug: 'xhs-cover', description: '笔记封面图设计' },
            { name: '抖音背景图', slug: 'douyin-cover', description: '抖音主页背景' },
          ],
        },
        {
          name: '行政办公',
          slug: 'office',
          description: '行政办公',
          children: [
            { name: '证件照', slug: 'id-photo', description: '标准证件照片生成' },
            { name: '名片', slug: 'business-card', description: '商务个人名片设计' },
            { name: 'PPT', slug: 'ppt', description: '演示幻灯片制作' },
            { name: '易拉宝', slug: 'roll-up-banner', description: '活动展架海报' },
            { name: '工作证', slug: 'work-badge', description: '企业员工证件' },
            { name: 'Logo设计', slug: 'logo-design', description: '品牌标识图形创作' },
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
    },
  ],
};

/* ================================================================== *
 * 文案生成
 * ================================================================== */

const COPY_MODULE: ModuleDef = {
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
};

/* ================================================================== *
 * 视频生成
 * ================================================================== */

const VIDEO_MODULE: ModuleDef = {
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
};

/* ================================================================== *
 * 无限画布
 * ================================================================== */

const CANVAS_MODULE: ModuleDef = {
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
};

const MODULES: ModuleDef[] = [IMAGE_MODULE, COPY_MODULE, VIDEO_MODULE, CANVAS_MODULE];

/* ================================================================== *
 * 写入逻辑
 * ================================================================== */

async function upsertModules(): Promise<void> {
  for (const [index, mod] of MODULES.entries()) {
    await db
      .insert(modules)
      .values({
        code: mod.code,
        name: mod.name,
        icon: mod.icon,
        description: mod.description,
        sort: index * 10,
      })
      .onConflictDoNothing({ target: modules.code });
  }
  console.log(`[seed] 模块：${MODULES.length} 个`);
}

/** 已存在则跳过，保证后台改过的数据不被种子覆盖。返回是否真的写入了新记录。 */
async function insertSizeIfAbsent(
  moduleCode: string,
  categoryId: string | null,
  def: SizeDef,
  sort: number,
): Promise<boolean> {
  const where = categoryId
    ? and(
        eq(sizePresets.moduleCode, moduleCode),
        eq(sizePresets.categoryId, categoryId),
        eq(sizePresets.label, def.label),
      )
    : and(
        eq(sizePresets.moduleCode, moduleCode),
        isNull(sizePresets.categoryId),
        eq(sizePresets.label, def.label),
      );

  const existing = await db.select({ id: sizePresets.id }).from(sizePresets).where(where).limit(1);
  if (existing.length > 0) return false;

  await db.insert(sizePresets).values({
    moduleCode,
    categoryId,
    label: def.label,
    aspectRatio: def.aspectRatio ?? null,
    width: def.width ?? null,
    height: def.height ?? null,
    tier: def.tier ?? null,
    durationSec: def.durationSec ?? null,
    isDefault: def.isDefault ?? false,
    sort,
  });
  return true;
}

async function insertCategoryTree(
  moduleCode: string,
  defs: CategoryDef[],
  parentId: string | null,
  counters: { categories: number; sizes: number },
): Promise<void> {
  for (const [index, def] of defs.entries()) {
    const existing = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.moduleCode, moduleCode), eq(categories.slug, def.slug)))
      .limit(1);

    let categoryId = existing[0]?.id;
    if (!categoryId) {
      categoryId = randomUUID();
      await db.insert(categories).values({
        id: categoryId,
        moduleCode,
        parentId,
        name: def.name,
        slug: def.slug,
        icon: def.icon ?? null,
        description: def.description ?? null,
        promptTemplate: def.promptTemplate ?? null,
        params: def.params ?? {},
        sort: index * 10,
      });
      counters.categories += 1;
    }

    for (const [sizeIndex, size] of (def.sizes ?? []).entries()) {
      if (await insertSizeIfAbsent(moduleCode, categoryId, size, sizeIndex * 10)) counters.sizes += 1;
    }

    if (def.children?.length) {
      await insertCategoryTree(moduleCode, def.children, categoryId, counters);
    }
  }
}

async function seedCatalog(): Promise<void> {
  await upsertModules();
  const counters = { categories: 0, sizes: 0 };
  for (const mod of MODULES) {
    for (const [sizeIndex, size] of (mod.sizes ?? []).entries()) {
      if (await insertSizeIfAbsent(mod.code, null, size, sizeIndex * 10)) counters.sizes += 1;
    }
    await insertCategoryTree(mod.code, mod.categories, null, counters);
  }
  console.log(`[seed] 分类：${counters.categories} 个，尺寸预设：${counters.sizes} 条`);
}

async function seedUsers(): Promise<void> {
  const account = process.env.SEED_ADMIN_USERNAME ?? 'admin';
  const password = process.env.SEED_ADMIN_PASSWORD ?? 'admin12345';

  const existing = await db.select({ id: users.id }).from(users).where(eq(users.username, account)).limit(1);
  if (existing.length > 0) {
    console.log(`[seed] 管理员 ${account} 已存在，跳过`);
    return;
  }
  await db.insert(users).values({
    username: account,
    passwordHash: hashPassword(password),
    nickname: '超级管理员',
    role: 'admin',
    credits: '100000',
  });
  console.log(`[seed] 已创建管理员：${account} / ${password}（首次登录后请立即修改密码）`);
}

async function seedProviders(): Promise<void> {
  const existing = await db.select({ id: providerChannels.id }).from(providerChannels).limit(1);
  if (existing.length > 0) {
    console.log('[seed] 上游渠道已存在，跳过');
    return;
  }

  // 占位渠道：默认关闭且未配置密钥，必须在后台填入真实 Base URL / Key 后启用。
  const channelId = randomUUID();
  await db.insert(providerChannels).values({
    id: channelId,
    name: '示例聚合渠道（请替换）',
    protocol: 'openai',
    baseUrl: 'https://your-aggregator.example.com/v1',
    apiKeyEnc: encryptSecret('sk-replace-me'),
    models: ['gpt-image-2', 'deepseek-chat', 'kling-v2', 'seedance-1.0-pro', 'veo-3'],
    enabled: false,
    remark: '种子数据占位渠道。请在后台「模型渠道」中改成你实际使用的第三方聚合/中转站地址与密钥。',
  });

  const presets = [
    {
      code: 'gpt-image-2',
      displayName: 'GPT Image 2（参考站商品主图用）',
      moduleCode: 'image',
      kind: 'image',
      creditCost: '135',
      creditUnit: 'per_image',
      capabilities: {
        sizes: ['1024x1024', '1792x1024', '1024x1792'],
        aspectRatios: ['1:1', '3:2', '2:3', '16:9', '9:16', '1:2', '2:1', '4:3', '3:4', '5:4', '4:5'],
        maxCount: 4,
        supportsReference: true,
        supportsMask: true,
        defaultSize: '1024x1024',
        defaultAspectRatio: '1:1',
      },
    },
    {
      code: 'flux-schnell',
      displayName: 'FLUX Schnell（快速出图）',
      moduleCode: 'image',
      kind: 'image',
      creditCost: '2',
      creditUnit: 'per_image',
      capabilities: { sizes: ['1024x1024', '1024x1365', '1344x768'], maxCount: 4, supportsReference: true, defaultSize: '1024x1024' },
    },
    { code: 'deepseek-chat', displayName: 'DeepSeek Chat（文案）', moduleCode: 'copy', kind: 'text', creditCost: '1', creditUnit: 'per_1k_token', capabilities: {} },
    { code: 'qwen-plus', displayName: '通义千问 Plus（文案）', moduleCode: 'copy', kind: 'text', creditCost: '1', creditUnit: 'per_1k_token', capabilities: {} },
    {
      code: 'kling-v2',
      displayName: 'KLING（视频）',
      moduleCode: 'video',
      kind: 'video',
      creditCost: '300',
      creditUnit: 'per_call',
      capabilities: { resolutions: ['360p', '720p', '1080p'], aspectRatios: ['16:9', '9:16', '1:1'], durations: [5, 10], defaultDuration: 5, supportsReference: true },
    },
    {
      code: 'seedance-1.0-pro',
      displayName: 'SEEDANCE（视频）',
      moduleCode: 'video',
      kind: 'video',
      creditCost: '300',
      creditUnit: 'per_call',
      capabilities: { resolutions: ['480p', '720p', '1080p'], aspectRatios: ['16:9', '9:16', '1:1'], durations: [5, 10], defaultDuration: 5, supportsReference: true },
    },
    {
      code: 'veo-3',
      displayName: 'VEO 3（视频）',
      moduleCode: 'video',
      kind: 'video',
      creditCost: '300',
      creditUnit: 'per_call',
      capabilities: { resolutions: ['720p', '1080p'], aspectRatios: ['16:9', '9:16'], durations: [8], defaultDuration: 8, supportsReference: true },
    },
  ];

  for (const [index, preset] of presets.entries()) {
    await db
      .insert(modelPresets)
      .values({
        code: preset.code,
        displayName: preset.displayName,
        moduleCode: preset.moduleCode,
        kind: preset.kind,
        channelId,
        capabilities: preset.capabilities,
        creditCost: preset.creditCost,
        creditUnit: preset.creditUnit,
        sort: index * 10,
        // 渠道是占位数据，模型一并默认关闭，避免误调用
        enabled: false,
      })
      .onConflictDoNothing({ target: modelPresets.code });
  }
  console.log(`[seed] 上游渠道 1 个、模型预设 ${presets.length} 个（默认全部关闭）`);
}

/**
 * 内置的离线自测渠道。
 *
 * 与上面的"占位渠道"分开、且**每次 seed 都会补齐**，目的是让全新安装开箱即可跑通
 * 「提交 → 计费 → 轮询 → 落盘 → 作品库」全流程，而不必先去申请一个聚合站账号。
 * 它不发任何网络请求；接入真实渠道后可以在后台停用。
 */
async function seedMockChannel(): Promise<void> {
  const existing = await db
    .select({ id: providerChannels.id })
    .from(providerChannels)
    .where(eq(providerChannels.protocol, 'mock'))
    .limit(1);

  const channelId = existing[0]?.id ?? randomUUID();
  if (!existing[0]) {
    await db.insert(providerChannels).values({
      id: channelId,
      name: 'MOCK 自测渠道（离线，不产生真实调用）',
      protocol: 'mock',
      baseUrl: 'mock://local',
      apiKeyEnc: null,
      models: [],
      enabled: true,
      remark:
        '内置离线渠道：文案同步直出、图片异步产出 SVG、视频故意失败并自动返还积分。接入真实聚合站后可在后台停用它。',
    });
  }

  const presets = [
    {
      code: 'mock-image-v1',
      displayName: 'MOCK 出图（自测）',
      moduleCode: 'image',
      kind: 'image',
      creditCost: '135',
      creditUnit: 'per_call',
      capabilities: {
        sizes: ['1024x1024', '1792x1024', '1024x1792'],
        aspectRatios: ['1:1', '16:9', '9:16'],
        maxCount: 4,
        supportsReference: true,
        defaultSize: '1024x1024',
      },
    },
    {
      code: 'mock-copy-v1',
      displayName: 'MOCK 文案（自测）',
      moduleCode: 'copy',
      kind: 'text',
      creditCost: '10',
      creditUnit: 'per_call',
      capabilities: {},
    },
    {
      code: 'mock-video-v1',
      displayName: 'MOCK 视频（自测，会失败）',
      moduleCode: 'video',
      kind: 'video',
      creditCost: '300',
      creditUnit: 'per_call',
      capabilities: { resolutions: ['720p'], aspectRatios: ['16:9'], durations: [5], defaultDuration: 5 },
    },
  ];

  for (const preset of presets) {
    await db
      .insert(modelPresets)
      .values({
        code: preset.code,
        displayName: preset.displayName,
        moduleCode: preset.moduleCode,
        kind: preset.kind,
        channelId,
        capabilities: preset.capabilities,
        creditCost: preset.creditCost,
        creditUnit: preset.creditUnit,
        sort: 900, // 排在真实模型之后，方便接入后一眼区分
        enabled: true,
      })
      .onConflictDoNothing({ target: modelPresets.code });
  }

  console.log(`[seed] 离线自测渠道 1 个、自测模型 ${presets.length} 个（已启用，可直接验证链路）`);
}

async function seedSettings(): Promise<void> {
  const rows: Array<{ key: string; value: unknown }> = [
    { key: 'site.name', value: 'AI 创作中心' },
    { key: 'site.description', value: '图片设计 · 文案生成 · 视频生成 · 无限画布' },
    { key: 'site.icp', value: '' },
    // 参考站实现细节：提交后每 15 秒轮询一次上游进度
    { key: 'generation.pollIntervalSec', value: 15 },
    { key: 'generation.taskTimeoutSec', value: 900 },
    { key: 'generation.maxConcurrentPerUser', value: 3 },
    { key: 'generation.maxReferenceImages', value: 6 },
    { key: 'generation.maxUploadKb', value: 500 },
    // 参考站的尺寸校验区间：16 的整数倍，边长 16~3840，乘积 655360~8294400
    { key: 'image.sizeStep', value: 16 },
    { key: 'image.minSide', value: 16 },
    { key: 'image.maxSide', value: 3840 },
    { key: 'image.minPixels', value: 655360 },
    { key: 'image.maxPixels', value: 8294400 },
  ];
  for (const row of rows) {
    await db.insert(settings).values(row).onConflictDoNothing({ target: settings.key });
  }
  console.log(`[seed] 平台设置 ${rows.length} 项`);
}

async function main(): Promise<void> {
  await runMigrations();
  await seedCatalog();
  await seedUsers();
  await seedProviders();
  await seedMockChannel();
  await seedSettings();
  console.log('[seed] 完成');
  await closeDb();
}

main().catch(async (err) => {
  console.error('[seed] 失败：', err);
  await closeDb().catch(() => undefined);
  process.exit(1);
});
