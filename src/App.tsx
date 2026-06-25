import { useMemo, useRef, useState } from 'react'
import { FFmpeg } from '@ffmpeg/ffmpeg'
import { fetchFile, toBlobURL } from '@ffmpeg/util'
import {
  CheckCircle2,
  ChevronDown,
  Download,
  FileVideo,
  Gauge,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Scissors,
  Settings2,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react'
import './App.css'

const TARGET_BYTES = 10 * 1024 * 1024
const TARGET_LABEL = '10 MB'

type Quality = 'balanced' | 'clear' | 'small'
type OutputMode = 'wechat' | 'under10m' | 'original'
type Status = 'idle' | 'loading' | 'converting' | 'done' | 'error'

type VideoMeta = {
  duration: number
  width: number
  height: number
}

type Result = {
  url: string
  size: number
  fileName: string
  attempt: Attempt
  note: string
}

type Attempt = {
  fps: number | '原帧率'
  width: number
  colors: number
  duration: number
  dither: 'bayer' | 'sierra2_4a'
  keepOriginalFrames?: boolean
}

type HistoryItem = {
  name: string
  size: number
  width: number
  fps: number | '原帧率'
}

const outputModeCopy: Record<OutputMode, { label: string; desc: string; tone: string }> = {
  wechat: { label: '微信群聊质感', desc: '保完整时长，自动平衡清晰和流畅', tone: '微信推荐' },
  under10m: { label: '限制 10M', desc: '自动压缩尺寸、帧率和颜色，适合发送', tone: '自动达标' },
  original: { label: '原清晰 GIF', desc: '不限制大小，保留原尺寸和原帧序列', tone: '不限大小' },
}

const qualityCopy: Record<Quality, { label: string; desc: string }> = {
  balanced: { label: '均衡', desc: '推荐，兼顾清晰度和体积' },
  clear: { label: '更清晰', desc: '适合产品展示或文字较多的视频' },
  small: { label: '更小', desc: '优先达标，适合聊天软件发送' },
}

function formatBytes(bytes: number) {
  if (!bytes) return '0 KB'
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--'
  const mins = Math.floor(seconds / 60)
  const secs = Math.round(seconds % 60)
  return mins ? `${mins}:${String(secs).padStart(2, '0')}` : `${secs} 秒`
}

function resultFileName(fileName: string, mode: OutputMode) {
  const base = fileName.replace(/\.[^/.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
  const suffix = mode === 'original' ? 'original-quality' : mode === 'wechat' ? 'wechat-quality' : 'under-10m'
  return `${base || 'converted'}-${suffix}.gif`
}

function extensionFor(fileName: string) {
  const match = fileName.toLowerCase().match(/\.([a-z0-9]+)$/)
  return match?.[1] || 'mp4'
}

function createAttempts(quality: Quality, duration: number): Attempt[] {
  const bases: Record<Quality, Omit<Attempt, 'duration'>[]> = {
    clear: [
      { fps: 15, width: 720, colors: 128, dither: 'sierra2_4a' },
      { fps: 12, width: 640, colors: 96, dither: 'sierra2_4a' },
      { fps: 10, width: 560, colors: 80, dither: 'bayer' },
      { fps: 8, width: 480, colors: 64, dither: 'bayer' },
    ],
    balanced: [
      { fps: 12, width: 640, colors: 96, dither: 'sierra2_4a' },
      { fps: 10, width: 560, colors: 80, dither: 'bayer' },
      { fps: 8, width: 480, colors: 64, dither: 'bayer' },
      { fps: 7, width: 420, colors: 48, dither: 'bayer' },
    ],
    small: [
      { fps: 10, width: 520, colors: 72, dither: 'bayer' },
      { fps: 8, width: 440, colors: 56, dither: 'bayer' },
      { fps: 7, width: 360, colors: 48, dither: 'bayer' },
      { fps: 6, width: 320, colors: 32, dither: 'bayer' },
    ],
  }

  const durationSteps = [duration, duration * 0.75, duration * 0.5, duration * 0.3]
  return durationSteps.flatMap((stepDuration) =>
    bases[quality].map((attempt) => ({
      ...attempt,
      duration: Math.max(1, Math.min(duration, Math.floor(stepDuration))),
    })),
  )
}

function createOriginalAttempt(meta: VideoMeta, duration: number): Attempt {
  return {
    fps: '原帧率',
    width: meta.width,
    colors: 256,
    duration,
    dither: 'sierra2_4a',
    keepOriginalFrames: true,
  }
}

function createWechatAttempts(meta: VideoMeta, duration: number): Attempt[] {
  const maxWechatWidth = Math.min(meta.width || 960, 960)
  const levels: Array<Omit<Attempt, 'duration'>> = [
    { fps: '原帧率', width: maxWechatWidth, colors: 256, dither: 'sierra2_4a', keepOriginalFrames: true },
    { fps: '原帧率', width: 840, colors: 224, dither: 'sierra2_4a', keepOriginalFrames: true },
    { fps: '原帧率', width: 720, colors: 192, dither: 'sierra2_4a', keepOriginalFrames: true },
    { fps: 18, width: 720, colors: 160, dither: 'sierra2_4a' },
    { fps: 15, width: 640, colors: 128, dither: 'sierra2_4a' },
    { fps: 12, width: 560, colors: 96, dither: 'bayer' },
  ]

  return levels
    .filter((level, index, allLevels) => level.width > 0 && level.width <= maxWechatWidth && allLevels.findIndex((item) => item.fps === level.fps && item.width === level.width && item.colors === level.colors) === index)
    .map((level) => ({ ...level, duration }))
}

async function readVideoMeta(file: File) {
  return new Promise<VideoMeta>((resolve, reject) => {
    const video = document.createElement('video')
    const url = URL.createObjectURL(file)
    video.preload = 'metadata'
    video.onloadedmetadata = () => {
      const meta = {
        duration: video.duration || 0,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
      }
      URL.revokeObjectURL(url)
      resolve(meta)
    }
    video.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('无法读取这个视频文件，请换一个常见格式的视频。'))
    }
    video.src = url
  })
}

function App() {
  const ffmpegRef = useRef(new FFmpeg())
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [meta, setMeta] = useState<VideoMeta | null>(null)
  const [outputMode, setOutputMode] = useState<OutputMode>('wechat')
  const [quality, setQuality] = useState<Quality>('balanced')
  const [maxSeconds, setMaxSeconds] = useState(12)
  const [startAt, setStartAt] = useState(0)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState(0)
  const [stage, setStage] = useState('等待选择视频')
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [isDragging, setIsDragging] = useState(false)

  const selectedDuration = useMemo(() => {
    const available = Math.max(1, (meta?.duration || maxSeconds) - startAt)
    return Math.max(1, Math.min(maxSeconds, available))
  }, [maxSeconds, meta?.duration, startAt])

  const canConvert = file && meta && status !== 'loading' && status !== 'converting'

  async function ensureFFmpeg() {
    const ffmpeg = ffmpegRef.current
    if (ffmpeg.loaded) return ffmpeg

    setStatus('loading')
    setStage('正在加载视频转换引擎，首次打开会稍慢')
    ffmpeg.on('progress', ({ progress: ffmpegProgress }) => {
      setProgress((current) => Math.max(current, Math.min(0.92, ffmpegProgress * 0.92)))
    })
    ffmpeg.on('log', ({ message }) => {
      if (message.includes('palettegen')) setStage('正在分析颜色')
      if (message.includes('frame=')) setStage('正在生成 GIF')
    })

    await ffmpeg.load({
      coreURL: await toBlobURL('/ffmpeg/ffmpeg-core.js', 'text/javascript'),
      wasmURL: await toBlobURL('/ffmpeg/ffmpeg-core.wasm', 'application/wasm'),
    })
    return ffmpeg
  }

  async function selectFile(nextFile?: File) {
    const picked = nextFile || fileInputRef.current?.files?.[0]
    if (!picked) return
    if (!picked.type.startsWith('video/')) {
      setError('请选择视频文件，比如 MP4、MOV、WebM。')
      setStatus('error')
      return
    }

    setError('')
    setResult((current) => {
      if (current) URL.revokeObjectURL(current.url)
      return null
    })
    setStatus('idle')
    setStage('已读取视频，准备转换')
    setProgress(0)
    setFile(picked)

    try {
      const nextMeta = await readVideoMeta(picked)
      setMeta(nextMeta)
      setMaxSeconds(Math.min(5, Math.max(1, Math.floor(nextMeta.duration || 5))))
      setStartAt(0)
    } catch (err) {
      setMeta(null)
      setStatus('error')
      setError(err instanceof Error ? err.message : '无法读取视频信息。请换一个浏览器能直接播放的视频。')
    }
  }

  async function cleanupFiles(names: string[]) {
    const ffmpeg = ffmpegRef.current
    await Promise.all(
      names.map(async (name) => {
        try {
          await ffmpeg.deleteFile(name)
        } catch {
          // The file may not exist after a failed attempt.
        }
      }),
    )
  }

  async function convert() {
    if (!file) return
    setError('')
    setResult((current) => {
      if (current) URL.revokeObjectURL(current.url)
      return null
    })
    setStatus('converting')
    setProgress(0.02)

    const inputName = `input.${extensionFor(file.name)}`
    const paletteName = 'palette.png'
    const outputName = 'output.gif'

    try {
      const ffmpeg = await ensureFFmpeg()
      setStatus('converting')
      setStage('正在写入视频文件')
      await cleanupFiles([inputName, paletteName, outputName])
      await ffmpeg.writeFile(inputName, await fetchFile(file))

      if (!meta) throw new Error('请先选择一个浏览器可以读取的视频。')

      const attempts = outputMode === 'original'
        ? [createOriginalAttempt(meta, selectedDuration)]
        : outputMode === 'wechat'
          ? createWechatAttempts(meta, selectedDuration)
          : createAttempts(quality, selectedDuration)
      let best: { bytes: Uint8Array; attempt: Attempt } | null = null

      for (let index = 0; index < attempts.length; index += 1) {
        const attempt = attempts[index]
        setStage(outputMode === 'original' || outputMode === 'wechat'
          ? `正在生成质感 GIF：${attempt.width}px / ${attempt.fps}`
          : `第 ${index + 1} 轮压缩：${attempt.width}px / ${attempt.fps}fps`)
        setProgress(Math.min(0.88, 0.08 + index / attempts.length))
        await cleanupFiles([paletteName, outputName])

        const videoFilter = attempt.keepOriginalFrames
          ? attempt.width !== meta.width ? `scale=${attempt.width}:-1:flags=lanczos` : null
          : `fps=${attempt.fps},scale=${attempt.width}:-1:flags=lanczos`
        const paletteFilter = videoFilter
          ? `${videoFilter},palettegen=max_colors=${attempt.colors}:stats_mode=diff`
          : `palettegen=max_colors=${attempt.colors}:stats_mode=diff`
        const gifFilter = videoFilter
          ? `${videoFilter}[x];[x][1:v]paletteuse=dither=${attempt.dither}:diff_mode=rectangle`
          : `[0:v][1:v]paletteuse=dither=${attempt.dither}:diff_mode=rectangle`
        await ffmpeg.exec([
          '-ss',
          String(startAt),
          '-t',
          String(attempt.duration),
          '-i',
          inputName,
          '-vf',
          paletteFilter,
          paletteName,
        ])

        await ffmpeg.exec([
          '-ss',
          String(startAt),
          '-t',
          String(attempt.duration),
          '-i',
          inputName,
          '-i',
          paletteName,
          '-lavfi',
          gifFilter,
          '-loop',
          '0',
          outputName,
        ])

        const bytes = (await ffmpeg.readFile(outputName)) as Uint8Array
        best = !best || bytes.byteLength < best.bytes.byteLength ? { bytes, attempt } : best
        if (outputMode === 'original' || bytes.byteLength <= TARGET_BYTES) {
          best = { bytes, attempt }
          break
        }
      }

      if (!best) throw new Error('转换失败，请换一个更短的视频再试。')
      if (outputMode !== 'original' && best.bytes.byteLength > TARGET_BYTES) {
        const modeHint = outputMode === 'wechat'
          ? '我已经尽力降低尺寸、颜色和帧率来保住质感，没有继续压到很糊。建议稍微缩短时长，或改用“原清晰 GIF”后作为文件发送。'
          : '建议把时长调短到 5 秒以内。'
        throw new Error(`已经压到 ${formatBytes(best.bytes.byteLength)}，仍超过 ${TARGET_LABEL}。${modeHint}`)
      }

      const gifBuffer = new ArrayBuffer(best.bytes.byteLength)
      new Uint8Array(gifBuffer).set(best.bytes)
      const blob = new Blob([gifBuffer], { type: 'image/gif' })
      const url = URL.createObjectURL(blob)
      const fileName = resultFileName(file.name, outputMode)
      const clipped = best.attempt.duration < selectedDuration
      const nextResult = {
        url,
        size: blob.size,
        fileName,
        attempt: best.attempt,
        note: outputMode === 'original'
          ? '已按原尺寸和原帧序列生成，不限制文件大小。GIF 天生最多 256 色且没有声音。'
          : outputMode === 'wechat'
            ? typeof best.attempt.fps === 'number'
              ? `已适当降到 ${best.attempt.fps} fps，并控制在 ${TARGET_LABEL} 内，适合发到微信群聊预览。`
              : `已保留原帧率并控制在 ${TARGET_LABEL} 内，适合发到微信群聊直接播放。`
          : clipped ? `为控制在 ${TARGET_LABEL} 内，已截取前 ${best.attempt.duration} 秒。` : `已控制在 ${TARGET_LABEL} 内。`,
      }
      setResult(nextResult)
      setHistory((items) => [
        { name: fileName, size: blob.size, width: best.attempt.width, fps: best.attempt.fps },
        ...items,
      ].slice(0, 4))
      setStatus('done')
      setProgress(1)
      setStage('转换完成')
      await cleanupFiles([inputName, paletteName, outputName])
    } catch (err) {
      console.error(err)
      const message = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err)
      setStatus('error')
      setProgress(0)
      setStage('转换未完成')
      setError(message || '转换失败，请重新选择视频。')
      await cleanupFiles([inputName, paletteName, outputName])
    }
  }

  function reset() {
    if (result) URL.revokeObjectURL(result.url)
    setFile(null)
    setMeta(null)
    setResult(null)
    setStatus('idle')
    setProgress(0)
    setStage('等待选择视频')
    setError('')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Scissors size={18} /></span>
          <div>
            <h1>视频转GIF压缩器</h1>
            <p>把视频转成适合微信群聊直接播放的质感 GIF</p>
          </div>
        </div>
        <div className="topbar-actions">
          <button className="icon-button" type="button" onClick={reset} title="重置">
            <RotateCcw size={18} />
          </button>
          <button className="secondary-button" type="button" onClick={() => fileInputRef.current?.click()}>
            <Upload size={17} />
            选择视频
          </button>
        </div>
      </header>

      <section className="workbench">
        <div className="upload-column">
          <div
            className={`drop-zone ${isDragging ? 'is-dragging' : ''} ${file ? 'has-file' : ''}`}
            onDragOver={(event) => {
              event.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              setIsDragging(false)
              void selectFile(event.dataTransfer.files[0])
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <input ref={fileInputRef} className="visually-hidden" type="file" accept="video/*" onChange={() => void selectFile()} />
            <div className="upload-visual">
              {file ? <FileVideo size={42} /> : <Upload size={42} />}
            </div>
            <div className="upload-copy">
              <h2>{file ? file.name : '拖入视频，或点击选择文件'}</h2>
              <p>{file ? `${formatBytes(file.size)} · ${meta ? `${meta.width}x${meta.height} · ${formatDuration(meta.duration)}` : '正在读取信息'}` : '支持 MP4、MOV、WebM 等常见视频格式。文件只在本机浏览器内处理。'}</p>
            </div>
          </div>

          <div className="preview-panel">
            <div className="panel-heading">
              <span><Play size={17} /> 原视频信息</span>
              <strong>{meta ? formatDuration(selectedDuration) : '--'}</strong>
            </div>
            <div className="metrics-grid">
              <div>
                <span>原文件</span>
                <strong>{file ? formatBytes(file.size) : '--'}</strong>
              </div>
              <div>
                <span>总时长</span>
                <strong>{meta ? formatDuration(meta.duration) : '--'}</strong>
              </div>
              <div>
                <span>尺寸</span>
                <strong>{meta?.width ? `${meta.width}x${meta.height}` : '--'}</strong>
              </div>
              <div>
                <span>目标</span>
                <strong>{outputMode === 'original' ? '不限大小' : `≤ ${TARGET_LABEL}`}</strong>
              </div>
            </div>
          </div>
        </div>

        <aside className="control-column">
          <div className="panel">
            <div className="panel-heading">
              <span><Wand2 size={17} /> 输出设置</span>
              <em>{outputModeCopy[outputMode].tone}</em>
            </div>

            <div className="mode-switcher" role="radiogroup" aria-label="输出模式">
              {(Object.keys(outputModeCopy) as OutputMode[]).map((key) => (
                <button
                  className={outputMode === key ? 'is-active' : ''}
                  type="button"
                  key={key}
                  onClick={() => setOutputMode(key)}
                  disabled={status === 'converting' || status === 'loading'}
                >
                  <strong>{outputModeCopy[key].label}</strong>
                  <span>{outputModeCopy[key].desc}</span>
                </button>
              ))}
            </div>

            {outputMode === 'wechat' && (
              <div className="mode-note">
                推荐用于微信群聊：默认保留 5 秒完整表达；先保清晰度和原帧率，超 10M 时再逐步降低质量。
              </div>
            )}

            {outputMode === 'original' && (
              <div className="mode-note">
                原清晰模式不会为了 10M 压缩，成品可能比原视频大很多。GIF 格式没有声音，颜色也最多 256 色。
              </div>
            )}

            {outputMode === 'under10m' && (
              <div className="quality-switcher" role="radiogroup" aria-label="GIF质量">
                {(Object.keys(qualityCopy) as Quality[]).map((key) => (
                <button
                  className={quality === key ? 'is-active' : ''}
                  type="button"
                  key={key}
                  onClick={() => setQuality(key)}
                >
                  <strong>{qualityCopy[key].label}</strong>
                  <span>{qualityCopy[key].desc}</span>
                </button>
                ))}
              </div>
            )}

            <label className="range-field">
              <span>
                转换时长
                <strong>{selectedDuration} 秒</strong>
              </span>
              <input
                type="range"
                min="1"
                max={Math.max(1, Math.min(30, Math.floor(meta?.duration || 30)))}
                value={maxSeconds}
                onChange={(event) => setMaxSeconds(Number(event.target.value))}
                disabled={!file || status === 'converting' || status === 'loading'}
              />
            </label>

            <button className="advanced-toggle" type="button" onClick={() => setAdvancedOpen((open) => !open)}>
              <Settings2 size={17} />
              高级裁剪
              <ChevronDown className={advancedOpen ? 'is-open' : ''} size={17} />
            </button>

            {advancedOpen && (
              <label className="range-field compact">
                <span>
                  开始位置
                  <strong>第 {startAt} 秒</strong>
                </span>
                <input
                  type="range"
                  min="0"
                  max={Math.max(0, Math.floor((meta?.duration || 1) - 1))}
                  value={startAt}
                  onChange={(event) => setStartAt(Number(event.target.value))}
                  disabled={!file || status === 'converting' || status === 'loading'}
                />
              </label>
            )}

            <button className="primary-button" type="button" onClick={() => void convert()} disabled={!canConvert}>
              {status === 'loading' || status === 'converting' ? <Loader2 className="spin" size={18} /> : <Sparkles size={18} />}
              {status === 'loading' ? '加载引擎中' : status === 'converting' ? '正在转换' : '开始转换'}
            </button>
          </div>

          <div className={`panel result-panel ${status}`}>
            <div className="panel-heading">
              <span><Gauge size={17} /> 转换结果</span>
              <strong>{result ? formatBytes(result.size) : '未生成'}</strong>
            </div>

            {(status === 'loading' || status === 'converting') && (
              <div className="progress-block">
                <div className="progress-bar"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
                <p>{stage}</p>
              </div>
            )}

            {status === 'error' && (
              <div className="message error-message">
                <X size={18} />
                <p>{error}</p>
              </div>
            )}

            {result && (
              <div className="result-body">
                <img src={result.url} alt="转换后的GIF预览" />
                <div className="message success-message">
                  <CheckCircle2 size={18} />
                  <p>{result.note}</p>
                </div>
                <dl>
                  <div><dt>宽度</dt><dd>{result.attempt.width}px</dd></div>
                  <div><dt>帧率</dt><dd>{typeof result.attempt.fps === 'number' ? `${result.attempt.fps} fps` : result.attempt.fps}</dd></div>
                  <div><dt>颜色</dt><dd>{result.attempt.colors}</dd></div>
                </dl>
                <a className="download-button" href={result.url} download={result.fileName}>
                  <Download size={18} />
                  下载 GIF
                </a>
              </div>
            )}

            {!result && status === 'idle' && (
              <div className="empty-result">
                <Info size={20} />
                <p>{outputMode === 'original' ? '选择视频后点击开始转换。系统会按原尺寸生成高质量 GIF，不限制文件大小。' : outputMode === 'wechat' ? `选择视频后点击开始转换。系统会保留原帧率，尽量生成 ${TARGET_LABEL} 内的微信质感 GIF。` : `选择视频后点击开始转换。系统会多轮尝试，直到 GIF 小于 ${TARGET_LABEL}。`}</p>
              </div>
            )}
          </div>
        </aside>
      </section>

      <section className="bottom-strip">
        <div>
          <h2>最近输出</h2>
          <p>{history.length ? '本次页面会话生成的 GIF' : '还没有生成记录'}</p>
        </div>
        <div className="history-list">
          {history.length ? history.map((item) => (
            <div className="history-item" key={`${item.name}-${item.size}`}>
              <span>{item.name}</span>
              <strong>{formatBytes(item.size)}</strong>
              <em>{item.width}px · {typeof item.fps === 'number' ? `${item.fps}fps` : item.fps}</em>
            </div>
          )) : (
            <div className="tip-card">宣传海报建议优先保留 3-8 秒完整内容；系统会先保质感，再逐步压到微信可预览。</div>
          )}
        </div>
      </section>
    </main>
  )
}

export default App
