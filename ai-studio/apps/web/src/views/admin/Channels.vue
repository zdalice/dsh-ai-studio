<script setup lang="ts">
/**
 * 模型渠道管理：配置上游聚合/中转站。
 *
 * 安全前提：后端永远只回显密钥末四位（apiKeyMasked），
 * 所以编辑时输入框留空 = 不修改密钥，而不是把密钥清空。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '@/api/client';
import type { AdminChannel, ChannelMapping } from '@/api/types';

interface MappingForm {
  createPath: string;
  queryPath: string;
  jobIdPath: string;
  statusPath: string;
  resultPath: string;
  errorPath: string;
}

const MAPPING_FIELDS: Array<{ key: keyof MappingForm; label: string; placeholder: string }> = [
  { key: 'createPath', label: '创建任务路径', placeholder: '默认按协议推导，如 /images/generations' },
  { key: 'queryPath', label: '查询任务路径', placeholder: '支持 {id} 占位，如 /videos/{id}' },
  { key: 'jobIdPath', label: '任务 ID 字段', placeholder: '如 data.task_id' },
  { key: 'statusPath', label: '状态字段', placeholder: '如 data.status' },
  { key: 'resultPath', label: '产物字段', placeholder: '如 data.images' },
  { key: 'errorPath', label: '错误信息字段', placeholder: '如 error.message' },
];

const PROTOCOLS = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'gemini', label: 'Gemini' },
  { value: 'custom', label: '自定义' },
  { value: 'mock', label: 'Mock（本地自测）' },
];

function emptyMapping(): MappingForm {
  return { createPath: '', queryPath: '', jobIdPath: '', statusPath: '', resultPath: '', errorPath: '' };
}

function emptyForm() {
  return {
    name: '',
    protocol: 'openai',
    baseUrl: '',
    apiKey: '',
    /** 用对象包一层，模板里 v-model 才不会落到"可能为 undefined"的数组下标上 */
    models: [{ value: '' }],
    weight: 1,
    timeoutMs: 300000,
    enabled: true,
    remark: '',
    mapping: emptyMapping(),
    extraBodyText: '',
    bodyTemplateText: '',
    byKindText: '',
  };
}

const items = ref<AdminChannel[]>([]);
const loading = ref(false);
const testingId = ref('');

const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const editingMasked = ref<string | null>(null);
const form = ref(emptyForm());
/** 编辑时保留原始 mapping，避免只改路径字段就丢掉了 successValues / 自定义请求头 */
const preservedMapping = ref<ChannelMapping>({});
const activeCollapse = ref<string[]>([]);

const dialogTitle = computed(() => (editingId.value ? '编辑渠道' : '新增渠道'));

function protocolLabel(value: string): string {
  return PROTOCOLS.find((p) => p.value === value)?.label ?? value;
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.get<{ items: AdminChannel[] }>('/api/admin/channels');
    items.value = res.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载失败');
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  editingId.value = null;
  editingMasked.value = null;
  preservedMapping.value = {};
  form.value = emptyForm();
  activeCollapse.value = [];
  dialogVisible.value = true;
}

function openEdit(row: AdminChannel): void {
  editingId.value = row.id;
  editingMasked.value = row.apiKeyMasked;
  preservedMapping.value = row.mapping ?? {};

  const mapping = emptyMapping();
  for (const field of MAPPING_FIELDS) {
    mapping[field.key] = String(preservedMapping.value[field.key] ?? '');
  }
  const extraBody = preservedMapping.value.extraBody;
  const hasExtraBody = Boolean(extraBody && Object.keys(extraBody).length > 0);

  form.value = {
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    // 密钥永远不回显，留空即"不修改"
    apiKey: '',
    models: row.models.length ? row.models.map((m) => ({ value: m })) : [{ value: '' }],
    weight: row.weight,
    timeoutMs: row.timeoutMs,
    enabled: row.enabled,
    remark: row.remark ?? '',
    mapping,
    extraBodyText: hasExtraBody ? JSON.stringify(extraBody, null, 2) : '',
    bodyTemplateText: row.mapping?.bodyTemplate ? JSON.stringify(row.mapping.bodyTemplate, null, 2) : '',
    byKindText: row.mapping?.byKind ? JSON.stringify(row.mapping.byKind, null, 2) : '',
  };
  // 有映射内容时默认展开，省一次点击
  activeCollapse.value = hasExtraBody || MAPPING_FIELDS.some((f) => form.value.mapping[f.key]) ? ['advanced'] : [];
  dialogVisible.value = true;
}

function addModel(): void {
  form.value.models.push({ value: '' });
}

