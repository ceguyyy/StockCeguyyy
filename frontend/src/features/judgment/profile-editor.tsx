import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState, type FormEvent, type ReactNode } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api } from "@/lib/api"
import type { Horizon, JudgmentParams, JudgmentProfile, RiskAppetite } from "@/lib/types"

/** Every query whose result depends on the active profile. */
export const JUDGMENT_KEY = ["judgment"] as const
export const PROFILE_DEPENDENT_KEYS = [JUDGMENT_KEY, ["outlook"]] as const

export const RISK_LABELS: Record<RiskAppetite, string> = { rendah: "Rendah", sedang: "Sedang", tinggi: "Tinggi" }
export const HORIZON_LABELS: Record<Horizon, string> = {
  harian: "Harian (beberapa hari)",
  swing: "Swing (1-4 minggu)",
  menengah: "Menengah (1-6 bulan)",
  panjang: "Panjang (> 6 bulan)",
}

const MAX_NAME = 60
const MAX_DESCRIPTION = 200
const MAX_INSTRUCTIONS = 1000

export type EditorMode = "create" | "edit" | "copy"

type NumberGroup = "weights" | "thresholds" | "rules" | "risk"
interface NumberField {
  group: NumberGroup
  key: string
  label: string
  min: number
  max: number
  step?: number
  hint?: string
}

/** Same ranges as core/judgment.py validate(). */
const FIELDS: NumberField[] = [
  { group: "weights", key: "momentum", label: "Momentum", min: 0, max: 100 },
  { group: "weights", key: "trend", label: "Tren", min: 0, max: 100 },
  { group: "weights", key: "volatility", label: "Volatilitas rendah", min: 0, max: 100 },
  { group: "thresholds", key: "strong_buy", label: "STRONG BUY ≥", min: 0, max: 100 },
  { group: "thresholds", key: "buy", label: "BUY ≥", min: 0, max: 100 },
  { group: "thresholds", key: "hold", label: "HOLD ≥", min: 0, max: 100, hint: "Di bawahnya SELL" },
  { group: "rules", key: "score_swing", label: "Perubahan skor sebulan", min: 1, max: 50, hint: "Naik/turun sebanyak ini mendorong HOLD ke BUY/SELL" },
  { group: "rules", key: "momentum_strong", label: "Momentum kuat ≥", min: 0, max: 100, hint: "Keyakinan beli +10" },
  { group: "rules", key: "momentum_weak", label: "Momentum lemah ≤", min: 0, max: 100, hint: "Keyakinan −10" },
  { group: "rules", key: "rsi_overbought", label: "RSI jenuh beli ≥", min: 50, max: 100, hint: "BUY ditahan jadi HOLD" },
  { group: "rules", key: "rsi_oversold", label: "RSI jenuh jual ≤", min: 0, max: 50, hint: "SELL ditahan jadi HOLD" },
  { group: "risk", key: "stop_loss_pct", label: "Stop loss (%)", min: 0.5, max: 50, step: 0.5, hint: "Di bawah harga masuk" },
  { group: "risk", key: "target_pct", label: "Target (%)", min: 0.5, max: 200, step: 0.5, hint: "Di atas harga masuk" },
]

const TITLES: Record<EditorMode, (name: string) => string> = {
  create: () => "Profil baru",
  edit: (name) => `Ubah profil ${name}`,
  copy: (name) => `Profil baru dari ${name}`,
}

const fieldId = (f: NumberField) => `${f.group}.${f.key}`

interface Draft {
  name: string
  description: string
  numbers: Record<string, string>
  risk_appetite: RiskAppetite
  horizon: Horizon
  instructions: string
}

function toDraft(p: JudgmentProfile, copy: boolean): Draft {
  const numbers: Record<string, string> = {}
  for (const f of FIELDS) {
    const group = p[f.group] as Record<string, number>
    numbers[fieldId(f)] = String(group[f.key])
  }
  return {
    name: copy ? `${p.name} (salinan)`.slice(0, MAX_NAME) : p.name,
    description: p.description,
    numbers,
    risk_appetite: p.ai.risk_appetite,
    horizon: p.ai.horizon,
    instructions: p.ai.instructions,
  }
}

