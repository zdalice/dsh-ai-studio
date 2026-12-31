# 架构决策记录（ADR）

每一条都记录了「为什么这么选」，避免后来者推翻时重蹈覆辙。

---

## ADR-001：只使用 MIT / Apache-2.0 等宽松许可的依赖

**状态**：已采纳

**背景**：产品定位是**闭源商用**（含自托管白标交付）。调研了三个同类开源创作台作为二开基座：

| 项目 | 许可证 | 结论 |
|---|---|---|
| IGuanggg/VOZEB | AGPL-3.0 | ❌ 修改后对外提供网络服务，必须向所有用户免费提供完整源码 |
| qiantingwl/xinyueai | **无 LICENSE**（保留所有权利） | ❌ 连复制代码都不被允许 |
| tigerowo/infinite-canvas | AGPL-3.0-only | ❌ 作者原文明确：闭源提供网络服务需另行取得商业授权 |

**决策**：不 fork 上述任何项目；改为**自研业务层 + 宽松许可组件**。所有新增依赖必须确认许可证，且禁止引入 AGPL/SSPL/BSL 及"自定义非商用"许可（例如 `huangguohui2002/AIGC` 用的是自写的 `LICENSE.txt` 非商用许可，极易误判）。

**已知坑位（勿踩）**：

- `Calcium-Ion/new-api` 是 AGPL-3.0；其前身 `songquanpeng/one-api` 才是 MIT。**通过 HTTP 对接外部网关不构成传染**，但把 new-api 部署进自己的产品栈对外提供多租户服务会触发 AGPL §13。
- `langgenius/dify`、`labring/FastGPT` 是"改装版 Apache-2.0"，**禁止多租户服务**。
- `lobehub/lobe-chat` 二开需商业授权。
- `tldraw/tldraw` **禁止生产环境使用**（无限画布选型时的巨型坑）。
- `imgly/background-removal-js` 是 AGPL-3.0。抠图请用 `danielgatis/rembg`（MIT）或 `Sanster/IOPaint`（Apache-2.0）。

---

## ADR-002：分类与尺寸做成**数据库驱动**，而不是前端硬编码

**状态**：已采纳（本项目最核心的差异点）

**背景**：需求要求"各大类进去后有二级子分类，以及各种尺寸和比例"。而调研的三个基座**全部把尺寸/比例写死在前端**：

- VOZEB：`aspectOptions` 13 项硬编码在 `image-settings-panel.tsx`
- infinite-canvas：`aspectOptions` 16 项 + 质量 4 档硬编码在组件里
- xinyueai：`imageRatios` 8 项写死在 `StudioPage.vue`（96KB 单文件）

三家都**没有**"模块 → 二级子分类"体系。

**决策**：用 `modules` / `categories`（自引用 `parent_id`，支持任意层级）/ `size_presets` 三张表承载，后台可视化维护，前端只读接口渲染。

**收益**：新增一个分类或一个尺寸**不需要改代码、不需要发版**。这正是这类白标产品能快速给不同客户配不同品类的关键。

**注意**：`categories` 用自引用而非固定两级，是为了将来扩展三级分类时不必迁移数据。

---

## ADR-003：开发环境用 PGlite，生产用 PostgreSQL

**状态**：已采纳

**背景**：开发机没有 Docker、没有 PostgreSQL、没有 Redis（已实测确认）。

**决策**：使用 `@electric-sql/pglite`（编译为 WASM 的**真实 PostgreSQL**）作为开发库；配置了 `DATABASE_URL` 时自动切换到 `node-postgres`。业务代码与 schema 一行都不用改。

**为什么不用 SQLite**：SQLite 不支持 `jsonb`、枚举与部分索引，本项目大量依赖 `jsonb` 存模型能力描述。用 SQLite 会造成"开发能跑、上线崩"的行为差异。

**切换方式**：只需在 `.env` 里填 `DATABASE_URL`。

---

## ADR-004：任务队列用数据库表 + 进程内调度，不引入 Redis

**状态**：已采纳

**背景**：视频生成必须异步（提交上游 → 轮询 → 回写结果），且要支持重启恢复。

**决策**：统一用 `generation_tasks` 表：提交上游后立刻落库 `provider_job_id` 作为恢复锚点；调度器扫描 `status IN (pending, running)` 的任务并轮询上游；用 `lease_version` 做条件更新（乐观锁），避免多实例重复处理。

**理由**：视频轮询本来就**必须**有任务表，引入 Redis + BullMQ 只会多一个运维组件和一份状态。等并发量真的上来再加不迟。

---

## ADR-005：模型网关用「渠道 + 字段映射」适配任意聚合站

**状态**：已采纳

**背景**：需求明确走**第三方聚合/中转 API**。这类站点的共同问题是**协议碎片化**：同样的文生视频，不同站点的路径、请求字段、状态字段、结果字段、异步任务 id 位置都不一样。

**决策**：`provider_channels` 表把差异外化成数据：