function removeModel(index: number): void {
  form.value.models.splice(index, 1);
  if (!form.value.models.length) form.value.models.push({ value: '' });
}

/**
 * 从上游 /v1/models 拉取模型名一键填入。
 * 模型 code 必须与上游逐字一致，手打极易出错，而上游对错名的报错通常非常模糊。
 */
const fetchingModels = ref(false);

async function fetchUpstreamModels(): Promise<void> {
  if (!editingId.value) {
    ElMessage.warning('请先点「保存」，保存后才有渠道 ID 可供查询');
    return;
  }
  fetchingModels.value = true;
  try {
    const res = await api.get<{ ok: boolean; detail: string; models: string[] }>(
      `/api/admin/channels/${editingId.value}/models`,
    );
    if (!res.ok) {
      ElMessage.warning(res.detail || '连接上游失败');
      return;
    }
    if (!res.models.length) {
      ElMessage.warning(res.detail || '上游没有返回模型列表');
      return;
    }

    const existing = new Set(form.value.models.map((m) => m.value.trim()).filter(Boolean));
    const added = res.models.filter((m) => !existing.has(m));
    if (!added.length) {
      ElMessage.info(`上游返回 ${res.models.length} 个模型，都已在本列表中`);
      return;
    }

    form.value.models = form.value.models.filter((m) => m.value.trim());
    for (const name of added) form.value.models.push({ value: name });
    ElMessage.success(`已填入 ${added.length} 个上游模型，可删除用不到的`);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '拉取失败');
  } finally {
    fetchingModels.value = false;
  }
}

/** 通用 JSON 对象校验，extraBody / bodyTemplate 共用 */
function parseJsonObject(
  text: string,
  label: string,
): { ok: true; value?: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: `${label} 不是合法 JSON：${err instanceof Error ? err.message : '解析失败'}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: `${label} 必须是 JSON 对象` };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

/**
 * 按产物类型覆盖映射：{ image|text|video: { ...映射字段 } }。
 * 用于"同一家站文案走 OpenAI 形状、视频走火山方舟形状"这类组合。
 */
function parseByKind(text: string): { ok: true; value?: Record<string, unknown> } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: `按类型覆盖不是合法 JSON：${err instanceof Error ? err.message : '解析失败'}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '按类型覆盖必须是 JSON 对象，例如 {"video":{"createPath":"/v1/xxx"}}' };
  }

  const allowed = ['image', 'text', 'video'];
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!allowed.includes(key)) {
      return { ok: false, error: `按类型覆盖只支持 ${allowed.join(' / ')}，不认识「${key}」` };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, error: `按类型覆盖里的「${key}」必须是 JSON 对象` };
    }
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

function buildMapping(): ChannelMapping {
  const mapping: Record<string, unknown> = { ...preservedMapping.value };
  for (const field of MAPPING_FIELDS) {
    const value = form.value.mapping[field.key].trim();
    if (value) mapping[field.key] = value;
    else delete mapping[field.key];
  }
  const extra = parseJsonObject(form.value.extraBodyText, 'extraBody');
  if (extra.ok && extra.value) mapping.extraBody = extra.value;
  else if (extra.ok) delete mapping.extraBody;

  const bodyTemplate = parseJsonObject(form.value.bodyTemplateText, 'bodyTemplate');
  if (bodyTemplate.ok && bodyTemplate.value) mapping.bodyTemplate = bodyTemplate.value;
  else if (bodyTemplate.ok) delete mapping.bodyTemplate;

  const byKind = parseByKind(form.value.byKindText);
  if (byKind.ok && byKind.value) mapping.byKind = byKind.value;
  else if (byKind.ok) delete mapping.byKind;

  return mapping as ChannelMapping;
}

