export default function ReadError({
  message,
  retry,
  pending = false,
}: {
  message: string
  retry: () => void
  pending?: boolean
}) {
  return (
    <div
      role="alert"
      className="border-line bg-paper text-warn my-4 flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm"
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={retry}
        disabled={pending}
        className="lib-focus lib-tap text-accent underline disabled:opacity-50"
      >
        {pending ? '重试中…' : '重试'}
      </button>
    </div>
  )
}
