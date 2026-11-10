import { Archive, Check, CircleAlert, Clock, Link2, Loader2, Sparkles } from 'lucide-react'
import type { ArchiveStatus, JobStatus } from '@/types/library'

const ARCHIVE_LABEL: Record<ArchiveStatus, { label: string; tone: string; icon: typeof Check }> = {
  none: { label: '仅保存链接', tone: 'text-muted', icon: Link2 },
  queued: { label: '等待保存副本', tone: 'text-info', icon: Clock },
  running: { label: '保存副本中', tone: 'text-info', icon: Loader2 },
  verifying: { label: '校验中', tone: 'text-info', icon: Loader2 },
  ready: { label: '本地副本已保存', tone: 'text-accent', icon: Check },
  failed: { label: '副本保存失败', tone: 'text-warn', icon: Archive },
  canceled: { label: '已取消保存副本', tone: 'text-muted', icon: Archive },
  missing: { label: '本地文件缺失', tone: 'text-warn', icon: CircleAlert },
}

const NOTE_LABEL: Record<JobStatus, { label: string; tone: string; icon: typeof Check }> = {
  none: { label: '尚无 AI 笔记', tone: 'text-muted', icon: Sparkles },
  queued: { label: 'AI 笔记排队中', tone: 'text-info', icon: Clock },
  running: { label: '生成 AI 笔记中', tone: 'text-info', icon: Loader2 },
  ready: { label: 'AI 笔记已生成', tone: 'text-accent', icon: Sparkles },
  failed: { label: 'AI 笔记生成失败', tone: 'text-warn', icon: CircleAlert },
  canceled: { label: '已取消 AI 笔记', tone: 'text-muted', icon: Sparkles },
}

const SPINNING: ArchiveStatus[] = ['running', 'verifying']

export function ArchiveBadge({ status }: { status: ArchiveStatus }) {
  const meta = ARCHIVE_LABEL[status] ?? ARCHIVE_LABEL.none
  const Icon = meta.icon
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] ${meta.tone}`}>
      <Icon
        className={`h-3 w-3 ${SPINNING.includes(status) ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      {meta.label}
    </span>
  )
}

export function NoteBadge({ status }: { status: JobStatus }) {
  const meta = NOTE_LABEL[status] ?? NOTE_LABEL.none
  if (status === 'none') return null
  const Icon = meta.icon
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] ${meta.tone}`}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {meta.label}
    </span>
  )
}
