<script setup lang="ts">
/**
 * 通用创作页。所有模块共用：靠 categoryId 拉取分类详情、可用尺寸与已启用模型。
 *
 * 生成刻意做成「提交拿 taskId → 定时间隔轮询」而不是等一个长请求：
 * 上游出图/出片动辄几十秒，长连接容易被网关掐断，刷新页面也会丢掉任务状态。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, type UploadFile } from 'element-plus';
import { ApiError, api } from '@/api/client';
import type {
  CategoryDetail,
  GenerationTask,
  InputAsset,
  OutputAsset,
  PublicModel,
  SizePreset,
} from '@/api/types';

const props = defineProps<{ categoryId: string }>();
const router = useRouter();

/** 轮询间隔固定 3 秒：比上游就绪更快，也不至于把后端打爆 */
const POLL_INTERVAL_MS = 3000;

/**
 * 自定义尺寸的校验阈值。后端 image.* 设置里是同一套数字，
 * 前端先拦一遍只是为了少一次白跑的请求，最终判定仍以后端为准。
 */
const SIZE_STEP = 16;
const MIN_SIDE = 16;
const MAX_SIDE = 3840;
const MIN_PIXELS = 655_360;
const MAX_PIXELS = 8_294_400;

const detail = ref<CategoryDetail | null>(null);
const models = ref<PublicModel[]>([]);
const loading = ref(true);

const prompt = ref('');
const negativePrompt = ref('');
const selectedSizeId = ref('');
const selectedModelCode = ref('');
const count = ref(1);
const useCustomSize = ref(false);
const customWidth = ref<number | undefined>(undefined);
const customHeight = ref<number | undefined>(undefined);

/** 文案模块的可选参数，最终进入 params */
const style = ref('');
const systemPrompt = ref('');
const temperature = ref<number | undefined>(undefined);
const maxTokens = ref<number | undefined>(undefined);

const referenceAssets = ref<Array<{ url: string; name: string }>>([]);
const uploading = ref(false);

const submitting = ref(false);
const task = ref<GenerationTask | null>(null);
/** 结果图大图查看器的当前下标，null 表示关闭 */
const viewerIndex = ref<number | null>(null);
/** 轮询定时器句柄；组件卸载必须清掉，否则离开页面后仍在发请求 */
let timer: number | null = null;

const sizes = computed<SizePreset[]>(() => detail.value?.sizes ?? []);
const selectedSize = computed(() => sizes.value.find((s) => s.id === selectedSizeId.value) ?? null);
const selectedModel = computed(() => models.value.find((m) => m.code === selectedModelCode.value) ?? null);

/** 模块决定任务类型：copy→文案，video→视频，其余按图片处理 */
const taskKind = computed(() => (detail.value ? moduleKind(detail.value.category.moduleCode) : 'image'));
const canGenerate = computed(() => models.value.length > 0 && Boolean(selectedModel.value) && !submitting.value);
const supportsReference = computed(() => selectedModel.value?.capabilities.supportsReference !== false);
const maxCount = computed(() => selectedModel.value?.capabilities.maxCount ?? 4);

const outputs = computed<OutputAsset[]>(() => task.value?.outputAssets ?? []);
const imageOutputs = computed(() => outputs.value.filter((a) => a.kind === 'image' && a.url));
const videoOutputs = computed(() => outputs.value.filter((a) => a.kind === 'video' && a.url));
const textOutputs = computed(() => outputs.value.filter((a) => a.kind === 'text'));
/** 结果区图片的大图预览列表 */
const previewList = computed(() => imageOutputs.value.map((a) => a.url));

const statusTagType = computed(() => {
  const status = task.value?.status;
  if (status === 'succeeded') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'canceled') return 'info';
  return 'warning';
});

const estimateCredits = computed(() => {
  const model = selectedModel.value;
  if (!model) return null;
  const unit = Number(model.creditCost);
  if (!Number.isFinite(unit)) return null;
  if (model.creditUnit === 'per_image') return unit * count.value;
  if (model.creditUnit === 'per_second') {
    const seconds = selectedSize.value?.durationSec ?? 0;
    return seconds > 0 ? unit * seconds : null;
  }
  if (model.creditUnit === 'per_1k_token') return null;
  return unit;
});

