# 模型网关配置指南

网关的职责：把「用户在创作台选的模型」翻译成「对某个上游渠道的一次 HTTP 调用」，
并把各家五花八门的返回格式收敛成统一的任务与产物。

**代码里不认识任何具体厂商。** 所有协议差异都通过后台的「字段映射」配置解决，
所以接一个新的中转站不需要改代码、不需要重新部署。

## 一、为什么要做字段映射

同样是"文生图"，不同中转站返回的形状完全不一样：

```jsonc
// A 站：同步直出
{ "data": [ { "url": "https://..." } ] }

// B 站：异步，任务 id 在顶层
{ "task_id": "abc", "status": "pending" }

// C 站：异步，一切包在 data 里
{ "code": 0, "data": { "id": "abc", "task_status": "processing" } }

// D 站：包在 output 里
{ "output": { "task_id": "abc", "state": "RUNNING" } }
```

如果为每一家写一个适配器，接第 5 家的时候就会崩溃。
所以改用「路径 + 状态值集合」来描述，由 `mapping.ts` 统一解析。

## 二、后台怎么填

在「模型渠道」里新增渠道，基础字段：

| 字段 | 说明 |
|---|---|
| 协议 | `openai`（绝大多数中转站）/ `gemini` / `custom`（完全不兼容时）/ `mock`（离线自测） |
| Base URL | 例如 `https://api.xxx.com`，**是否带 `/v1` 都可以**，程序会自动避免 `/v1/v1` |
| API Key | 提交后即 AES-256-GCM 加密入库，列表只回显末 4 位，编辑时留空表示不改 |
| 模型列表 | 该渠道支持的模型名。**留空表示"通吃"**，适合只配一个中转站的情况 |
| 权重 | 同一模型配了多个渠道时按权重随机分流 |
| 超时 | 视频模型建议 600000（10 分钟）以上 |

高级字段映射（只在默认规则不匹配时才需要填）：

| 字段 | 作用 | 默认尝试的路径 |
|---|---|---|
| `createPath` | 创建任务的路径 | 图片 `/v1/images/generations`、文案 `/v1/chat/completions`、视频 `/v1/videos` |
| `queryPath` | 查询任务的路径，支持 `{id}`、`{model}` 占位 | `/v1/videos/{id}` |
| `jobIdPath` | 从响应里取任务 id | `id` `task_id` `job_id` `data.id` `data.task_id` `output.task_id` … |
| `statusPath` | 从响应里取状态 | `status` `state` `data.status` `data.task_status` … |
| `resultPath` | 从响应里取产物 | `data` `data.images` `output` `result` `artifacts` … |
| `errorPath` | 从响应里取错误信息 | `error` `message` `data.error` … |
| `successValues` | 哪些状态值算成功 | `succeeded` `success` `completed` `done` `finished` `ok` … |
| `failureValues` | 哪些状态值算失败 | `failed` `error` `canceled` `rejected` … |
| `extraBody` | 合并进请求体的固定字段 | 空 |
| `bodyTemplate` | **完全自定义请求体结构**（上游不是 OpenAI 形状时用） | 空，用内置形状 |
| `createHeaders` / `queryHeaders` | 额外的请求头 | 空（默认 `Authorization: Bearer <key>`） |
| `byKind` | 按 `image` / `text` / `video` 覆盖以上**任意**字段 | 空 |

路径语法支持数组下标与"取第一个元素"的容错写法，例如 `data.0.url`、`data.images.url`。

### 占位符

`createPath`、`queryPath`、`bodyTemplate` 的字符串值、以及请求头的值里，都可以用：

| 占位符 | 含义 |
|---|---|
| `{model}` | 模型名 |
| `{prompt}` / `{negativePrompt}` | 提示词 |
| `{width}` `{height}` `{duration}` `{aspectRatio}` `{resolution}` `{count}` | 归一化后的参数 |
| `{requestId}` | **每次请求都不同的 UUID**，用于幂等键 |

`{requestId}` 是必须的：有些上游（如火山方舟）强制要求 `Idempotency-Key` 请求头，
而如果这个键是固定值，第二次生成会被上游当成重复请求、直接返回上一次的任务。

在 `bodyTemplate` 里，若某个字符串**整体**就是一个占位符（如 `"model": "{model}"`），
会保留原始类型（数字仍是数字）；否则按字符串插值。所以：

```jsonc
{ "model": "{model}", "duration": "{duration}", "content": [{ "type": "text", "text": "{prompt}" }] }
```

`duration` 会是数字，`text` 是字符串。

### 为什么需要 byKind

很常见的组合：同一家聚合站的**文案**是 OpenAI 形状、**视频**却是火山方舟等原生形状，
但 baseUrl 与密钥完全相同。没有 `byKind`，用户就得为同一家站建两个渠道、把密钥贴两遍。

```jsonc
{
  "byKind": {
    "video": {
      "createPath": "/v1/contents/generations/tasks",
      "queryPath": "/v1/contents/generations/tasks/{id}",
      "createHeaders": { "Idempotency-Key": "{requestId}" },
      "bodyTemplate": { "model": "{model}", "content": [{ "type": "text", "text": "{prompt}" }] },
      "statusPath": "status",
      "resultPath": "content"
    }
  }
}
```

渠道级字段先铺底，`byKind[kind]` 再覆盖。上面这段不影响同一渠道下文案继续走 OpenAI 形状。

