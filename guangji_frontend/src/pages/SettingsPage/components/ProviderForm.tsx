import { useId, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  createProvider,
  updateProvider,
  discoverProviderModels,
  testProviderModel,
  type AiProviderInfo,
} from '@/services/settings'

const input = 'lib-focus mt-1 w-full rounded-md border border-line bg-canvas px-3 py-2 text-sm'
const button = 'lib-focus rounded-md border border-line px-3 py-2 text-sm disabled:opacity-50'

export default function ProviderForm({
  provider,
  onSaved,
  onCancel,
}: {
  provider?: AiProviderInfo
  onSaved: () => void
  onCancel: () => void
}) {
  const listId = useId()
  const [name, setName] = useState(provider?.name ?? '')
  const [url, setUrl] = useState(provider?.base_url ?? '')
  const [key, setKey] = useState('')
  const [model, setModel] = useState(provider?.models[0] ?? '')
  const [models, setModels] = useState(provider?.models ?? [])
  const [discovered, setDiscovered] = useState<string[]>([])
  const [useDefault, setUseDefault] = useState(!provider)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const probe = () => ({
    provider_id: provider?.id,
    base_url: url.trim(),
    api_key: key.trim(),
    model_name: model.trim(),
  })
  const change = (fn: () => void) => {
    fn()
    setFeedback('')
    setError('')
  }
  const action = useMutation({
    mutationFn: async (kind: 'discover' | 'test' | 'save') => {
      setError('')
      setFeedback('')
      if (kind === 'discover') {
        const result = await discoverProviderModels(probe())
        setDiscovered(result.models)
        if (!model && result.models.length === 1) setModel(result.models[0])
        setFeedback(
          result.models.length
            ? `发现 ${result.models.length} 个模型，请选择或输入模型名称。`
            : '未发现模型，请手动输入模型名称后测试。'
        )
      } else if (kind === 'test') {
        await testProviderModel(probe())
        setFeedback(`模型 ${model.trim()} 调用成功。保存后生效。`)
      } else {
        const names = [...new Set([...models, model.trim()].filter(Boolean))]
        const payload = {
          name: name.trim() || new URL(url.trim()).hostname,
          base_url: url.trim(),
          api_key: key.trim(),
          model_names: names,
          model_name: model.trim(),
          set_default: useDefault,
        }
        if (provider) await updateProvider(provider.id, payload)
        else await createProvider(payload)
        onSaved()
      }
    },
    onError: (err: { msg?: string }) => setError(err.msg || '请检查服务地址和配置后重试'),
  })
  const canConnect = Boolean(url.trim() && (key.trim() || provider?.configured))
  return (
    <form
      onSubmit={event => {
        event.preventDefault()
        action.mutate('save')
      }}
      className="border-line mt-4 rounded-xl border p-4"
    >
      <h3 className="font-medium">{provider ? '编辑模型服务' : '自定义模型服务'}</h3>
      <p className="text-muted mt-1 text-xs">
        支持 OpenAI 兼容接口。填写地址与密钥后获取模型，也可直接手动输入。
      </p>
      <fieldset disabled={action.isPending} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
        <label className="text-sm sm:col-span-2">
          服务地址（Endpoint）
          <input
            required
            type="url"
            value={url}
            onChange={e =>
              change(() => {
                setUrl(e.target.value)
                setDiscovered([])
              })
            }
            placeholder="https://api.example.com/v1"
            className={input}
          />
          <span className="text-muted mt-1 block text-xs">
            填写 API 基础地址，保留服务要求的 /v1 等前缀，不填写 /chat/completions。
          </span>
        </label>
        <label className="text-sm sm:col-span-2">
          API Key
          <input
            required={!provider?.configured}
            type="password"
            autoComplete="new-password"
            value={key}
            onChange={e => change(() => setKey(e.target.value))}
            placeholder={provider?.configured ? '已保存密钥；留空保持不变' : '输入 API Key'}
            className={input}
          />
        </label>
        <div className="sm:col-span-2">
          <button
            type="button"
            disabled={!canConnect}
            onClick={() => action.mutate('discover')}
            className={button}
          >
            {action.isPending && action.variables === 'discover' ? '获取中…' : '获取模型列表'}
          </button>
        </div>
        <label className="text-sm sm:col-span-2">
          模型名称
          <input
            list={listId}
            value={model}
            onChange={e => change(() => setModel(e.target.value))}
            placeholder="选择发现的模型，或手动输入模型 ID"
            className={input}
          />
          <datalist id={listId}>
            {[...new Set([...discovered, ...models])].map(value => (
              <option key={value} value={value} />
            ))}
          </datalist>
          <span className="text-muted mt-1 block text-xs">
            列表接口不可用时，仍可手动输入并测试。模型测试会发送一条简短请求。
          </span>
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button
            type="button"
            disabled={!canConnect || !model.trim()}
            onClick={() => action.mutate('test')}
            className={button}
          >
            {action.isPending && action.variables === 'test' ? '测试中…' : '测试模型'}
          </button>
          <button
            type="button"
            disabled={!model.trim()}
            onClick={() => {
              setModels([...new Set([...models, model.trim()])])
              setFeedback('模型已加入待保存列表')
            }}
            className={button}
          >
            加入模型列表
          </button>
        </div>
        {models.length > 0 && (
          <div className="sm:col-span-2">
            <p className="text-muted mb-2 text-xs">已选模型（保存后生效）</p>
            <ul className="flex flex-wrap gap-2">
              {models.map(value => (
                <li
                  key={value}
                  className="border-line flex items-center gap-2 rounded border px-2 py-1 text-xs"
                >
                  <span>{value}</span>
                  <button
                    type="button"
                    aria-label={`移除模型 ${value}`}
                    onClick={() =>
                      change(() => {
                        setModels(models.filter(m => m !== value))
                        if (model === value) setModel('')
                      })
                    }
                    className="lib-focus px-1"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <label className="text-sm sm:col-span-2">
          服务名称（可选）
          <input
            value={name}
            maxLength={80}
            onChange={e => setName(e.target.value)}
            placeholder="默认使用地址中的主机名"
            className={input}
          />
        </label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            checked={useDefault}
            onChange={e => setUseDefault(e.target.checked)}
            disabled={Boolean(provider && !provider.enabled)}
          />
          将当前模型用于 AI 笔记与问答
        </label>
        <div className="flex gap-2 sm:col-span-2">
          <button
            type="submit"
            disabled={!canConnect || (useDefault && !model.trim())}
            className={`${button} bg-accent text-white`}
          >
            {action.isPending && action.variables === 'save'
              ? '保存中…'
              : useDefault
                ? '保存并使用'
                : '保存服务'}
          </button>
          <button type="button" onClick={onCancel} className={button}>
            取消
          </button>
        </div>
      </fieldset>
      {feedback && (
        <p role="status" className="text-accent mt-3 text-sm">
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
