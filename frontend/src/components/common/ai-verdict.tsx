import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react"

import { SignalBadge } from "@/components/common/market"
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { AiVerdict } from "@/lib/types"

const DIRECTION = {
  NAIK: { icon: ArrowUpRight, className: "text-gain", label: "naik" },
  TURUN: { icon: ArrowDownRight, className: "text-loss", label: "turun" },
  DATAR: { icon: Minus, className: "text-muted-foreground", label: "datar" },
} as const

/** The AI's own call: its signal, confidence and expected direction over its horizon. */
export function AiVerdictBadge({ verdict, compact = false }: { verdict: AiVerdict; compact?: boolean }) {
  const dir = DIRECTION[verdict.arah] ?? DIRECTION.DATAR
  const Icon = dir.icon
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <SignalBadge signal={verdict.sinyal} />
      <span className={cn("num inline-flex items-center gap-0.5", dir.className)}>
        <Icon className="size-3.5" aria-hidden />
        {compact ? dir.label : `${dir.label} ${verdict.jangka} hari bursa`}
      </span>
      {!compact && verdict.target != null && (
        <span className="num">
          target {num(verdict.target)}
          {verdict.low != null && verdict.high != null && <span className="text-muted-foreground"> ({num(verdict.low)} – {num(verdict.high)})</span>}
        </span>
      )}
      {!compact && <span className="num text-muted-foreground">keyakinan {verdict.keyakinan}%</span>}
    </span>
  )
}
