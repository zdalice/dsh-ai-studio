<script setup lang="ts">
/**
 * 通用分类浏览器：完全由接口数据驱动渲染。
 *
 * 支持参考站的两种层级：
 *  - 三层（图片设计）：页签(一级) → 分组(二级) → 场景(三级)
 *  - 两层（文案/视频）：页签(一级) → 工具(二级)
 * 后台新增任意层级，这里无需改动。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '@/api/client';
import type { CategoryNode } from '@/api/types';

const props = defineProps<{ moduleCode: string }>();
const emit = defineEmits<{ select: [node: CategoryNode] }>();

const tree = ref<CategoryNode[]>([]);
const activeTab = ref('');
const loading = ref(true);

const tabs = computed(() => tree.value);
const currentTab = computed(() => tree.value.find((t) => t.id === activeTab.value) ?? tree.value[0] ?? null);

/** 当前页签下是否需要再分一层组 */
const hasGroups = computed(() =>
  (currentTab.value?.children ?? []).some((child) => child.children.length > 0),
);

function countLeaves(nodes: CategoryNode[]): number {
  let total = 0;
  for (const node of nodes) total += node.children.length > 0 ? countLeaves(node.children) : 1;
  return total;
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.get<{ items: CategoryNode[] }>('/api/catalog/tree', { module: props.moduleCode });
    tree.value = res.items;
    if (!tree.value.some((t) => t.id === activeTab.value)) {
      activeTab.value = tree.value[0]?.id ?? '';
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '分类加载失败');
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch(() => props.moduleCode, load);

defineExpose({ reload: load });
</script>

<template>
  <div v-loading="loading">
    <el-tabs v-if="tabs.length" v-model="activeTab">
      <el-tab-pane v-for="tab in tabs" :key="tab.id" :name="tab.id">
        <template #label>
          <span>{{ tab.name }}</span>
          <el-tag size="small" type="info" effect="plain" style="margin-left: 6px">
            {{ countLeaves(tab.children) }}
          </el-tag>
        </template>

        <p v-if="tab.description" class="tab-desc">{{ tab.description }}</p>

        <!-- 三层：分组 → 场景 -->
        <template v-if="hasGroups">
          <section v-for="group in tab.children" :key="group.id" class="group">
            <h3 class="group-title">
              {{ group.name }}
              <span class="group-count">{{ group.children.length }} 个场景</span>
            </h3>
            <div class="cat-grid">
              <div
                v-for="scene in group.children"
                :key="scene.id"
                class="cat-card"
                @click="emit('select', scene)"
              >
                <div class="cat-name">{{ scene.name }}</div>
                <div class="cat-desc">{{ scene.description }}</div>
                <div class="cat-group">{{ group.name }}</div>
              </div>
            </div>
          </section>
        </template>

        <!-- 两层：直接是工具/模型 -->
        <div v-else class="cat-grid">
          <div
            v-for="item in tab.children"
            :key="item.id"
            class="cat-card"
            @click="emit('select', item)"
          >
            <div class="cat-name">{{ item.name }}</div>
            <div class="cat-desc">{{ item.description }}</div>
            <div class="cat-group">{{ tab.name }}</div>
          </div>
        </div>

        <el-empty v-if="!tab.children.length" description="该页签下暂无内容，可在后台添加" />
      </el-tab-pane>
    </el-tabs>

    <el-empty v-else-if="!loading" description="暂无分类，请到「分类管理」添加" />
  </div>
</template>

<style scoped>
.tab-desc {
  color: #8a9099;
  font-size: 13px;
  margin: 0 0 16px;
}

.group {
  margin-bottom: 26px;
}

.group-title {
  font-size: 15px;
  font-weight: 600;
  margin: 0 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-count {
  color: #b0b5bd;
  font-size: 12px;
  font-weight: 400;
}
</style>