function toParams(d: Draft): JudgmentParams {
  const n = (f: string) => Number(d.numbers[f])
  return {
    weights: { momentum: n("weights.momentum"), trend: n("weights.trend"), volatility: n("weights.volatility") },
    thresholds: { strong_buy: n("thresholds.strong_buy"), buy: n("thresholds.buy"), hold: n("thresholds.hold") },
    rules: {
      score_swing: n("rules.score_swing"),
      momentum_strong: n("rules.momentum_strong"),
      momentum_weak: n("rules.momentum_weak"),
      rsi_overbought: n("rules.rsi_overbought"),
      rsi_oversold: n("rules.rsi_oversold"),
    },
    risk: { stop_loss_pct: n("risk.stop_loss_pct"), target_pct: n("risk.target_pct") },
    ai: { risk_appetite: d.risk_appetite, horizon: d.horizon, instructions: d.instructions.trim() },
  }
}

/** Field errors keyed by field id ("name", "weights.momentum", ...); mirrors the backend rules. */
function validate(d: Draft): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!d.name.trim()) errors.name = "Nama wajib diisi."
  for (const f of FIELDS) {
    const raw = d.numbers[fieldId(f)]
    const v = Number(raw)
    if (raw.trim() === "" || !Number.isFinite(v)) errors[fieldId(f)] = "Isi angka."
    else if (v < f.min || v > f.max) errors[fieldId(f)] = `${f.min}–${f.max}`
  }
  const p = toParams(d)
  if (!errors["weights.momentum"] && p.weights.momentum + p.weights.trend + p.weights.volatility <= 0) {
    errors["weights.momentum"] = "Total bobot harus > 0."
  }
  if (!(p.thresholds.strong_buy > p.thresholds.buy)) errors["thresholds.strong_buy"] ??= "Harus > BUY."
  if (!(p.thresholds.buy > p.thresholds.hold)) errors["thresholds.buy"] ??= "Harus > HOLD."
  if (!(p.rules.momentum_weak < p.rules.momentum_strong)) errors["rules.momentum_weak"] ??= "Harus < momentum kuat."
  return errors
}

