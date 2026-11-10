import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import ReadError from '@/components/library/ReadError'
import LibrarySelect from '@/components/library/LibrarySelect'
import {
  getAiSettings,
  saveTranscriberSettings,
  getTranscriberModels,
  downloadTranscriberModel,
  remoteAsrDefaults,
  testRemoteAsr,
  type AiSettings,
  type RemoteAsrConfig,
} from '@/services/settings'

const input = 'lib-focus mt-1 w-full rounded-md border border-line bg-canvas px-3 py-2 text-sm'
const button = 'lib-focus rounded-md border border-line px-3 py-2 text-sm disabled:opacity-50'

function TranscriberForm({ current }: { current: AiSettings['transcriber'] }) {
  const queryClient = useQueryClient()
  const [engine, setEngine] = useState(current.type)
  const [size, setSize] = useState(current.whisper_model_size)
  const [remote, setRemote] = useState<RemoteAsrConfig>({
    ...remoteAsrDefaults,
    ...current.remote,
    api_key: '',
  })
  const [audio, setAudio] = useState<File | null>(null)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [dirty, setDirty] = useState(false)
  const change = (fn: () => void) => {
    fn()
    setDirty(true)
    setFeedback('')
    setError('')
  }
  const patch = (update: Partial<RemoteAsrConfig>) =>
    change(() => setRemote({ ...remote, ...update }))
  const local = engine === 'fast-whisper' || engine === 'mlx-whisper'
  const models = useQuery({
    queryKey: ['settings', 'transcriber-models'],
    queryFn: getTranscriberModels,
    enabled: local,
    refetchInterval: query =>
      [...(query.state.data?.models ?? []), ...(query.state.data?.mlx_whisper ?? [])].some(
        m => m.downloading
      )
        ? 1500
        : false,
  })
  const rows =
    engine === 'mlx-whisper' ? (models.data?.mlx_whisper ?? []) : (models.data?.models ?? [])
  const download = useMutation({
    mutationFn: (model: string) => downloadTranscriberModel(model, engine),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings', 'transcriber-models'] })
      toast.success('已开始下载模型')
    },
    onError: (err: { msg?: string }) => setError(err.msg || '下载失败'),
  })
  const save = useMutation({
    mutationFn: () =>
      saveTranscriberSettings({
        transcriber_type: engine,
        whisper_model_size: size,
        ...(engine === 'remote-asr' ? { remote } : {}),
      }),
    onSuccess: () => {
      setDirty(false)
      setRemote({
        ...remote,
        api_key: '',
        clear_api_key: false,
        api_key_configured: remote.clear_api_key
          ? false
          : Boolean(remote.api_key || remote.api_key_configured),
      })
      setFeedback('转写配置已保存，后续任务使用新配置。')
      void queryClient.invalidateQueries({ queryKey: ['settings', 'ai'] })
    },
    onError: (err: { msg?: string }) => setError(err.msg || '保存失败'),
  })
  const test = useMutation({
    mutationFn: () => testRemoteAsr(remote, audio!),
    onMutate: () => {
      setError('')
      setFeedback('')
    },
    onSuccess: result =>
      setFeedback(
        `连接与转写成功${result.timestamps_available ? '，支持时间戳' : '，本次未返回时间戳'}：${result.text}`
      ),
    onError: (err: { msg?: string }) => setError(err.msg || '测试失败'),
  })
  const busy = save.isPending || test.isPending
  return (
    <form
      onSubmit={e => {
        e.preventDefault()
        setError('')
        setFeedback('')
        save.mutate()
      }}
    >
      <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="text-sm sm:col-span-2">
          转写方式
          <LibrarySelect
            ariaLabel="转写方式"
            value={engine}
            onChange={value => change(() => setEngine(value))}
            className="mt-1"
            disabled={busy}
            options={current.available_types.map(type => ({
              value: type.value,
              label: type.value === 'remote-asr' ? '自定义语音服务' : type.label,
            }))}
          />
        </label>
        {engine === 'remote-asr' && (
          <>
            <label className="text-sm">
              接口协议
              <LibrarySelect
                ariaLabel="接口协议"
                value={remote.protocol}
                onChange={value =>
                  patch({ protocol: value as RemoteAsrConfig['protocol'], diarization: false })
                }
                disabled={busy}
                className="mt-1"
                options={[
                  {
                    value: 'custom',
                    label: '自部署 ASR 接口',
                    description: '使用现有自部署服务的转写协议',
                  },
                  {
                    value: 'openai',
                    label: 'OpenAI 兼容转写接口',
                    description: '使用标准兼容接口，需要指定模型',
                  },
                ]}
              />
            </label>
            <label className="text-sm">
              模型名称{remote.protocol === 'custom' ? '（可选）' : ''}
              <input
                required={remote.protocol === 'openai'}
                value={remote.model}
                onChange={e => patch({ model: e.target.value })}
                className={input}
                placeholder="服务提供的模型 ID"
              />
            </label>
            <label className="text-sm sm:col-span-2">
              转写地址（Endpoint）
              <input
                required
                type="url"
                value={remote.url}
                onChange={e => patch({ url: e.target.value })}
                className={input}
                placeholder="https://asr.example.com/v1/audio/transcriptions"
              />
              <span className="text-muted mt-1 block text-xs">
                填写完整转写接口地址。自部署接口发送 file、timestamps 等参数，并读取 text /
                segments；兼容接口发送 model 和 response_format。
              </span>
            </label>
            <label className="text-sm sm:col-span-2">
              API Key（可选）
              <input
                type="password"
                autoComplete="new-password"
                value={remote.api_key ?? ''}
                onChange={e => patch({ api_key: e.target.value, clear_api_key: false })}
                className={input}
                placeholder={
                  remote.api_key_configured ? '已保存密钥；留空保持不变' : '服务无需认证时可留空'
                }
              />
            </label>
            {remote.api_key_configured && (
              <label className="flex items-center gap-2 text-xs sm:col-span-2">
                <input
                  type="checkbox"
                  checked={Boolean(remote.clear_api_key)}
                  onChange={e => patch({ clear_api_key: e.target.checked, api_key: '' })}
                />
                清除已保存的密钥（服务无需认证时使用）
              </label>
            )}
            <details className="sm:col-span-2">
              <summary className="lib-focus cursor-pointer text-sm">高级转写配置</summary>
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <label className="text-sm">
                  识别语言
                  <input
                    value={remote.language}
                    onChange={e => patch({ language: e.target.value })}
                    className={input}
                    placeholder="留空自动识别，例如 zh"
                  />
                </label>
                <label className="text-sm">
                  请求超时（秒）
                  <input
                    type="number"
                    required
                    min={5}
                    max={7200}
                    value={remote.timeout}
                    onChange={e => patch({ timeout: Number(e.target.value) })}
                    className={input}
                  />
                </label>
                <label className="text-sm">
                  每段音频时长（秒）
                  <input
                    type="number"
                    required
                    min={30}
                    max={600}
                    value={remote.chunk_seconds}
                    onChange={e => patch({ chunk_seconds: Number(e.target.value) })}
                    className={input}
                  />
                </label>
                <label className="text-sm">
                  单次上传上限（MB）
                  <input
                    type="number"
                    required
                    min={0.125}
                    max={100}
                    step={0.125}
                    value={remote.max_upload_bytes / 1048576}
                    onChange={e =>
                      patch({ max_upload_bytes: Math.round(Number(e.target.value) * 1048576) })
                    }
                    className={input}
                  />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={remote.timestamps}
                    onChange={e => patch({ timestamps: e.target.checked })}
                  />
                  请求句子时间戳
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={remote.trust_env}
                    onChange={e => patch({ trust_env: e.target.checked })}
                  />
                  使用后端网络代理
                </label>
                {remote.protocol === 'custom' && (
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={remote.diarization}
                      onChange={e => patch({ diarization: e.target.checked })}
                    />
                    区分说话人（服务需支持 /v1/audio/diarizations）
                  </label>
                )}
              </div>
            </details>
            <div className="border-line rounded-md border p-3 sm:col-span-2">
              <label className="block text-sm">
                测试音频
                <input
                  type="file"
                  accept="audio/*"
                  onChange={e => {
                    setAudio(e.target.files?.[0] ?? null)
                    setFeedback('')
                  }}
                  className="mt-2 block w-full text-xs"
                />
              </label>
              <p className="text-muted my-2 text-xs">
                选择含语音的短音频（不超过 5
                MB），测试连接与识别结果。测试不保存设置，也不会加入收藏库。
              </p>
              <button
                type="button"
                disabled={
                  !remote.url ||
                  !audio ||
                  audio.size > 5 * 1024 * 1024 ||
                  (remote.protocol === 'openai' && !remote.model.trim())
                }
                onClick={() => test.mutate()}
                className={button}
              >
                {test.isPending ? '正在测试转写…' : '测试连接与转写'}
              </button>
            </div>
          </>
        )}
        {local && (
          <>
            <label className="text-sm sm:col-span-2">
              Whisper 模型规格
              <LibrarySelect
                ariaLabel="Whisper 模型规格"
                value={size}
                onChange={value => change(() => setSize(value))}
                disabled={busy}
                className="mt-1"
                options={(
                  current.whisper_model_sizes ?? ['tiny', 'base', 'small', 'medium', 'large-v3']
                ).map(value => ({ value, label: value }))}
              />
            </label>
            <div className="sm:col-span-2">
              <h3 className="text-sm font-medium">本地转写模型</h3>
              {models.isError && (
                <ReadError
                  message="暂时无法读取模型下载状态，请重试。"
                  retry={() => void models.refetch()}
                  pending={models.isFetching}
                />
              )}
              <ul className="mt-2 flex flex-wrap gap-2">
                {rows.map(row => (
                  <li
                    key={row.model_size}
                    className="border-line flex items-center gap-2 rounded border p-2 text-xs"
                  >
                    <span>{row.model_size}</span>
                    <span>
                      {row.downloaded
                        ? '已下载'
                        : row.downloading
                          ? '下载中'
                          : row.failed
                            ? '下载失败'
                            : '未下载'}
                    </span>
                    {!row.downloaded && (
                      <button
                        type="button"
                        disabled={row.downloading || download.isPending || models.isError}
                        className="lib-focus text-accent"
                        onClick={() => download.mutate(row.model_size)}
                      >
                        {row.failed ? '重试下载' : '下载'}
                      </button>
                    )}
                    {row.failed && row.error && <span>{row.error}</span>}
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
        <div className="flex items-center gap-3 sm:col-span-2">
          <button type="submit" className={`${button} bg-accent text-white`}>
            {save.isPending ? '保存中…' : '保存转写配置'}
          </button>
          <span className="text-muted text-xs">
            {dirty ? '有未保存的更改' : '保存后用于后续转写任务'}
          </span>
        </div>
      </fieldset>
      {feedback && (
        <p role="status" className="text-accent mt-3 text-sm break-words whitespace-pre-wrap">
          {feedback}
        </p>
      )}
      {error && (
        <p role="alert" className="text-warn mt-3 text-sm">
          {error}
        </p>
      )}
    </form>
  )
}

export default function TranscriberSection() {
  const query = useQuery({ queryKey: ['settings', 'ai'], queryFn: getAiSettings })
  return (
    <section
      id="transcriber"
      className="border-line bg-paper mt-5 rounded-[var(--radius-card)] border p-6"
    >
      <h2 className="text-[15px] font-semibold">语音转写</h2>
      <p className="text-muted mt-1 text-xs">
        优先使用平台字幕，没有字幕时使用这里配置的语音服务。
      </p>
      {(query.isError || query.isPaused) && (
        <ReadError
          message="暂时无法读取转写配置，请重试后再编辑。"
          retry={() => void query.refetch()}
          pending={query.isFetching}
        />
      )}
      {query.data ? (
        <fieldset disabled={query.isError || query.isPaused} className="min-w-0">
          <TranscriberForm current={query.data.transcriber} />
        </fieldset>
      ) : (
        query.isPending &&
        !query.isPaused && (
          <p role="status" className="mt-3 text-sm">
            正在读取转写配置…
          </p>
        )
      )}
    </section>
  )
}
