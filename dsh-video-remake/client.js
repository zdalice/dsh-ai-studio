/**
 * 视频拆解与复刻 · Client 半边（浏览器侧）
 *
 * 只做界面：选参考视频 → 看拆解进度与结果 → 填文案和素材 → 看成片。
 * 真正的进程调用、文件读写都在 Host 半边（index.js）里，浏览器只跟同源的
 * /video-remake/* 打交道，所以不需要 remote、也不碰任何密钥或路径解析。
 *
 * 几个刻意的选择（照抄本 profile 里已跑通的插件做法）：
 * - React 从浏览器模块表取（require('react')），不引 CDN、不装第二份 React；
 * - 控件全部手写，不 require 任何 DSH client 包（那些包不在浏览器模块表里，引了会崩）；
 * - 配色只用已证实存在的主题令牌 --dsw-alias-*，浅色/深色自动跟随；
 * - 词典内联在这里：locale/*.json 是给插件管理器读的展示元数据，浏览器侧拿不到。
 */
window.__ModuleLoader__.load({
  id: '@local/video-remake',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useRef = React.useRef
    const useCallback = React.useCallback

    /** 全局唯一的 locale 命名空间；同一个 (ns, locale) 重复注册会抛错。 */
    const NS = 'videoRemake'
    /** Host 半边挂载的所有接口都在这个前缀下。 */
    const API_BASE = '/video-remake'
    /** 任务状态轮询间隔。 */
    const POLL_MS = 2500

    const DICT_ZH = {
      panel: '视频拆解与复刻',
      subtitle: '拆参考视频的形式，用自己的文案出片',
      tabBreakdown: '拆解参考视频',
      tabRemake: '生成复刻视频',
      workspace: '工作区',
      videoLabel: '参考视频',
      videoHint: '选一个，或直接粘贴工作区内的相对路径',
      uploadLabel: '上传源视频',
      chooseFile: '选择视频文件',
      uploadHint: '也可以把文件直接拖到这里',
      uploadAuto: '上传完成后自动开始拆解',
      uploading: '上传中',
      uploadDone: '已上传',
      uploadFailed: '上传失败',
      uploadTooBig: '文件超过上限',
      linkLabel: '或者粘贴视频链接',
      linkHint: 'B 站这类免登录就能抓；抖音/小红书常常要登录 cookies；微信视频号抓不到，请改用上传。',
      fetch: '下载并拆解',
      cookiesOff: '工作区里没有 cookies.txt —— 需要登录的平台会抓不动。',
      cookiesOn: '已检测到工作区的 cookies.txt，下载会自动带上登录态。',
      nextNote: '下载完成，已自动接着拆解',
      start: '开始拆解',
      running: '进行中',
      done: '已完成',
      failed: '失败',
      canceled: '已结束',
      stop: '结束',
      stopping: '正在结束…',
      stopHint: '会连同 ffmpeg 子进程一起终止；已经产出的文件保留在磁盘上',
      log: '运行日志',
      outputs: '产物',
      noOutputs: '还没有产物',
      open: '打开',
      reveal: '在文件夹中显示',
      transcript: '口播转写',
      report: '拆解报告',
      contactSheet: '抽帧联系表',
      shots: '关键帧',
      scriptLabel: '你的文案',
      scriptHint: '一行一段，一段对应一个镜头',
      scriptFileLabel: '或指定文案文件（工作区内相对路径）',
      mediaLabel: '素材目录',
      mediaHint: '目录里的图片/视频按文件名顺序循环使用',
      mediaUploadLabel: '上传素材',
      chooseMedia: '选择图片 / 视频（可多选）',
      mediaDropHint: '也可以把文件拖到这里',
      mediaUploading: '上传中',
      mediaUploaded: '已上传素材',
      mediaPick: '从下面选一个目录，或直接粘贴相对路径',
      mediaEmpty: '工作区里暂时没有含图片/视频的目录，先用上面的按钮传素材。',
      noMediaWarn: '没有指定素材目录 —— 会生成「纯色底 + 字幕」，画面接近黑色。这不是渲染故障，是素材没进来。',
      ratioLabel: '画幅',
      voiceLabel: '音色',
      rateLabel: '语速',
      outLabel: '输出文件名',
      outHint: '可留空，默认 remake-<时间戳>.mp4',
      render: '生成复刻视频',
      preview: '成片预览',
      emptyBreakdown: '还没有拆解任务。选一个参考视频，点「开始拆解」。',
      emptyRemake: '还没有合成任务。填好文案，点「生成复刻视频」。',
      noVideos: '工作区里没找到音视频文件，请手动粘贴路径。',
      needVideo: '先选一个参考视频。',
      needScript: '至少要有文案：粘文案正文，或给一个文案文件路径。',
      jobOf: '任务',
    }

    const DICT_EN = {
      panel: 'Video breakdown and remake',
      subtitle: 'Break down a reference video, then render with your own script',
      tabBreakdown: 'Break down',
      tabRemake: 'Render remake',
      workspace: 'Workspace',
      videoLabel: 'Reference video',
      videoHint: 'Pick one, or paste a workspace-relative path',
      uploadLabel: 'Upload a source video',
      chooseFile: 'Choose a video file',
      uploadHint: 'You can also drop a file here',
      uploadAuto: 'Breakdown starts automatically after upload',
      uploading: 'Uploading',
      uploadDone: 'Uploaded',
      uploadFailed: 'Upload failed',
      uploadTooBig: 'File exceeds the limit of',
      linkLabel: 'Or paste a video link',
      linkHint: 'Sites that need no login (such as Bilibili) work directly; Douyin and Xiaohongshu usually need login cookies; WeChat Channels cannot be fetched - upload the file instead.',
      fetch: 'Download and break down',
      cookiesOff: 'No cookies.txt in the workspace - sites that require login will fail.',
      cookiesOn: 'Found cookies.txt in the workspace; downloads will carry your login.',
      nextNote: 'Download finished, breakdown started automatically',
      start: 'Start breakdown',
      running: 'running',
      done: 'done',
      failed: 'failed',
      canceled: 'stopped',
      stop: 'Stop',
      stopping: 'Stopping…',
      stopHint: 'Terminates the ffmpeg child processes too; files already produced stay on disk',
      log: 'Log',
      outputs: 'Outputs',
      noOutputs: 'No outputs yet',
      open: 'Open',
      reveal: 'Show in folder',
      transcript: 'Transcript',
      report: 'Report',
      contactSheet: 'Contact sheet',
      shots: 'Key frames',
      scriptLabel: 'Your script',
      scriptHint: 'One line per shot',
      scriptFileLabel: 'Or a script file (workspace-relative path)',
      mediaLabel: 'Media folder',
      mediaHint: 'Images and videos in the folder are cycled in filename order',
      mediaUploadLabel: 'Upload material',
      chooseMedia: 'Choose images / videos (multiple)',
      mediaDropHint: 'You can also drop files here',
      mediaUploading: 'Uploading',
      mediaUploaded: 'Uploaded material',
      mediaPick: 'Pick a folder below, or paste a relative path',
      mediaEmpty: 'No folder with images or videos found yet - upload some material with the button above.',
      noMediaWarn: 'No media folder set - the render will be a solid backdrop with captions, which looks almost black. That is not a render failure; the material simply was not included.',
      ratioLabel: 'Aspect ratio',
      voiceLabel: 'Voice',
      rateLabel: 'Rate',
      outLabel: 'Output file name',
      outHint: 'Optional, defaults to remake-<timestamp>.mp4',
      render: 'Render remake',
      preview: 'Preview',
      emptyBreakdown: 'No breakdown yet. Pick a reference video and press Start breakdown.',
      emptyRemake: 'No render yet. Fill in a script and press Render remake.',
      noVideos: 'No media files found in the workspace; paste a path instead.',
      needVideo: 'Pick a reference video first.',
      needScript: 'A script is required: paste text or give a script file path.',
      jobOf: 'Job',
    }

    /* ---------------------------------------------------------------- *
     * 样式：只用已证实存在的主题令牌，深浅色自动跟随
     * ---------------------------------------------------------------- */

    const CSS = `
.vr-root{height:100%;overflow:auto;padding:20px 22px 40px;box-sizing:border-box;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
  font-size:13px;line-height:1.6}
.vr-head h2{margin:0 0 4px;font-size:17px;font-weight:600}
.vr-head p{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}
.vr-ws{margin-top:6px;color:var(--dsw-alias-label-secondary);font-size:11px;
  font-family:ui-monospace,Consolas,monospace;word-break:break-all}
.vr-tabs{display:flex;gap:6px;margin:16px 0 14px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.vr-tab{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);
  padding:7px 12px;font-size:13px;cursor:pointer;border-bottom:2px solid transparent;border-radius:6px 6px 0 0}
.vr-tab:hover{background:var(--dsw-alias-bg-layer-1)}
.vr-tab[data-on="1"]{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.vr-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);
  border-radius:10px;padding:14px 16px;margin-bottom:14px}
.vr-card>h3{margin:0 0 10px;font-size:13px;font-weight:600}
.vr-field{margin-bottom:12px}
.vr-field>label{display:block;font-size:12px;margin-bottom:5px;color:var(--dsw-alias-label-primary)}
.vr-hint{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:4px}
.vr-in,.vr-ta,.vr-sel{width:100%;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);
  border-radius:7px;padding:7px 9px;font-size:12.5px;font-family:inherit;outline:none}
.vr-in:focus,.vr-ta:focus,.vr-sel:focus{border-color:var(--dsw-alias-brand-primary)}
.vr-ta{min-height:110px;resize:vertical;font-family:ui-monospace,Consolas,monospace;line-height:1.7}
.vr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.vr-drop{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px;
  border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.vr-drop-on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-overlay)}
.vr-inline{display:flex;gap:8px;align-items:center}
.vr-inline .vr-in{flex:1;min-width:0}
.vr-bar{height:4px;border-radius:3px;background:var(--dsw-alias-bg-layer-2);
  overflow:hidden;margin:-6px 0 12px}
.vr-bar>i{display:block;height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s}
.vr-sep{display:flex;align-items:center;gap:10px;margin:2px 0 12px;
  color:var(--dsw-alias-label-secondary);font-size:11px}
.vr-sep:before,.vr-sep:after{content:'';flex:1;height:1px;background:var(--dsw-alias-border-l1)}
.vr-note{margin-top:8px;padding:8px 10px;border-radius:8px;font-size:11.5px;line-height:1.6;
  background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-label-primary)}
.vr-btn{appearance:none;border:1px solid transparent;border-radius:7px;padding:7px 14px;
  font-size:12.5px;font-weight:600;cursor:pointer;
  background:var(--dsw-alias-brand-primary);color:#fff}
.vr-btn:hover{filter:brightness(1.08)}
.vr-btn[disabled]{opacity:.5;cursor:not-allowed;filter:none}
.vr-btn2{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);font-weight:500}
.vr-actions{display:flex;align-items:center;gap:10px;margin-top:4px}
.vr-dot{font-size:11px;padding:1px 8px;border-radius:20px;border:1px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary)}
.vr-dot[data-s="running"]{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.vr-dot[data-s="done"]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.vr-dot[data-s="failed"]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.vr-log{margin:10px 0 0;padding:9px 11px;max-height:210px;overflow:auto;border-radius:8px;
  background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);
  font-family:ui-monospace,Consolas,monospace;font-size:11.5px;line-height:1.55;
  white-space:pre-wrap;word-break:break-all;color:var(--dsw-alias-label-secondary)}
.vr-out{display:flex;align-items:center;gap:8px;padding:5px 0;border-top:1px solid var(--dsw-alias-border-l1);font-size:12px}
.vr-out:first-of-type{border-top:0}
.vr-out code{flex:1;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;
  color:var(--dsw-alias-label-primary);word-break:break-all}
.vr-out span{color:var(--dsw-alias-label-secondary);font-size:11px}
.vr-link{background:none;border:0;padding:0;color:var(--dsw-alias-brand-primary);
  cursor:pointer;font-size:11.5px;text-decoration:underline}
.vr-pre{margin:8px 0 0;padding:10px 12px;max-height:260px;overflow:auto;border-radius:8px;
  background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);
  font-family:ui-monospace,Consolas,monospace;font-size:11.5px;white-space:pre-wrap;word-break:break-word}
.vr-sheet{display:block;width:100%;max-width:520px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l1);margin-top:8px}
.vr-thumbs{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.vr-thumbs img{width:78px;height:78px;object-fit:cover;border-radius:6px;
  border:1px solid var(--dsw-alias-border-l1)}
.vr-video{display:block;width:100%;max-width:360px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l1);margin-top:8px;background:#000}
.vr-err{margin:0 0 12px;padding:8px 11px;border-radius:8px;font-size:12px;
  color:var(--dsw-alias-state-error-primary);border:1px solid var(--dsw-alias-state-error-primary)}
.vr-empty{color:var(--dsw-alias-label-secondary);font-size:12px;padding:6px 0}
`

    /* ---------------------------------------------------------------- *
     * 小组件
     * ---------------------------------------------------------------- */

    function StatusDot({ status, t }) {
      const label = status === 'running' ? t('running')
        : status === 'done' ? t('done')
          : status === 'failed' ? t('failed')
            : status === 'canceled' ? t('canceled')
              : status
      return h('span', { className: 'vr-dot', 'data-s': status }, label)
    }

    function LogBox({ lines }) {
      const ref = useRef(null)
      useEffect(() => {
        const el = ref.current
        if (el) el.scrollTop = el.scrollHeight
      }, [lines && lines.length])
      const text = (lines && lines.length) ? lines.join('\n') : '…'
      return h('pre', { className: 'vr-log', ref }, text)
    }

    function OutputRow({ item, api, t }) {
      const url = `${api}/file?path=${encodeURIComponent(item.path)}`
      const reveal = () => {
        fetch(`${api}/reveal`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: item.path }),
        }).catch(() => {})
      }
      return h('div', { className: 'vr-out' },
        h('code', null, item.path),
        h('span', null, `${Math.max(1, Math.round(item.size / 1024))} KB`),
        h('a', { className: 'vr-link', href: url, target: '_blank', rel: 'noreferrer' }, t('open')),
        h('button', { className: 'vr-link', type: 'button', onClick: reveal }, t('reveal')),
      )
    }

    /** 拆解结果：转写正文 + 联系表 + 关键帧。 */
    function BreakdownResult({ job, api, t }) {
      const outputs = job.outputs || []
      const transcript = outputs.find((o) => o.name === 'transcript.md')
      const sheet = outputs.find((o) => o.name === 'contact_sheet.jpg')
      const shots = outputs.filter((o) => /^shot_.*\.(jpg|jpeg|png)$/i.test(o.name))
      const [text, setText] = useState('')

      useEffect(() => {
        if (!transcript) { setText(''); return }
        let alive = true
        fetch(`${api}/file?path=${encodeURIComponent(transcript.path)}`)
          .then((r) => r.text())
          .then((v) => { if (alive) setText(v) })
          .catch(() => {})
        return () => { alive = false }
      }, [transcript && transcript.path, api])

      return h('div', null,
        transcript ? h('div', { className: 'vr-field' },
          h('label', null, t('transcript')),
          h('pre', { className: 'vr-pre' }, text || '…'),
        ) : null,
        sheet ? h('div', { className: 'vr-field' },
          h('label', null, t('contactSheet')),
          h('img', {
            className: 'vr-sheet',
            src: `${api}/file?path=${encodeURIComponent(sheet.path)}`,
            alt: t('contactSheet'),
          }),
        ) : null,
        shots.length ? h('div', { className: 'vr-field' },
          h('label', null, `${t('shots')}（${shots.length}）`),
          h('div', { className: 'vr-thumbs' },
            ...shots.map((s) => h('a', {
              key: s.path,
              href: `${api}/file?path=${encodeURIComponent(s.path)}`,
              target: '_blank',
              rel: 'noreferrer',
            }, h('img', { src: `${api}/file?path=${encodeURIComponent(s.path)}`, alt: s.name }))),
          ),
        ) : null,
      )
    }

    /** 复刻结果：成片预览。 */
    function RemakeResult({ job, api, t }) {
      const outputs = job.outputs || []
      const video = outputs.find((o) => o.ext === '.mp4')
      if (!video) return h('div', { className: 'vr-empty' }, t('noOutputs'))
      return h('div', { className: 'vr-field' },
        h('label', null, t('preview')),
        h('video', {
          className: 'vr-video',
          controls: true,
          preload: 'metadata',
          src: `${api}/file?path=${encodeURIComponent(video.path)}`,
        }),
      )
    }

    /* ---------------------------------------------------------------- *
     * 主面板
     * ---------------------------------------------------------------- */

    function RemakePage(props) {
      const api = props && props.apiBase ? props.apiBase : API_BASE
      const t = (key) => {
        if (props && typeof props.t === 'function') {
          try {
            const v = props.t(key)
            if (v) return v
          } catch { /* 落到内置词典 */ }
        }
        return DICT_ZH[key] ?? key
      }

      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [tab, setTab] = useState('breakdown')
      const [video, setVideo] = useState('')
      const [job, setJob] = useState(null)
      const [uploadPct, setUploadPct] = useState(null)
      const [uploadMsg, setUploadMsg] = useState('')
      const [dragOver, setDragOver] = useState(false)
      const [link, setLink] = useState('')
      const [stopping, setStopping] = useState(false)
      const fileRef = useRef(null)

      const [scriptText, setScriptText] = useState('')
      const [scriptPath, setScriptPath] = useState('')
      const [media, setMedia] = useState('')
      const [mediaPct, setMediaPct] = useState(null)
      const [mediaMsg, setMediaMsg] = useState('')
      const [mediaDrag, setMediaDrag] = useState(false)
      const mediaRef = useRef(null)
      const [ratio, setRatio] = useState('9:16')
      const [voice, setVoice] = useState('zh-CN-XiaoxiaoNeural')
      const [rate, setRate] = useState('+8%')
      const [outName, setOutName] = useState('')

      const refresh = useCallback(() => {
        fetch(`${api}/state`)
          .then((r) => r.json())
          .then((v) => setState(v))
          .catch((e) => setError(String((e && e.message) || e)))
      }, [api])

      useEffect(() => { refresh() }, [refresh])

      // 只在任务仍在跑时轮询；依赖收窄到 id + status，避免每次日志更新都重建定时器
      const jobId = job && job.id
      const jobStatus = job && job.status
      useEffect(() => {
        if (!jobId || jobStatus !== 'running') return undefined
        const timer = setInterval(() => {
          fetch(`${api}/job?id=${encodeURIComponent(jobId)}`)
            .then((r) => r.json())
            .then((v) => { if (v && !v.error) setJob(v) })
            .catch(() => {})
        }, POLL_MS)
        return () => clearInterval(timer)
      }, [jobId, jobStatus, api])

      const watch = useCallback((id) => {
        fetch(`${api}/job?id=${encodeURIComponent(id)}`)
          .then((r) => r.json())
          .then((v) => { if (v && !v.error) setJob(v) })
          .catch(() => setJob({ id, status: 'running', log: [], outputs: [] }))
      }, [api])

      // 抓取任务下载完会挂一个 nextJobId：自动跟到接上的拆解任务，不用再点一次
      const nextJobId = job && job.nextJobId
      const jobDone = !!job && job.status === 'done'
      useEffect(() => {
        if (!jobDone || !nextJobId) return undefined
        const timer = setTimeout(() => watch(nextJobId), 1200)
        return () => clearTimeout(timer)
      }, [jobDone, nextJobId, watch])

      const post = useCallback(async (path, body) => {
        setError('')
        try {
          const r = await fetch(`${api}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          const data = await r.json()
          if (!r.ok || data.error) { setError(data.error || `HTTP ${r.status}`); return null }
          return data
        } catch (e) {
          setError(String((e && e.message) || e))
          return null
        }
      }, [api])

      const startBreakdown = useCallback(async () => {
        if (!video.trim()) { setError(t('needVideo')); return }
        setJob(null)
        const data = await post('/breakdown', { video: video.trim() })
        if (data) watch(data.jobId)
      }, [video, post, watch, t])

      /** 上传：用 XHR 才有进度条（fetch 拿不到上传进度），请求体就是文件本身，Host 边收边落盘。 */
      const doUpload = useCallback((file) => {
        if (!file) return
        const max = (state && state.maxUploadBytes) || 524288000
        if (file.size > max) {
          setError(`${t('uploadTooBig')} ${Math.round(max / 1048576)}MB`)
          return
        }
        setError('')
        setJob(null)
        setUploadMsg(file.name)
        setUploadPct(0)
        const xhr = new XMLHttpRequest()
        xhr.open('POST', `${api}/upload?name=${encodeURIComponent(file.name)}`)
        xhr.setRequestHeader('content-type', 'application/octet-stream')
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) setUploadPct(Math.round((e.loaded / e.total) * 100))
        }
        xhr.onload = () => {
          setUploadPct(null)
          let data = null
          try { data = JSON.parse(xhr.responseText) } catch { /* 非 JSON */ }
          if (xhr.status !== 200 || !data || data.error) {
            setError((data && data.error) || `HTTP ${xhr.status}`)
            setUploadMsg('')
            return
          }
          setUploadMsg(`${t('uploadDone')}：${data.path}`)
          setVideo(data.path)
          refresh()
          // 上传完直接接拆解，省一次点击
          post('/breakdown', { video: data.path }).then((d) => { if (d) watch(d.jobId) })
        }
        xhr.onerror = () => { setUploadPct(null); setUploadMsg(''); setError(t('uploadFailed')) }
        xhr.send(file)
      }, [api, state, post, watch, refresh, t])

      const startFetch = useCallback(async () => {
        if (!link.trim()) return
        setError('')
        setJob(null)
        const data = await post('/fetch', { url: link.trim() })
        if (data) watch(data.jobId)
      }, [link, post, watch])

      /** 上传合成素材：可多选，逐个传到 media/，传完自动把「素材目录」填成 media。 */
      const doUploadMaterials = useCallback(async (files) => {
        const list = Array.from(files || [])
        if (!list.length) return
        const max = (state && state.maxUploadBytes) || 524288000
        setError('')
        setMediaMsg('')
        let done = 0
        let failed = 0
        for (let i = 0; i < list.length; i += 1) {
          const f = list[i]
          setMediaPct(Math.round((i / list.length) * 100))
          if (f.size > max) {
            failed += 1
            setError(`${f.name}：${t('uploadTooBig')} ${Math.round(max / 1048576)}MB`)
            continue
          }
          try {
            const res = await fetch(`${api}/upload?dir=media&name=${encodeURIComponent(f.name)}`, {
              method: 'POST',
              headers: { 'content-type': 'application/octet-stream' },
              body: f,
            })
            const data = await res.json().catch(() => null)
            if (res.ok && data && data.ok) done += 1
            else { failed += 1; setError((data && data.error) || `HTTP ${res.status}`) }
          } catch (e) {
            failed += 1
            setError(String((e && e.message) || e))
          }
        }
        setMediaPct(null)
        setMediaMsg(`${t('mediaUploaded')} ${done} 个${failed ? `，失败 ${failed} 个` : ''}`)
        if (done) {
          const dir = (state && state.mediaDir) || 'media'
          setMedia(dir)
          refresh()
        }
      }, [api, state, refresh, t])

      /** 结束正在跑的任务：杀掉子进程树，然后刷新任务视图。 */
      const stopJob = useCallback(async () => {
        if (!job) return
        setStopping(true)
        try {
          await post('/cancel', { jobId: job.id })
        } finally {
          setStopping(false)
          watch(job.id)
        }
      }, [job, post, watch])

      const startRemake = useCallback(async () => {
        if (!scriptText.trim() && !scriptPath.trim()) { setError(t('needScript')); return }
        setJob(null)
        const data = await post('/remake', {
          scriptText: scriptText.trim() ? scriptText : undefined,
          scriptPath: !scriptText.trim() && scriptPath.trim() ? scriptPath.trim() : undefined,
          media: media.trim() || undefined,
          ratio, voice, rate,
          outName: outName.trim() || undefined,
        })
        if (data) watch(data.jobId)
      }, [scriptText, scriptPath, media, ratio, voice, rate, outName, post, watch, t])

      const videos = (state && state.videos) || []
      const busy = !!job && job.status === 'running'

      const header = h('div', { className: 'vr-head' },
        h('h2', null, t('panel')),
        h('p', null, t('subtitle')),
        state && state.workspace ? h('div', { className: 'vr-ws' }, `${t('workspace')}: ${state.workspace}`) : null,
      )

      const tabs = h('div', { className: 'vr-tabs' },
        h('button', {
          className: 'vr-tab', type: 'button', 'data-on': tab === 'breakdown' ? '1' : '0',
          onClick: () => { setTab('breakdown'); setJob(null); setError('') },
        }, t('tabBreakdown')),
        h('button', {
          className: 'vr-tab', type: 'button', 'data-on': tab === 'remake' ? '1' : '0',
          onClick: () => { setTab('remake'); setJob(null); setError('') },
        }, t('tabRemake')),
      )

      const breakdownPanel = h('div', null,
        h('div', { className: 'vr-card' },
          h('h3', null, t('tabBreakdown')),

          // ── 入口一：上传本地文件 ──
          h('div', { className: 'vr-field' },
            h('label', null, t('uploadLabel')),
            h('div', {
              className: 'vr-drop' + (dragOver ? ' vr-drop-on' : ''),
              onDragOver: (e) => { e.preventDefault(); setDragOver(true) },
              onDragLeave: () => setDragOver(false),
              onDrop: (e) => {
                e.preventDefault()
                setDragOver(false)
                const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]
                if (f) doUpload(f)
              },
            },
              h('input', {
                ref: fileRef,
                type: 'file',
                accept: 'video/*,audio/*',
                style: { display: 'none' },
                onChange: (e) => {
                  const f = e.target.files && e.target.files[0]
                  if (f) doUpload(f)
                  e.target.value = ''
                },
              }),
              h('button', {
                className: 'vr-btn vr-btn2', type: 'button',
                disabled: uploadPct !== null,
                onClick: () => { const el = fileRef.current; if (el) el.click() },
              }, t('chooseFile')),
              h('span', { className: 'vr-hint' },
                uploadPct !== null
                  ? `${t('uploading')} ${uploadPct}%`
                  : (uploadMsg || t('uploadHint'))),
            ),
            uploadPct !== null ? h('div', { className: 'vr-bar' }, h('i', { style: { width: uploadPct + '%' } })) : null,
            h('div', { className: 'vr-hint' },
              `≤ ${Math.round(((state && state.maxUploadBytes) || 524288000) / 1048576)}MB · ${t('uploadAuto')}`),
          ),

          // ── 入口二：粘贴链接抓取 ──
          h('div', { className: 'vr-field' },
            h('label', null, t('linkLabel')),
            h('div', { className: 'vr-inline' },
              h('input', {
                className: 'vr-in', value: link,
                placeholder: 'https://www.bilibili.com/video/...',
                onChange: (e) => setLink(e.target.value),
              }),
              h('button', {
                className: 'vr-btn', type: 'button',
                disabled: busy || !link.trim(),
                onClick: startFetch,
              }, t('fetch')),
            ),
            state ? h('div', { className: 'vr-hint' }, state.hasCookies ? t('cookiesOn') : t('cookiesOff')) : null,
            h('div', { className: 'vr-hint' }, t('linkHint')),
          ),

          h('div', { className: 'vr-sep' }, '或选工作区里已有的'),

          h('div', { className: 'vr-field' },
            h('label', null, t('videoLabel')),
            h('input', {
              className: 'vr-in', list: 'vr-videos', value: video,
              placeholder: '例如 test_out/demo.mp4',
              onChange: (e) => setVideo(e.target.value),
            }),
            h('datalist', { id: 'vr-videos' },
              ...videos.map((v) => h('option', { key: v.path, value: v.path }, `${v.name} · ${Math.round(v.size / 1048576 * 10) / 10}MB`)),
            ),
            h('div', { className: 'vr-hint' }, videos.length ? t('videoHint') : t('noVideos')),
          ),
          h('div', { className: 'vr-actions' },
            h('button', { className: 'vr-btn', type: 'button', disabled: busy, onClick: startBreakdown }, t('start')),
            job ? h(StatusDot, { status: job.status, t }) : null,
            job ? h('span', { className: 'vr-hint' }, `${t('jobOf')} ${job.id} · ${(job.elapsed || 0).toFixed(0)}s`) : null,
            job && job.status === 'running'
              ? h('button', {
                className: 'vr-btn vr-btn2', type: 'button',
                disabled: stopping, title: t('stopHint'), onClick: stopJob,
              }, stopping ? t('stopping') : t('stop'))
              : null,
          ),
        ),
        job ? h('div', { className: 'vr-card' },
          h('h3', null, t('log')),
          job.summary ? h('div', { className: 'vr-hint' }, job.summary) : null,
          job.nextJobId ? h('div', { className: 'vr-hint' }, `${t('nextNote')}（${job.nextJobId}）`) : null,
          h(LogBox, { lines: job.log }),
          job.status === 'done' ? h(BreakdownResult, { job, api, t }) : null,
          h('div', { className: 'vr-field', style: { marginTop: '12px' } },
            h('label', null, t('outputs')),
            (job.outputs && job.outputs.length)
              ? h('div', null, ...job.outputs.map((o) => h(OutputRow, { key: o.path, item: o, api, t })))
              : h('div', { className: 'vr-empty' }, t('noOutputs')),
          ),
        ) : h('div', { className: 'vr-card' }, h('div', { className: 'vr-empty' }, t('emptyBreakdown'))),
      )

      const remakePanel = h('div', null,
        h('div', { className: 'vr-card' },
          h('h3', null, t('tabRemake')),
          h('div', { className: 'vr-field' },
            h('label', null, t('scriptLabel')),
            h('textarea', {
              className: 'vr-ta', value: scriptText,
              placeholder: '很多人做短视频，卡在第一步。\n其实最快的路子，是先找到一个已经跑通的爆款形式。',
              onChange: (e) => setScriptText(e.target.value),
            }),
            h('div', { className: 'vr-hint' }, t('scriptHint')),
          ),
          h('div', { className: 'vr-field' },
            h('label', null, t('scriptFileLabel')),
            h('input', {
              className: 'vr-in', value: scriptPath,
              onChange: (e) => setScriptPath(e.target.value),
            }),
          ),
          // ── 素材：先上传，再指定目录（之前只能手打路径，等于没法用）──
          h('div', { className: 'vr-field' },
            h('label', null, t('mediaUploadLabel')),
            h('div', {
              className: 'vr-drop' + (mediaDrag ? ' vr-drop-on' : ''),
              onDragOver: (e) => { e.preventDefault(); setMediaDrag(true) },
              onDragLeave: () => setMediaDrag(false),
              onDrop: (e) => {
                e.preventDefault()
                setMediaDrag(false)
                if (e.dataTransfer && e.dataTransfer.files) doUploadMaterials(e.dataTransfer.files)
              },
            },
              h('input', {
                ref: mediaRef,
                type: 'file',
                multiple: true,
                accept: 'image/*,video/*',
                style: { display: 'none' },
                onChange: (e) => { doUploadMaterials(e.target.files); e.target.value = '' },
              }),
              h('button', {
                className: 'vr-btn vr-btn2', type: 'button',
                disabled: mediaPct !== null,
                onClick: () => { const el = mediaRef.current; if (el) el.click() },
              }, t('chooseMedia')),
              h('span', { className: 'vr-hint' },
                mediaPct !== null
                  ? `${t('mediaUploading')} ${mediaPct}%`
                  : (mediaMsg || t('mediaDropHint'))),
            ),
            mediaPct !== null ? h('div', { className: 'vr-bar' }, h('i', { style: { width: mediaPct + '%' } })) : null,
          ),

          h('div', { className: 'vr-field' },
            h('label', null, t('mediaLabel')),
            h('input', {
              className: 'vr-in', list: 'vr-media-dirs', value: media,
              // 占位文字刻意不写成真实路径：上一版写成 test_out/media，看着像已经填好了，实际是空的
              placeholder: '例如 media',
              onChange: (e) => setMedia(e.target.value),
            }),
            h('datalist', { id: 'vr-media-dirs' },
              ...(((state && state.mediaDirs) || []).map((d) =>
                h('option', { key: d.path, value: d.path }, `${d.count} 个文件`))),
            ),
            h('div', { className: 'vr-hint' },
              ((state && state.mediaDirs) || []).length ? t('mediaPick') : t('mediaEmpty')),
            !media.trim() ? h('div', { className: 'vr-note' }, t('noMediaWarn')) : null,
          ),
          h('div', { className: 'vr-grid' },
            h('div', { className: 'vr-field' },
              h('label', null, t('ratioLabel')),
              h('select', { className: 'vr-sel', value: ratio, onChange: (e) => setRatio(e.target.value) },
                ...['9:16', '16:9', '1:1', '4:3', '3:4'].map((r) => h('option', { key: r, value: r }, r)),
              ),
            ),
            h('div', { className: 'vr-field' },
              h('label', null, t('voiceLabel')),
              h('select', { className: 'vr-sel', value: voice, onChange: (e) => setVoice(e.target.value) },
                ...[
                  ['zh-CN-XiaoxiaoNeural', '晓晓 · 女'],
                  ['zh-CN-XiaoyiNeural', '晓伊 · 女'],
                  ['zh-CN-YunxiNeural', '云希 · 男'],
                  ['zh-CN-YunjianNeural', '云健 · 男'],
                  ['zh-CN-YunyangNeural', '云扬 · 男'],
                  ['zh-CN-liaoning-XiaobeiNeural', '晓北 · 东北'],
                ].map(([v, label]) => h('option', { key: v, value: v }, label)),
              ),
            ),
            h('div', { className: 'vr-field' },
              h('label', null, t('rateLabel')),
              h('input', { className: 'vr-in', value: rate, onChange: (e) => setRate(e.target.value) }),
            ),
            h('div', { className: 'vr-field' },
              h('label', null, t('outLabel')),
              h('input', {
                className: 'vr-in', value: outName,
                onChange: (e) => setOutName(e.target.value),
              }),
              h('div', { className: 'vr-hint' }, t('outHint')),
            ),
          ),
          h('div', { className: 'vr-actions' },
            h('button', { className: 'vr-btn', type: 'button', disabled: busy, onClick: startRemake }, t('render')),
            job ? h(StatusDot, { status: job.status, t }) : null,
            job ? h('span', { className: 'vr-hint' }, `${t('jobOf')} ${job.id} · ${(job.elapsed || 0).toFixed(0)}s`) : null,
            job && job.status === 'running'
              ? h('button', {
                className: 'vr-btn vr-btn2', type: 'button',
                disabled: stopping, title: t('stopHint'), onClick: stopJob,
              }, stopping ? t('stopping') : t('stop'))
              : null,
          ),
        ),
        job ? h('div', { className: 'vr-card' },
          h('h3', null, t('log')),
          job.summary ? h('div', { className: 'vr-hint' }, job.summary) : null,
          h(LogBox, { lines: job.log }),
          job.status === 'done' ? h(RemakeResult, { job, api, t }) : null,
          h('div', { className: 'vr-field', style: { marginTop: '12px' } },
            h('label', null, t('outputs')),
            (job.outputs && job.outputs.length)
              ? h('div', null, ...job.outputs.map((o) => h(OutputRow, { key: o.path, item: o, api, t })))
              : h('div', { className: 'vr-empty' }, t('noOutputs')),
          ),
        ) : h('div', { className: 'vr-card' }, h('div', { className: 'vr-empty' }, t('emptyRemake'))),
      )

      return h('div', { className: 'vr-root' },
        h('style', null, CSS),
        header,
        tabs,
        error ? h('div', { className: 'vr-err' }, error) : null,
        tab === 'breakdown' ? breakdownPanel : remakePanel,
      )
    }

    /** 侧边栏图标：与 icon.svg 同源的胶片 + 播放三角 + 拆解虚线。 */
    function RemakeIcon() {
      return h('svg', {
        viewBox: '0 0 64 64', width: 22, height: 22, 'aria-hidden': true,
        style: { display: 'block' },
      },
        h('rect', { x: 5, y: 10, width: 12, height: 44, rx: 3, fill: 'currentColor', opacity: 0.35 }),
        h('path', { d: 'M23 17h28a3 3 0 0 1 3 3v24a3 3 0 0 1-3 3H23z', fill: 'currentColor', opacity: 0.85 }),
        h('path', { d: 'M34 25l13 7-13 7z', fill: 'var(--dsw-alias-bg-base)' }),
        h('path', { d: 'M20 10l-4 44', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeDasharray: '5 5', opacity: 0.9 }),
      )
    }

    /* ---------------------------------------------------------------- *
     * 插件入口
     * ---------------------------------------------------------------- */

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // 词典内联注册；同一个 (ns, locale) 重复注册会抛错，所以只在 effect 里注册一次
        ctx.effect(
          () => ctx.locale.register(NS, { zh: DICT_ZH, en: DICT_EN }),
          'video-remake: dictionaries'
        )
        const t = ctx.locale.bind(NS)

        // 中央面板：key 唯一必填；inject 的返回值会进组件 props
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: 'video-remake',
              locale: NS,
              inject: () => ({ apiBase: API_BASE, t }),
            },
            RemakePage
          )
        )

        // 侧边栏条目：id 必须等于 main 的 key，侧边栏据此选中面板
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: 'video-remake',
              order: 12,
              label: () => t('panel'),
              locale: NS,
            },
            RemakeIcon
          )
        )
      },
    }
  },
})
