import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { pct, polarity } from "@/lib/format"
import type { SignalType } from "@/lib/types"
import { cn } from "@/lib/utils"

const POLARITY_TEXT = { gain: "text-gain", loss: "text-loss", flat: "text-muted-foreground" } as const

interface DeltaProps {
  value: number | null | undefined
  digits?: number
  className?: string
  showIcon?: boolean
}

/** A percentage change: sign + arrow + color, so direction never relies on color alone. */
export function Delta({ value, digits = 2, className, showIcon = true }: DeltaProps) {
  const p = polarity(value)
  const Icon = p === "gain" ? ArrowUpRight : p === "loss" ? ArrowDownRight : Minus
  return (
    <span className={cn("num inline-flex items-center gap-0.5", POLARITY_TEXT[p], className)}>
      {showIcon && value !== null && value !== undefined && <Icon className="size-3.5" aria-hidden />}
      {pct(value, digits)}
    </span>
  )
}

const SIGNAL_STYLE: Record<SignalType, string> = {
  STRONG_BUY: "bg-gain text-white",
  BUY: "bg-gain/15 text-gain ring-1 ring-gain/30",
  HOLD: "bg-hold/15 text-hold ring-1 ring-hold/30",
  SELL: "bg-loss/15 text-loss ring-1 ring-loss/30",
  STRONG_SELL: "bg-loss text-white",
}

interface SignalBadgeProps {
  signal: SignalType
  size?: "sm" | "lg"
}

export function SignalBadge({ signal, size = "sm" }: SignalBadgeProps) {
  return (
    <Badge
      className={cn(
        "border-0 font-semibold tracking-wide",
        size === "lg" && "px-4 py-1.5 text-base",
        SIGNAL_STYLE[signal],
      )}
    >
      {signal.replace("_", " ")}
    </Badge>
  )
}

interface VerdictProps {
  correct: boolean | null
}

/** ✓ / ✗ / – for "was the signal right?", with a text label for screen readers. */
export function Verdict({ correct }: VerdictProps) {
  if (correct === null) return <span className="text-muted-foreground" aria-label="tidak dinilai">–</span>
  return correct ? (
    <span className="font-bold text-gain" aria-label="benar">✓</span>
  ) : (
    <span className="font-bold text-loss" aria-label="salah">✗</span>
  )
}