/** Lowercase slug of the name, made unique against existing ids. */
function newId(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "profil"
  let id = base
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`
  return id
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="space-y-3 rounded-lg border p-4">
      <legend className="flex items-center gap-2 px-1 text-sm font-semibold">
        {title}
        {aside}
      </legend>
      {children}
    </fieldset>
  )
}

function NumberInput({ f, draft, error, onChange }: { f: NumberField; draft: Draft; error?: string; onChange: (v: string) => void }) {
  const id = fieldId(f)
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id} className="text-xs">{f.label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        min={f.min}
        max={f.max}
        step={f.step ?? 1}
        value={draft.numbers[id]}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        className="num"
      />
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : (
        f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>
      )}
    </div>
  )
}

interface ProfileEditorProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The profile to edit, to copy from ("copy"), or the starting values ("create"). */
  source: JudgmentProfile
  mode: EditorMode
  takenIds: string[]
  riskOptions: RiskAppetite[]
  horizonOptions: Horizon[]
}

export function ProfileEditor({ open, onOpenChange, source, mode, takenIds, riskOptions, horizonOptions }: ProfileEditorProps) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState(() => toDraft(source, mode === "copy"))
  const [submitted, setSubmitted] = useState(false)
  const errors = validate(draft)
  const shown = submitted ? errors : {}

  const save = useMutation({
    mutationFn: () => {
      const body = { name: draft.name.trim(), description: draft.description.trim(), ...toParams(draft) }
      return mode === "edit"
        ? api.put<JudgmentProfile>(`/api/judgment/profiles/${source.id}`, body)
        : api.post<JudgmentProfile>("/api/judgment/profiles", { ...body, id: newId(draft.name, new Set(takenIds)) })
    },
    onSuccess: (saved) => {
      toast.success(`Profil “${saved.name}” disimpan`)
      PROFILE_DEPENDENT_KEYS.forEach((queryKey) => queryClient.invalidateQueries({ queryKey }))
      onOpenChange(false)
    },
    onError: (e) => toast.error(e.message),
  })

  const setNumber = (id: string, v: string) => setDraft((d) => ({ ...d, numbers: { ...d.numbers, [id]: v } }))
  const field = (f: NumberField) => (
    <NumberInput key={fieldId(f)} f={f} draft={draft} error={shown[fieldId(f)]} onChange={(v) => setNumber(fieldId(f), v)} />
  )
  const group = (g: NumberGroup) => FIELDS.filter((f) => f.group === g).map(field)

  const p = toParams(draft)
  const weightTotal = p.weights.momentum + p.weights.trend + p.weights.volatility
  const share = (v: number) => (weightTotal > 0 && Number.isFinite(v) ? `${Math.round((v / weightTotal) * 100)}%` : "–")

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setSubmitted(true)
    if (Object.keys(errors).length) {
      toast.error("Ada isian yang belum benar.")
      return
    }
    save.mutate()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{TITLES[mode](source.name)}</DialogTitle>
            <DialogDescription>
              Parameter ini dipakai untuk skor, sinyal BUY/HOLD/SELL, stop loss/target, dan gaya analisa AI saat profil aktif.
              {source.builtin && mode === "edit" && " Ini profil bawaan: nilai aslinya bisa dikembalikan dengan Reset."}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-[1fr_1.5fr]">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="profile-name">Nama</Label>
              <Input
                id="profile-name"
                value={draft.name}
                maxLength={MAX_NAME}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                aria-invalid={!!shown.name}
              />
              {shown.name && <p className="text-xs text-destructive">{shown.name}</p>}
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="profile-description">Deskripsi</Label>
              <Input
                id="profile-description"
                value={draft.description}
                maxLength={MAX_DESCRIPTION}
                onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                placeholder="Untuk apa profil ini"
              />
            </div>
          </div>

          <Section
            title="Bobot skor"
            aside={
              <span className="num font-normal text-muted-foreground">
                → {share(p.weights.momentum)} / {share(p.weights.trend)} / {share(p.weights.volatility)}
              </span>
            }
          >
            <p className="text-xs text-muted-foreground">Bobot dinormalkan, jadi totalnya tidak harus 100.</p>
            <div className="grid gap-3 sm:grid-cols-3">{group("weights")}</div>
          </Section>

          <Section title="Batas sinyal (skor gabungan 0–100)">
            <div className="grid gap-3 sm:grid-cols-3">{group("thresholds")}</div>
          </Section>

          <Section title="Aturan penyesuaian">
            <div className="grid gap-3 sm:grid-cols-3">{group("rules")}</div>
          </Section>

          <Section title="Risiko">
            <div className="grid gap-3 sm:grid-cols-2">{group("risk")}</div>
          </Section>

          <Section title="Gaya penilaian AI">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid content-start gap-1.5">
                <Label htmlFor="ai-risk" className="text-xs">Toleransi risiko</Label>
                <Select value={draft.risk_appetite} onValueChange={(v) => setDraft((d) => ({ ...d, risk_appetite: v as RiskAppetite }))}>
                  <SelectTrigger id="ai-risk" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {riskOptions.map((r) => <SelectItem key={r} value={r}>{RISK_LABELS[r] ?? r}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid content-start gap-1.5">
                <Label htmlFor="ai-horizon" className="text-xs">Horizon investasi</Label>
                <Select value={draft.horizon} onValueChange={(v) => setDraft((d) => ({ ...d, horizon: v as Horizon }))}>
                  <SelectTrigger id="ai-horizon" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {horizonOptions.map((h) => <SelectItem key={h} value={h}>{HORIZON_LABELS[h] ?? h}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ai-instructions" className="text-xs">Instruksi tambahan untuk AI</Label>
              <textarea
                id="ai-instructions"
                rows={3}
                maxLength={MAX_INSTRUCTIONS}
                value={draft.instructions}
                onChange={(e) => setDraft((d) => ({ ...d, instructions: e.target.value }))}
                placeholder="Mis. utamakan dividen, waspadai saham dengan volume tipis"
                className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
              />
              <p className="num text-right text-xs text-muted-foreground">{draft.instructions.length}/{MAX_INSTRUCTIONS}</p>
            </div>
          </Section>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Batal</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? "Menyimpan…" : "Simpan profil"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