async function submit(): Promise<void> {
  if (!form.value.name.trim()) {
    ElMessage.warning('请填写渠道名称');
    return;
  }
  if (!form.value.baseUrl.trim()) {
    ElMessage.warning('请填写 Base URL');
    return;
  }
  const extra = parseJsonObject(form.value.extraBodyText, 'extraBody');
  if (!extra.ok) {
    ElMessage.warning(extra.error);
    return;
  }
  const bodyTemplate = parseJsonObject(form.value.bodyTemplateText, 'bodyTemplate');
  if (!bodyTemplate.ok) {
    ElMessage.warning(bodyTemplate.error);
    return;
  }
  const byKind = parseByKind(form.value.byKindText);
  if (!byKind.ok) {
    ElMessage.warning(byKind.error);
    return;
  }

  const models = form.value.models.map((m) => m.value.trim()).filter(Boolean);
  const payload: Record<string, unknown> = {
    name: form.value.name.trim(),
    protocol: form.value.protocol,
    baseUrl: form.value.baseUrl.trim(),
    models,
    mapping: buildMapping(),
    weight: form.value.weight,
    timeoutMs: form.value.timeoutMs,
    enabled: form.value.enabled,
    remark: form.value.remark.trim() || undefined,
  };

  if (editingId.value) {
    // 留空 = 不传 apiKey = 后端保持原密钥不变
    if (form.value.apiKey) payload.apiKey = form.value.apiKey;
  } else {
    payload.apiKey = form.value.apiKey || null;
  }

  try {
    if (editingId.value) {
      await api.patch(`/api/admin/channels/${editingId.value}`, payload);
      ElMessage.success('已保存');
    } else {
      await api.post('/api/admin/channels', payload);
      ElMessage.success('已创建');
    }
    dialogVisible.value = false;
    await load();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  }
}

async function testChannel(row: AdminChannel): Promise<void> {
  testingId.value = row.id;
  try {
    const res = await api.post<{ ok: boolean; detail: string }>(`/api/admin/channels/${row.id}/test`);
    if (res.ok) ElMessage.success(res.detail || '连接正常');
    else ElMessage.warning(res.detail || '连接失败');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '测试失败');
  } finally {
    testingId.value = '';
  }
}

async function toggleEnabled(row: AdminChannel): Promise<void> {
  try {
    await api.patch(`/api/admin/channels/${row.id}`, { enabled: !row.enabled });
    ElMessage.success(row.enabled ? '已停用' : '已启用');
    await load();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '操作失败');
  }
}

