export interface User {
  id: string;
  username: string;
  nickname: string | null;
  avatar?: string | null;
  role: string;
  credits: string;
}

export interface ModuleItem {
  code: string;
  name: string;
  icon: string | null;
  description: string | null;
  sort: number;
  enabled?: boolean;
}

export interface SizePreset {
  id: string;
  label: string;
  aspectRatio: string | null;
  width: number | null;
  height: number | null;
  tier: string | null;
  durationSec: number | null;
  isDefault: boolean;
  sort: number;
  moduleLevel?: boolean;
  moduleCode?: string;
  categoryId?: string | null;
  enabled?: boolean;
}

export interface CategoryNode {
  id: string;
  moduleCode: string;
  parentId: string | null;
  name: string;
  slug: string;
  icon: string | null;
  cover: string | null;
  description: string | null;
  promptTemplate: string | null;
  params: Record<string, unknown>;
  sort: number;
  enabled: boolean;
  sizes: SizePreset[];
  children: CategoryNode[];
}

export interface CategoryDetail {
  category: {
    id: string;
    moduleCode: string;
    name: string;
    slug: string;
    description: string | null;
    promptTemplate: string | null;
    params: Record<string, unknown>;
  };
  breadcrumb: Array<{ id: string; name: string; slug: string }>;
  module: { code: string; name: string; description: string | null };
  sizes: SizePreset[];
}

/** 模型能力描述：前端据此渲染参数面板的上下限 */
export interface ModelCapabilities {
  sizes?: string[];
  aspectRatios?: string[];
  resolutions?: string[];
  qualities?: string[];
  durations?: number[];
  maxCount?: number;
  supportsReference?: boolean;
  supportsMask?: boolean;
  defaultSize?: string;
  defaultAspectRatio?: string;
  defaultResolution?: string;
  defaultDuration?: number;
}

export interface PublicModel {
  id?: string;
  code: string;
  displayName: string;
  moduleCode?: string;
  kind: string;
  capabilities: ModelCapabilities;
  creditCost: string;
  creditUnit: string;
  sort?: number;
}

export type TaskStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface OutputAsset {
  kind: 'image' | 'video' | 'text';
  url: string;
  width?: number;
  height?: number;
  durationSec?: number;
  mimeType?: string;
  /** 文案类任务的纯文本结果，此时 url 为空 */
  text?: string;
}

export interface InputAsset {
  kind: 'image' | 'video' | 'audio';
  url: string;
  role?: 'reference' | 'first_frame' | 'last_frame' | 'mask';
}

export interface GenerationTask {
  id: string;
  moduleCode: string;
  kind: string;
  categoryId: string | null;
  modelCode: string;
  status: TaskStatus;
  progress: number;
  prompt: string | null;
  negativePrompt: string | null;
  params: Record<string, unknown>;
  inputAssets: InputAsset[];
  outputAssets: OutputAsset[];
  error: string | null;
  creditCost: string;
  /** none | held 已预扣 | settled 已结算 | refunded 已返还 */
  creditState: string;
  createdAt: string;
  finishedAt: string | null;
}

/** 作品库条目：assets 表的一行 */
export interface WorkAsset {
  id: string;
  taskId: string | null;
  kind: 'image' | 'video' | 'text';
  /** generated 生成 | uploaded 用户上传 */
  source: string;
  url: string;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  durationSec: number | null;
  /** 文案类任务的内容放在 meta.text */
  meta: Record<string, unknown>;
  createdAt: string;
}

/** 渠道的字段映射：适配各家第三方聚合/中转站的协议差异 */
export interface ChannelMapping {
  createPath?: string;
  queryPath?: string;
  jobIdPath?: string;
  statusPath?: string;
  resultPath?: string;
  errorPath?: string;
  successValues?: string[];
  failureValues?: string[];
  extraBody?: Record<string, unknown>;
  /** 完全自定义请求体结构（上游不是 OpenAI 形状时用），支持 {prompt} 等占位符 */
  bodyTemplate?: Record<string, unknown>;
  createHeaders?: Record<string, string>;
  queryHeaders?: Record<string, string>;
  /** 按产物类型覆盖以上字段，键为 image / text / video */
  byKind?: {
    image?: ChannelMapping;
    text?: ChannelMapping;
    video?: ChannelMapping;
  };
}

export interface AdminChannel {
  id: string;
  name: string;
  protocol: string;
  baseUrl: string;
  /** 后端只回显末 4 位，永远拿不到明文 */
  apiKeyMasked: string | null;
  keyBroken: boolean;
  models: string[];
  mapping: ChannelMapping;
  weight: number;
  timeoutMs: number;
  enabled: boolean;
  remark: string | null;
  createdAt: string;
}

export interface AdminModel {
  id: string;
  code: string;
  displayName: string;
  moduleCode: string;
  kind: string;
  channelId: string | null;
  capabilities: ModelCapabilities;
  creditCost: string;
  creditUnit: string;
  sort: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}
