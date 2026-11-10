import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, HardDrive, ShieldCheck } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import toast from 'react-hot-toast'
import TrashMaintenance from '@/components/library/TrashMaintenance'
import LibrarySelect from '@/components/library/LibrarySelect'
import ReadError from '@/components/library/ReadError'
import { getFacets, getPreferences, getStorage, updatePreferences } from '@/services/library'
import { queryKeys } from '@/lib/queryClient'
import { useViewPreferences } from '@/hooks/useViewPreferences'
import AiSection from './components/AiSection'
import TranscriberSection from './components/TranscriberSection'
import PlatformSection from './components/PlatformSection'
import StatusSection from './components/StatusSection'

function gb(bytes: number | undefined): string {
  if (!bytes) return '—'
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export default function SettingsPage() {
  const queryClient = useQueryClient()
  const location = useLocation()
  const { hash } = location
  const from = (location.state as { from?: string } | null)?.from
  const returnTo =
    typeof from === 'string' && /^\/(?:items\/[^/?#]+|queue)?(?:\?|$)/.test(from) ? from : '/'
  const sections = [
    { id: 'ai', label: '模型服务' },
    { id: 'transcriber', label: '语音转写' },
    { id: 'preferences', label: '收藏与阅读' },
    { id: 'platforms', label: '平台连接与网络' },
    { id: 'storage', label: '存储' },
    { id: 'status', label: '运行状态' },
  ]
  useEffect(() => {
    const target = document.getElementById(hash.slice(1))
    if (target) requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }))
  }, [hash])
  const facets = useQuery({ queryKey: queryKeys.facets(), queryFn: getFacets })
  const storage = useQuery({ queryKey: ['library', 'storage'], queryFn: getStorage, retry: false })
  const preferences = useQuery({ queryKey: ['library', 'preferences'], queryFn: getPreferences })
  const { preferences: view, update: updateView } = useViewPreferences()

  const savePreferences = useMutation({
    mutationFn: updatePreferences,
    onSuccess: () => {
      toast.success('偏好已保存')
      queryClient.invalidateQueries({ queryKey: ['library', 'preferences'] })
    },
    onError: (err: { msg?: string }) => toast.error(err?.msg || '保存失败'),
  })

  const prefs = preferences.data

  return (
    <div className="lib-scroll bg-canvas text-ink h-screen overflow-y-auto">
      <header className="border-line bg-canvas/95 sticky top-0 z-10 flex items-center gap-3 border-b px-6 py-3 backdrop-blur">
        <Link
          to={returnTo}
          className="lib-focus text-ink-soft hover:bg-accent-soft inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {returnTo.startsWith('/items/')
            ? '返回内容'
            : returnTo.startsWith('/queue')
              ? '返回处理队列'
              : '返回收藏库'}
        </Link>
      </header>

      <div className="mx-auto w-full max-w-[1180px] px-6 py-8">
        <span className="text-accent text-[11px] font-semibold tracking-[2px]">SETTINGS</span>
        <h1 className="mt-1.5 text-[28px] font-semibold tracking-[-0.5px]">设置</h1>
        <p className="text-muted mt-1 text-[13px]">
          收藏与阅读是基础能力，AI 与归档是可选能力，彼此不影响。
        </p>

        <div className="mt-6 grid items-start gap-6 md:grid-cols-[160px_minmax(0,1fr)]">
          <nav
            aria-label="设置分类"
            className="bg-canvas sticky top-[58px] z-[6] flex flex-wrap gap-1 py-2 md:flex-col"
          >
            {sections.map(section => (
              <Link
                key={section.id}
                to={{ pathname: '/settings', hash: `#${section.id}` }}
                state={{ from: returnTo }}
                aria-current={(hash || '#ai') === `#${section.id}` ? 'location' : undefined}
                className={`lib-focus rounded-md px-3 py-2 text-sm ${(hash || '#ai') === `#${section.id}` ? 'bg-accent-soft text-accent font-medium' : 'text-ink-soft hover:bg-accent-soft'}`}
              >
                {section.label}
              </Link>
            ))}
          </nav>
          <main className="settings-sections min-w-0">
            <AiSection />
            <TranscriberSection />
            <section
              id="preferences"
              className="border-line bg-paper mt-5 rounded-[var(--radius-card)] border p-6"
            >
              <h2 className="text-[15px] font-semibold">收藏与阅读</h2>
              <p className="text-muted mt-1 text-[11px]">
                这些偏好会即时保存，决定网页「添加收藏」的初始选项；扩展可以单独覆盖。
              </p>

              {(preferences.isError || preferences.isPaused) && (
                <ReadError
                  message="暂时无法读取收藏偏好，请重试后再编辑。"
                  retry={() => void preferences.refetch()}
                  pending={preferences.isFetching}
                />
              )}
              {preferences.isPending && !preferences.isPaused && (
                <p role="status" className="text-muted mt-3 text-sm">
                  正在读取收藏偏好…
                </p>
              )}
              {prefs && (
                <fieldset
                  disabled={
                    preferences.isError || preferences.isPaused || savePreferences.isPending
                  }
                  className="divide-line mt-4 min-w-0 divide-y"
                >
                  <label className="flex items-center justify-between gap-4 py-3">
                    <span>
                      <span className="text-ink block text-[12px]">默认保存本地副本</span>
                      <span className="text-muted block text-[11px]">
                        收集时自动排队归档，通过校验才显示已归档
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(prefs?.archive_on_collect)}
                      disabled={!prefs}
                      onChange={event =>
                        savePreferences.mutate({ archive_on_collect: event.target.checked })
                      }
                      className="h-4 w-4 accent-[var(--color-accent)]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-4 py-3">
                    <span>
                      <span className="text-ink block text-[12px]">默认生成 AI 笔记</span>
                      <span className="text-muted block text-[11px]">
                        需要已配置模型；失败不影响收藏
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(prefs?.note_on_collect)}
                      disabled={!prefs}
                      onChange={event =>
                        savePreferences.mutate({ note_on_collect: event.target.checked })
                      }
                      className="h-4 w-4 accent-[var(--color-accent)]"
                    />
                  </label>

                  <div className="flex items-center justify-between gap-4 py-3">
                    <span>
                      <span className="text-ink block text-[12px]">默认笔记风格</span>
                      <span className="text-muted block text-[11px]">
                        收集时若勾选笔记，按这个风格生成
                      </span>
                    </span>
                    <div className="w-[180px]">
                      <LibrarySelect
                        ariaLabel="默认笔记风格"
                        value={prefs?.note_style || '__default__'}
                        onChange={value =>
                          savePreferences.mutate({
                            note_style: value === '__default__' ? '' : value,
                          })
                        }
                        options={[
                          { value: '__default__', label: '默认风格' },
                          { value: '结构化笔记', label: '结构化笔记' },
                          { value: '简明摘要', label: '简明摘要' },
                          { value: '学习卡片', label: '学习卡片' },
                        ]}
                      />
                    </div>
                  </div>
                </fieldset>
              )}
            </section>

            <section className="border-line bg-paper mt-5 rounded-[var(--radius-card)] border p-6">
              <h2 className="text-[15px] font-semibold">阅读与观看</h2>
              <p className="text-muted mt-1 text-xs">即时保存到当前设备。</p>
              <div className="divide-line mt-4 divide-y">
                <div className="flex items-center justify-between gap-4 py-3">
                  <span className="text-ink text-[12px]">收藏库密度</span>
                  <div className="w-[180px]">
                    <LibrarySelect
                      ariaLabel="收藏库密度"
                      value={view.density}
                      onChange={value =>
                        updateView({ density: value as 'comfortable' | 'compact' })
                      }
                      options={[
                        { value: 'comfortable', label: '舒适', description: '大封面与宽松留白' },
                        { value: 'compact', label: '紧凑', description: '一屏内看到更多收藏' },
                      ]}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <span className="text-ink text-[12px]">阅读字号</span>
                  <div className="w-[180px]">
                    <LibrarySelect
                      ariaLabel="阅读字号"
                      value={view.readingSize}
                      onChange={value => updateView({ readingSize: value as 'normal' | 'large' })}
                      options={[
                        { value: 'normal', label: '标准', description: '适合常规阅读' },
                        { value: 'large', label: '大字', description: '更舒适的阅读字号' },
                      ]}
                    />
                  </div>
                </div>
              </div>
            </section>

            <PlatformSection />

            <section
              id="storage"
              className="border-line bg-paper mt-5 rounded-[var(--radius-card)] border p-6"
            >
              <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                <HardDrive className="text-accent h-4 w-4" aria-hidden="true" />
                存储与安全
              </h2>

              {storage.isError ? (
                <div
                  role="alert"
                  className="text-warn mt-3 rounded-md bg-[#f7ece6] px-3 py-2.5 text-[11px]"
                >
                  归档目录当前不可访问。请检查存储挂载或权限；已有收藏不受影响。
                </div>
              ) : (
                <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
                  {[
                    {
                      label: '已归档文件',
                      value: storage.data ? `${storage.data.archived_files}` : '—',
                    },
                    { label: '归档占用', value: gb(storage.data?.archived_bytes) },
                    { label: '剩余空间', value: gb(storage.data?.free_bytes) },
                    {
                      label: '归档画质上限',
                      value: storage.data ? `${storage.data.max_height}p` : '—',
                    },
                  ].map(entry => (
                    <div key={entry.label}>
                      <dt className="text-muted text-[11px]">{entry.label}</dt>
                      <dd className="text-ink mt-0.5 text-[16px] font-semibold tabular-nums">
                        {entry.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}

              {storage.data && (
                <p className="mt-4 rounded-md bg-[#f0f4ec] px-3 py-2 text-[11px] break-all text-[#6f7d6a]">
                  归档目录：{storage.data.archive_label}
                </p>
              )}

              <div className="border-line mt-5 border-t pt-4">
                <h3 className="text-ink flex items-center gap-2 text-[12px] font-medium">
                  <ShieldCheck className="text-accent h-3.5 w-3.5" aria-hidden="true" />
                  回收站
                </h3>
                <p className="text-muted mt-1 text-[11px] leading-relaxed">
                  收藏的删除只是移入回收站。清空会同时删除这些内容在本地归档目录里的文件，不可恢复。
                </p>
                <TrashMaintenance />
              </div>
            </section>

            <details className="mt-5">
              <summary className="lib-focus text-muted cursor-pointer px-2 py-2 text-sm">
                收藏库统计
              </summary>
              <section className="border-line bg-paper mt-8 rounded-[var(--radius-card)] border p-6">
                <h2 className="text-[15px] font-semibold">收藏库概览</h2>
                <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-5">
                  {[
                    { label: '全部收藏', value: facets.data?.total },
                    { label: '本地已归档', value: facets.data?.archived },
                    { label: '星标', value: facets.data?.starred },
                    { label: '稍后看', value: facets.data?.later },
                    { label: '回收站', value: facets.data?.trashed },
                  ].map(entry => (
                    <div key={entry.label}>
                      <div className="text-ink text-[22px] font-semibold tabular-nums">
                        {entry.value ?? '—'}
                      </div>
                      <div className="text-muted text-[11px]">{entry.label}</div>
                    </div>
                  ))}
                </div>
              </section>
            </details>
            <StatusSection />
          </main>
        </div>
      </div>
    </div>
  )
}
