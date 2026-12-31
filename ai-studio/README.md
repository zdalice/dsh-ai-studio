# AI 创作台（ai-studio）

闭源商用的 AI 创作平台。第一版覆盖三大模块：**图片设计 / 文案生成 / 视频生成**，
每个模块下有**后台可配置的二级子分类**与**多种尺寸/比例预设**；模型通过
**第三方聚合/中转 API**（OpenAI 兼容为主）接入，支持自定义 Base URL 与 API Key。

> **这里有两个交付物，别搞混了：**
>
> | | 位置 | 形态 | 面向 |
> |---|---|---|---|
> | **本目录** | `ai-studio/` | 独立网站：Fastify + PostgreSQL(PGlite) + Vue 3 | 多用户商用 SaaS：注册登录、积分结算、管理后台 |
> | **DSH 插件** | [`../ai-studio-dsh/`](../ai-studio-dsh/) | DSH bundle：Host 半边 + React 面板 | 单用户自用：在 DSH 里直接出图/写稿/出片，另注册 `studio_*` 工具给 Agent |
>
> 两者**只共用模型网关的核心逻辑**（协议、字段映射、同步/异步判定），各自演进：
> 插件没有多租户、积分与数据库，数据落在 DSH 的 storage 服务里。


## 技术栈与许可证

本项目**只使用 MIT / Apache-2.0 等宽松许可**的依赖，不使用任何 AGPL 或无许可证代码，
以保证闭源商用与自托管白标的合法性。

| 层 | 选型 | 许可证 |
|---|---|---|
| 前端 | Vue 3 + Vite + TypeScript + Pinia + Vue Router + Element Plus | MIT |
| 后端 | Fastify + zod | MIT |
| ORM | Drizzle ORM | Apache-2.0 |
| 数据库 | 开发用 PGlite（嵌入式 Postgres）；生产用 PostgreSQL | Apache-2.0 / PostgreSQL License |
| 任务 | 数据库任务表 + 进程内调度（免 Redis） | — |

> PGlite 是编译为 WASM 的**真实 PostgreSQL**，因此本地开发与生产使用完全相同的
> SQL 语义（`jsonb`、部分索引、`ON CONFLICT` 等），不存在 SQLite 与 PG 的行为差异。

## 目录结构

```
ai-studio/
├── apps/
│   ├── api/          # Fastify 后端：模型网关、任务调度、分类/尺寸配置
│   └── web/          # Vue 3 前端：创作台（用户端）+ 管理后台
└── docs/
    ├── architecture.md
    ├── model-gateway.md   # 接自己的聚合站时看这份
    ├── reference-site.md  # 参考站点的结构调研
    └── decisions.md       # 架构决策记录（ADR）
```

## 快速开始

首次准备（只需一次）：

```bash
pnpm install
pnpm db:seed      # 初始化数据库并写入示例分类/尺寸/模型渠道
pnpm build        # 构建后端与前端产物
```

### 日常启动

**Windows：双击项目根目录的 `start.cmd`**，它会拉起服务并自动打开浏览器。
那个黑窗口就是服务本身，关掉窗口即停止服务。

或者用命令行：

```bash
node apps/api/dist/main.js      # 单端口，前端也由它托管
```

打开 http://127.0.0.1:3210 ，用 `admin` / `admin12345` 登录。

### 改了代码之后

```bash
pnpm build                      # 重新构建，刷新页面即可看到效果
```

### 前端热更新开发（可选）

```bash
pnpm dev:api      # 后端 http://127.0.0.1:3210
pnpm dev:web      # 前端 http://127.0.0.1:5180，带热更新
```

默认管理员：`admin` / `admin12345`（**上线前必须改密码**，并替换 `.env` 里的
`APP_SECRET` 与 `CREDENTIAL_KEY`）。

### 不花钱先跑通整条链路

数据库里预置了一个 `protocol = mock` 的「MOCK 自测渠道」和三个模型，**不发任何网络请求**
却能完整验证计费、轮询、失败返还与作品库：

- 文案模型：同步直出占位文案
- 图片模型：异步，约 15 秒后产出真实的 SVG 文件
- 视频模型：**故意失败并自动返还积分**（mock 不伪造视频文件）

确认链路无误后，把渠道换成你的聚合站地址与密钥即可，分类与模型配置都不用动。
详见 [docs/model-gateway.md](docs/model-gateway.md)。

## 核心设计

### 1. 配置驱动的分类与尺寸（本项目的核心差异点）

调研过的三个同类开源基座（VOZEB、xinyueai、infinite-canvas）**全部把尺寸/比例预设硬编码在前端**，
且都没有「大模块 → 二级子分类」体系。本项目把它做成**数据库驱动**：

- `modules` — 创作模块（图片设计 / 文案生成 / 视频生成），可后台增删
- `categories` — 分类树，`parentId` 支持任意层级（第一版用两层：一级分类 → 二级子分类）
- `size_presets` — 尺寸/比例预设，可挂在模块级或具体分类下

新增一个分类或一个尺寸**不需要改代码、不需要发版**。

### 2. 模型网关

`provider_channels` 描述一个上游聚合 API（Base URL、加密后的 API Key、协议、模型列表、权重、
以及用于适配任意中转站的字段映射），`model_presets` 描述对用户可见的模型及其能力参数。
业务代码只依赖统一的 `submit / query / cancel` 接口，不感知上游协议差异。

### 3. 异步任务

所有生成（含图片）统一走 `generation_tasks` 表：提交上游后落库 `providerJobId` 作为重启恢复锚点，
进程内调度器轮询未完成任务并回写结果，采用租约（lease）避免多实例重复处理。
