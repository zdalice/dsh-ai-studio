/**
 * 数据库 Schema（PostgreSQL / PGlite 通用）
 *
 * 设计要点：
 * 1. 分类与尺寸是**配置驱动**的，不是前端硬编码 —— 这是本项目的核心差异点。
 * 2. 所有"能力描述"类字段用 jsonb，避免为每个上游模型加列（模型能力差异极大）。
 * 3. 生成任务统一落 generation_tasks，用 provider_job_id + 租约支持重启恢复与多实例安全。
 */
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/* ------------------------------------------------------------------ *
 * 通用类型
 * ------------------------------------------------------------------ */

/** 上游渠道的字段映射：用于适配各家第三方聚合/中转站的协议差异 */
export interface ChannelMapping {
  /** 创建任务的路径，默认按 protocol 推导，例如 /images/generations、/videos */
  createPath?: string;
  /** 查询任务状态的路径模板，支持 {id} 占位，例如 /videos/{id} */
  queryPath?: string;
  /** 从上游响应中提取任务 id 的字段路径，例如 data.task_id */
  jobIdPath?: string;
  /** 从上游响应中提取状态的字段路径 */
  statusPath?: string;
  /** 从上游响应中提取产物的字段路径（数组或字符串），例如 data.images */
  resultPath?: string;
  /** 从上游响应中提取错误信息的字段路径 */
  errorPath?: string;
  /** 上游表示"成功"的状态值集合 */
  successValues?: string[];
  /** 上游表示"失败"的状态值集合 */
  failureValues?: string[];
  /** 额外的固定请求字段，直接合并进请求体 */
  extraBody?: Record<string, unknown>;
  /**
   * 完全自定义请求体结构，用于上游不是 OpenAI 形状的情况（如火山方舟的视频接口）。
   * 字符串值支持占位符：{model} {prompt} {negativePrompt} {width} {height}
   * {duration} {aspectRatio} {resolution} {count} {requestId}
   * 若某个字符串**整体**就是一个占位符，会保留其原始类型（数字仍是数字）。
   */
  bodyTemplate?: Record<string, unknown>;
  /** 创建请求的额外/覆盖请求头（鉴权方式各异的站点用得上） */
  createHeaders?: Record<string, string>;
  /** 查询请求的额外/覆盖请求头 */
  queryHeaders?: Record<string, string>;
  /**
   * 按产物类型覆盖上面的字段。
   *
   * 现实中很常见：同一家聚合站的**文案**是 OpenAI 形状、**视频**却是火山方舟等原生形状，
   * 但 baseUrl 与密钥完全相同。没有这个覆盖，用户就得为同一家站建两个渠道、把密钥贴两遍。
   */
  byKind?: {
    image?: ChannelMapping;
    text?: ChannelMapping;
    video?: ChannelMapping;
  };
}

/** 模型能力描述：前端据此渲染参数面板 */
export interface ModelCapabilities {
  /** 支持的尺寸，格式 "1024x1024" */
  sizes?: string[];
  /** 支持的比例，格式 "16:9" */
  aspectRatios?: string[];
  /** 支持的分辨率档位，视频用，如 ["720p", "1080p"] */
  resolutions?: string[];
  /** 支持的质量档位 */
  qualities?: string[];
  /** 视频时长档位（秒） */
  durations?: number[];
  /** 单次最多生成张数 */
  maxCount?: number;
  /** 是否支持参考图 */
  supportsReference?: boolean;
  /** 是否支持蒙版（局部重绘） */
  supportsMask?: boolean;
  /** 默认值 */
  defaultSize?: string;
  defaultAspectRatio?: string;
  defaultResolution?: string;
  defaultDuration?: number;
}

/** 分类上挂载的预置参数（选中该分类时前端自动填充） */
export interface CategoryParams {
  /** 预置提示词后缀，例如 "，高清质感，商业摄影" */
  promptSuffix?: string;
  /** 预置负面提示词 */
  negativePrompt?: string;
  /** 预置风格标识 */
  style?: string;
  /** 推荐尺寸的 label（对应 size_presets.label） */
  recommendedSize?: string;
  /** 推荐模型 code */
  recommendedModel?: string;
}