async function remove(row: AdminChannel): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除渠道「${row.name}」吗？绑定它的模型会退化为按模型名自动路由。`,
      '删除确认',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await api.delete(`/api/admin/channels/${row.id}`);
    ElMessage.success('已删除');
    await load();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除失败');
  }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <h1 class="page-title">模型渠道</h1>
    <p class="page-sub">
      填入第三方聚合/中转站的地址与密钥。密钥加密存储，列表里只显示末四位，任何时候都取不回明文。
    </p>

    <div class="toolbar">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="没有上游也能自测"
        description="protocol 选 mock 时不会发出任何网络请求，但会完整走完提交、轮询、落盘、计费流程。"
        style="flex: 1"
      />
      <el-button type="primary" @click="openCreate">
        <el-icon><Plus /></el-icon>
        新增渠道
      </el-button>
    </div>

    <el-card shadow="never" v-loading="loading">
      <el-table :data="items" stripe style="width: 100%">
        <el-table-column label="名称" min-width="180">
          <template #default="{ row }">
            <div class="name-cell">
              <span class="name">{{ row.name }}</span>
              <span v-if="row.remark" class="remark">{{ row.remark }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="协议" width="100">
          <template #default="{ row }">
            <el-tag size="small" effect="plain">{{ protocolLabel(row.protocol) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="Base URL" min-width="150">
          <template #default="{ row }">
            <span class="mono">{{ row.baseUrl }}</span>
          </template>
        </el-table-column>
        <el-table-column label="API Key" width="120">
          <template #default="{ row }">
            <span v-if="row.keyBroken" class="danger">无法解密</span>
            <span v-else-if="row.apiKeyMasked" class="mono">{{ row.apiKeyMasked }}</span>
            <span v-else class="muted">未配置</span>
          </template>
        </el-table-column>
        <el-table-column label="模型列表" min-width="150">
          <template #default="{ row }">
            <template v-if="row.models.length">
              <el-tag v-for="m in row.models.slice(0, 3)" :key="m" size="small" effect="plain" class="model-tag">
                {{ m }}
              </el-tag>
              <span v-if="row.models.length > 3" class="muted">等 {{ row.models.length }} 个</span>
            </template>
            <span v-else class="muted">未限定</span>
          </template>
        </el-table-column>
        <el-table-column label="路由" width="120">
          <template #default="{ row }">
            <span class="muted">权重 {{ row.weight }} · 超时 {{ Math.round(row.timeoutMs / 1000) }}s</span>
          </template>
        </el-table-column>
        <el-table-column label="启用" width="66">
          <template #default="{ row }">
            <el-switch :model-value="row.enabled" @change="toggleEnabled(row)" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="175" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="openEdit(row)">编辑</el-button>
            <el-button link type="primary" size="small" :loading="testingId === row.id" @click="testChannel(row)">
              测试连接
            </el-button>
            <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-empty v-if="!loading && !items.length" description="还没有渠道，点右上角新增一个" />
    </el-card>

    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="720px" top="6vh">
      <el-form label-width="110px">
        <el-form-item label="渠道名称" required>
          <el-input v-model="form.name" placeholder="如：某某聚合站（图片）" />
        </el-form-item>
        <el-form-item label="协议" required>
          <el-select v-model="form.protocol" style="width: 100%">
            <el-option v-for="p in PROTOCOLS" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="Base URL" required>
          <el-input v-model="form.baseUrl" placeholder="如 https://api.example.com/v1（mock 协议可填 mock://local）" />
        </el-form-item>
        <el-form-item label="API Key">
          <el-input
            v-model="form.apiKey"
            type="password"
            show-password
            :placeholder="editingId ? '留空表示不修改现有密钥' : '填写上游密钥，mock 协议可留空'"
          />
          <div v-if="editingId && editingMasked" class="hint">
            当前密钥（末四位）：{{ editingMasked }}，留空则保持不变。
          </div>
          <div v-else-if="editingId" class="hint">该渠道尚未配置密钥，填写后保存即生效。</div>
        </el-form-item>
        <el-form-item label="模型列表">
          <div class="model-editor">
            <div v-for="(m, index) in form.models" :key="index" class="model-row">
              <el-input v-model="m.value" placeholder="上游真实模型名，如 gpt-image-2" />
              <el-button link type="danger" @click="removeModel(index)">删除</el-button>
            </div>
            <el-button link type="primary" @click="addModel">
              <el-icon><Plus /></el-icon>
              添加模型名
            </el-button>
            <el-button link type="primary" :loading="fetchingModels" @click="fetchUpstreamModels">
              从上游拉取模型列表
            </el-button>
            <div class="hint">用于按模型名自动路由；模型也可以显式绑定到某个渠道。</div>
          </div>
        </el-form-item>
        <el-form-item label="权重">
          <el-input-number v-model="form.weight" :min="1" :max="1000" />
          <span class="hint-inline">同模型多渠道时按权重随机分流</span>
        </el-form-item>
        <el-form-item label="超时（毫秒）">
          <el-input-number v-model="form.timeoutMs" :min="5000" :max="3600000" :step="5000" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.remark" placeholder="给自己看的说明，如：仅用于视频、按量计费" />
        </el-form-item>

        <el-collapse v-model="activeCollapse">
          <el-collapse-item name="advanced" title="高级：字段映射（上游协议不标准时再填）">
            <el-form-item v-for="f in MAPPING_FIELDS" :key="f.key" :label="f.label" label-width="130px">
              <el-input v-model="form.mapping[f.key]" :placeholder="f.placeholder" />
            </el-form-item>
            <el-form-item label="extraBody" label-width="130px">
              <el-input
                v-model="form.extraBodyText"
                type="textarea"
                :rows="4"
                placeholder='固定合并进请求体的字段，JSON 对象，如 {"quality":"hd"}'
              />
              <div class="hint">留空表示不加任何固定字段；必须是合法 JSON 对象。</div>
            </el-form-item>
            <el-form-item label="bodyTemplate" label-width="130px">
              <el-input
                v-model="form.bodyTemplateText"
                type="textarea"
                :rows="4"
                placeholder='完全自定义请求体，如 {"model":"{model}","content":[{"type":"text","text":"{prompt}"}]}'
              />
              <div class="hint">
                上游不是 OpenAI 形状时用它整体接管请求体。支持占位符 {model} {prompt} {width} {height}
                {duration} {aspectRatio} {resolution} {count} {requestId}；某个字符串整体是占位符时会保留原始类型。
              </div>
            </el-form-item>
            <el-form-item label="按类型覆盖" label-width="130px">
              <el-input
                v-model="form.byKindText"
                type="textarea"
                :rows="5"
                placeholder='{"video":{"createPath":"/v1/contents/generations/tasks","createHeaders":{"Idempotency-Key":"{requestId}"}}}'
              />
              <div class="hint">
                键只能是 image / text / video，值可以是上面任意字段。用于同一家站"文案走 OpenAI 形状、
                视频走原生形状"这类情况，免去为同一家站建两个渠道。
              </div>
            </el-form-item>
          </el-collapse-item>
        </el-collapse>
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

.name-cell {
  display: flex;
  flex-direction: column;
}

.name {
  font-weight: 500;
}

.remark {
  color: #a0a6ad;
  font-size: 12px;
  line-height: 1.5;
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

.danger {
  color: #f56c6c;
  font-size: 12px;
}

.model-tag {
  margin: 0 4px 4px 0;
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

.model-editor {
  width: 100%;
}

.model-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
</style>
