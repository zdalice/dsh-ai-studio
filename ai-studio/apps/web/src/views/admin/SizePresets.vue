<script setup lang="ts">
/**
 * 尺寸预设管理。支持模块级通用尺寸，以及挂在具体分类下的专属尺寸。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '@/api/client';
import type { CategoryNode, ModuleItem, SizePreset } from '@/api/types';

interface FlatCategory {
  id: string;
  label: string;
}

const modules = ref<ModuleItem[]>([]);
const activeModule = ref('');
const items = ref<SizePreset[]>([]);
const categories = ref<FlatCategory[]>([]);
const loading = ref(false);

const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const form = ref({
  label: '',
  categoryId: null as string | null,
  aspectRatio: '',
  width: undefined as number | undefined,
  height: undefined as number | undefined,
  tier: '',
  durationSec: undefined as number | undefined,
  isDefault: false,
  sort: 0,
  enabled: true,
});

const dialogTitle = computed(() => (editingId.value ? '编辑尺寸预设' : '新增尺寸预设'));
const categoryName = computed(() => {
  const map = new Map(categories.value.map((c) => [c.id, c.label]));
  return (id: string | null | undefined) => (id ? (map.get(id) ?? '未知分类') : '模块级通用');
});

function flatten(nodes: CategoryNode[], prefix = ''): FlatCategory[] {
  const out: FlatCategory[] = [];
  for (const n of nodes) {
    const label = prefix ? `${prefix} / ${n.name}` : n.name;
    out.push({ id: n.id, label });
    if (n.children.length) out.push(...flatten(n.children, label));
  }
  return out;
}

async function loadModules(): Promise<void> {
  const res = await api.get<{ items: ModuleItem[] }>('/api/admin/modules');
  modules.value = res.items;
  if (!activeModule.value) activeModule.value = res.items[0]?.code ?? '';
}

async function loadCategories(): Promise<void> {
  const res = await api.get<{ items: CategoryNode[] }>('/api/admin/categories', {
    module: activeModule.value,
  });
  categories.value = flatten(res.items);
}

async function loadItems(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.get<{ items: SizePreset[] }>('/api/admin/size-presets', {
      module: activeModule.value,
    });
    items.value = res.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载失败');
  } finally {
    loading.value = false;
  }
}

async function reload(): Promise<void> {
  await Promise.all([loadCategories(), loadItems()]);
}

function openCreate(): void {
  editingId.value = null;
  form.value = {
    label: '',
    categoryId: null,
    aspectRatio: '',
    width: undefined,
    height: undefined,
    tier: '',
    durationSec: undefined,
    isDefault: false,
    sort: 0,
    enabled: true,
  };
  dialogVisible.value = true;
}

function openEdit(row: SizePreset): void {
  editingId.value = row.id;
  form.value = {
    label: row.label,
    categoryId: row.categoryId ?? null,
    aspectRatio: row.aspectRatio ?? '',
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    tier: row.tier ?? '',
    durationSec: row.durationSec ?? undefined,
    isDefault: row.isDefault,
    sort: row.sort,
    enabled: row.enabled ?? true,
  };
  dialogVisible.value = true;
}

async function submit(): Promise<void> {
  if (!form.value.label.trim()) {
    ElMessage.warning('请填写展示名');
    return;
  }
  if (!form.value.aspectRatio && !form.value.width && !form.value.tier) {
    ElMessage.warning('比例、宽高、档位至少填一项');
    return;
  }
  if ((form.value.width && !form.value.height) || (!form.value.width && form.value.height)) {
    ElMessage.warning('宽高需成对填写');
    return;
  }

  const payload = {
    label: form.value.label.trim(),
    categoryId: form.value.categoryId,
    aspectRatio: form.value.aspectRatio || undefined,
    width: form.value.width,
    height: form.value.height,
    tier: form.value.tier || undefined,
    durationSec: form.value.durationSec,
    isDefault: form.value.isDefault,
    sort: form.value.sort,
    enabled: form.value.enabled,
  };

  try {
    if (editingId.value) {
      await api.patch(`/api/admin/size-presets/${editingId.value}`, payload);
      ElMessage.success('已保存');
    } else {
      await api.post('/api/admin/size-presets', { ...payload, moduleCode: activeModule.value });
      ElMessage.success('已创建');
    }
    dialogVisible.value = false;
    await loadItems();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  }
}

async function remove(row: SizePreset): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除尺寸「${row.label}」吗？`, '删除确认', { type: 'warning' });
  } catch {
    return;
  }
  try {
    await api.delete(`/api/admin/size-presets/${row.id}`);
    ElMessage.success('已删除');
    await loadItems();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除失败');
  }
}

onMounted(async () => {
  await loadModules();
  await reload();
});
</script>

<template>
  <div class="page">
    <h1 class="page-title">尺寸预设</h1>
    <p class="page-sub">模块级尺寸对所有分类生效；挂在分类下的尺寸只在该分类展示</p>

    <div class="toolbar">
      <el-radio-group
        v-model="activeModule"
        @change="
          () => {
            void reload();
          }
        "
      >
        <el-radio-button v-for="m in modules" :key="m.code" :value="m.code">{{ m.name }}</el-radio-button>
      </el-radio-group>
      <div class="spacer" />
      <el-button type="primary" @click="openCreate">
        <el-icon><Plus /></el-icon>
        新增尺寸
      </el-button>
    </div>

    <el-card shadow="never" v-loading="loading">
      <el-table :data="items" stripe style="width: 100%">
        <el-table-column prop="label" label="展示名" min-width="150" />
        <el-table-column label="比例" width="90">
          <template #default="{ row }">{{ row.aspectRatio ?? '-' }}</template>
        </el-table-column>
        <el-table-column label="宽 × 高" width="140">
          <template #default="{ row }">
            {{ row.width && row.height ? `${row.width} × ${row.height}` : '-' }}
          </template>
        </el-table-column>
        <el-table-column label="档位" width="110">
          <template #default="{ row }">{{ row.tier ?? '-' }}</template>
        </el-table-column>
        <el-table-column label="时长" width="80">
          <template #default="{ row }">{{ row.durationSec ? `${row.durationSec}s` : '-' }}</template>
        </el-table-column>
        <el-table-column label="作用范围" min-width="180">
          <template #default="{ row }">
            <el-tag v-if="!row.categoryId" size="small" type="success" effect="plain">模块级通用</el-tag>
            <span v-else style="font-size: 12px; color: #8a9099">{{ categoryName(row.categoryId) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="默认" width="70">
          <template #default="{ row }">
            <el-tag v-if="row.isDefault" size="small" type="warning">默认</el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column label="启用" width="70">
          <template #default="{ row }">
            <el-tag :type="row.enabled ? 'primary' : 'info'" size="small">{{ row.enabled ? '是' : '否' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="sort" label="排序" width="70" />
        <el-table-column label="操作" width="130" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="openEdit(row)">编辑</el-button>
            <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-empty v-if="!loading && !items.length" description="该模块下暂无尺寸预设" />
    </el-card>

    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="560px">
      <el-form label-width="100px">
        <el-form-item label="展示名" required>
          <el-input v-model="form.label" placeholder="如：1:1 通用方图" />
        </el-form-item>
        <el-form-item label="作用范围">
          <el-select v-model="form.categoryId" clearable placeholder="模块级通用（所有分类可用）" style="width: 100%">
            <el-option v-for="c in categories" :key="c.id" :label="c.label" :value="c.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="比例">
          <el-input v-model="form.aspectRatio" placeholder="如 16:9，可留空" />
        </el-form-item>
        <el-form-item label="宽 × 高">
          <el-input-number v-model="form.width" :min="1" :max="10000" placeholder="宽" />
          <span style="margin: 0 8px">×</span>
          <el-input-number v-model="form.height" :min="1" :max="10000" placeholder="高" />
        </el-form-item>
        <el-form-item label="档位">
          <el-input v-model="form.tier" placeholder="如 1K / 2K / 1080p" />
        </el-form-item>
        <el-form-item label="时长（秒）">
          <el-input-number v-model="form.durationSec" :min="1" :max="600" />
        </el-form-item>
        <el-form-item label="设为默认">
          <el-switch v-model="form.isDefault" />
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" :max="9999" />
          <span style="color: #a0a6ad; font-size: 12px; margin-left: 10px">数值越小越靠前</span>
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

.spacer {
  flex: 1;
}
</style>
