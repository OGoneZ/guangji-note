import { useQuery } from '@tanstack/react-query'
import { Activity } from 'lucide-react'
import { getRuntimeStatus } from '@/services/settings'

interface HealthPayload {
  ffmpeg?: boolean
  transcriber?: string
  [key: string]: unknown
}

export default function StatusSection() {
  const status = useQuery({
    queryKey: ['settings', 'status'],
    queryFn: getRuntimeStatus,
    retry: false,
  })
  const health = {
    data: status.data?.health as HealthPayload | undefined,
    isPending: status.isPending,
    isError: status.isError,
  }
  const deploy = { data: status.data?.deploy, isError: status.isError }

  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'

  return (
    <section
      id="status"
      className="border-line bg-paper mt-5 rounded-[var(--radius-card)] border p-6"
    >
      <h2 className="flex items-center gap-2 text-[15px] font-semibold">
        <Activity className="text-accent h-4 w-4" aria-hidden="true" />
        运行状态与关于
      </h2>
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-muted text-[11px]">后端连接</dt>
          <dd className="text-ink mt-0.5 text-[12px]">
            {health.isPending ? '检查中…' : health.isError ? '不可用' : '正常'}
          </dd>
        </div>
        <div>
          <dt className="text-muted text-[11px]">FFmpeg</dt>
          <dd className="text-ink mt-0.5 text-[12px]">
            {health.data?.ffmpeg === undefined ? '—' : health.data.ffmpeg ? '已就绪' : '缺失'}
          </dd>
        </div>
        <div>
          <dt className="text-muted text-[11px]">部署方式</dt>
          <dd className="text-ink mt-0.5 text-[12px]">
            {deploy.isError
              ? '—'
              : String(deploy.data?.mode ?? deploy.data?.type ?? '由后端提供服务')}
          </dd>
        </div>
        <div>
          <dt className="text-muted text-[11px]">版本</dt>
          <dd className="text-ink mt-0.5 text-[12px] tabular-nums">{version}</dd>
        </div>
      </dl>
      <p className="text-muted mt-3 text-[11px] leading-relaxed">
        这是单用户、本地优先的产品：数据与归档都在你自己的机器 / NAS 上，没有云端账号。
      </p>
    </section>
  )
}
