# 架构说明

## 总览

```
┌─────────────────────────────────────────────────────────┐
│  apps/web  Vue 3 + Element Plus                         │
│  创作台（用户端）        管理后台（/admin）              │
│   · 图片设计 / 文案生成 / 视频生成                        │
│   · 分类与尺寸全部来自接口，前端不硬编码                  │
└───────────────────────┬─────────────────────────────────┘
                        │ REST / SSE
┌───────────────────────▼─────────────────────────────────┐
│  apps/api  Fastify + Drizzle                            │
│                                                          │
│  catalog      分类树 / 尺寸预设（读接口 + 后台 CRUD）     │
│  gateway      模型网关：渠道路由 + 字段映射 + 密钥解密    │
│  tasks        生成任务：提交 / 轮询 / 租约 / 结算         │
│  billing      积分：预扣 / 结算 / 失败返还                │
│  assets       生成物落盘与静态服务                        │
└───────────────────────┬─────────────────────────────────┘
                        │
        ┌───────────────┴───────────────┐
        ▼                               ▼
   PGlite（开发）                   PostgreSQL（生产）
   同一个 schema，同一个 SQL 语义
```

## 数据模型

| 表 | 作用 |
|---|---|
| `modules` | 创作模块（图片设计 / 文案生成 / 视频生成），可后台增删 |
| `categories` | 分类树，`parent_id` 自引用，一级 → 二级子分类 |
| `size_presets` | 尺寸/比例预设，可挂模块级或具体分类下 |
| `provider_channels` | 上游聚合站：Base URL、加密密钥、协议、模型列表、字段映射 |
| `model_presets` | 对用户可见的模型 + 能力参数（`jsonb`）+ 计费单价 |
| `generation_tasks` | 所有生成任务，含上游任务 id、租约、积分状态 |
| `assets` | 生成物与用户上传素材 |
| `users` / `credit_logs` | 用户与积分流水 |
| `settings` | 平台设置（键值对，后台可改） |

## 关键流程

### 生成一张图

1. 前端读 `GET /api/catalog/tree?module=image` 渲染分类与尺寸 —— **完全由数据驱动**
2. `POST /api/generations` 提交：校验分类归属、解析模型能力、计算积分
3. 积分预扣（`credit_state = held`），任务落库为 `pending`
4. 网关按模型名选渠道，按 `mapping` 组装请求、解密密钥、调用上游
5. 拿到上游任务 id 落库（`provider_job_id`）—— **重启恢复的锚点**
6. 同步返回的直接结算；异步的进入轮询
7. 调度器轮询上游，成功则**把产物下载到本地 `storage/`**、写 `assets`、任务置 `succeeded`、积分 `settled`
8. 失败则任务置 `failed`、积分 `refunded`

第 7 步的"下载到本地"不是可选项：中转站返回的 URL 往往几小时~几天就失效，
直接存远端链接会让用户"昨天的作品"变成裂图。下载失败时降级保留远端链接，但不因此判定任务失败。

### 多实例安全

轮询用 `lease_version` 条件更新：

```sql
UPDATE generation_tasks
   SET lease_version = lease_version + 1, locked_at = now(), locked_by = $worker
 WHERE id = $id AND lease_version = $expected
```

更新行数为 0 说明已被别的实例接管，当前实例放弃处理。避免同一任务被重复提交上游、重复计费。

## 目录结构

```
apps/api/src/
├── config.ts              环境变量（zod 校验）
├── app.ts                 Fastify 组装（静态托管 + SPA 回退）
├── main.ts                启动 + 迁移 + 启动轮询器
├── lib/
│   ├── crypto.ts          AES-256-GCM / scrypt
│   ├── jwt.ts             零依赖 HS256
│   ├── auth-guard.ts      requireAuth / requireAdmin
│   └── settings.ts        平台设置读写
├── db/
│   ├── schema.ts          数据模型（核心）
│   ├── client.ts          PGlite ↔ PostgreSQL 自动切换
│   ├── migrate.ts         迁移执行器
│   └── seed.ts            分类/尺寸/模型示例数据
└── modules/
    ├── catalog/           分类树与尺寸预设（公开读）
    ├── auth/              注册 / 登录 / 改密
    ├── admin/             后台 CRUD（分类、尺寸、设置、渠道、模型）
    ├── gateway/           模型网关
    │   ├── client.ts      HTTP 调用（超时、重试、URL 拼接）
    │   ├── mapping.ts     字段路径解析与产物归一
    │   └── service.ts     协议适配 + 同步/异步统一
    ├── generation/        生成任务
    │   ├── credits.ts     预扣 / 结算 / 返还
    │   ├── service.ts     任务生命周期 + 轮询器 + 产物落盘
    │   └── routes.ts      REST 接口
    └── uploads/           素材上传
```

## 开发提示：受限环境下的运行方式

`tsx` 与 `drizzle-kit` 依赖 esbuild 启动子进程。在**禁止管道式子进程**的沙箱/受限环境里会报 `spawn EPERM`。此时改用编译后运行：

```bash
pnpm --filter @ai-studio/api build
node apps/api/dist/main.js
```

`drizzle-kit generate` 在受限环境下需要在沙箱外执行。

## 路线图

- [x] **P0** 数据模型 + 分类/尺寸配置 + 迁移 + 种子数据
- [x] **P0** 认证（登录 / JWT / 权限）与后台分类尺寸 CRUD
- [x] **P1** 模型网关 + 图片生成闭环（文生图 / 参考图 / 同步与异步统一）
- [x] **P1** 前端创作台：图片设计模块
- [x] **P2** 积分的预扣 / 结算 / 失败返还
- [ ] **P2** 文案生成（已通链路，流式输出待做）
- [ ] **P3** 视频生成（已通链路，待接真实视频渠道验证）
- [ ] **P4** 充值闭环与订单
- [ ] **P5** 无限画布
