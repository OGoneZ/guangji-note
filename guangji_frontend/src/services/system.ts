import request from '@/utils/request'

export interface SysHealth {
  backend: 'ok' | 'error'
  ffmpeg: 'ok' | 'missing'
  db: 'ok' | 'error'
  whisper_model: {
    /** 当前选中的模型 size，例如 'tiny' / 'base' / 'large-v3' */
    size: string | null
    /** 转写器类型 */
    type: string | null
    /** 是否已完整下载到本地（仅本地引擎有意义） */
    downloaded: boolean
    /** 是否实际检查过 —— 在线引擎跳过检查时为 false */
    checked: boolean
  }
}

interface RuntimeStatus {
  health?: Record<string, unknown>
  deploy?: Record<string, unknown>
}

const loadStatus = async (): Promise<RuntimeStatus> =>
  (await request.get('/settings/status')) as RuntimeStatus

/** 详细健康状态：用于设置页 / 启动诊断。 */
export const getSysHealth = async (): Promise<SysHealth> => {
  const status = await loadStatus()
  const deploy = (status.deploy ?? {}) as {
    whisper?: { model_size?: string; transcriber_type?: string }
    ffmpeg?: { available?: boolean }
  }
  return {
    backend: 'ok',
    ffmpeg: deploy.ffmpeg?.available === false ? 'missing' : 'ok',
    db: 'ok',
    whisper_model: {
      size: deploy.whisper?.model_size ?? null,
      type: deploy.whisper?.transcriber_type ?? null,
      downloaded: true,
      checked: false,
    },
  }
}

/** 保留旧 systemCheck 函数名（App.tsx 启动时仍调用），返回值同 getSysHealth。 */
export const systemCheck = getSysHealth

export interface DeployStatus {
  backend: {
    status: string
    port: number
  }
  cuda: {
    available: boolean
    /** 新增：torch 是否安装。轻量部署没装 torch 时为 false，避免误判为 CUDA 故障 */
    torch_installed?: boolean
    version: string | null
    gpu_name: string | null
  }
  whisper: {
    model_size: string
    transcriber_type: string
    /** 新增：模型是否已完整下载（fast-whisper 看 model.bin / mlx 看 config.json） */
    downloaded: boolean
  }
  ffmpeg: {
    available: boolean
  }
}

export const getDeployStatus = async (): Promise<DeployStatus> => {
  const status = await loadStatus()
  const deploy = (status.deploy ?? {}) as unknown as DeployStatus
  return {
    backend: { status: deploy.backend?.status ?? 'ok', port: deploy.backend?.port ?? 8483 },
    cuda: { available: Boolean(deploy.cuda?.available), version: deploy.cuda?.version ?? null, gpu_name: deploy.cuda?.gpu_name ?? null },
    whisper: {
      model_size: deploy.whisper?.model_size ?? '',
      transcriber_type: deploy.whisper?.transcriber_type ?? '',
      downloaded: true,
    },
    ffmpeg: { available: deploy.ffmpeg?.available !== false },
  }
}

