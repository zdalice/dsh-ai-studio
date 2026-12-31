<script setup lang="ts">
/**
 * 作品库：按 kind 拉取当前用户已落盘的历史产物。
 *
 * 只读页面，不做任何本地缓存 —— 生成的图/视频会被后端转存到 /files/，
 * 直接以接口返回的 url 渲染即可，避免出现"昨天的作品变裂图"。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '@/api/client';
import type { WorkAsset } from '@/api/types';

const items = ref<WorkAsset[]>([]);
const loading = ref(false);
/** 空字符串表示不筛选，交给 URLSearchParams 自动省略 */
const kind = ref('');
const limit = ref(60);

const images = computed(() => items.value.filter((a) => a.kind === 'image' && a.url));
const videos = computed(() => items.value.filter((a) => a.kind === 'video' && a.url));
const texts = computed(() => items.value.filter((a) => a.kind === 'text' && textOf(a)));
/** 大图预览的完整列表，与 images 顺序一一对应 */
const previewList = computed(() => images.value.map((a) => a.url));

function textOf(asset: WorkAsset): string {
  const value = asset.meta.text;
  return typeof value === 'string' ? value : '';
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function sizeText(asset: WorkAsset): string {
  const parts: string[] = [];
  if (asset.width && asset.height) parts.push(`${asset.width}×${asset.height}`);
  if (asset.durationSec) parts.push(`${asset.durationSec} 秒`);
  if (asset.source === 'uploaded') parts.push('手动上传');
  return parts.join(' · ');
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.get<{ items: WorkAsset[] }>('/api/works', {
      kind: kind.value || undefined,
      limit: limit.value,
    });
    items.value = res.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '作品加载失败');
  } finally {
    loading.value = false;
  }
}

async function copyText(text: string): Promise<void> {
  if (!text) {
    ElMessage.warning('没有可复制的内容');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制到剪贴板');
  } catch {
    ElMessage.error('复制失败，请手动选择文本复制');
  }
}

onMounted(load);
</script>

<template>
  <div class="page" v-loading="loading">
    <h1 class="page-title">作品库</h1>
    <p class="page-sub">这里保存你已经生成的图片、视频与文案，图片点击可看大图</p>

    <div class="toolbar">
      <el-radio-group v-model="kind" @change="load">
        <el-radio-button value="">全部</el-radio-button>
        <el-radio-button value="image">图片</el-radio-button>
        <el-radio-button value="video">视频</el-radio-button>
        <el-radio-button value="text">文案</el-radio-button>
      </el-radio-group>

      <el-select v-model="limit" style="width: 130px" @change="load">
        <el-option :value="24" label="最近 24 条" />
        <el-option :value="60" label="最近 60 条" />
        <el-option :value="100" label="最近 100 条" />
      </el-select>

      <div class="spacer" />
      <el-button :loading="loading" @click="load">
        <el-icon><Refresh /></el-icon>
        刷新
      </el-button>
    </div>

    <template v-if="images.length">
      <h2 class="section-title">图片<span class="section-count">{{ images.length }}</span></h2>
      <div class="image-grid">
        <div v-for="(asset, index) in images" :key="asset.id" class="image-card">
          <el-image
            :src="asset.url"
            fit="cover"
            class="image-thumb"
            :preview-src-list="previewList"
            :initial-index="index"
            preview-teleported
          />
          <div class="image-meta">
            <span>{{ sizeText(asset) || '图片' }}</span>
            <span>{{ formatTime(asset.createdAt) }}</span>
          </div>
        </div>
      </div>
    </template>

    <template v-if="videos.length">
      <h2 class="section-title">视频<span class="section-count">{{ videos.length }}</span></h2>
      <div class="video-grid">
        <div v-for="asset in videos" :key="asset.id" class="video-card">
          <video :src="asset.url" controls class="video-player" />
          <div class="image-meta">
            <span>{{ sizeText(asset) || '视频' }}</span>
            <span>{{ formatTime(asset.createdAt) }}</span>
          </div>
        </div>
      </div>
    </template>

    <template v-if="texts.length">
      <h2 class="section-title">文案<span class="section-count">{{ texts.length }}</span></h2>
      <div class="text-list">
        <div v-for="asset in texts" :key="asset.id" class="text-card">
          <div class="text-head">
            <span class="text-time">{{ formatTime(asset.createdAt) }}</span>
            <el-button link type="primary" size="small" @click="copyText(textOf(asset))">复制</el-button>
          </div>
          <pre class="text-body">{{ textOf(asset) }}</pre>
        </div>
      </div>
    </template>

    <el-empty
      v-if="!loading && !items.length"
      description="还没有作品，去「工作台」选个模块生成第一个吧"
    />
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 18px;
}

.spacer {
  flex: 1;
}

.section-title {
  font-size: 15px;
  font-weight: 600;
  margin: 22px 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.section-count {
  color: #b0b5bd;
  font-size: 12px;
  font-weight: 400;
}

.image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 14px;
}

.image-card,
.video-card {
  background: #fff;
  border-radius: var(--radius);
  padding: 10px;
  box-shadow: 0 1px 3px rgb(16 24 40 / 6%);
}

.image-thumb {
  width: 100%;
  height: 170px;
  border-radius: 8px;
  cursor: zoom-in;
  background: #fafbfc;
}

.image-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: #a0a6ad;
  font-size: 12px;
  margin-top: 8px;
}

.video-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 14px;
}

.video-player {
  width: 100%;
  border-radius: 8px;
  background: #000;
}

.text-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 14px;
}

.text-card {
  background: #fff;
  border-radius: var(--radius);
  padding: 12px 14px;
  box-shadow: 0 1px 3px rgb(16 24 40 / 6%);
}

.text-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.text-time {
  color: #a0a6ad;
  font-size: 12px;
}

.text-body {
  margin: 0;
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 280px;
  overflow: auto;
}
</style>
