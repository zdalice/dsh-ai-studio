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
    <h1 class="page-title">图片设计</h1>
    <p class="page-sub">选择场景后进入创作页，可配置比例与输出尺寸</p>
    <CatalogBrowser module-code="image" @select="open" />
  </div>
</template>
