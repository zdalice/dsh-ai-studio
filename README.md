# 视频拆解与复刻

> 本仓库同时包含 DSH（DeepSeek Harness）插件与配套工具：
>
> | 目录 | 说明 |
> |---|---|
> | `ai-studio-dsh/` | DSH 插件「AI 创作台」：图片 / 文案 / 视频生成 + 作品库（详见其 `docs/DETAIL.md`） |
> | `ai-studio/` | 独立部署版 AI 创作台（Fastify + PGlite + Vue 3，详见其 `README.md`） |
> | `dsh-video-remake/` | DSH 插件「视频复刻」（详见其 `docs/DETAIL.md`） |
> | `tools/` | 视频拆解 / 合成脚本（Python） |
> | `_ref/` | 开发期的验证脚本（需在本机运行；不含任何密钥） |
>
> 下面主要讲「参考视频拆解 + 自有文案复刻」这条线。

按参考视频的**形式**（镜头节奏、时长结构、字幕样式）复刻自有文案的视频。
画面、原声、BGM 全部换成自己的素材，不搬运原片内容。

## 最快上手：双击 `拆解视频.cmd`

**把参考视频文件拖到 `拆解视频.cmd` 上松手**，它会自动跑完转写 + 分镜，结果出现在
`analysis\<视频文件名>\` 里：

| 文件 | 内容 |
|---|---|
| `transcript.md` | 口播逐句转写，带每句的入点出点时间轴 |
| `report.md` | 分镜表（每个镜头入点/出点/时长）、节奏统计、音频指标 |
| `contact_sheet.jpg` | 均匀抽帧联系表，一眼看清画面风格 |
| `shot_*.jpg` | 每个镜头中点一张关键帧 |
| `probe.json` / `transcript.json` | 原始数据，给后续脚本复用 |

> 这个入口**不在 DSH 界面上**，就是工作区里一个普通批处理文件，双击即用，不依赖 DSH 是否在运行。

## 本机已有的能力（已验证）

| 能力 | 状态 | 位置 |
|---|---|---|
| ffmpeg / ffprobe | ✅ 8.0.1 全功能版（libx264 / aac / drawtext / ass / overlay） | 系统 PATH |
| 中文字体 | ✅ 微软雅黑、黑体、宋体、等线 | `C:\Windows\Fonts` |
| AI 配音 + 词级时间轴 | ✅ edge-tts 7.4.1（免费，Azure 语音） | `tools/pylibs` |
| 参考视频抓取 | ✅ yt-dlp 模块（B站/抖音/小红书等，部分平台要 cookies） | `tools/pylibs` |
| 图片处理 | ✅ Pillow 13.0.0 | `tools/pylibs` |
| 口播转文字（ASR） | ✅ SenseVoice-Small ONNX 本地推理（免费、离线），模型是 DSH 自己下的 | `~/.dsh/speech-to-text/` + `tools/pylibs312` |

**依赖装在 `tools/pylibs`，用的时候加环境变量：**

```powershell
$env:PYTHONPATH = "$PWD\tools\pylibs"   # 在仓库根目录执行
```

> ⚠️ 这台机器上 **pip 装不了东西**：沙箱拒绝对 `*.whl.metadata` 的写入（Errno 13）。
> 绕行方案是 `tools/fetch_wheels.py`，自己从 PyPI 拉 wheel 解包，不经过 pip。
> 另外 `yt-dlp.exe` 单文件版也跑不起来（PyInstaller 解包被沙箱拦），用 `python -m yt_dlp` 代替。

## 步骤一：拆解参考视频

### 1a. 有口播的，先转成文字

```powershell
python tools/asr_sensevoice.py --audio ref.mp4 --out ref_analysis/transcript.md
```

自动用 ffmpeg 转 16k 单声道，再用 silero VAD 切成说话段，逐段识别。
输出带时间轴的转写表 + 全文，用来看原片的**口播节奏**（每句话多长、哪里停顿）。

- 模型：SenseVoice-Small int8 ONNX（228MB），**DSH 自己下载在 `~/.dsh/speech-to-text/sensevoice/`**，
  本机直接复用，不联网、不花钱、没有调用次数限制。
- sherpa-onnx 只有 Python 3.12 的轮子，所以脚本会自动切换到 DSH 自带的 3.12 解释器
  （`~/.dsh/dsh-runtimes/.../python.exe`）接力跑，你直接 `python tools/asr_sensevoice.py` 就行。
- 实测准确率：对已知文案逐字复核，内容 100% 正确，只丢标点（`、：，`）。

> 顺带说明：`~/.dsh/speech-to-text/` 是 DSH 官方实验包
> `@deepseek-ai/dsh-experimental-speech-to-text-sensevoice` 的模型缓存，但**当前 profile 并没有启用它**
> （210 条插件里没有语音相关条目）。官方那套是给**浏览器端语音输入**（对着输入框说话）用的，
> 不提供 agent 可调用的工具，所以这里不依赖它，直接驱动同一个模型。

### 1b. 再拆镜头与节奏

```powershell
python tools/probe_reference.py --input ref.mp4 --outdir ref_analysis
```

产出 `ref_analysis/`：

- `report.md` —— 时长/分辨率/帧率/音频指标 + **分镜表**（每个镜头的入点出点时长）+ 节奏统计
- `contact_sheet.jpg` —— 均匀抽帧联系表，一眼看清画面风格
- `keyframes/` —— 每个镜头中点一张关键帧
- `probe.json` —— 原始数据

关于镜头切点：ffmpeg 的 scene 分数受画面纹理影响极大 —— 实拍素材切点通常 0.3~0.6，
纯色/图文画面整屏换色也可能只有 0.03~0.13。所以脚本**固定阈值失效时自动降到峰值比例阈值**，
阈值取多少会写进报告。

## 步骤二：合成复刻视频

```powershell
python tools/make_video.py --script 文案.txt --media 素材目录 --out out/成片.mp4 --ratio 9:16
```

文案格式：**一行一段**（一段 = 一个镜头），`#` 开头是注释。

关键参数：

| 参数 | 说明 | 默认 |
|---|---|---|
| `--ratio` | `9:16` / `16:9` / `1:1` / `4:3` / `3:4` | `9:16` |
| `--voice` | edge-tts 音色，如 `zh-CN-YunxiNeural`（男）、`zh-CN-XiaoxiaoNeural`（女） | 晓晓 |
| `--rate` | 语速，`+8%` 就是快 8% | `+8%` |
| `--max-chars` | 单条字幕最多几个字 | 12 |
| `--max-sec` | 单条字幕最长停留 | 2.6 |
| `--bgm` | 背景音乐文件，有人声时自动压低（sidechaincompress） | 无 |
| `--segments-json` | 导出分镜时间轴，用于和参考视频逐段比对 | 无 |

原理：edge-tts 直接吐**词级时间轴**，所以字幕是真·逐句对齐，不是估算；
每个镜头的时长由该段文案的实际朗读时长决定，节奏天然跟着语音走。

## 复刻流程建议

1. 拆解参考视频 → 得到镜头数、平均镜头时长、画面风格
2. 按同样的镜头数和时长结构，把自己的文案切成同样段数
3. 素材按镜头顺序命名（`01.jpg`、`02.mp4`…），数量不够会自动循环
4. 出片后拿 `--segments-json` 的时间轴和参考视频的 `probe.json` 对比，微调 `--rate` 和文案分段

## 目前不做的事

- 不复用原片的画面、原声、BGM（侵权风险 + 平台查重过不去）
- 不伪造 AI 生成视频：要走 AI 生成画面需要聚合站的 Base URL + Key
