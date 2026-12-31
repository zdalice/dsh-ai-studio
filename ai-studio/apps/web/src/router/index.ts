import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/Login.vue'),
    meta: { public: true },
  },
  {
    path: '/',
    component: () => import('@/layouts/AppLayout.vue'),
    children: [
      { path: '', redirect: '/workbench' },
      { path: 'workbench', name: 'workbench', component: () => import('@/views/Workbench.vue') },
      { path: 'works', name: 'works', component: () => import('@/views/Works.vue') },
      { path: 'design', name: 'design', component: () => import('@/views/Design.vue') },
      {
        // 通用创作页：所有模块共用，靠 categoryId 决定展示什么
        path: 'create/:categoryId',
        name: 'create',
        component: () => import('@/views/Create.vue'),
        props: true,
      },
      { path: 'copywriting', name: 'copywriting', component: () => import('@/views/Copywriting.vue') },
      { path: 'video', name: 'video', component: () => import('@/views/Video.vue') },
      { path: 'canvas', name: 'canvas', component: () => import('@/views/Canvas.vue') },
      {
        path: 'admin/categories',
        name: 'admin-categories',
        component: () => import('@/views/admin/Categories.vue'),
        meta: { admin: true },
      },
      {
        path: 'admin/sizes',
        name: 'admin-sizes',
        component: () => import('@/views/admin/SizePresets.vue'),
        meta: { admin: true },
      },
      {
        path: 'admin/channels',
        name: 'admin-channels',
        component: () => import('@/views/admin/Channels.vue'),
        meta: { admin: true },
      },
      {
        path: 'admin/models',
        name: 'admin-models',
        component: () => import('@/views/admin/Models.vue'),
        meta: { admin: true },
      },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/workbench' },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.loaded) await auth.fetchMe();

  if (to.meta.public) {
    return auth.isLoggedIn ? { name: 'workbench' } : true;
  }
  if (!auth.isLoggedIn) {
    return { name: 'login', query: { redirect: to.fullPath } };
  }
  if (to.meta.admin && !auth.isAdmin) {
    return { name: 'workbench' };
  }
  return true;
});

export default router;
