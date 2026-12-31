<script setup lang="ts">
/**
 * 模型管理：决定创作台里能选到哪些模型、单价多少、参数面板的边界在哪。
 *
 * 这里只做配置的搬运和格式校验，模型能力（capabilities）保持 JSON 直填 ——
 * 上游差异太大，硬做成表单反而会挡住后来新增的字段。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '@/api/client';
import type { AdminChannel, AdminModel, ModelCapabilities, ModuleItem } from '@/api/types';

const KINDS = [
  { value: 'image', label: '图片' },
  { value: 'text', label: '文案' },
  { value: 'video', label: '视频' },
];

const CREDIT_UNITS = [
  { value: 'per_call', label: '按次计费', hint: '每次提交扣固定积分，与张数、时长无关' },
  { value: 'per_image', label: '按张计费', hint: '单价 × 输出张数' },
  { value: 'per_second', label: '按秒计费', hint: '单价 × 视频秒数' },
  { value: 'per_1k_token', label: '按千 Token 计费', hint: '按上游实际用量结算' },
];

const CAPABILITY_HINT =
  '支持的字段：sizes（数组，如 ["1024x1024"]）、aspectRatios、resolutions、durations（秒，数组）、maxCount（数字）、supportsReference / supportsMask（布尔）、defaultSize / defaultAspectRatio / defaultResolution / defaultDuration';

function emptyForm() {
  return {
    code: '',
    displayName: '',
    moduleCode: '',
    kind: 'image',
    /** 空串表示按模型名自动路由 */
    channelId: '',
    creditCost: 0,
    creditUnit: 'per_call',
    capabilitiesText: '',
    sort: 0,
    enabled: true,
  };
}

const items = ref<AdminModel[]>([]);
const modules = ref<ModuleItem[]>([]);
const channels = ref<AdminChannel[]>([]);
const loading = ref(false);

const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const form = ref(emptyForm());

const dialogTitle = computed(() => (editingId.value ? '编辑模型' : '新增模型'));
const creditUnitHint = computed(
  () => CREDIT_UNITS.find((u) => u.value === form.value.creditUnit)?.hint ?? '',
);

const moduleName = computed(() => {
  const map = new Map(modules.value.map((m) => [m.code, m.name]));
  return (code: string) => map.get(code) ?? code;
});

const channelName = computed(() => {
  const map = new Map(channels.value.map((c) => [c.id, c.name]));
  return (id: string | null) => (id ? (map.get(id) ?? '渠道已删除') : '按模型名自动路由');
});

function kindLabel(value: string): string {
  return KINDS.find((k) => k.value === value)?.label ?? value;
}

function creditUnitLabel(value: string): string {
  return CREDIT_UNITS.find((u) => u.value === value)?.label ?? value;
}

async function loadModels(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.get<{ items: AdminModel[] }>('/api/admin/models');
    items.value = res.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载失败');
  } finally {
    loading.value = false;
  }
}

async function loadRefs(): Promise<void> {
  try {
    const [m, c] = await Promise.all([
      api.get<{ items: ModuleItem[] }>('/api/modules'),
      api.get<{ items: AdminChannel[] }>('/api/admin/channels'),
    ]);
    modules.value = m.items;
    channels.value = c.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '模块或渠道加载失败');
  }
}

function openCreate(): void {
  editingId.value = null;
  form.value = emptyForm();
  form.value.moduleCode = modules.value[0]?.code ?? '';
  dialogVisible.value = true;
}

function openEdit(row: AdminModel): void {
  editingId.value = row.id;
  const hasCaps = Boolean(row.capabilities && Object.keys(row.capabilities).length);
  form.value = {
    code: row.code,
    displayName: row.displayName,
    moduleCode: row.moduleCode,
    kind: row.kind,
    channelId: row.channelId ?? '',
    creditCost: Number(row.creditCost),
    creditUnit: row.creditUnit,
    capabilitiesText: hasCaps ? JSON.stringify(row.capabilities, null, 2) : '',
    sort: row.sort,
    enabled: row.enabled,
  };
  dialogVisible.value = true;
}

