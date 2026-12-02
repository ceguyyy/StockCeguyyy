import { ChevronDown, ChevronUp } from "lucide-react"
import { type ReactNode, useEffect, useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface ExpandableProps {
  children: ReactNode
  /** Height (px) shown while collapsed. */
  collapsedHeight?: number
  /** Start expanded (e.g. when the text is the main thing on the page). */
  defaultExpanded?: boolean
  className?: string
}

/**
 * Long text cut to a fixed height with a fade and a "show all / show less" toggle.
 * The toggle only appears when the content is actually taller than the cut.
 */
export function Expandable({ children, collapsedHeight = 220, defaultExpanded = false, className }: ExpandableProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [overflows, setOverflows] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const regionId = useId()

  // Re-measure when the content or the width changes (markdown, window resize).
  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const measure = () => setOverflows(el.scrollHeight > collapsedHeight + 24)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [collapsedHeight])

  const isCut = overflows && !expanded
  return (
    <div className={className}>
      <div
        id={regionId}
        className={cn("relative overflow-hidden", isCut && "[mask-image:linear-gradient(to_bottom,black_70%,transparent)]")}
        style={isCut ? { maxHeight: collapsedHeight } : undefined}
      >
        <div ref={contentRef}>{children}</div>
      </div>
      {overflows && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-1 h-7 px-2 text-xs text-muted-foreground"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <><ChevronUp /> Ringkas</> : <><ChevronDown /> Tampilkan semua</>}
        </Button>
      )}
    </div>
  )
}
