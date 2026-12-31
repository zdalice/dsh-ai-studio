<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '@/api/client';
import type { CategoryNode } from '@/api/types';

const groups = ref<CategoryNode[]>([]);
const loading = ref(true);

onMounted(async () => {
  try {
    const res = await api.get<{ items: CategoryNode[] }>('/api/catalog/tree', { module: 'canvas' });
    groups.value = res.items;
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="page" v-loading="loading">
    <h1 class="page-title">无限画布</h1>
    <p class="page-sub">节点式工作流：连线编排、连续迭代</p>

    <el-alert
      type="warning"
      :closable="false"
      show-icon
      title="第二期功能"
      description="无限画布是工程量最大的模块（节点编辑器、撤销重做、自动保存、缩放平移）。第一版先完成图片设计、文案生成、视频生成三大模块的闭环，画布按计划在之后实现。当前页面展示的是后台已配置好的节点类型与处理模式。"
      style="margin-bottom: 20px"
    />

    <section v-for="group in groups" :key="group.id" style="margin-bottom: 24px">
      <h3 style="font-size: 15px; margin: 0 0 12px">
        {{ group.name }}
        <span style="color: #b0b5bd; font-size: 12px; font-weight: 400">{{ group.description }}</span>
      </h3>
      <div style="display: flex; flex-wrap: wrap; gap: 10px">
        <el-tag v-for="item in group.children" :key="item.id" size="large" effect="plain">
          {{ item.name }}
        </el-tag>
      </div>
    </section>

    <el-empty v-if="!loading && !groups.length" description="暂无画布配置" />
  </div>
</template>