/** 按当前 kind 填一份常见能力，省得对着空文本域猜字段名 */
function fillCapabilityExample(): void {
  const example: ModelCapabilities =
    form.value.kind === 'video'
      ? { resolutions: ['720p', '1080p'], durations: [5, 10], aspectRatios: ['16:9', '9:16'], supportsReference: true }
      : form.value.kind === 'text'
        ? {}
        : { sizes: ['1024x1024', '1024x1368'], maxCount: 4, supportsReference: true };
  form.value.capabilitiesText = JSON.stringify(example, null, 2);
}

function parseCapabilities(
  text: string,
): { ok: true; value: ModelCapabilities } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'capabilities 必须是 JSON 对象' };
    }
    const obj = parsed as Record<string, unknown>;
    for (const key of ['sizes', 'aspectRatios', 'resolutions', 'qualities', 'durations']) {
      if (obj[key] !== undefined && !Array.isArray(obj[key])) {
        return { ok: false, error: `capabilities.${key} 必须是数组` };
      }
    }
    if (obj.maxCount !== undefined && typeof obj.maxCount !== 'number') {
      return { ok: false, error: 'capabilities.maxCount 必须是数字' };
    }
    for (const key of ['supportsReference', 'supportsMask']) {
      if (obj[key] !== undefined && typeof obj[key] !== 'boolean') {
        return { ok: false, error: `capabilities.${key} 必须是 true / false` };
      }
    }
    return { ok: true, value: obj as ModelCapabilities };
  } catch (err) {
    return { ok: false, error: `capabilities 不是合法 JSON：${err instanceof Error ? err.message : '解析失败'}` };
  }
}

async function submit(): Promise<void> {
  if (!form.value.code.trim()) {
    ElMessage.warning('请填写模型 code（上游真实模型名）');
    return;
  }
  if (!form.value.displayName.trim()) {
    ElMessage.warning('请填写展示名');
    return;
  }
  if (!form.value.moduleCode) {
    ElMessage.warning('请选择所属模块');
    return;
  }
  const caps = parseCapabilities(form.value.capabilitiesText);
  if (!caps.ok) {
    ElMessage.warning(caps.error);
    return;
  }
  if (!Number.isFinite(form.value.creditCost) || form.value.creditCost < 0) {
    ElMessage.warning('单价必须是不小于 0 的数字');
    return;
  }

  const payload = {
    code: form.value.code.trim(),
    displayName: form.value.displayName.trim(),
    moduleCode: form.value.moduleCode,
    kind: form.value.kind,
    channelId: form.value.channelId || null,
    capabilities: caps.value,
    creditCost: form.value.creditCost,
    creditUnit: form.value.creditUnit,
    sort: form.value.sort,
    enabled: form.value.enabled,
  };

  try {
    if (editingId.value) {
      await api.patch(`/api/admin/models/${editingId.value}`, payload);
      ElMessage.success('已保存');
    } else {
      await api.post('/api/admin/models', payload);
      ElMessage.success('已创建');
    }
    dialogVisible.value = false;
    await loadModels();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  }
}

async function toggleEnabled(row: AdminModel): Promise<void> {
  try {
    await api.patch(`/api/admin/models/${row.id}`, { enabled: !row.enabled });
    ElMessage.success(row.enabled ? '已停用' : '已启用，创作台立即可选');
    await loadModels();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '操作失败');
  }
}