function moduleKind(moduleCode: string): string {
  if (moduleCode === 'copy') return 'text';
  if (moduleCode === 'video') return 'video';
  return 'image';
}

function statusText(status: string): string {
  const map: Record<string, string> = {
    pending: '排队中',
    running: '生成中',
    succeeded: '已完成',
    failed: '生成失败',
    canceled: '已取消',
  };
  return map[status] ?? status;
}

function creditStateText(state: string): string {
  const map: Record<string, string> = {
    none: '未扣费',
    held: '已预扣',
    settled: '已结算',
    refunded: '已返还',
  };
  return map[state] ?? state;
}

async function load(): Promise<void> {
  loading.value = true;
  stopPolling();
  try {
    const d = await api.get<CategoryDetail>(`/api/catalog/category/${props.categoryId}`);
    detail.value = d;

    const kind = moduleKind(d.category.moduleCode);
    // 模型按模块向后端要：区间由后台配置决定，前端不过滤出可选项
    const m = await api.get<{ items: PublicModel[] }>('/api/models', { module: d.category.moduleCode });
    models.value = m.items.filter((x) => x.kind === kind);

    const preferred = d.sizes.find((s) => s.isDefault) ?? d.sizes[0] ?? null;
    selectedSizeId.value = preferred?.id ?? '';
    selectedModelCode.value = models.value[0]?.code ?? '';
    prompt.value = '';
    negativePrompt.value = '';
    count.value = 1;
    useCustomSize.value = false;
    customWidth.value = undefined;
    customHeight.value = undefined;
    referenceAssets.value = [];
    task.value = null;
    viewerIndex.value = null;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载失败');
  } finally {
    loading.value = false;
  }
}

/* ------------------------------------------------------------------ *
 * 参数拼装
 * ------------------------------------------------------------------ */

function pickSize(): { width: number; height: number } | null {
  if (useCustomSize.value) {
    if (customWidth.value && customHeight.value) {
      return { width: customWidth.value, height: customHeight.value };
    }
    return null;
  }
  const size = selectedSize.value;
  if (size?.width && size?.height) return { width: size.width, height: size.height };
  return null;
}

/** 返回错误文案表示自定义尺寸不合法 */
function validateCustomSize(): string | null {
  const width = customWidth.value;
  const height = customHeight.value;
  if (!width || !height) return '请填写自定义宽高';

  for (const [label, value] of [
    ['宽', width],
    ['高', height],
  ] as const) {
    if (!Number.isInteger(value) || value < MIN_SIDE || value > MAX_SIDE) {
      return `${label}必须是 ${MIN_SIDE}~${MAX_SIDE} 之间的整数`;
    }
    if (value % SIZE_STEP !== 0) {
      return `${label}必须是 ${SIZE_STEP} 的整数倍（当前 ${value}）`;
    }
  }
  const pixels = width * height;
  if (pixels < MIN_PIXELS || pixels > MAX_PIXELS) {
    return `像素总数需在 ${MIN_PIXELS.toLocaleString()} ~ ${MAX_PIXELS.toLocaleString()} 之间（当前 ${pixels.toLocaleString()}）`;
  }
  return null;
}

function buildParams(): Record<string, unknown> {
  const size = selectedSize.value;

  if (taskKind.value === 'image') {
    const dims = pickSize();
    const params: Record<string, unknown> = { count: count.value };
    // 只给比例、没有具体像素的预设由后端补默认尺寸
    if (dims) {
      params.width = dims.width;
      params.height = dims.height;
    }
    return params;
  }

  if (taskKind.value === 'video') {
    const params: Record<string, unknown> = {};
    if (size?.durationSec) params.durationSec = size.durationSec;
    if (size?.aspectRatio) params.aspectRatio = size.aspectRatio;
    // 档位只有在模型能力里列过，才是上游认的分辨率
    const resolutions = selectedModel.value?.capabilities.resolutions;
    if (size?.tier && resolutions?.includes(size.tier)) params.resolution = size.tier;
    return params;
  }

  const params: Record<string, unknown> = {};
  if (style.value.trim()) params.style = style.value.trim();
  if (systemPrompt.value.trim()) params.systemPrompt = systemPrompt.value.trim();
  if (temperature.value !== undefined) params.temperature = temperature.value;
  if (maxTokens.value !== undefined) params.maxTokens = maxTokens.value;
  return params;
}

