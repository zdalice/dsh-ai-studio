<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '@/api/client';
import type { ModuleItem } from '@/api/types';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();

const modules = ref<ModuleItem[]>([]);

/** 模块 code → 路由名。后端新增模块后，这里加一行即可接入。 */
const MODULE_ROUTE: Record<string, string> = {
  image: 'design',
  copy: 'copywriting',
  video: 'video',
  canvas: 'canvas',
};

const menuModules = computed(() =>
  modules.value
    .filter((m) => MODULE_ROUTE[m.code])
    .map((m) => ({ ...m, routeName: MODULE_ROUTE[m.code] as string })),
);

const activeMenu = computed(() => route.path);

onMounted(async () => {
  try {
    const res = await api.get<{ items: ModuleItem[] }>('/api/modules');
    modules.value = res.items;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '模块加载失败');
  }
});

async function onCommand(command: string): Promise<void> {
  if (command === 'logout') {
    auth.logout();
    await router.push({ name: 'login' });
    return;
  }
  await router.push({ name: command });
}
</script>

<template>
  <el-container style="height: 100%">
    <el-aside width="212px" class="aside">
      <div class="brand">
        <el-icon :size="22"><MagicStick /></el-icon>
        <span>AI 创作中心</span>
      </div>
      <el-menu :default-active="activeMenu" router class="menu">
        <el-menu-item index="/workbench" :route="{ name: 'workbench' }">
          <el-icon><HomeFilled /></el-icon>
          <span>工作台</span>
        </el-menu-item>

        <el-menu-item index="/works" :route="{ name: 'works' }">
          <el-icon><Picture /></el-icon>
          <span>作品库</span>
        </el-menu-item>

        <el-menu-item
          v-for="m in menuModules"
          :key="m.code"
          :index="`/${m.routeName}`"
          :route="{ name: m.routeName }"
        >
          <el-icon><Grid /></el-icon>
          <span>{{ m.name }}</span>
        </el-menu-item>

        <template v-if="auth.isAdmin">
          <el-menu-item index="/admin/categories" :route="{ name: 'admin-categories' }">
            <el-icon><Files /></el-icon>
            <span>分类管理</span>
          </el-menu-item>
          <el-menu-item index="/admin/sizes" :route="{ name: 'admin-sizes' }">
            <el-icon><Crop /></el-icon>
            <span>尺寸预设</span>
          </el-menu-item>
          <el-menu-item index="/admin/channels" :route="{ name: 'admin-channels' }">
            <el-icon><Connection /></el-icon>
            <span>模型渠道</span>
          </el-menu-item>
          <el-menu-item index="/admin/models" :route="{ name: 'admin-models' }">
            <el-icon><Cpu /></el-icon>
            <span>模型管理</span>
          </el-menu-item>
        </template>
      </el-menu>
    </el-aside>

    <el-container>
      <el-header class="header">
        <div class="spacer" />
        <el-tag type="warning" effect="plain" round>积分 {{ auth.user?.credits ?? '0' }}</el-tag>
        <el-dropdown @command="onCommand">
          <span class="user">
            {{ auth.user?.nickname || auth.user?.username || '未登录' }}
            <el-icon><ArrowDown /></el-icon>
          </span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="logout">退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </el-header>
      <el-main class="main">
        <router-view />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
.aside {
  background: #fff;
  border-right: 1px solid #eef0f3;
  display: flex;
  flex-direction: column;
}

.brand {
  height: 60px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 18px;
  font-weight: 700;
  color: var(--brand);
  border-bottom: 1px solid #eef0f3;
}

.menu {
  border-right: none;
  flex: 1;
}

.header {
  background: #fff;
  border-bottom: 1px solid #eef0f3;
  display: flex;
  align-items: center;
  gap: 14px;
}

.spacer {
  flex: 1;
}

.user {
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 14px;
  outline: none;
}

.main {
  padding: 0;
  overflow: auto;
}
</style>