async function remove(row: AdminModel): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除模型「${row.displayName}」吗？删除后创作台不再可选，历史任务不受影响。`,
      '删除确认',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await api.delete(`/api/admin/models/${row.id}`);
    ElMessage.success('已删除');
    await loadModels();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除失败');
  }
}

onMounted(async () => {
  await loadRefs();
  await loadModels();
});
</script>

<template>
  <div class="page">
    <h1 class="page-title">模型管理</h1>
    <p class="page-sub">只有启用中的模型会出现在创作台；绑定的渠道决定它走哪条上游线路</p>

    <div class="toolbar">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="计费口径"
        description="按张 / 按秒的模型会乘以输出数量或时长，按次则每次固定扣费；积分不足时提交会直接返回 402，不会扣分。"
        style="flex: 1"
      />
      <el-button type="primary" @click="openCreate">
        <el-icon><Plus /></el-icon>
        新增模型
      </el-button>
    </div>

    <el-card shadow="never" v-loading="loading">
      <el-table :data="items" stripe style="width: 100%">
        <el-table-column prop="code" label="模型 code" min-width="160">
          <template #default="{ row }">
            <span class="mono">{{ row.code }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="displayName" label="展示名" min-width="150" />
        <el-table-column label="所属模块" width="110">
          <template #default="{ row }">{{ moduleName(row.moduleCode) }}</template>
        </el-table-column>
        <el-table-column label="类型" width="90">
          <template #default="{ row }">
            <el-tag size="small" effect="plain">{{ kindLabel(row.kind) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="绑定渠道" min-width="170">
          <template #default="{ row }">
            <span v-if="row.channelId">{{ channelName(row.channelId) }}</span>
            <span v-else class="muted">按模型名自动路由</span>
          </template>
        </el-table-column>
        <el-table-column label="单价 / 计费" min-width="170">
          <template #default="{ row }">
            <span class="price">{{ row.creditCost }}</span>
            <span class="muted"> 积分 · {{ creditUnitLabel(row.creditUnit) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="sort" label="排序" width="70" />
        <el-table-column label="启用" width="80">
          <template #default="{ row }">
            <el-switch :model-value="row.enabled" @change="toggleEnabled(row)" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="130" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="openEdit(row)">编辑</el-button>
            <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-empty v-if="!loading && !items.length" description="还没有模型，点右上角新增一个" />
    </el-card>

    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="680px" top="6vh">
      <el-form label-width="110px">
        <el-form-item label="模型 code" required>
          <el-input v-model="form.code" placeholder="上游真实模型名，如 gpt-image-2" />
        </el-form-item>
        <el-form-item label="展示名" required>
          <el-input v-model="form.displayName" placeholder="给用户看的名字，如：GPT Image 2（商品主图）" />
        </el-form-item>
        <el-form-item label="所属模块" required>
          <el-select v-model="form.moduleCode" style="width: 100%" placeholder="请选择模块">
            <el-option v-for="m in modules" :key="m.code" :label="m.name" :value="m.code" />
          </el-select>
        </el-form-item>
        <el-form-item label="类型" required>
          <el-select v-model="form.kind" style="width: 100%">
            <el-option v-for="k in KINDS" :key="k.value" :label="k.label" :value="k.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="绑定渠道">
          <el-select v-model="form.channelId" clearable placeholder="留空表示按模型名自动路由" style="width: 100%">
            <el-option v-for="c in channels" :key="c.id" :label="`${c.name}（${c.protocol}）`" :value="c.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="单价" required>
          <el-input-number v-model="form.creditCost" :min="0" :max="1000000" :precision="4" :step="1" />
          <span class="hint-inline">单位：积分</span>
        </el-form-item>
        <el-form-item label="计费单位" required>
          <el-select v-model="form.creditUnit" style="width: 100%">
            <el-option v-for="u in CREDIT_UNITS" :key="u.value" :label="u.label" :value="u.value" />
          </el-select>
          <div class="hint">{{ creditUnitHint }}</div>
        </el-form-item>
        <el-form-item label="能力配置">
          <el-input
            v-model="form.capabilitiesText"
            type="textarea"
            :rows="7"
            placeholder='{ "sizes": ["1024x1024"], "maxCount": 4, "supportsReference": true }'
          />
          <div class="hint">{{ CAPABILITY_HINT }}</div>
          <el-button link type="primary" @click="fillCapabilityExample">按当前类型填入示例</el-button>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" :max="9999" />
          <span class="hint-inline">数值越小越靠前，创作台默认选中第一个</span>
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" @click="submit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}

.mono {
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 12px;
  word-break: break-all;
}

.muted {
  color: #a0a6ad;
  font-size: 12px;
}

.price {
  font-weight: 600;
}

.hint {
  color: #a0a6ad;
  font-size: 12px;
  line-height: 1.6;
  margin-top: 4px;
}

.hint-inline {
  color: #a0a6ad;
  font-size: 12px;
  margin-left: 10px;
}
</style>
