import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState, type FormEvent, type ReactNode } from "react"
import { toast } from "sonner"

import { Delta } from "@/components/common/market"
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
import { api } from "@/lib/api"
import { idr, num, todayIso } from "@/lib/format"
import type { StoredPosition } from "@/lib/types"

/** Every portfolio query starts with this key, so one invalidation refreshes them all. */
export const PORTFOLIO_KEY = ["portfolio"] as const
const LOT = 100
const SYMBOL_PATTERN = /^[A-Za-z0-9]{1,10}$/

function usePortfolioMutation<TBody>(
  run: (body: TBody) => Promise<unknown>,
  success: string,
  onDone: () => void,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      toast.success(success)
      queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY })
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="num text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

const toNumber = (v: string) => (v.trim() === "" ? NaN : Number(v))
const lotHint = (shares: number) =>
  Number.isFinite(shares) && shares > 0 ? `= ${num(shares / LOT, shares % LOT ? 2 : 0)} lot` : `1 lot = ${LOT} lembar`

interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

// ---------- buy (new position or add to one) ----------

interface BuyDialogProps extends DialogProps {
  /** Pre-filled and locked when adding to an existing position. */
  symbol?: string
  defaultPrice?: number | null
}

export function BuyDialog({ open, onOpenChange, symbol: fixedSymbol, defaultPrice }: BuyDialogProps) {
  const [symbol, setSymbol] = useState(fixedSymbol ?? "")
  const [shares, setShares] = useState(String(LOT))
  const [price, setPrice] = useState(defaultPrice ? String(defaultPrice) : "")
  const [date, setDate] = useState(todayIso())
  const [notes, setNotes] = useState("")
  const buy = usePortfolioMutation(
    (body: object) => api.post("/api/portfolio/positions", body),
    `Pembelian ${(fixedSymbol ?? symbol).toUpperCase()} dicatat`,
    () => onOpenChange(false),
  )

  const sharesN = toNumber(shares)
  const priceN = toNumber(price)
  const valid = SYMBOL_PATTERN.test(symbol) && Number.isInteger(sharesN) && sharesN > 0 && priceN > 0 && date <= todayIso()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    buy.mutate({ symbol: symbol.toUpperCase(), shares: sharesN, price: priceN, date, notes: notes.trim() || null })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{fixedSymbol ? `Beli lagi ${fixedSymbol}` : "Tambah posisi"}</DialogTitle>
            <DialogDescription>
              {fixedSymbol ? "Harga rata-rata dihitung ulang otomatis." : "Catat pembelian saham IDX. Kode dicek ke bursa."}
            </DialogDescription>
          </DialogHeader>
          {!fixedSymbol && (
            <Field id="buy-symbol" label="Kode saham">
              <Input
                id="buy-symbol"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                placeholder="BBCA"
                maxLength={10}
                autoFocus
                className="num uppercase"
                required
              />
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field id="buy-shares" label="Jumlah (lembar)" hint={lotHint(sharesN)}>
              <Input id="buy-shares" type="number" inputMode="numeric" min={1} step={1} value={shares} onChange={(e) => setShares(e.target.value)} className="num" required />
            </Field>
            <Field id="buy-price" label="Harga per lembar (Rp)" hint={sharesN > 0 && priceN > 0 ? `Total ${idr(sharesN * priceN)}` : undefined}>
              <Input id="buy-price" type="number" inputMode="decimal" min={1} step="any" value={price} onChange={(e) => setPrice(e.target.value)} className="num" required />
            </Field>
          </div>
          <Field id="buy-date" label="Tanggal beli">
            <Input id="buy-date" type="date" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
          <Field id="buy-notes" label="Catatan (opsional)">
            <Input id="buy-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="mis. DCA bulanan" />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Batal</Button>
            <Button type="submit" disabled={!valid || buy.isPending}>{buy.isPending ? "Menyimpan…" : "Simpan"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---------- edit (correction, no transaction) ----------

export function EditDialog({ open, onOpenChange, position }: DialogProps & { position: StoredPosition }) {
  const [shares, setShares] = useState(String(position.shares))
  const [avgPrice, setAvgPrice] = useState(String(position.avg_price))
  const [date, setDate] = useState(position.purchase_date?.slice(0, 10) ?? "")
  const [notes, setNotes] = useState(position.notes ?? "")
  const edit = usePortfolioMutation(
    (body: object) => api.put(`/api/portfolio/positions/${position.symbol}`, body),
    `${position.symbol} diperbarui`,
    () => onOpenChange(false),
  )

  const sharesN = toNumber(shares)
  const priceN = toNumber(avgPrice)
  const valid = Number.isInteger(sharesN) && sharesN > 0 && priceN > 0 && (!date || date <= todayIso())

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    edit.mutate({ shares: sharesN, avg_price: priceN, purchase_date: date || null, notes: notes.trim() || null })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Edit {position.symbol}</DialogTitle>
            <DialogDescription>Koreksi data posisi. Tidak dicatat sebagai transaksi; untuk jual/beli pakai menu Jual atau Beli lagi.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <Field id="edit-shares" label="Jumlah (lembar)" hint={lotHint(sharesN)}>
              <Input id="edit-shares" type="number" inputMode="numeric" min={1} step={1} value={shares} onChange={(e) => setShares(e.target.value)} className="num" required />
            </Field>
            <Field id="edit-price" label="Harga rata-rata (Rp)" hint={sharesN > 0 && priceN > 0 ? `Modal ${idr(sharesN * priceN)}` : undefined}>
              <Input id="edit-price" type="number" inputMode="decimal" min={1} step="any" value={avgPrice} onChange={(e) => setAvgPrice(e.target.value)} className="num" required />
            </Field>
          </div>
          <Field id="edit-date" label="Tanggal beli">
            <Input id="edit-date" type="date" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field id="edit-notes" label="Catatan">
            <Input id="edit-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Batal</Button>
            <Button type="submit" disabled={!valid || edit.isPending}>{edit.isPending ? "Menyimpan…" : "Simpan"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---------- sell ----------

interface SellDialogProps extends DialogProps {
  position: StoredPosition
  currentPrice?: number | null
}

export function SellDialog({ open, onOpenChange, position, currentPrice }: SellDialogProps) {
  const [shares, setShares] = useState(String(position.shares))
  const [price, setPrice] = useState(currentPrice ? String(currentPrice) : "")
  const [date, setDate] = useState(todayIso())
  const [notes, setNotes] = useState("")
  const sell = usePortfolioMutation(
    (body: object) => api.post(`/api/portfolio/positions/${position.symbol}/sell`, body),
    `Penjualan ${position.symbol} dicatat`,
    () => onOpenChange(false),
  )

  const sharesN = toNumber(shares)
  const priceN = toNumber(price)
  const valid = Number.isInteger(sharesN) && sharesN > 0 && sharesN <= position.shares && priceN > 0 && date <= todayIso()
  const pnl = valid ? (priceN - position.avg_price) * sharesN : null
  const pnlPct = valid ? (priceN / position.avg_price - 1) * 100 : null
  const sellsAll = sharesN === position.shares

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    sell.mutate({ shares: sharesN, price: priceN, date, notes: notes.trim() || null })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Jual {position.symbol}</DialogTitle>
            <DialogDescription className="num">
              Dimiliki {num(position.shares)} lembar · rata-rata {idr(position.avg_price)}
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <Field id="sell-shares" label="Jumlah (lembar)" hint={lotHint(sharesN)}>
              <div className="flex gap-1">
                <Input id="sell-shares" type="number" inputMode="numeric" min={1} max={position.shares} step={1} value={shares} onChange={(e) => setShares(e.target.value)} className="num" required />
                <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setShares(String(position.shares))}>Semua</Button>
              </div>
            </Field>
            <Field id="sell-price" label="Harga jual (Rp)">
              <Input id="sell-price" type="number" inputMode="decimal" min={1} step="any" value={price} onChange={(e) => setPrice(e.target.value)} className="num" required />
            </Field>
          </div>
          <Field id="sell-date" label="Tanggal jual">
            <Input id="sell-date" type="date" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
          <Field id="sell-notes" label="Catatan (opsional)">
            <Input id="sell-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
          </Field>
          {pnl !== null && (
            <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2 text-sm">
              <span>Untung/rugi terealisasi</span>
              <span className="num flex items-center gap-2 font-medium">
                <span className={pnl >= 0 ? "text-gain" : "text-loss"}>{idr(pnl)}</span>
                <Delta value={pnlPct} />
              </span>
            </div>
          )}
          {sellsAll && (
            <p className="text-xs text-hold">
              Menjual semua menutup posisi ini, dan riwayat transaksinya ikut terhapus (perilaku pencatatan saat ini).
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Batal</Button>
            <Button type="submit" disabled={!valid || sell.isPending}>{sell.isPending ? "Menyimpan…" : "Jual"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---------- delete ----------

export function DeleteDialog({ open, onOpenChange, position }: DialogProps & { position: StoredPosition }) {
  const remove = usePortfolioMutation(
    () => api.delete(`/api/portfolio/positions/${position.symbol}`),
    `${position.symbol} dihapus`,
    () => onOpenChange(false),
  )
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Hapus {position.symbol}?</DialogTitle>
          <DialogDescription>
            Posisi {num(position.shares)} lembar beserta riwayat transaksinya dihapus permanen. Untuk mencatat penjualan,
            pakai <strong>Jual</strong>.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Batal</Button>
          <Button variant="destructive" onClick={() => remove.mutate(undefined)} disabled={remove.isPending}>
            {remove.isPending ? "Menghapus…" : "Hapus"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
