<script setup lang="ts">
import { useRouter } from 'vue-router';
import CatalogBrowser from '@/components/CatalogBrowser.vue';
import type { CategoryNode } from '@/api/types';

const router = useRouter();

function open(node: CategoryNode): void {
  void router.push({ name: 'create', params: { categoryId: node.id } });
}
</script>

<template>
  <div class="page">
    <h1 class="page-title">视频生成</h1>
    <p class="page-sub">文生视频与图生视频，提交后按固定间隔轮询上游进度</p>
    <CatalogBrowser module-code="video" @select="open" />
  </div>
</template>