/** 任务产物 */
export interface OutputAsset {
  kind: 'image' | 'video' | 'text';
  url: string;
  width?: number;
  height?: number;
  durationSec?: number;
  mimeType?: string;
  /** 文案类任务的纯文本结果 */
  text?: string;
}

/** 输入素材引用 */
export interface InputAsset {
  kind: 'image' | 'video' | 'audio';
  url: string;
  /** 用途：参考图 / 首帧 / 尾帧 / 蒙版 */
  role?: 'reference' | 'first_frame' | 'last_frame' | 'mask';
}

/* ------------------------------------------------------------------ *
 * 用户与计费
 * ------------------------------------------------------------------ */

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    nickname: text('nickname'),
    avatar: text('avatar'),
    /** user | admin */
    role: text('role').notNull().default('user'),
    /** active | disabled */
    status: text('status').notNull().default('active'),
    /** 积分余额，用 numeric 避免浮点误差 */
    credits: numeric('credits', { precision: 20, scale: 4 }).notNull().default('0'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_username_uq').on(t.username)],
);

export const creditLogs = pgTable(
  'credit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** recharge 充值 | consume 消费 | refund 失败返还 | admin_adjust 后台调整 */
    type: text('type').notNull(),
    /** 变动金额，正数为增加 */
    amount: numeric('amount', { precision: 20, scale: 4 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 20, scale: 4 }).notNull(),
    /** 关联对象类型，如 generation_task */
    refType: text('ref_type'),
    refId: text('ref_id'),
    remark: text('remark'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('credit_logs_user_idx').on(t.userId, t.createdAt)],
);

/* ------------------------------------------------------------------ *
 * 创作模块 / 分类 / 尺寸  —— 核心配置区
 * ------------------------------------------------------------------ */

/** 创作模块：图片设计 / 文案生成 / 视频生成 ……（后台可增删） */
export const modules = pgTable('modules', {
  /** image | copy | video | ... */
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  icon: text('icon'),
  description: text('description'),
  sort: integer('sort').notNull().default(0),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 分类树。parent_id 为 null 即一级分类，否则为二级子分类。
 * 需求要求"各大类进去之后又有二级子分类"，这里用自引用支持任意深度，不写死两层。
 */
export const categories = pgTable(
  'categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    moduleCode: text('module_code')
      .notNull()
      .references(() => modules.code, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    icon: text('icon'),
    cover: text('cover'),
    description: text('description'),
    /** 该分类的提示词模板，可含 {input} 占位 */
    promptTemplate: text('prompt_template'),
    params: jsonb('params').$type<CategoryParams>().notNull().default({}),
    sort: integer('sort').notNull().default(0),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('categories_module_slug_uq').on(t.moduleCode, t.slug),
    index('categories_parent_idx').on(t.parentId),
    index('categories_module_idx').on(t.moduleCode, t.enabled, t.sort),
  ],
);

/**
 * 尺寸 / 比例预设。
 * category_id 为 null 表示模块级通用预设；非 null 表示仅在该分类下展示。
 */
export const sizePresets = pgTable(
  'size_presets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    moduleCode: text('module_code')
      .notNull()
      .references(() => modules.code, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'cascade' }),
    /** 展示名，如"竖版 3:4"、"小红书封面" */
    label: text('label').notNull(),
    /** 比例，如 16:9；纯尺寸预设可为空 */
    aspectRatio: text('aspect_ratio'),
    width: integer('width'),
    height: integer('height'),
    /** 档位标记：1K / 2K / 4K / 720p / 1080p */
    tier: text('tier'),
    /** 视频时长（秒） */
    durationSec: integer('duration_sec'),
    isDefault: boolean('is_default').notNull().default(false),
    sort: integer('sort').notNull().default(0),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('size_presets_scope_idx').on(t.moduleCode, t.categoryId, t.enabled, t.sort),
  ],
);

/* ------------------------------------------------------------------ *
 * 模型网关
 * ------------------------------------------------------------------ */