- `protocol`：`openai` / `gemini` / `custom`
- `base_url` + `api_key_enc`（AES-256-GCM 加密存储）
- `models`：该渠道支持的模型名，用于按模型名路由
- `mapping`：`createPath` / `queryPath` / `jobIdPath` / `statusPath` / `resultPath` / `errorPath` / `successValues` / `failureValues` / `extraBody`

**参考**：infinite-canvas 的「渠道自定传参转译（内嵌 goja JS）」是同类最佳设计，但它允许执行用户 JS，有 SSRF 与资源耗尽风险。我们用**声明式字段映射**覆盖绝大多数聚合站，安全性更高；只有遇到无法用映射表达的上游时，才考虑引入受限模板。

**反面教材**：VOZEB 在 `video.ts` 里写死了 `globalaiopc.com`、`aizfw.cn` 等具体中转商域名，并用"30 种 payload 变体穷举 + 报错关键词回退"去猜协议。换一家中转商就要重调——这是必须避免的。

---

## ADR-006：上游 API Key 加密存储

**状态**：已采纳

`provider_channels.api_key_enc` 用 AES-256-GCM（密钥来自 `CREDENTIAL_KEY`）加密，后台列表只回显末 4 位。数据库泄露不会直接暴露密钥。

**生产必做**：替换 `APP_SECRET` 与 `CREDENTIAL_KEY` 为随机值，否则加密形同虚设。

---

## ADR-007：同步与异步在网关内部统一，调用方不区分

**状态**：已采纳

**背景**：有的聚合站"一次请求直接返回图片 URL"（同步），有的返回任务号要再轮询（异步）。甚至同一家站的不同模型行为都不一样。如果让业务层去判断，`createTask` 会长满分支。

**决策**：网关 `submitGeneration()` 只看响应里**有没有任务 id**：

- 有 → 返回 `{ jobId }`，任务转 `running`，交给轮询器
- 没有 → 返回 `{ outputs }`，当场落盘结算

**理由**：这是一个真实存在的二分，且判据单一（有没有任务号）。把分支收在网关内部，任务服务就只有一条主干。

**代价**：同步渠道也会走一次"落库再更新"的多余写入。相比代码复杂度，这个代价可以接受。

---

## ADR-008：产物必须转存到本地，不能只存上游链接

**状态**：已采纳

**背景**：中转站返回的图片/视频 URL 普遍是**临时签名链接**，几小时到几天就失效。

**决策**：任务成功时立刻把产物下载到 `storage/out/<taskId>/`，落 `assets` 表并存本地 URL。下载失败时**降级保留远端链接**，但**不因此判定任务失败**（用户至少还能看到东西，比直接丢掉结果好）。

**理由**：如果不转存，用户第二天回来看到的就是一片裂图——这是这类产品最容易被投诉的问题。同时本地化之后，前端展示、审核、打包下载都不再依赖上游可达性。

**取舍**：占用本地磁盘。后续可换成对象存储（S3/OSS），只需改 `localizeAsset()` 一处。

---

## ADR-009：积分预扣用单条条件 UPDATE，不做"先查后扣"

**状态**：已采纳

**背景**：用户并发点两次生成时，"读到余额 100 → 判断够 → 扣 135"会扣成负数。

**决策**：

```sql
UPDATE users SET credits = credits - $amount
 WHERE id = $id AND credits >= $amount
RETURNING credits
```

更新行数为 0 即为余额不足。同时用 `generation_tasks.credit_state`（`none` / `held` / `settled` / `refunded`）作为幂等标记，保证失败返还**只会发生一次**。

**理由**：把并发正确性交给数据库的单条原子语句，而不是应用层的锁或事务隔离级别假设。PGlite 与 PostgreSQL 语义一致。

---

## ADR-010：内置 mock 渠道用于离线自测，且不伪造视频

**状态**：已采纳

**背景**：没有真实聚合站密钥时，计费、轮询、失败返还、作品库这些逻辑全都无法验证。

**决策**：网关内置 `mock` 协议，不发任何网络请求，但完整走完全流程：文案同步直出、图片异步产出真实 SVG 文件、**视频故意报错并返还积分**。

**理由**：不伪造视频文件是刻意的——如果 mock 返回一个假 mp4，前端视频播放器的行为就没被真正验证过，反而制造"已经通了"的错觉。宁可让它在视频这条路上明确失败。

---

## ADR-011：上传走 base64 JSON，不引入 multipart

**状态**：已采纳

**背景**：需要支持参考图上传，但同时明确约束"参考图 ≤ 500KB"。

**决策**：`POST /api/uploads` 接收 `{ mimeType, dataBase64 }`，服务端解码后落盘。不引入 `@fastify/multipart`。

**理由**：500KB 的 base64 约 680KB，远低于 32MB 的 `bodyLimit`，前端一次 `fetch` 即可完成。为一件小事增加一个依赖（及其边界情况）不划算。若将来要支持大文件或断点续传，再切换到 multipart 或直传对象存储。