function buildInputAssets(): InputAsset[] {
  return referenceAssets.value.map((a) => ({ kind: 'image' as const, url: a.url, role: 'reference' as const }));
}

/* ------------------------------------------------------------------ *
 * 参考图上传：前端读成 base64 再交给后端落盘
 * ------------------------------------------------------------------ */

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      // 后端要的是纯 base64，前缀必须去掉
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

async function onPickFile(uploadFile: UploadFile): Promise<void> {
  const file = uploadFile.raw;
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    ElMessage.warning('只能上传图片作为参考图');
    return;
  }

  uploading.value = true;
  try {
    const dataBase64 = await readAsBase64(file);
    const res = await api.post<{ ok: boolean; url: string }>('/api/uploads', {
      mimeType: file.type,
      dataBase64,
      filename: file.name,
      kind: 'image',
    });
    referenceAssets.value.push({ url: res.url, name: file.name });
    ElMessage.success('参考图已上传');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '参考图上传失败');
  } finally {
    uploading.value = false;
  }
}

function removeReference(index: number): void {
  referenceAssets.value.splice(index, 1);
}

/* ------------------------------------------------------------------ *
 * 提交与轮询
 * ------------------------------------------------------------------ */

function isFinalStatus(status: string): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'canceled';
}

function stopPolling(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function startPolling(): void {
  stopPolling();
  timer = window.setInterval(() => {
    void pollTask();
  }, POLL_INTERVAL_MS);
}

async function pollTask(): Promise<void> {
  const id = task.value?.id;
  if (!id) {
    stopPolling();
    return;
  }
  try {
    const res = await api.get<{ task: GenerationTask }>(`/api/generations/${id}`);
    // 轮询期间可能已经切了任务，旧响应直接丢弃
    if (task.value?.id !== id) return;
    task.value = res.task;
    if (isFinalStatus(res.task.status)) {
      stopPolling();
      onTaskFinished(res.task);
    }
  } catch (err) {
    // 网络抖动不该终止轮询；任务不存在（404）再停
    if (err instanceof ApiError && err.status === 404) {
      stopPolling();
      ElMessage.error('任务不存在或无权查看，已停止轮询');
    }
  }
}

function onTaskFinished(finished: GenerationTask): void {
  // 只有 creditState 是 refunded 才提返还：参数不合法或余额不足时根本没收过费
  const refunded = finished.creditState === 'refunded';
  if (finished.status === 'failed') {
    ElMessage.error(`生成失败：${finished.error ?? '未知原因'}${refunded ? '。积分已自动返还。' : ''}`);
    return;
  }
  if (finished.status === 'canceled') {
    ElMessage.warning(refunded ? '任务已取消，积分已自动返还。' : '任务已取消。');
    return;
  }
  ElMessage.success('生成完成');
}

/** 从错误响应体里取 taskId：上游同步失败时后端仍会落一条失败任务 */
function readTaskId(payload: unknown): string | null {
  if (payload && typeof payload === 'object' && 'taskId' in payload) {
    const value = (payload as { taskId?: unknown }).taskId;
    if (typeof value === 'string' && value) return value;
  }
  return null;
}

/** 按 id 回显任务，成功返回 true */
async function loadTaskById(id: string): Promise<boolean> {
  try {
    const res = await api.get<{ task: GenerationTask }>(`/api/generations/${id}`);
    task.value = res.task;
    if (isFinalStatus(res.task.status)) onTaskFinished(res.task);
    else startPolling();
    return true;
  } catch {
    return false;
  }
}

async function onGenerate(): Promise<void> {
  const model = selectedModel.value;
  if (!model || !detail.value) return;

  if (!prompt.value.trim()) {
    ElMessage.warning('请填写创作描述');
    return;
  }
  if (taskKind.value === 'image' && useCustomSize.value) {
    const error = validateCustomSize();
    if (error) {
      ElMessage.warning(error);
      return;
    }
  }

  submitting.value = true;
  try {
    const res = await api.post<{ ok: boolean; taskId: string; status: string; task: GenerationTask | null }>(
      '/api/generations',
      {
        moduleCode: detail.value.category.moduleCode,
        categoryId: detail.value.category.id,
        modelCode: model.code,
        prompt: prompt.value.trim(),
        negativePrompt: negativePrompt.value.trim() || undefined,
        params: buildParams(),
        inputAssets: buildInputAssets(),
      },
    );
    task.value = res.task ?? null;
    if (task.value) {
      if (isFinalStatus(task.value.status)) onTaskFinished(task.value);
      else startPolling();
    } else {
      startPolling();
    }
  } catch (err) {
    const apiError = err instanceof ApiError ? err : null;

    if (apiError?.status === 402) {
      ElMessage.error(`积分不足，无法提交：${apiError.message}，请联系管理员充值后再试。`);
      return;
    }

    // 上游同步失败时后端已落了一条失败任务（并可能已返还积分），回显它比只弹一句更完整
    const failedId = apiError ? readTaskId(apiError.payload) : null;
    if (failedId && (await loadTaskById(failedId))) return;

    ElMessage.error(err instanceof Error ? err.message : '提交失败');
  } finally {
    submitting.value = false;
  }
}

async function onCancel(): Promise<void> {
  const id = task.value?.id;
  if (!id) return;
  try {
    // 取消接口没有请求体，别带 Content-Type
    await api.post(`/api/generations/${id}/cancel`);
    // 立刻回查一次：拿到 canceled 就顺势停止轮询并提示返还结果
    await pollTask();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '取消失败');
  }
}

