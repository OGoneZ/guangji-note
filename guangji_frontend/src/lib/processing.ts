export const PROCESSING_STAGES: Record<string, string> = {
  asr_failed: 'ASR 服务处理失败',
  queued: '等待处理',
  waiting_dependencies: '等待前置任务完成',
  reading_metadata: '读取标题与作者',
  downloading: '下载音视频',
  waiting_audio: '等待共享音轨下载完成',
  reusing_audio: '复用已下载的音轨',
  checking_cdn: '检查备用下载节点',
  switching_cdn: '切换下载节点',
  cdn_fallback: '恢复原下载节点',
  merging: '合并音视频',
  verifying: '校验完整性',
  checking_subtitles: '检查平台字幕',
  extracting_audio: '提取音轨',
  preparing_audio: '准备压缩音频分段',
  transcribing: '语音识别',
  diarizing: '区分发言者',
  saving_transcript: '保存逐字稿',
  fetching: '抓取原页面',
  extracting: '提取正文',
  summarizing: 'AI 生成笔记',
  retrying: '重新尝试',
  retrying_asr: '等待语音服务恢复',
  ready: '处理完成',
  failed: '处理失败',
  canceled: '已取消',
}

export function processingStage(stage: string, progress?: { stage?: string; message?: string }) {
  if (stage === 'downloading' && progress?.stage === stage && progress.message) {
    return progress.message
  }
  return PROCESSING_STAGES[stage]
}

export function processingError(message: string) {
  if (message.includes('413'))
    return '音频大小或时长超过 ASR 服务单次限制，转写未完成。可重试分段转写，无需重新下载视频。'
  if (message.includes('需要先完成转写') || message.includes('前置内容处理未完成'))
    return '转写尚未成功，笔记暂时无法生成。重试时会先完成转写，再继续生成笔记。'
  return message
}

export function processingPercent(job?: { stage: string; progress?: { stage?: string; percent?: number | null } }) {
  const progress = job?.progress
  if (typeof progress?.percent !== 'number' || (progress.stage && progress.stage !== job?.stage)) return undefined
  return Math.max(0, Math.min(100, progress.percent))
}
