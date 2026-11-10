import { useEffect, useRef, useState, type ReactNode } from 'react'
import '@/styles/choice.css'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

/**
 * One selection control for every library surface (filters, forms, settings).
 *
 * Radix supplies the behaviour — portal, typeahead, arrow keys, Escape,
 * focus return, collision-aware positioning — so the design only owns
 * appearance. Variants differ in weight, not in behaviour.
 */
export interface LibrarySelectOption {
  value: string
  label: string
  description?: string
  disabled?: boolean
}

interface LibrarySelectProps {
  value: string
  onChange: (value: string) => void
  options: LibrarySelectOption[]
  ariaLabel: string
  placeholder?: string
  variant?: 'filter' | 'field'
  className?: string
  disabled?: boolean
  footer?: ReactNode
}

export default function LibrarySelect({
  value,
  onChange,
  options,
  ariaLabel,
  placeholder = '请选择',
  variant = 'field',
  className = '',
  footer,
  disabled = false,
}: LibrarySelectProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (trigger.current?.matches(':disabled')) setOpen(false)
    })
    for (let node: Element | null = trigger.current; node; node = node.parentElement)
      observer.observe(node, { attributes: true, attributeFilter: ['disabled'] })
    return () => observer.disconnect()
  }, [])
  const filter = variant === 'filter'

  return (
    <Select
      value={value}
      onValueChange={next => {
        if (!trigger.current?.matches(':disabled')) onChange(next)
      }}
      disabled={disabled}
      open={open}
      onOpenChange={next => {
        if (!next || !trigger.current?.matches(':disabled')) setOpen(next)
      }}
    >
      <SelectTrigger
        ref={trigger}
        aria-label={ariaLabel}
        data-variant={filter ? 'filter' : 'field'}
        className={`choice-trigger ${className}`}
      >
        <SelectValue placeholder={placeholder}>
          {options.find(option => option.value === value)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        position="popper"
        sideOffset={6}
        align="start"
        collisionPadding={12}
        className="choice-panel"
      >
        <div className="choice-caption">{ariaLabel}</div>
        {options.map(option => (
          <SelectItem
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className="choice-option"
          >
            <span className="flex flex-col gap-0.5">
              <span>{option.label}</span>
              {option.description && (
                <span className="choice-description">{option.description}</span>
              )}
            </span>
          </SelectItem>
        ))}
        {footer}
      </SelectContent>
    </Select>
  )
}
