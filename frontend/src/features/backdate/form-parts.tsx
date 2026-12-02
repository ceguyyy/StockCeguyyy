import type { ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

export const SYMBOL_RE = /^[A-Z0-9]{2,10}$/

interface FieldProps {
  label: ReactNode
  htmlFor?: string
  /** Small text under the control: what the value means or what happens when it is left empty. */
  hint?: ReactNode
  className?: string
  children: ReactNode
}

/** One labelled form control, so every field in a row lines up the same way. */
export function Field({ label, htmlFor, hint, className, children }: FieldProps) {
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      {htmlFor ? (
        <Label htmlFor={htmlFor}>{label}</Label>
      ) : (
        <span className="text-sm leading-none font-medium">{label}</span>
      )}
      {children}
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

export function SymbolInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Input
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value.toUpperCase().trim())}
      placeholder="BBCA"
      className="num uppercase"
      maxLength={10}
      autoComplete="off"
      spellCheck={false}
    />
  )
}

export interface DatePreset {
  label: string
  value: string
}

/** Quick picks under a date field; the one matching the current value is highlighted. */
export function DatePresets({ presets, value, onPick }: { presets: DatePreset[]; value: string; onPick: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label="Pilihan cepat tanggal">
      {presets.map((p) => {
        const active = p.value === value
        return (
          <Button
            key={p.label}
            type="button"
            size="sm"
            variant={active ? "secondary" : "ghost"}
            className={cn("h-6 px-2 text-xs text-muted-foreground", active && "font-semibold text-foreground")}
            aria-pressed={active}
            onClick={() => onPick(p.value)}
          >
            {p.label}
          </Button>
        )
      })}
    </div>
  )
}

interface FormFooterProps {
  /** Options such as checkboxes, on the left. */
  options: ReactNode
  /** Why the submit button is disabled, or what pressing it will do. */
  status: ReactNode
  isBlocked?: boolean
  children: ReactNode
}

/** Bottom bar of a form: options left, status + primary action right. */
export function FormFooter({ options, status, isBlocked, children }: FormFooterProps) {
  return (
    <div className="-mx-6 -mb-6 mt-6 flex flex-col gap-3 rounded-b-xl border-t bg-muted/40 px-6 py-4 sm:flex-row sm:items-center">
      <div className="flex flex-col gap-2">{options}</div>
      <div className="flex items-center gap-3 sm:ml-auto">
        <p className={cn("text-xs sm:text-right", isBlocked ? "text-loss" : "text-muted-foreground")} aria-live="polite">
          {status}
        </p>
        {children}
      </div>
    </div>
  )
}
