import mark from '@/assets/icon.svg'

interface BrandLogoProps {
  size?: number
  iconOnly?: boolean
  subtitle?: boolean
  className?: string
}

export default function BrandLogo({ size = 36, iconOnly = false, subtitle = false, className = '' }: BrandLogoProps) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-2.5 ${className}`}>
      <img src={mark} width={size} height={size} alt={iconOnly ? '广记' : ''} className="block shrink-0" />
      {!iconOnly && (
        <span className="leading-tight">
          <span className="block text-[20px] font-semibold tracking-[2px] text-ink">广记</span>
          {subtitle && <span className="mt-1 block text-[11px] tracking-[1px] text-muted">个人内容收藏库</span>}
        </span>
      )}
    </span>
  )
}
