import { useCallback, useEffect, useRef, useState } from 'react'
import { Maximize2, Minimize2, Play } from 'lucide-react'
import type { ContentItemDetail } from '@/types/library'
import { saveProgress } from '@/services/library'
import { apiUrl } from '@/lib/apiUrl'

export interface LibraryAsset {
  id: string
  kind: string
  bytes: number
  status: string
  url: string
}

interface VideoWorkspaceProps {
  item: ContentItemDetail
  assets: LibraryAsset[]
  focus: boolean
  onToggleFocus: () => void
  /** Gives the page a way to seek (transcript rows, citation chips). */
  onRegisterSeek?: (seek: (seconds: number) => void) => void
}

function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

const SAVE_INTERVAL_MS = 10_000

export default function VideoWorkspace({
  item,
  assets,
  focus,
  onToggleFocus,
  onRegisterSeek,
}: VideoWorkspaceProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const restoredRef = useRef(false)
  const lastSavedRef = useRef<number>(item.progress.position_seconds ?? 0)
  const [currentTime, setCurrentTime] = useState(item.progress.position_seconds ?? 0)
  const [error, setError] = useState('')

  const video = assets.find(asset => asset.kind === 'video' && asset.status === 'ready')
  const poster = assets.find(asset => asset.kind === 'poster')
  const subtitle = assets.find(asset => asset.kind === 'subtitle' && asset.status === 'ready')
  // 平台字幕（作者/CC 字幕）可以默认显示；语音识别得到的字幕默认关闭，
  // 否则对自带硬字幕的视频会把文字叠一层。
  const platformCaptions = item.transcript_source === 'platform-subtitles'

  useEffect(() => {
    if (!onRegisterSeek) return
    onRegisterSeek((seconds: number) => {
      const element = videoRef.current
      if (!element) return
      element.currentTime = Math.max(0, Math.min(seconds, element.duration || seconds))
      void element.play().catch(() => undefined)
    })
  }, [onRegisterSeek])

  const persist = useCallback(
    (seconds: number, force = false) => {
      if (!video) return
      const rounded = Math.max(0, Math.round(seconds * 10) / 10)
      if (!force && Math.abs(rounded - lastSavedRef.current) < 2) return
      lastSavedRef.current = rounded
      // Fire-and-forget: a failed save must never interrupt playback.
      void saveProgress(item.id, { position_seconds: rounded }).catch(() => undefined)
    },
    [item.id, video]
  )

  // Resume where the user stopped, once, after metadata is available.
  useEffect(() => {
    const element = videoRef.current
    if (!element || restoredRef.current) return
    const resumeAt = item.progress.position_seconds ?? 0
    if (resumeAt <= 0) {
      restoredRef.current = true
      return
    }
    const onLoaded = () => {
      if (restoredRef.current) return
      // Clamp: a saved position beyond the file's duration would throw.
      const target = Math.min(resumeAt, Math.max(0, element.duration - 1))
      if (Number.isFinite(target) && target > 0) element.currentTime = target
      restoredRef.current = true
    }
    element.addEventListener('loadedmetadata', onLoaded)
    return () => element.removeEventListener('loadedmetadata', onLoaded)
  }, [item.progress.position_seconds, video?.id])

  useEffect(() => {
    const flush = () => {
      const element = videoRef.current
      if (element && !element.paused) persist(element.currentTime, true)
    }
    window.addEventListener('pagehide', flush)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    const timer = window.setInterval(() => {
      const element = videoRef.current
      if (element && !element.paused) persist(element.currentTime)
    }, SAVE_INTERVAL_MS)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.clearInterval(timer)
    }
  }, [persist])

  if (!video) {
    return (
      <div className="border-line grid aspect-video place-items-center rounded-[var(--radius-card)] border bg-[#eceee9] text-center">
        <div className="px-6">
          <Play className="mx-auto h-7 w-7 text-[#9aa79c]" aria-hidden="true" />
          <p className="text-ink mt-3 text-[13px] font-medium">本地副本尚未就绪</p>
          <p className="text-muted mx-auto mt-1 max-w-[360px] text-[11px] leading-relaxed">
            归档通过校验后，这里会直接播放本地文件。在那之前不会展示一个无法播放的播放器。
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className={focus ? 'mx-auto max-w-[1280px]' : ''}>
      <div className="overflow-hidden rounded-[var(--radius-card)] bg-black">
        <video
          ref={videoRef}
          src={apiUrl(video.url)}
          poster={poster ? apiUrl(poster.url) : undefined}
          controls
          preload="metadata"
          playsInline
          className="aspect-video w-full bg-black object-contain"
          onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)}
          onPause={event => persist(event.currentTarget.currentTime, true)}
          onSeeked={event => persist(event.currentTarget.currentTime, true)}
          onEnded={event => persist(event.currentTarget.duration, true)}
          onError={() => setError('本地文件读取失败。请检查归档目录是否仍可访问，或重新发起归档。')}
        >
          {subtitle && (
            <track
              kind="subtitles"
              src={apiUrl(subtitle.url)}
              srcLang="zh"
              label="字幕"
              //
              // 只有平台自带字幕才自动打开：我们的字幕是从音转出来的，
              // 若画面里本来就烧死了字幕，默认叠加就会把同一句话打两遍。
              default={platformCaptions}
            />
          )}
          你的浏览器无法播放这个本地视频文件。
        </video>
      </div>

      <div className="text-muted mt-3 flex flex-wrap items-center gap-3 text-[11px]">
        <span className="tabular-nums">
          {formatClock(currentTime)} / {formatClock(item.duration_seconds ?? 0)}
        </span>
        <span>本地归档副本 · {(video.bytes / 1024 / 1024).toFixed(0)} MB</span>
        <button
          type="button"
          onClick={onToggleFocus}
          className="lib-focus border-line bg-paper text-ink-soft hover:bg-accent-soft ml-auto inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px]"
        >
          {focus ? (
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {focus ? '退出专注（Esc）' : '专注模式'}
        </button>
      </div>

      {(error || item.archive_status === 'missing') && (
        <p role="alert" className="text-warn mt-3 rounded-md bg-[#f7ece6] px-3 py-2 text-[11px]">
          {error || '记录显示已归档，但本地文件当前不可访问。请检查归档目录后重试。'}
        </p>
      )}
    </div>
  )
}
