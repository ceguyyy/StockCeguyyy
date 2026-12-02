import { useQuery } from "@tanstack/react-query"
import { Lightbulb, MoreHorizontal, Pencil, Plus, ShoppingCart, Trash2, TriangleAlert, Wallet } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"

import { Delta } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { api } from "@/lib/api"
import { dateLabel, idr, num, pct, polarity } from "@/lib/format"
import type {
  PortfolioAnalytics,
  PortfolioResponse,
  PortfolioTransaction,
  Position,
  SectorSlice,
  StoredPosition,
} from "@/lib/types"

import { BuyDialog, DeleteDialog, EditDialog, PORTFOLIO_KEY, SellDialog } from "./position-dialogs"

type Action =
  | { kind: "add" }
  | { kind: "buy" | "sell" | "edit" | "delete"; position: StoredPosition; price?: number | null }

const HEALTH_LABEL: Record<string, string> = {
  EXCELLENT: "Sangat baik",
  GOOD: "Baik",
  NEEDS_ATTENTION: "Perlu perhatian",
  POOR: "Buruk",
}

function SectorBars({ sectors }: { sectors: Record<string, SectorSlice> }) {
  const entries = Object.entries(sectors)
  if (!entries.length) return <EmptyState>Belum ada data sektor.</EmptyState>
  return (
    <ul className="space-y-3">
      {entries.map(([name, s]) => (
        <li key={name}>
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="cursor-default">
                <div className="mb-1 flex justify-between text-sm">
                  <span>{name}</span>
                  <span className="num text-muted-foreground">{num(s.percent, 1)}%</span>
                </div>
                <div className="h-2 rounded-full bg-muted">
                  <div
                    className="h-2 rounded-full bg-chart-1"
                    style={{ width: `${Math.min(100, Math.max(0, s.percent))}%` }}
                  />
                </div>
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <span className="num">{idr(s.value)}</span> · {s.stocks.join(", ")}
            </TooltipContent>
          </Tooltip>
        </li>
      ))}
    </ul>
  )
}

function ListCard({ title, items, icon }: { title: string; items: string[]; icon: React.ReactNode }) {
  if (!items.length) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">{icon}{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          {items.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </CardContent>
    </Card>
  )
}

