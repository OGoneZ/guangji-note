import { Link, useLocation } from 'react-router-dom'

export default function ConfigureServiceLink({
  section = 'ai',
}: {
  section?: 'ai' | 'transcriber' | 'platforms'
}) {
  const location = useLocation()
  return (
    <Link
      to={`/settings#${section}`}
      state={{ from: location.pathname + location.search }}
      className="lib-focus text-accent mt-2 inline-block rounded text-sm underline"
    >
      {section === 'ai'
        ? '配置模型服务'
        : section === 'transcriber'
          ? '检查语音转写设置'
          : '检查平台连接'}
    </Link>
  )
}
