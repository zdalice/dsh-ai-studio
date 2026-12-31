<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();

const form = ref({ username: '', password: '' });
const loading = ref(false);

async function submit(): Promise<void> {
  if (!form.value.username || !form.value.password) {
    ElMessage.warning('请输入账号和密码');
    return;
  }
  loading.value = true;
  try {
    await auth.login(form.value.username, form.value.password);
    ElMessage.success('登录成功');
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/workbench';
    await router.push(redirect);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '登录失败');
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <div class="brand-side">
      <el-icon :size="46"><MagicStick /></el-icon>
      <h1>AI 创作中心</h1>
      <p>图片设计 · 文案生成 · 视频生成 · 无限画布</p>
    </div>

    <div class="form-side">
      <el-card class="card" shadow="always">
        <h2>欢迎登录</h2>
        <el-form label-position="top" @submit.prevent="submit">
          <el-form-item label="用户账号">
            <el-input v-model="form.username" placeholder="请输入用户账号" size="large" autofocus />
          </el-form-item>
          <el-form-item label="登录密码">
            <el-input
              v-model="form.password"
              type="password"
              placeholder="请输入登录密码"
              size="large"
              show-password
              @keyup.enter="submit"
            />
          </el-form-item>
          <el-button type="primary" size="large" style="width: 100%" :loading="loading" @click="submit">
            登录
          </el-button>
        </el-form>
        <p class="hint">首次使用请用种子数据创建的 admin 账号登录，并立即修改密码。</p>
      </el-card>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  height: 100%;
  display: grid;
  grid-template-columns: 1.1fr 1fr;
}

.brand-side {
  background: linear-gradient(150deg, #6d5ce7, #4a3fd0);
  color: #fff;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.brand-side h1 {
  margin: 8px 0 0;
  font-size: 30px;
  letter-spacing: 2px;
}

.brand-side p {
  opacity: 0.85;
  margin: 0;
}

.form-side {
  display: flex;
  align-items: center;
  justify-content: center;
}

.card {
  width: 380px;
  border-radius: 14px;
  padding: 8px;
}

.card h2 {
  margin: 6px 0 22px;
  text-align: center;
  font-size: 20px;
}

.hint {
  color: #a0a6ad;
  font-size: 12px;
  margin: 16px 0 0;
  line-height: 1.6;
}

@media (max-width: 900px) {
  .login-page {
    grid-template-columns: 1fr;
  }
  .brand-side {
    display: none;
  }
}
</style>
