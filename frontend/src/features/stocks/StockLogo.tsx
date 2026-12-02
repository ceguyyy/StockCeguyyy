import { useState } from "react"

interface StockLogoProps {
  symbol: string
  logoUrl?: string | null
  size?: "sm" | "md"
}

export function StockLogo({ symbol, logoUrl, size = "md" }: StockLogoProps) {
  const [failed, setFailed] = useState(false)
  const sizeClass = size === "sm" ? "size-8 text-[10px]" : "size-10 text-xs"
  return (
    <span className={`grid shrink-0 place-items-center overflow-hidden rounded-full bg-background font-semibold text-muted-foreground ${sizeClass}`} aria-hidden="true">
      {logoUrl && !failed ? (
        <img src={logoUrl} alt="" className="size-full object-contain p-0.5" loading="lazy" onError={() => setFailed(true)} />
      ) : (
        symbol.slice(0, 2)
      )}
    </span>
  )
}
