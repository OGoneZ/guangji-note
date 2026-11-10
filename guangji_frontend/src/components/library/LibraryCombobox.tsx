import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import '@/styles/choice.css'

/** Editable model picker: suggestions never prevent a manual model ID. */
export default function LibraryCombobox({
  value,
  onChange,
  options,
  ariaLabel,
  placeholder,
  disabled = false,
}: {
  value: string
  onChange: (value: string) => void
  options: string[]
  ariaLabel: string
  placeholder?: string
  disabled?: boolean
}) {
  const id = useId()
  const field = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [active, setActive] = useState(-1)
  const [position, setPosition] = useState<CSSProperties>({})
  const matches = [...new Set(options)].filter(option =>
    option.toLowerCase().includes(filter.toLowerCase())
  )
  const show = () => {
    if (input.current?.matches(':disabled')) return
    setFilter('')
    setActive(-1)
    setOpen(true)
  }
  const select = (option: string) => {
    if (input.current?.matches(':disabled')) return
    onChange(option)
    setOpen(false)
    input.current?.focus()
  }
  useEffect(() => {
    if (!open) return
    const place = () => {
      const rect = input.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(rect.width, innerWidth - 24)
      const below = innerHeight - rect.bottom - 12
      const above = rect.top - 12
      const upwards = below < 240 && above > below
      setPosition({
        position: 'fixed',
        width,
        left: Math.max(12, Math.min(rect.left, innerWidth - width - 12)),
        maxHeight: Math.max(48, Math.min(320, (upwards ? above : below) - 6)),
        ...(upwards ? { bottom: innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      })
    }
    const outside = (event: PointerEvent) => {
      if (
        !field.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node)
      )
        setOpen(false)
    }
    const observer = new MutationObserver(() => {
      if (input.current?.matches(':disabled')) setOpen(false)
    })
    for (let node: Element | null = input.current; node; node = node.parentElement)
      observer.observe(node, { attributes: true, attributeFilter: ['disabled'] })
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    document.addEventListener('pointerdown', outside)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside)
    }
  }, [open])
  useEffect(() => {
    if (active >= 0)
      document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, id])
  return (
    <div ref={field} className="choice-field mt-1">
      <input
        ref={input}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open && !disabled && matches.length > 0}
        aria-controls={open && matches.length ? id : undefined}
        aria-autocomplete="list"
        aria-activedescendant={
          open && active >= 0 && matches[active] ? `${id}-${active}` : undefined
        }
        autoComplete="off"
        disabled={disabled}
        className="choice-trigger"
        value={value}
        placeholder={placeholder}
        onFocus={show}
        onClick={() => {
          if (!open) show()
        }}
        onBlur={() => setOpen(false)}
        onChange={event => {
          onChange(event.target.value)
          setFilter(event.target.value)
          setActive(-1)
          setOpen(true)
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            if (open) {
              event.preventDefault()
              event.stopPropagation()
            }
            setOpen(false)
          } else if (event.key === 'Tab') setOpen(false)
          else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) show()
            setActive(current =>
              matches.length
                ? (current + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length
                : -1
            )
          } else if (event.key === 'Enter' && open && matches[active]) {
            event.preventDefault()
            select(matches[active])
          }
        }}
      />
      <button
        type="button"
        className="choice-toggle"
        aria-label={`${open ? '收起' : '展开'}${ariaLabel}选项`}
        disabled={disabled}
        tabIndex={-1}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          if (open) setOpen(false)
          else {
            input.current?.focus()
            show()
          }
        }}
      >
        <ChevronDown className="choice-chevron" aria-hidden="true" />
      </button>
      {!matches.length && (
        <p role="status" className="choice-hint">
          {options.length
            ? '没有匹配的模型，可继续使用手动输入的名称。'
            : '暂无候选模型，可手动输入模型 ID。'}
        </p>
      )}
      {open &&
        matches.length > 0 &&
        !disabled &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="listbox"
            aria-label={`${ariaLabel}选项`}
            className="choice-panel"
            style={position}
          >
            <div className="choice-caption">可选模型 · 支持手动输入</div>
            {matches.length ? (
              matches.map((option, index) => (
                <div
                  key={option}
                  id={`${id}-${index}`}
                  role="option"
                  aria-selected={option === value}
                  data-active={index === active}
                  className="choice-option"
                  onMouseDown={event => event.preventDefault()}
                  onMouseMove={() => setActive(index)}
                  onClick={() => select(option)}
                >
                  {option}
                  {option === value && <Check className="choice-check" aria-hidden="true" />}
                </div>
              ))
            ) : (
              <div className="choice-empty">
                {options.length
                  ? '没有匹配的模型，可继续使用手动输入的名称。'
                  : '暂无候选模型，可手动输入模型 ID。'}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  )
}