function onSizePick(size: SizePreset): void {
  useCustomSize.value = false;
  selectedSizeId.value = size.id;
}

async function copyText(text: string | undefined): Promise<void> {
  if (!text) {
    ElMessage.warning('没有可复制的内容');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制到剪贴板');
  } catch {
    ElMessage.error('复制失败，请手动选择文本复制');
  }
}

function openViewer(index: number): void {
  viewerIndex.value = index;
}

function goBack(): void {
  void router.back();
}

onMounted(load);
watch(() => props.categoryId, load);
onUnmounted(stopPolling);
</script>

<template>
  <div class="page" v-loading="loading">
    <el-breadcrumb separator="/" style="margin-bottom: 14px">
      <el-breadcrumb-item v-for="(c, i) in detail?.breadcrumb ?? []" :key="c.id">
        <span :style="i === (detail?.breadcrumb.length ?? 0) - 1 ? 'font-weight:600' : ''">{{ c.name }}</span>
      </el-breadcrumb-item>
    </el-breadcrumb>

    <el-button link @click="goBack">
      <el-icon><ArrowLeft /></el-icon>
      返回
    </el-button>

    <div class="layout">
      <!-- 左侧：参数 -->
      <el-card class="panel" shadow="never">
        <h2 class="cat-title">{{ detail?.category.name }}</h2>
        <p class="cat-sub">{{ detail?.category.description }}</p>

        <el-divider />

        <el-form label-position="top">
          <el-form-item label="创作描述">
            <el-input
              v-model="prompt"
              type="textarea"
              :rows="5"
              maxlength="5000"
              show-word-limit
              :placeholder="detail?.category.promptTemplate || '描述你想要的内容，越具体越好'"
            />
          </el-form-item>

          <el-form-item v-if="taskKind !== 'text'" label="负面提示词（可选）">
            <el-input
              v-model="negativePrompt"
              type="textarea"
              :rows="2"
              maxlength="2000"
              show-word-limit
              placeholder="不希望出现的内容，如：模糊、多余手指"
            />
          </el-form-item>

          <el-form-item label="模型">
            <el-select v-model="selectedModelCode" placeholder="请选择模型" style="width: 100%" :disabled="!models.length">
              <el-option
                v-for="m in models"
                :key="m.code"
                :label="`${m.displayName} · ${m.creditCost} 积分/${m.creditUnit}`"
                :value="m.code"
              />
            </el-select>
            <div v-if="!models.length" class="warn">
              后台尚未启用任何模型，无法生成。
            </div>
          </el-form-item>

          <el-form-item :label="`输出规格（共 ${sizes.length} 种可选）`">
            <div class="size-wrap">
              <div
                v-for="s in sizes"
                :key="s.id"
                class="size-chip"
                :class="{ active: !useCustomSize && s.id === selectedSizeId }"
                @click="onSizePick(s)"
              >
                <span class="size-label">{{ s.label }}</span>
                <span v-if="s.width && s.height" class="size-dim">{{ s.width }}×{{ s.height }}</span>
                <span v-else-if="s.tier" class="size-dim">{{ s.tier }}</span>
              </div>
              <div
                v-if="taskKind === 'image'"
                class="size-chip"
                :class="{ active: useCustomSize }"
                @click="useCustomSize = true"
              >
                <span class="size-label">自定义尺寸</span>
                <span class="size-dim">手动填宽高</span>
              </div>
            </div>

            <div v-if="useCustomSize && taskKind === 'image'" class="custom-size">
              <el-input-number v-model="customWidth" :min="MIN_SIDE" :max="MAX_SIDE" :step="SIZE_STEP" placeholder="宽" />
              <span class="custom-x">×</span>
              <el-input-number v-model="customHeight" :min="MIN_SIDE" :max="MAX_SIDE" :step="SIZE_STEP" placeholder="高" />
            </div>

            <div class="hint">
              自定义尺寸需为 16 的整数倍，每条边 16~3840px，乘积在 655,360 ~ 8,294,400 之间。
            </div>
          </el-form-item>

          <el-form-item v-if="taskKind === 'image'" label="输出数量">
            <el-input-number v-model="count" :min="1" :max="maxCount" />
            <span class="hint-inline">该模型单次最多 {{ maxCount }} 张</span>
          </el-form-item>

          <el-form-item v-if="supportsReference && taskKind !== 'text'" label="参考图（可选）">
            <div class="ref-wrap">
              <div v-for="(ref, index) in referenceAssets" :key="ref.url" class="ref-item">
                <el-image :src="ref.url" fit="cover" class="ref-img" />
                <el-icon class="ref-remove" @click="removeReference(index)"><Close /></el-icon>
              </div>
              <el-upload
                :auto-upload="false"
                :show-file-list="false"
                accept="image/*"
                :disabled="uploading"
                :on-change="onPickFile"
              >
                <el-button :loading="uploading" :disabled="uploading">
                  <el-icon><Plus /></el-icon>
                  上传参考图
                </el-button>
              </el-upload>
            </div>
            <div class="hint">上传后会把图片地址放进 inputAssets，作为 reference 一起提交。</div>
          </el-form-item>

          <template v-if="taskKind === 'text'">
            <el-form-item label="文案风格（可选）">
              <el-input v-model="style" placeholder="如：小红书种草、专业测评、直播口播" />
            </el-form-item>
            <el-form-item label="系统提示词（可选）">
              <el-input v-model="systemPrompt" type="textarea" :rows="2" placeholder="给模型的角色设定，如：你是资深电商文案" />
            </el-form-item>
            <el-form-item label="温度与最大长度（可选）">
              <el-input-number v-model="temperature" :min="0" :max="2" :step="0.1" :precision="2" />
              <span class="hint-inline">温度</span>
              <el-input-number v-model="maxTokens" :min="1" :max="32000" :step="128" style="margin-left: 16px" />
              <span class="hint-inline">最大 Token</span>
            </el-form-item>
          </template>
        </el-form>
      </el-card>

      <!-- 右侧：结果与汇总 -->
      <el-card class="panel" shadow="never">
        <template #header>
          <div class="preview-header">
            <span>生成结果</span>
            <div class="chips">
              <el-tag size="small" effect="plain">{{ selectedModel?.displayName ?? '未选模型' }}</el-tag>
              <el-tag size="small" effect="plain">{{ selectedSize?.label ?? '未选规格' }}</el-tag>
            </div>
          </div>
        </template>

        <!-- 还没有任务：保持原来的占位说明 -->
        <div v-if="!task" class="preview-body">
          <el-icon :size="54" color="#c8cbd2"><Picture /></el-icon>
          <p class="preview-title">{{ detail?.category.name }}</p>
          <p class="preview-sub">填写左侧内容后点击生成，结果将在此展示</p>
        </div>

        <div v-else class="result-body">
          <div class="result-meta">
            <el-tag :type="statusTagType" effect="dark" size="small">{{ statusText(task.status) }}</el-tag>
            <span class="meta-item">模型 {{ task.modelCode }}</span>
            <span class="meta-item">消耗 {{ task.creditCost }} 积分</span>
            <span class="meta-item">{{ creditStateText(task.creditState) }}</span>
          </div>

          <el-progress
            v-if="task.status === 'pending' || task.status === 'running'"
            :percentage="task.progress"
            :stroke-width="10"
            style="margin: 14px 0"
          />
          <el-progress
            v-else-if="task.status === 'succeeded'"
            :percentage="100"
            status="success"
            :stroke-width="10"
            style="margin: 14px 0"
          />

          <div v-if="task.status === 'pending' || task.status === 'running'" class="polling-row">
            <span class="hint">每 3 秒自动查询一次进度，可以离开页面，任务不会丢。</span>
            <el-button size="small" @click="onCancel">取消任务</el-button>
          </div>

          <el-alert
            v-if="task.status === 'failed'"
            type="error"
            :closable="false"
            show-icon
            :title="task.error || '生成失败'"
            :description="
              task.creditState === 'refunded'
                ? '本次消耗的积分已自动返还到账户。可在后台「模型渠道」里检查上游配置后重试。'
                : '本次没有产生扣费。可在后台「模型渠道」里检查上游配置后重试。'
            "
          />
          <el-alert
            v-else-if="task.status === 'canceled'"
            type="warning"
            :closable="false"
            show-icon
            title="任务已取消"
            :description="task.creditState === 'refunded' ? '未消耗的积分已自动返还。' : '本次没有产生扣费。'"
          />

          <template v-if="imageOutputs.length">
            <div class="out-grid">
              <img
                v-for="(asset, index) in imageOutputs"
                :key="asset.url"
                :src="asset.url"
                :alt="`生成结果 ${index + 1}`"
                class="out-image"
                @click="openViewer(index)"
              />
            </div>
            <!-- 结果图点击后按原尺寸看大图 -->
            <el-image-viewer
              v-if="viewerIndex !== null"
              :url-list="previewList"
              :initial-index="viewerIndex"
              @close="viewerIndex = null"
            />
          </template>

          <template v-if="videoOutputs.length">
            <video v-for="asset in videoOutputs" :key="asset.url" :src="asset.url" controls class="out-video" />
          </template>

          <template v-if="textOutputs.length">
            <div v-for="(asset, index) in textOutputs" :key="index" class="out-text">
              <div class="out-text-head">
                <span>文案结果</span>
                <el-button link type="primary" size="small" @click="copyText(asset.text)">复制</el-button>
              </div>
              <pre class="out-text-body">{{ asset.text }}</pre>
            </div>
          </template>

          <p v-if="task.prompt" class="submitted-prompt">提交的描述：{{ task.prompt }}</p>
        </div>

        <el-divider />

        <div class="summary">
          <div><span class="k">输出</span><span class="v">{{ taskKind === 'image' ? `${count} 张` : '1 份' }}</span></div>
          <div><span class="k">规格</span><span class="v">{{ useCustomSize ? '自定义' : (selectedSize?.label ?? '-') }}</span></div>
          <div>
            <span class="k">尺寸</span>
            <span class="v">
              {{
                useCustomSize
                  ? (customWidth && customHeight ? `${customWidth}×${customHeight}` : '未填写')
                  : selectedSize?.width && selectedSize?.height
                    ? `${selectedSize.width}×${selectedSize.height}`
                    : '跟随比例'
              }}
            </span>
          </div>
          <div>
            <span class="k">预计消耗</span>
            <span class="v">{{ estimateCredits === null ? '按实际用量结算' : `${estimateCredits} 积分` }}</span>
          </div>
        </div>

        <el-button
          type="primary"
          size="large"
          style="width: 100%; margin-top: 18px"
          :disabled="!canGenerate"
          :loading="submitting"
          @click="onGenerate"
        >
          {{ submitting ? '提交中…' : canGenerate ? '开始生成' : '暂不可生成' }}
        </el-button>
        <div class="hint center">
          {{ canGenerate ? '提交后每 3 秒轮询一次任务进度' : '需先在后台配置并启用模型' }}
        </div>
      </el-card>
    </div>
  </div>
