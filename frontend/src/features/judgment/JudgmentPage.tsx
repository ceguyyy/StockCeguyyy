import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, Copy, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { ErrorState, LoadingRows, PageHeader } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { api } from "@/lib/api"
import { num } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { JudgmentProfile, JudgmentProfiles } from "@/lib/types"

import { DEFAULT_PARAMS } from "@/components/common/signal-explain"

import { type EditorMode, HORIZON_LABELS, JUDGMENT_KEY, PROFILE_DEPENDENT_KEYS, ProfileEditor, RISK_LABELS } from "./profile-editor"

type EditorState = { source: JudgmentProfile; mode: EditorMode } | null

/** Starting values for "Profil baru": the shipped Seimbang rules. */
const BLANK_PROFILE: JudgmentProfile = {
  id: "",
  name: "",
  description: "",
  builtin: false,
  modified: false,
  ...DEFAULT_PARAMS,
  risk: { stop_loss_pct: 8, target_pct: 15 },
  ai: { risk_appetite: "sedang", horizon: "swing", instructions: "" },
}

/** Weight split as a stacked bar; segments separated by a gap, labelled in text below. */
function WeightBar({ w }: { w: JudgmentProfile["weights"] }) {
  const total = w.momentum + w.trend + w.volatility || 1
  const parts = [
    { label: "Momentum", value: w.momentum, className: "bg-chart-1" },
    { label: "Tren", value: w.trend, className: "bg-chart-2" },
    { label: "Volatilitas", value: w.volatility, className: "bg-chart-3" },
  ]
  return (
    <div className="space-y-1.5">
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden>
        {parts.filter((p) => p.value > 0).map((p) => (
          <div key={p.label} className={p.className} style={{ width: `${(p.value / total) * 100}%` }} />
        ))}
      </div>
      <div className="num flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {parts.map((p) => (
          <span key={p.label} className="inline-flex items-center gap-1">
            <span className={cn("size-2 rounded-full", p.className)} aria-hidden />
            {p.label} {Math.round((p.value / total) * 100)}%
          </span>
        ))}
      </div>
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="num text-right">{children}</dd>
    </>
  )
}

interface ProfileCardProps {
  profile: JudgmentProfile
  active: boolean
  busy: boolean
  onUse: () => void
  onCopy: () => void
  onEdit: () => void
  onDelete: () => void
}

function ProfileCard({ profile: p, active, busy, onUse, onCopy, onEdit, onDelete }: ProfileCardProps) {
  return (
    <Card className={cn("h-full gap-4", active && "border-primary ring-1 ring-primary")}>
      <CardHeader className="grid-cols-[minmax(0,1fr)_auto]">
        <CardTitle className="flex items-center gap-2">
          <span className="truncate">{p.name}</span>
        </CardTitle>
        <CardDescription className="line-clamp-2 min-h-10">{p.description || "Tanpa deskripsi."}</CardDescription>
        <CardAction className="flex gap-1">
          {active && <Badge>Aktif</Badge>}
          {p.builtin ? <Badge variant="outline">{p.modified ? "Bawaan · diubah" : "Bawaan"}</Badge> : <Badge variant="secondary">Kustom</Badge>}
        </CardAction>
      </CardHeader>
      <CardContent className="flex-1 space-y-4">
        <WeightBar w={p.weights} />
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
          <Row label="Batas sinyal">SB {num(p.thresholds.strong_buy)} · B {num(p.thresholds.buy)} · H {num(p.thresholds.hold)}</Row>
          <Row label="Ubah skor/bulan">±{num(p.rules.score_swing)}</Row>
          <Row label="Momentum">kuat ≥{num(p.rules.momentum_strong)} · lemah ≤{num(p.rules.momentum_weak)}</Row>
          <Row label="RSI jenuh">beli ≥{num(p.rules.rsi_overbought)} · jual ≤{num(p.rules.rsi_oversold)}</Row>
          <Row label="Stop loss / target">−{num(p.risk.stop_loss_pct, 1)}% / +{num(p.risk.target_pct, 1)}%</Row>
        </dl>
        <div className="rounded-md bg-muted/60 p-3 text-sm">
          <div className="font-medium">
            AI: risiko {RISK_LABELS[p.ai.risk_appetite]?.toLowerCase() ?? p.ai.risk_appetite} ·{" "}
            {HORIZON_LABELS[p.ai.horizon] ?? p.ai.horizon}
          </div>
          {p.ai.instructions && <p className="mt-1 line-clamp-3 text-muted-foreground">{p.ai.instructions}</p>}
        </div>
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onUse} disabled={active || busy} variant={active ? "secondary" : "default"}>
          <Check /> {active ? "Sedang dipakai" : "Pakai"}
        </Button>
        <Button size="sm" variant="outline" onClick={onCopy}><Copy /> Duplikat</Button>
        <Button size="sm" variant="outline" onClick={onEdit}><Pencil /> Ubah</Button>
        {p.builtin ? (
          p.modified && (
            <Button size="sm" variant="ghost" onClick={onDelete} title="Kembalikan ke nilai asli">
              <RotateCcw /> Reset
            </Button>
          )
        ) : (
          <Button size="sm" variant="ghost" onClick={onDelete} className="text-destructive hover:text-destructive">
            <Trash2 /> Hapus
          </Button>
        )}
      </CardFooter>
    </Card>
  )
}