function RowActions({ onAction }: { onAction: (kind: "buy" | "sell" | "edit" | "delete") => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8" aria-label="Aksi posisi">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onAction("buy")}><ShoppingCart /> Beli lagi</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction("sell")}><Wallet /> Jual</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction("edit")}><Pencil /> Edit</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onAction("delete")}><Trash2 /> Hapus</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PositionsTable({ positions, onAction }: { positions: Position[]; onAction: (pos: Position, kind: "buy" | "sell" | "edit" | "delete") => void }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-4">Saham</TableHead>
          <TableHead className="text-right">Lembar</TableHead>
          <TableHead className="text-right">Rata-rata</TableHead>
          <TableHead className="text-right">Harga</TableHead>
          <TableHead className="text-right">Nilai</TableHead>
          <TableHead className="text-right">U/R</TableHead>
          <TableHead className="w-10 pr-2"><span className="sr-only">Aksi</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {positions.map((pos) => (
          <TableRow key={pos.symbol}>
            <TableCell className="pl-4">
              <Link to={`/analyze/${pos.symbol}`} className="num font-semibold hover:underline">{pos.symbol}</Link>
              {pos.error && <Badge variant="outline" className="ml-2 text-hold">{pos.error}</Badge>}
            </TableCell>
            <TableCell className="num text-right">
              {num(pos.shares)}
              <div className="text-xs text-muted-foreground">{num(pos.shares / 100, pos.shares % 100 ? 2 : 0)} lot</div>
            </TableCell>
            <TableCell className="num text-right">{num(pos.avg_cost)}</TableCell>
            <TableCell className="num text-right">{num(pos.current_price)}</TableCell>
            <TableCell className="num text-right">{num(pos.market_value)}</TableCell>
            <TableCell className="text-right">
              <Delta value={pos.pnl_percent} />
              <div className="num text-xs text-muted-foreground">
                {pos.unrealized_pnl == null ? "" : num(pos.unrealized_pnl)}
              </div>
            </TableCell>
            <TableCell className="pr-2"><RowActions onAction={(kind) => onAction(pos, kind)} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function TransactionsCard({ transactions }: { transactions: PortfolioTransaction[] }) {
  if (!transactions.length) return null
  return (
    <Card className="mt-4 py-0">
      <CardHeader className="pt-4">
        <CardTitle>Riwayat transaksi</CardTitle>
        <CardDescription>50 terakhir</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Tanggal</TableHead>
              <TableHead>Saham</TableHead>
              <TableHead>Jenis</TableHead>
              <TableHead className="text-right">Lembar</TableHead>
              <TableHead className="text-right">Harga</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="pr-4">Catatan</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {transactions.map((t) => (
              <TableRow key={t.id}>
                <TableCell className="pl-4">{dateLabel(t.date)}</TableCell>
                <TableCell className="num font-medium">{t.symbol}</TableCell>
                <TableCell>
                  <Badge variant="outline" className={t.type === "BUY" ? "text-gain" : "text-loss"}>
                    {t.type === "BUY" ? "Beli" : "Jual"}
                  </Badge>
                </TableCell>
                <TableCell className="num text-right">{num(t.shares)}</TableCell>
                <TableCell className="num text-right">{num(t.price)}</TableCell>
                <TableCell className="num text-right">{idr(t.total)}</TableCell>
                <TableCell className="max-w-48 truncate pr-4 text-muted-foreground">{t.notes ?? ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}

function ActionDialog({ action, onClose }: { action: Action | null; onClose: () => void }) {
  if (!action) return null
  const common = { open: true, onOpenChange: (open: boolean) => !open && onClose() }
  switch (action.kind) {
    case "add":
      return <BuyDialog {...common} />
    case "buy":
      return <BuyDialog {...common} symbol={action.position.symbol} defaultPrice={action.price} />
    case "sell":
      return <SellDialog {...common} position={action.position} currentPrice={action.price} />
    case "edit":
      return <EditDialog {...common} position={action.position} />
    case "delete":
      return <DeleteDialog {...common} position={action.position} />
  }
}

export function PortfolioPage() {
  const [action, setAction] = useState<Action | null>(null)
  const portfolio = useQuery({ queryKey: [...PORTFOLIO_KEY, "pnl"], queryFn: () => api.get<PortfolioResponse>("/api/portfolio") })
  const stored = useQuery({ queryKey: [...PORTFOLIO_KEY, "positions"], queryFn: () => api.get<StoredPosition[]>("/api/portfolio/positions") })
  const transactions = useQuery({
    queryKey: [...PORTFOLIO_KEY, "transactions"],
    queryFn: () => api.get<PortfolioTransaction[]>("/api/portfolio/transactions?limit=50"),
  })
  const count = portfolio.data?.summary.position_count ?? 0
  const analytics = useQuery({
    queryKey: [...PORTFOLIO_KEY, "analytics", count],
    queryFn: () => api.get<PortfolioAnalytics>("/api/portfolio/analytics"),
    enabled: count > 0,
  })

  const p = portfolio.data
  const sum = p?.summary
  const a = analytics.data
  const insights = a ? (Array.isArray(a.insights) ? a.insights : [a.insights]).filter(Boolean) : []

  const openAction = (pos: Position, kind: "buy" | "sell" | "edit" | "delete") => {
    const position = stored.data?.find((s) => s.symbol === pos.symbol)
    if (!position) return
    setAction({ kind, position, price: pos.current_price })
  }

  return (
    <>
      <PageHeader
        eyebrow="Analisa"
        title="Portfolio"
        description="Catat pembelian, penjualan, dan koreksi posisi. Harga terkini dari Yahoo Finance."
        actions={
          <Button onClick={() => setAction({ kind: "add" })}>
            <Plus /> Tambah posisi
          </Button>
        }
      />
      <ActionDialog action={action} onClose={() => setAction(null)} />

      {portfolio.error ? (
        <ErrorState error={portfolio.error} />
      ) : portfolio.isLoading || !p || !sum ? (
        <LoadingRows rows={6} />
      ) : sum.position_count === 0 ? (
        <Card>
          <EmptyState>
            Portfolio masih kosong.
            <Button className="mt-2" onClick={() => setAction({ kind: "add" })}><Plus /> Tambah posisi pertama</Button>
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Nilai pasar" value={idr(sum.total_market_value)} hint={`${sum.position_count} posisi`} />
            <Stat label="Modal" value={idr(sum.total_cost_basis)} hint={sum.total_realized_pnl ? <>terealisasi {idr(sum.total_realized_pnl)}</> : undefined} />
            <Stat
              label="Untung/rugi"
              value={<span className={polarity(sum.total_unrealized_pnl) === "loss" ? "text-loss" : "text-gain"}>{idr(sum.total_unrealized_pnl)}</span>}
              hint={<Delta value={sum.total_pnl_percent} />}
            />
            <Stat
              label="Kesehatan"
              value={a ? `${num(a.overall_score)}/100` : analytics.isLoading ? "…" : "–"}
              hint={a ? HEALTH_LABEL[a.health_status] ?? a.health_status : undefined}
            />
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <Card className="py-0 lg:col-span-2">
              <CardContent className="p-0">
                <PositionsTable positions={p.positions} onAction={openAction} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Alokasi sektor</CardTitle>
                <CardDescription>
                  {a ? <>Risiko konsentrasi: {a.concentration.risk_level} · volatilitas {pct(a.volatility.portfolio_volatility).replace("+", "")}</> : "Memuat…"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {analytics.error ? <ErrorState error={analytics.error} /> : a ? <SectorBars sectors={a.sector_allocation.sectors} /> : <LoadingRows rows={4} />}
              </CardContent>
            </Card>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <ListCard title="Insight" items={insights} icon={<Lightbulb className="size-4" />} />
            <ListCard title="Rekomendasi" items={a?.recommendations ?? []} icon={<TriangleAlert className="size-4 text-hold" />} />
          </div>
        </>
      )}

      <TransactionsCard transactions={transactions.data ?? []} />
    </>
  )
}
