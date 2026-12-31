<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '@/api/client';
import type { CategoryNode, ModuleItem } from '@/api/types';

const router = useRouter();
const modules = ref<ModuleItem[]>([]);
const leafCounts = ref<Record<string, number>>({});
const loading = ref(true);

const MODULE_ROUTE: Record<string, string> = {
  image: 'design',
  copy: 'copywriting',
  video: 'video',
  canvas: 'canvas',
};

const MODULE_STYLE: Record<string, string> = {
  image: 'linear-gradient(135deg,#7b6cf6,#5b5bd6)',
  copy: 'linear-gradient(135deg,#34c98a,#12a86a)',
  video: 'linear-gradient(135deg,#4aa3ff,#2b7fe0)',
  canvas: 'linear-gradient(135deg,#ffab4a,#f1870a)',
};

/** 叶子节点数 = 真正可用的场景/工具数（图片是第三层，文案是第二层） */
function countLeaves(nodes: CategoryNode[]): number {
  let total = 0;
  for (const node of nodes) {
    total += node.children.length > 0 ? countLeaves(node.children) : 1;
  }
  return total;
}

onMounted(async () => {
  try {
    const res = await api.get<{ items: ModuleItem[] }>('/api/modules');
    modules.value = res.items;

    // 统计各模块的可选场景数（真实数据，非写死）
    const entries = await Promise.all(
      res.items.map(async (m) => {
        const tree = await api.get<{ items: CategoryNode[] }>('/api/catalog/tree', { module: m.code });
        return [m.code, countLeaves(tree.items)] as const;
      }),
    );
    leafCounts.value = Object.fromEntries(entries);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '数据加载失败');
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="page" v-loading="loading">
    <h1 class="page-title">今天想做什么？</h1>
    <p class="page-sub">选择一个创作模块开始，所有分类与尺寸都来自后台配置</p>

    <div class="entry-grid">
      <div
        v-for="m in modules"
        :key="m.code"
        class="entry-card"
        :style="{ background: MODULE_STYLE[m.code] ?? 'linear-gradient(135deg,#8a9099,#5f6672)' }"
        @click="MODULE_ROUTE[m.code] && router.push({ name: MODULE_ROUTE[m.code] })"
      >
        <span class="entry-name">{{ m.name }}</span>
        <span class="entry-desc">{{ m.description }}</span>
      </div>
    </div>

    <div class="stat-row">
      <div class="stat-card">
        <div>
          <div class="stat-value">{{ modules.length }}</div>
          <div class="stat-label">创作模块</div>
        </div>
        <el-icon :size="26" color="#7b6cf6"><Grid /></el-icon>
      </div>
      <div class="stat-card">
        <div>
          <div class="stat-value">{{ leafCounts.image ?? 0 }}</div>
          <div class="stat-label">出图场景</div>
        </div>
        <el-icon :size="26" color="#12a86a"><Picture /></el-icon>
      </div>
      <div class="stat-card">
        <div>
          <div class="stat-value">{{ leafCounts.copy ?? 0 }}</div>
          <div class="stat-label">写作工具</div>
        </div>
        <el-icon :size="26" color="#f1870a"><EditPen /></el-icon>
      </div>
      <div class="stat-card">
        <div>
          <div class="stat-value">{{ leafCounts.video ?? 0 }}</div>
          <div class="stat-label">视频模型</div>
        </div>
        <el-icon :size="26" color="#2b7fe0"><VideoCamera /></el-icon>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="配置驱动"
      description="这些数字不是写死的：在「分类管理」里新增或删除分类，本页与各模块页会立即同步，无需改代码或重启前端。"
    />
  </div>
</template>
