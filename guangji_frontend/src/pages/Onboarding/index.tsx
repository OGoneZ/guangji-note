import { useState } from 'react'
import { ArrowRight, Archive, Library, Sparkles } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getStorage } from '@/services/library'

/**
 * First-run intro for the library product.
 *
 * It deliberately has no AI step: collecting and reading work without any
 * model configured, so onboarding must not gate the app on credentials. Every
 * step can be skipped and lands in the library.
 */
const ONBOARD_KEY = 'guangji-onboarded'
const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

const STEPS = [
  {
    icon: Library,
    title: '这里是你的收藏库',
    body: '把各个平台看到、觉得有用的视频和文章收进来。收藏本身立刻生效，不需要先配置任何 AI。',
  },
  {
    icon: Archive,
    title: '重要的内容，留一份本地副本',
    body: '归档会把完整媒体或正文保存到运行后端的电脑 / NAS。只有校验通过才会标记「已归档」，原链接失效也不影响。',
  },
  {
    icon: Sparkles,
    title: '需要的时候，再让 AI 帮忙',
    body: '转写、笔记和问答都是可选能力：配置好模型就能用，没配置也不会挡住收藏和阅读。',
  },
]

export default function Onboarding() {
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const storage = useQuery({ queryKey: ['library', 'storage'], queryFn: getStorage, retry: false })

  function finish(target = '/') {
    localStorage.setItem(ONBOARD_KEY, '1')
    navigate(target, { replace: true })
  }

  const current = STEPS[step]
  const Icon = current.icon

  return (
    <div className="lib-scroll flex min-h-screen items-center justify-center overflow-y-auto bg-canvas px-6 py-10 text-ink">
      <div className="w-full max-w-[560px]">
        <div className="flex items-center gap-2.5">
          <span className="grid h-10 w-9 place-items-center rounded-[10px] bg-ink font-display text-[22px] text-[#eaf1e5]">
            记
          </span>
          <div className="leading-tight">
            <div className="text-[20px] font-semibold tracking-[2px]">广记</div>
            <div className="text-[10px] tracking-[1px] text-muted">YOUR PERSONAL LIBRARY</div>
          </div>
        </div>

        <div className="mt-10 rounded-[var(--radius-card)] border border-line bg-paper p-7">
          <div className="flex items-center gap-2 text-[11px] tracking-[2px] text-accent">
            <Icon className="h-4 w-4" aria-hidden="true" />
            第 {step + 1} / {STEPS.length} 步
          </div>
          <h1 className="mt-3 text-[24px] font-semibold leading-snug">{current.title}</h1>
          <p className="mt-2.5 text-[13px] leading-relaxed text-muted">{current.body}</p>

          {step === 1 && (
            <p className="mt-4 break-all rounded-md bg-[#f0f4ec] px-3 py-2 text-[11px] text-[#6f7d6a]">
              {storage.isPending
                ? '正在检查归档目录…'
                : storage.data
                  ? `归档目录已就绪：${storage.data.archive_root}`
                  : '归档目录当前不可访问；收藏与阅读不受影响，可以稍后在设置里检查。'}
            </p>
          )}

          <div className="mt-7 flex flex-wrap items-center gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep(value => value - 1)}
                className="lib-focus rounded-[var(--radius-control)] border border-line px-4 py-2 text-[12px] text-ink-soft hover:bg-accent-soft"
              >
                上一步
              </button>
            )}
            <button
              type="button"
              onClick={() => (step === STEPS.length - 1 ? finish() : setStep(value => value + 1))}
              className="lib-focus inline-flex items-center gap-2 rounded-[var(--radius-control)] bg-accent px-4 py-2 text-[12px] font-medium text-white hover:bg-accent-strong"
            >
              {step === STEPS.length - 1 ? '进入收藏库' : '下一步'}
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => finish()}
              className="lib-focus ml-auto text-[11px] text-muted underline-offset-2 hover:text-accent hover:underline"
            >
              跳过，先逛逛
            </button>
          </div>
        </div>

        {isTauri && (
          <p className="mt-4 text-center text-[11px] text-muted">
            可以在设置里随时配置模型与转写引擎。
            <button
              type="button"
              onClick={() => finish('/settings/system/model')}
              className="lib-focus ml-1 text-accent hover:underline"
            >
              现在去配置
            </button>
          </p>
        )}
      </div>
    </div>
  )
}
