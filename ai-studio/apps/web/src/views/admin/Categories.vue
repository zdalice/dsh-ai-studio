<script setup lang="ts">
/**
 * 分类管理：增删改查分类树。
 * 这是「后台可配置」的核心界面 —— 在这里加一个分类，创作台立即就能看到。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '@/api/client';
import type { CategoryNode, ModuleItem } from '@/api/types';

const modules = ref<ModuleItem[]>([]);
const activeModule = ref('');
const tree = ref<CategoryNode[]>([]);
const loading = ref(false);

const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const form = ref({
  name: '',
  slug: '',
  parentId: null as string | null,
  description: '',
  icon: '',
  promptTemplate: '',
  promptSuffix: '',
  sort: 0,
  enabled: true,
});

const dialogTitle = computed(() => (editingId.value ? '编辑分类' : '新增分类'));

async function loadModules(): Promise<void> {
  const res = await api.get<{ items: ModuleItem[] }>('/api/admin/modules');
  modules.value = res.items;
  if (!activeModule.value) activeModule.value = res.items[0]?.code ?? '';
}

async function loadTree(): Promise<void> {
  if (!activeModule.value) return;
  loading.value = true;
  try {
    const res = await api.get<{ items: CategoryNode[] }>('/api/admin/categories', {
      module: activeModule.value,
    });
    tree.value = res.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载失败');
  } finally {
    loading.value = false;
  }
}

function openCreate(parent: CategoryNode | null): void {
  editingId.value = null;
  form.value = {
    name: '',
    slug: '',
    parentId: parent?.id ?? null,
    description: '',
    icon: '',
    promptTemplate: '',
    promptSuffix: '',
    sort: 0,
    enabled: true,
  };
  dialogVisible.value = true;
}

function openEdit(node: CategoryNode): void {
  editingId.value = node.id;
  form.value = {
    name: node.name,
    slug: node.slug,
    parentId: node.parentId,
    description: node.description ?? '',
    icon: node.icon ?? '',
    promptTemplate: node.promptTemplate ?? '',
    promptSuffix: String((node.params as { promptSuffix?: string }).promptSuffix ?? ''),
    sort: node.sort,
    enabled: node.enabled,
  };
  dialogVisible.value = true;
}

async function submit(): Promise<void> {
  if (!form.value.name.trim()) {
    ElMessage.warning('请填写分类名称');
    return;
  }
  if (!/^[a-z0-9-]+$/.test(form.value.slug)) {
    ElMessage.warning('slug 只能包含小写字母、数字与连字符');
    return;
  }

  const payload = {
    name: form.value.name.trim(),
    slug: form.value.slug.trim(),
    parentId: form.value.parentId,
    description: form.value.description || undefined,
    icon: form.value.icon || undefined,
    promptTemplate: form.value.promptTemplate || undefined,
    params: form.value.promptSuffix ? { promptSuffix: form.value.promptSuffix } : {},
    sort: form.value.sort,
    enabled: form.value.enabled,
  };

  try {
    if (editingId.value) {
      await api.patch(`/api/admin/categories/${editingId.value}`, payload);
      ElMessage.success('已保存');
    } else {
      await api.post('/api/admin/categories', { ...payload, moduleCode: activeModule.value });
      ElMessage.success('已创建');
    }
    dialogVisible.value = false;
    await loadTree();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  }
}

async function remove(node: CategoryNode): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除「${node.name}」吗？其下所有子分类会一并删除，且不可恢复。`,
      '删除确认',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    const res = await api.delete<{ deleted: number }>(`/api/admin/categories/${node.id}`);
    ElMessage.success(`已删除 ${res.deleted} 个分类`);
    await loadTree();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除失败');
  }
}

async function toggleEnabled(node: CategoryNode): Promise<void> {
  try {
    await api.patch(`/api/admin/categories/${node.id}`, { enabled: !node.enabled });
    ElMessage.success(node.enabled ? '已下线' : '已上线');
    await loadTree();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '操作失败');
  }
}

onMounted(async () => {
  await loadModules();
  await loadTree();
});
</script>

<template>
  <div class="page">
    <h1 class="page-title">分类管理</h1>
    <p class="page-sub">在这里增删改分类，创作台立即同步，无需改代码或重启服务</p>

    <div class="toolbar">
      <el-radio-group v-model="activeModule" @change="loadTree">
        <el-radio-button v-for="m in modules" :key="m.code" :value="m.code">{{ m.name }}</el-radio-button>
      </el-radio-group>
      <div class="spacer" />
      <el-button type="primary" @click="openCreate(null)">
        <el-icon><Plus /></el-icon>
        新增一级分类
      </el-button>
    </div>

    <el-card shadow="never" v-loading="loading" class="tree-card">
      <el-tree
        :data="tree"
        node-key="id"
        :props="{ label: 'name', children: 'children' }"
        default-expand-all
        :expand-on-click-node="false"
      >
        <template #default="{ data }">
          <div class="node">
            <span class="node-name">{{ data.name }}</span>
            <span class="node-slug">/{{ data.slug }}</span>
            <span v-if="data.description" class="node-desc">{{ data.description }}</span>
            <el-tag v-if="!data.enabled" size="small" type="info">已下线</el-tag>
            <span class="node-actions">
              <el-button link type="primary" size="small" @click.stop="openCreate(data)">加子分类</el-button>
              <el-button link type="primary" size="small" @click.stop="openEdit(data)">编辑</el-button>
              <el-button link size="small" @click.stop="toggleEnabled(data)">
                {{ data.enabled ? '下线' : '上线' }}
              </el-button>
              <el-button link type="danger" size="small" @click.stop="remove(data)">删除</el-button>
            </span>
          </div>
        </template>
      </el-tree>

      <el-empty v-if="!loading && !tree.length" description="该模块下暂无分类" />
    </el-card>

    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="560px">
      <el-form label-width="96px">
        <el-form-item label="分类名称" required>
          <el-input v-model="form.name" placeholder="如：商品主图" />
        </el-form-item>
        <el-form-item label="slug" required>
          <el-input v-model="form.slug" placeholder="如：product-main（小写字母、数字、连字符）" />
        </el-form-item>
        <el-form-item label="所属上级">
          <el-input :model-value="form.parentId ? '已指定上级分类' : '顶级分类（无上级）'" disabled />
        </el-form-item>
        <el-form-item label="一句话说明">
          <el-input v-model="form.description" placeholder="如：商品引流主视觉" />
        </el-form-item>
        <el-form-item label="提示词模板">
          <el-input v-model="form.promptTemplate" type="textarea" :rows="2" placeholder="可含 {input} 占位符" />
        </el-form-item>
        <el-form-item label="提示词后缀">
          <el-input v-model="form.promptSuffix" placeholder="如：，商业产品摄影，影棚布光" />
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" :max="9999" />
          <span class="hint-inline">数值越小越靠前</span>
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

.tree-card {
  border-radius: var(--radius);
}

.node {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding-right: 8px;
}

.node-name {
  font-weight: 500;
}

.node-slug {
  color: #b0b5bd;
  font-size: 12px;
}

.node-desc {
  color: #8a9099;
  font-size: 12px;
}

.node-actions {
  margin-left: auto;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.node:hover .node-actions {
  opacity: 1;
}

.hint-inline {
  color: #a0a6ad;
  font-size: 12px;
  margin-left: 10px;
}
</style>
