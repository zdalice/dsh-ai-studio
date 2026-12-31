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
    <h1 class="page-title">文案生成</h1>
    <p class="page-sub">选择写作工具，按类目调用对应的提示词模板</p>
    <CatalogBrowser module-code="copy" @select="open" />
  </div>
</template>