/** 上游渠道（第三方聚合/中转站）。api_key 以 AES-256-GCM 加密后存储。 */
export const providerChannels = pgTable(
  'provider_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** openai | gemini | custom —— 决定默认的路径与鉴权方式 */
    protocol: text('protocol').notNull().default('openai'),
    baseUrl: text('base_url').notNull(),
    apiKeyEnc: text('api_key_enc'),
    /** 该渠道支持的模型名列表，用于按模型名路由 */
    models: jsonb('models').$type<string[]>().notNull().default([]),
    /** 协议差异映射 */
    mapping: jsonb('mapping').$type<ChannelMapping>().notNull().default({}),
    /** 同模型多渠道时的加权随机权重 */
    weight: integer('weight').notNull().default(1),
    timeoutMs: integer('timeout_ms').notNull().default(300000),
    enabled: boolean('enabled').notNull().default(true),
    remark: text('remark'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('provider_channels_enabled_idx').on(t.enabled)],
);

/** 对用户可见的模型及其参数面板配置、计费单价 */
export const modelPresets = pgTable(
  'model_presets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 上游真实模型名 */
    code: text('code').notNull(),
    displayName: text('display_name').notNull(),
    moduleCode: text('module_code')
      .notNull()
      .references(() => modules.code, { onDelete: 'cascade' }),
    /** image | text | video */
    kind: text('kind').notNull(),
    /** 限定使用的渠道，为空表示按模型名自动路由 */
    channelId: uuid('channel_id').references(() => providerChannels.id, { onDelete: 'set null' }),
    capabilities: jsonb('capabilities').$type<ModelCapabilities>().notNull().default({}),
    creditCost: numeric('credit_cost', { precision: 20, scale: 4 }).notNull().default('0'),
    /** per_call | per_image | per_second | per_1k_token */
    creditUnit: text('credit_unit').notNull().default('per_call'),
    sort: integer('sort').notNull().default(0),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('model_presets_code_uq').on(t.code),
    index('model_presets_module_idx').on(t.moduleCode, t.enabled, t.sort),
  ],
);

/* ------------------------------------------------------------------ *
 * 生成任务与素材
 * ------------------------------------------------------------------ */

export const generationTasks = pgTable(
  'generation_tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    moduleCode: text('module_code').notNull(),
    /** image | text | video */
    kind: text('kind').notNull(),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    modelCode: text('model_code').notNull(),
    channelId: uuid('channel_id').references(() => providerChannels.id, { onDelete: 'set null' }),
    /** pending | running | succeeded | failed | canceled */
    status: text('status').notNull().default('pending'),
    progress: integer('progress').notNull().default(0),
    prompt: text('prompt'),
    negativePrompt: text('negative_prompt'),
    /** 归一化后的请求参数（尺寸、比例、时长等） */
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    inputAssets: jsonb('input_assets').$type<InputAsset[]>().notNull().default([]),
    outputAssets: jsonb('output_assets').$type<OutputAsset[]>().notNull().default([]),
    /** 上游任务 id —— 重启恢复的锚点 */
    providerJobId: text('provider_job_id'),
    /** 上游最近一次原始响应，便于排查 */
    providerRaw: jsonb('provider_raw'),
    error: text('error'),
    creditCost: numeric('credit_cost', { precision: 20, scale: 4 }).notNull().default('0'),
    /** none | held 已预扣 | settled 已结算 | refunded 已返还 */
    creditState: text('credit_state').notNull().default('none'),
    /** 租约版本号：条件更新，避免多实例重复处理同一任务 */
    leaseVersion: integer('lease_version').notNull().default(0),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('generation_tasks_user_idx').on(t.userId, t.createdAt),
    index('generation_tasks_poll_idx').on(t.status, t.lastPolledAt),
  ],
);

export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => generationTasks.id, { onDelete: 'set null' }),
    /** image | video | text */
    kind: text('kind').notNull(),
    /** generated 生成 | uploaded 用户上传 */
    source: text('source').notNull().default('generated'),
    url: text('url').notNull(),
    storageKey: text('storage_key'),
    mimeType: text('mime_type'),
    width: integer('width'),
    height: integer('height'),
    sizeBytes: integer('size_bytes'),
    durationSec: integer('duration_sec'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('assets_user_idx').on(t.userId, t.kind, t.createdAt)],
);

/* ------------------------------------------------------------------ *
 * 平台设置（键值对，后台可改）
 * ------------------------------------------------------------------ */

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
