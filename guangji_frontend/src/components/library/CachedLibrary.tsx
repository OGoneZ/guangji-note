import type { ContentItem } from '@/types/library'
import { readCachedPages } from '@/lib/libraryCache'

export default function CachedLibrary({ retry, waiting }: { retry: () => void; waiting: boolean }) {
  const pages = readCachedPages()
  const items = new Map<string, ContentItem>()
  for (const page of pages) {
    for (const item of page.items) if (!items.has(item.id)) items.set(item.id, item)
  }
  const cachedAt = pages[0]?.cached_at
  return (
    <main className="bg-canvas text-ink h-dvh overflow-y-auto px-5 py-8">
      <div className="mx-auto max-w-3xl">
        <h1 className="text-2xl font-semibold">最近缓存的收藏</h1>
        <p role="status" className="text-muted mt-2 text-sm">
          收藏库暂时未连接。这里显示此设备曾加载的列表，仅供查看。
          {cachedAt && ` 最近更新于 ${new Date(cachedAt).toLocaleString('zh-CN')}。`}
        </p>
        <button
          type="button"
          onClick={retry}
          className="lib-focus lib-tap text-accent my-3 underline"
        >
          {waiting ? '正在连接，立即重试' : '重新连接收藏库'}
        </button>
        <ul className="grid gap-2">
          {[...items.values()].map(item => (
            <li key={item.id} className="border-line bg-paper rounded-lg border p-4">
              <p className="font-medium [overflow-wrap:anywhere]">{item.title}</p>
              {item.author && <p className="text-muted mt-1 text-xs">{item.author}</p>}
              {item.excerpt && (
                <p className="text-ink-soft mt-1 line-clamp-2 text-sm">{item.excerpt}</p>
              )}
              {/^https?:\/\//i.test(item.source_url) && (
                <a
                  href={item.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="lib-focus text-accent mt-2 inline-block text-xs underline"
                >
                  打开原链接
                </a>
              )}
            </li>
          ))}
        </ul>
      </div>
    </main>
  )
}
