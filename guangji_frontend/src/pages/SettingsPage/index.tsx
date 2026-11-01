import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowUpRight, HardDrive } from 'lucide-react'
import { Link } from 'react-router-dom'
import LibrarySelect from '@/components/library/LibrarySelect'
import { getFacets, getStorage } from '@/services/library'
import { queryKeys } from '@/lib/queryClient'
import { useViewPreferences } from '@/hooks/useViewPreferences'

const SECTION_LINKS = [
  { to: '/settings/system/model', title: 'AI 模型与提供商', hint: '配置生成笔记所用的模型与密钥' },
  { to: '/settings/system/transcriber', title: '语音转写', hint: '字幕优先级、本地或在线转写引擎' },
  { to: '/settings/system/download', title: '下载器与平台连接', hint: '清晰度、Cookie 与代理设置' },
]

export default function SettingsPage() {
  const facets = useQuery({ queryKey: queryKeys.facets(), queryFn: getFacets })
  const storage = useQuery({ queryKey: ['library', 'storage'], queryFn: getStorage, retry: false })
  const { preferences, update } = useViewPreferences()

  return (
    <div className="lib-scroll h-screen overflow-y-auto bg-canvas text-ink">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-canvas/95 px-6 py-3 backdrop-blur">
        <Link
          to="/"
          className="lib-focus inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-ink-soft hover:bg-accent-soft"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回收藏库
        </Link>
      </header>

      <div className="mx-auto w-full max-w-[900px] px-6 py-8">
        <span className="text-[11px] font-semibold tracking-[2px] text-accent">SETTINGS</span>
        <h1 className="mt-1.5 text-[28px] font-semibold tracking-[-0.5px]">设置与存储</h1>
        <p className="mt-1 text-[13px] text-muted">
          收藏与阅读是基础能力，AI 与归档是可选能力，彼此不影响。
        </p>

        <section className="mt-8 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">收藏库概览</h2>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              { label: '全部收藏', value: facets.data?.total },
              { label: '本地已归档', value: facets.data?.archived },
              { label: '星标', value: facets.data?.starred },
              { label: '回收站', value: facets.data?.trashed },
            ].map(entry => (
              <div key={entry.label}>
                <div className="text-[24px] font-semibold tabular-nums text-ink">
                  {entry.value ?? '—'}
                </div>
                <div className="text-[11px] text-muted">{entry.label}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">浏览偏好</h2>
          <p className="mt-1 text-[11px] text-muted">只影响本机的显示方式，不改变已保存的内容。</p>

          <div className="mt-4 flex items-center justify-between gap-4 border-b border-line py-3">
            <label htmlFor="density" className="text-[12px] text-ink">
              收藏库密度
            </label>
            <div className="w-[180px]">
              <LibrarySelect
                ariaLabel="收藏库密度"
                value={preferences.density}
                onChange={value => update({ density: value as 'comfortable' | 'compact' })}
                options={[
                  { value: 'comfortable', label: '舒适', description: '大封面与宽松留白' },
                  { value: 'compact', label: '紧凑', description: '一屏内看到更多收藏' },
                ]}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <label htmlFor="reading-size" className="text-[12px] text-ink">
              阅读字号
            </label>
            <div className="w-[180px]">
              <LibrarySelect
                ariaLabel="阅读字号"
                value={preferences.readingSize}
                onChange={value => update({ readingSize: value as 'normal' | 'large' })}
                options={[
                  { value: 'normal', label: '标准', description: '适合常规阅读' },
                  { value: 'large', label: '大字', description: '更舒适的阅读字号' },
                ]}
              />
            </div>
          </div>
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <HardDrive className="h-4 w-4 text-accent" aria-hidden="true" />
            本地归档与存储
          </h2>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">
            只有完整原内容通过校验后，收藏才会显示「本地已归档」。文件保存在运行后端的电脑或 NAS
            上，浏览器缓存不算归档。
          </p>

          {storage.isError ? (
            <div role="alert" className="mt-4 rounded-md bg-[#f7ece6] px-3 py-2.5 text-[11px] leading-relaxed text-warn">
              归档目录当前不可访问。请检查存储挂载或权限后刷新；已有收藏不受影响。
            </div>
          ) : (
            <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[
                { label: '已归档文件', value: storage.data ? `${storage.data.archived_files}` : '—' },
                {
                  label: '归档占用',
                  value: storage.data ? `${(storage.data.archived_bytes / 1024 / 1024 / 1024).toFixed(2)} GB` : '—',
                },
                {
                  label: '剩余空间',
                  value: storage.data ? `${(storage.data.free_bytes / 1024 / 1024 / 1024).toFixed(1)} GB` : '—',
                },
                { label: '归档画质上限', value: storage.data ? `${storage.data.max_height}p` : '—' },
              ].map(entry => (
                <div key={entry.label}>
                  <dt className="text-[11px] text-muted">{entry.label}</dt>
                  <dd className="mt-0.5 text-[16px] font-semibold tabular-nums text-ink">{entry.value}</dd>
                </div>
              ))}
            </dl>
          )}

          {storage.data && (
            <p className="mt-4 break-all rounded-md bg-[#f0f4ec] px-3 py-2 text-[11px] text-[#6f7d6a]">
              归档目录：{storage.data.archive_root}
            </p>
          )}
        </section>

        <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
          <h2 className="text-[15px] font-semibold">其他设置</h2>
          <div className="mt-3 flex flex-col divide-y divide-line">
            {SECTION_LINKS.map(entry => (
              <Link
                key={entry.to}
                to={entry.to}
                className="lib-focus flex items-center justify-between gap-4 py-3 hover:text-accent"
              >
                <span>
                  <span className="block text-[12px] font-medium">{entry.title}</span>
                  <span className="block text-[11px] text-muted">{entry.hint}</span>
                </span>
                <ArrowUpRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
