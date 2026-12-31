import { defineStore } from 'pinia';
import { api, getToken, setToken } from '@/api/client';
import type { User } from '@/api/types';

interface LoginResponse {
  token: string;
  user: User;
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: getToken(),
    user: null as User | null,
    /** 是否已尝试过拉取当前用户，避免路由守卫重复请求 */
    loaded: false,
  }),
  getters: {
    isLoggedIn: (state) => Boolean(state.token),
    isAdmin: (state) => state.user?.role === 'admin',
  },
  actions: {
    async login(username: string, password: string): Promise<User> {
      const res = await api.post<LoginResponse>('/api/auth/login', { username, password });
      this.token = res.token;
      this.user = res.user;
      this.loaded = true;
      setToken(res.token);
      return res.user;
    },

    async fetchMe(): Promise<User | null> {
      if (!this.token) {
        this.loaded = true;
        return null;
      }
      try {
        const res = await api.get<{ user: User }>('/api/auth/me');
        this.user = res.user;
      } catch {
        // 令牌失效或账号被禁用
        this.logout();
      }
      this.loaded = true;
      return this.user;
    },

    logout(): void {
      this.token = '';
      this.user = null;
      this.loaded = true;
      setToken('');
    },
  },
});