const builtinIds = (data: JudgmentProfiles) => new Set(data.profiles.filter((p) => p.builtin).map((p) => p.id))

export function JudgmentPage() {
  const queryClient = useQueryClient()
  const [editor, setEditor] = useState<EditorState>(null)
  const [toDelete, setToDelete] = useState<JudgmentProfile | null>(null)
  const query = useQuery({ queryKey: JUDGMENT_KEY, queryFn: () => api.get<JudgmentProfiles>("/api/judgment/profiles") })

  const refresh = (data: JudgmentProfiles) => {
    queryClient.setQueryData(JUDGMENT_KEY, data)
    PROFILE_DEPENDENT_KEYS.slice(1).forEach((queryKey) => queryClient.invalidateQueries({ queryKey }))
  }
  const activate = useMutation({
    mutationFn: (id: string) => api.put<JudgmentProfiles>("/api/judgment/active", { id }),
    onSuccess: (data) => {
      refresh(data)
      toast.success(`Profil “${data.profiles.find((p) => p.id === data.active_id)?.name}” sekarang aktif`)
    },
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.delete<JudgmentProfiles>(`/api/judgment/profiles/${id}`),
    onSuccess: (data, id) => {
      refresh(data)
      toast.success(builtinIds(data).has(id) ? "Profil dikembalikan ke nilai asli" : "Profil dihapus")
      setToDelete(null)
    },
    onError: (e) => toast.error(e.message),
  })

  const data = query.data
  const active = data?.profiles.find((p) => p.id === data.active_id)

  return (
    <>
      <PageHeader
        eyebrow="Sistem"
        title="Profil penilaian"
        description="Atur cara StockAI menilai saham: bobot skor, batas sinyal, aturan RSI dan momentum, stop loss/target, dan gaya analisa AI. Profil aktif dipakai di halaman Analisa, Backdate, dan Analisa AI."
        actions={
          <Button onClick={() => setEditor({ source: BLANK_PROFILE, mode: "create" })} disabled={!query.data}>
            <Plus /> Profil baru
          </Button>
        }
      />
      {query.error ? (
        <ErrorState error={query.error} />
      ) : !data ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          <p className="mb-4 text-sm text-muted-foreground">
            Aktif sekarang: <span className="font-medium text-foreground">{active?.name}</span>. Semua profil bisa diubah; profil bawaan
            yang diubah bisa di-<span className="font-medium">Reset</span> ke nilai asli. Analisa lama tetap memakai profil saat dibuat.
          </p>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {data.profiles.map((p) => (
              <ProfileCard
                key={p.id}
                profile={p}
                active={p.id === data.active_id}
                busy={activate.isPending}
                onUse={() => activate.mutate(p.id)}
                onCopy={() => setEditor({ source: p, mode: "copy" })}
                onEdit={() => setEditor({ source: p, mode: "edit" })}
                onDelete={() => setToDelete(p)}
              />
            ))}
          </div>
          {editor && (
            <ProfileEditor
              key={`${editor.mode}-${editor.source.id}`}
              open
              onOpenChange={(open) => !open && setEditor(null)}
              source={editor.source}
              mode={editor.mode}
              takenIds={data.profiles.map((p) => p.id)}
              riskOptions={data.options.risk_appetites}
              horizonOptions={data.options.horizons}
            />
          )}
        </>
      )}

      <Dialog open={!!toDelete} onOpenChange={(open) => !open && setToDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{toDelete?.builtin ? `Reset profil ${toDelete.name}?` : `Hapus profil ${toDelete?.name}?`}</DialogTitle>
            <DialogDescription>
              {toDelete?.builtin
                ? "Semua perubahan pada profil bawaan ini dibuang dan nilainya kembali seperti asli. "
                : toDelete?.id === data?.active_id
                  ? "Profil ini sedang aktif; setelah dihapus, profil Seimbang yang dipakai. "
                  : ""}
              Analisa yang sudah tersimpan tidak berubah.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setToDelete(null)}>Batal</Button>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => toDelete && remove.mutate(toDelete.id)}>
              {remove.isPending ? "Memproses…" : toDelete?.builtin ? "Reset" : "Hapus"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
