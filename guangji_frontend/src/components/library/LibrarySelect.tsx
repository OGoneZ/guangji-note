import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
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
}: LibrarySelectProps) {
  const filter = variant === 'filter'

  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={ariaLabel}
        className={[
          'lib-focus lib-tap group gap-2 rounded-[var(--radius-control)] text-[12px] text-ink transition-colors data-[state=open]:[&>svg]:rotate-180',
          filter
            ? 'h-8 w-auto min-w-[104px] border-transparent bg-transparent px-2 hover:border-line hover:bg-accent-soft data-[state=open]:border-line-strong data-[state=open]:bg-paper'
            : 'h-[42px] w-full border-line bg-[#fafcf8] px-3 hover:border-line-strong data-[state=open]:border-[#77a189] data-[state=open]:bg-paper',
          className,
        ].join(' ')}
      >
        <SelectValue placeholder={placeholder} />
        <ChevronDown
          className="h-3.5 w-3.5 shrink-0 text-[#839080] transition-transform"
          aria-hidden="true"
        />
      </SelectTrigger>
      <SelectContent
        position="popper"
        sideOffset={6}
        className="z-[60] max-h-[320px] min-w-[var(--radix-select-trigger-width)] rounded-[11px] border-[#dce5d7] bg-[#fffffc] p-1.5 shadow-[0_12px_35px_rgba(36,59,46,0.10),0_2px_5px_rgba(36,59,46,0.03)]"
      >
        <div className="px-2.5 pb-1.5 pt-1.5 text-[10px] tracking-[0.6px] text-[#8b9486]">{ariaLabel}</div>
        {options.map(option => (
          <SelectItem
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className="lib-focus min-h-[40px] cursor-pointer rounded-md py-2 pl-2.5 pr-8 text-[12px] text-ink-soft data-[highlighted]:bg-[#e4eedf] data-[highlighted]:text-[#315842] data-[state=checked]:bg-accent-wash data-[state=checked]:font-semibold data-[state=checked]:text-[#2f6248]"
          >
            <span className="flex flex-col gap-0.5">
              <span>{option.label}</span>
              {option.description && (
                <span className="text-[10px] font-normal text-[#899481]">{option.description}</span>
              )}
            </span>
          </SelectItem>
        ))}
        {footer}
      </SelectContent>
    </Select>
  )
}
