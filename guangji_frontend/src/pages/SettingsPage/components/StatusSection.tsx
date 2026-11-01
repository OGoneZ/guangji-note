import { useQuery } from '@tanstack/react-query'
import { Activity } from 'lucide-react'
import request from '@/utils/request'

interface HealthPayload {
  ffmpeg?: boolean
  transcriber?: string
  [key: string]: unknown
}

export default function StatusSection() {
  const health = useQuery({
    queryKey: ['settings', 'health'],
    queryFn: async () => {
      const data = (await request.get('/sys_health', { suppressToast: true })) as unknown as HealthPayload
      return data ?? {}
    },
    retry: false,
  })

  const deploy = useQuery({
    queryKey: ['settings', 'deploy'],
    queryFn: async () => {
      const data = (await request.get('/deploy_status', { suppressToast: true })) as unknown as Record<string, unknown>
      return data ?? {}
    },
    retry: false,
  })

  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'

  return (
    <section className="mt-5 rounded-[var(--radius-card)] border border-line bg-paper p-6">
      <h2 className="flex items-center gap-2 text-[15px] font-semibold">
        <Activity className="h-4 w-4 text-accent" aria-hidden="true" />
        运行状态与关于
      </h2>
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-[11px] text-muted">后端连接</dt>
          <dd className="mt-0.5 text-[12px] text-ink">
            {health.isPending ? '检查中…' : health.isError ? '不可用' : '正常'}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted">FFmpeg</dt>
          <dd className="mt-0.5 text-[12px] text-ink">
            {health.data?.ffmpeg === undefined ? '—' : health.data.ffmpeg ? '已就绪' : '缺失'}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted">部署方式</dt>
          <dd className="mt-0.5 text-[12px] text-ink">
            {deploy.isError ? '—' : String(deploy.data?.mode ?? deploy.data?.type ?? '本机')}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted">版本</dt>
          <dd className="mt-0.5 text-[12px] tabular-nums text-ink">{version}</dd>
        </div>
      </dl>
      <p className="mt-3 text-[11px] leading-relaxed text-muted">
        这是单用户、本地优先的产品：数据与归档都在你自己的机器 / NAS 上，没有云端账号。
      </p>
    </section>
  )
}