</template>

<style scoped>
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 18px;
  margin-top: 14px;
}

@media (max-width: 1100px) {
  .layout {
    grid-template-columns: 1fr;
  }
}

.panel {
  border-radius: var(--radius);
}

.cat-title {
  margin: 0 0 6px;
  font-size: 19px;
}

.cat-sub {
  color: #8a9099;
  font-size: 13px;
  margin: 0;
}

.size-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.size-chip {
  border: 1px solid #e3e5ea;
  border-radius: 8px;
  padding: 6px 12px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 86px;
  transition: all 0.15s ease;
}

.size-chip:hover {
  border-color: var(--brand);
}

.size-chip.active {
  border-color: var(--brand);
  background: var(--brand-soft);
  color: var(--brand);
}

.size-label {
  font-size: 13px;
  font-weight: 600;
}

.size-dim {
  font-size: 11px;
  color: #a0a6ad;
}

.size-chip.active .size-dim {
  color: var(--brand);
}

.custom-size {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}

.custom-x {
  color: #a0a6ad;
}

.hint {
  color: #a0a6ad;
  font-size: 12px;
  margin-top: 10px;
  line-height: 1.6;
}

.hint.center {
  text-align: center;
}

.hint-inline {
  color: #a0a6ad;
  font-size: 12px;
  margin-left: 10px;
}