## 三、同步还是异步？不用你判断

网关会先看响应里有没有任务 id：

- **有任务 id** → 认为上游是异步的，任务转 `running`，交给轮询器跟进
- **没有任务 id** → 认为上游同步出了结果，当场解析产物、落盘、结算积分

所以同一套配置既能接"秒出图"的站，也能接"返回任务号再轮询"的站。

## 四、常见配置配方

### 1. OpenAI 兼容的中转站（最常见）

- 协议：`openai`
- Base URL：`https://api.example.com/v1`
- 映射：**整个留空**，用默认值即可

### 2. 异步视频站（Kling / Vidu 风格的包装）

- 协议：`custom`
- `createPath`：`/v1/videos`
- `queryPath`：`/v1/videos/{id}`
- `jobIdPath`：`data.task_id`
- `statusPath`：`data.status`
- `resultPath`：`data.videos`
- `successValues`：`["succeeded","completed"]`
- `failureValues`：`["failed","error"]`
- 超时：`900000`

### 3. 状态值全大写的站

在上面的基础上把 `successValues` 填成 `["SUCCEEDED","SUCCESS"]` 即可。
状态比较是**大小写不敏感**的，其实不填通常也能匹配上。

### 4. 需要额外厂商参数的站

`extraBody` 填 `{"watermark": false, "safety_checker": true}`，会合并进每次创建请求的请求体。

## 五、离线自测渠道（mock）

协议选 `mock` 时**不发任何网络请求**，但会完整走「提交 → 预扣积分 → 轮询 → 落盘 → 结算」全流程：

- 文案：同步直出占位文案
- 图片：异步，约 2.5 秒后就绪，产出真实的 SVG 文件到 `storage/out/`
- 视频：**故意失败**并自动返还积分 —— mock 不伪造视频文件，这是刻意设计

用它可以验证计费、轮询、失败返还、作品库是否正确，而不花一分钱。
正式上线前把渠道换成真实地址即可，模型与分类配置不用动。

## 六、密钥安全

- 落库前用 `AES-256-GCM` 加密，密钥来自环境变量 `CREDENTIAL_KEY`（64 位十六进制）
- 接口只回显末 4 位（`apiKeyMasked`）
- **换 `CREDENTIAL_KEY` 会导致已存的密钥全部无法解密**，后台会显示"（无法解密）"，
  需要重新填写。生产环境务必把 `CREDENTIAL_KEY` 固定下来并妥善备份。

## 七、实战记录：一家真实聚合站的摸底过程

以下是对 `https://www.cxts.top/v1`（自称"创想通算"）实测得出的结论，可作为接其他中转站时的参考套路。

| 能力 | 结论 | 依据 |
|---|---|---|
| 文案 | ✅ 可用，OpenAI 兼容、同步直出 | `deepseek-flash` 真实调用成功，直接返回正文 |
| 图片 | ⚠️ **路径存在但模型名未知** | `/v1/images/generations` 返回 `The model '...' does not exist`，说明路径支持；但 `/v1/models` 里没有任何图片模型 |
| 视频 | ⚠️ 需两步「草稿 → 成片」 | `/v1/contents/generations/tasks` 返回"成片请求的 content 只能包含一个 `draft_task`"，该入口只做最终渲染 |

### 三个可复用的经验

**1. `/v1/models` 不可信。** 它常常只列对话模型，图片/视频模型不在此接口。
这家就是典型：接口只返回 11 个模型（8 文案 + 2 视频 + 1 未知），**一个图片模型都没有**，
但 `/v1/images/generations` 其实是通的。所以"没列出来"不等于"不支持"，要去服务商后台的模型/价格页确认准确名字。

**2. 用错误信息区分"路径不存在"和"路径存在但参数不对"。** 这是最有效的探查手段：

| 上游返回 | 含义 |
|---|---|
| `404 Invalid URL (POST /xxx)` | 路径**不存在** |
| `404 The model '...' does not exist` | 路径**存在**，只是模型名不对 |
| `400 缺少 xxx 请求头` | 路径**存在**，缺请求头 |
| `400 content 只能包含...` | 路径**存在**，请求体结构不对 |

**3. 判定同步/异步必须先找产物、后看 id。** OpenAI 的 chat 响应带 `id`（`chatcmpl-xxx`），
图片响应也常带 `id`。如果先看 id，会把已经出好的结果误判成异步任务，
任务卡在 running 直到超时——这个坑我们实际踩过一次，已在 `submitGeneration()` 里修正判据顺序。

## 八、排障

| 现象 | 原因与处理 |
|---|---|
| 「找不到可用渠道来运行模型」 | 渠道未启用，或模型名不在渠道的模型列表里（列表留空表示通吃） |
| 「（无法解密）」 | `CREDENTIAL_KEY` 变过，重新填一次密钥 |
| 任务一直 `running` | 后台「模型渠道」里点「测试连接」看上游是否可达；超时会自动失败并返还积分 |
| 「上游标记成功但未返回可用产物」 | `resultPath` 指错了，用任务详情里的 `providerRaw` 看上游真实返回 |
| 产物变成裂图 | 上游链接过期且下载失败。确认服务器能出网访问上游 CDN |

排查时最有用的字段是任务里的 `providerRaw` —— 它保存了上游**最近一次**的原始响应。