.warn {
  color: #e6a23c;
  font-size: 12px;
  margin-top: 6px;
}

.ref-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.ref-item {
  position: relative;
  width: 74px;
  height: 74px;
}

.ref-img {
  width: 74px;
  height: 74px;
  border-radius: 8px;
  border: 1px solid #eef0f3;
}

.ref-remove {
  position: absolute;
  top: -6px;
  right: -6px;
  background: #fff;
  border-radius: 50%;
  cursor: pointer;
  color: #f56c6c;
  box-shadow: 0 1px 4px rgb(16 24 40 / 18%);
}

.preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.chips {
  display: flex;
  gap: 6px;
}

.preview-body {
  height: 260px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: #fafbfc;
  border-radius: 10px;
}

.preview-title {
  font-size: 17px;
  font-weight: 600;
  margin: 6px 0 0;
}

.preview-sub {
  color: #a0a6ad;
  font-size: 12px;
  margin: 0;
}

.result-body {
  min-height: 200px;
}

.result-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: #8a9099;
}

.polling-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.out-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 10px;
  margin-top: 12px;
}

.out-image {
  width: 100%;
  height: 150px;
  border-radius: 10px;
  border: 1px solid #eef0f3;
  cursor: zoom-in;
}

.out-video {
  width: 100%;
  border-radius: 10px;
  margin-top: 12px;
  background: #000;
}

.out-text {
  margin-top: 12px;
  border: 1px solid #eef0f3;
  border-radius: 10px;
  overflow: hidden;
}

.out-text-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  background: #fafbfc;
  font-size: 13px;
  color: #5f6672;
}

.out-text-body {
  margin: 0;
  padding: 12px;
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 360px;
  overflow: auto;
}

.submitted-prompt {
  color: #a0a6ad;
  font-size: 12px;
  margin: 14px 0 0;
  line-height: 1.6;
}

.summary {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px 18px;
}

.summary > div {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
}

.summary .k {
  color: #8a9099;
}

.summary .v {
  font-weight: 600;
}
</style>
