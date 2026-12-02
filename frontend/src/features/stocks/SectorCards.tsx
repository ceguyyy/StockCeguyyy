import { Link } from "react-router-dom"

import { Delta } from "@/components/common/market"
import { EmptyState } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { dateLabel, num } from "@/lib/format"
import type { Sector, SectorStock } from "@/lib/types"
import { StockLogo } from "./StockLogo"

/** Up/down/flat split of a sector as a thin stacked bar, with counts as text. */
function Breadth({ sector }: { sector: Sector }) {
  const flat = Math.max(0, sector.stocks.filter((s) => s.change_percent !== null).length - sector.up - sector.down)
  const total = sector.up + sector.down + flat
  if (!total) return null
  const pct = (n: number) => `${(n / total) * 100}%`
  return (
    <div className="space-y-1">
      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
        {sector.up > 0 && <div className="bg-gain" style={{ width: pct(sector.up) }} />}
        {flat > 0 && <div className="bg-muted-foreground/40" style={{ width: pct(flat) }} />}
        {sector.down > 0 && <div className="bg-loss" style={{ width: pct(sector.down) }} />}
      </div>
      <div className="num flex gap-3 text-xs text-muted-foreground">
        <span className="text-gain">▲ {sector.up}</span>
        {flat > 0 && <span>● {flat}</span>}
        <span className="text-loss">▼ {sector.down}</span>
      </div>
    </div>
  )
}

function StockRow({ s }: { s: SectorStock }) {
  return (
    <li>
      <Link
        to={`/analyze/${s.symbol}`}
        className="-mx-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 rounded-md px-2 py-2 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
      >
        <StockLogo symbol={s.symbol} logoUrl={s.logo_url} size="sm" />
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="num shrink-0 font-semibold">{s.symbol}</span>
              {s.indices.map((index) => <Badge key={index} variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">{index}</Badge>)}
            </div>
            <div className="truncate text-xs text-muted-foreground" title={s.name}>{s.name}</div>
          </div>
          <div className="shrink-0 text-right">
            <span className="num block text-sm text-muted-foreground">{num(s.price)}</span>
            <Delta value={s.change_percent} className="justify-end text-xs" />
          </div>
        </div>
      </Link>
    </li>
  )
}

function SectorCard({ sector }: { sector: Sector }) {
  return (
    <Card className="h-full min-w-0 gap-3 overflow-hidden">
      {/* minmax(0,1fr): let long sector names truncate instead of widening the card. */}
      <CardHeader className="grid-cols-[minmax(0,1fr)]">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="truncate" title={sector.label}>{sector.label}</CardTitle>
            <CardDescription className="truncate" title={sector.sector}>{sector.count} saham · {sector.sector}</CardDescription>
          </div>
          <div className="shrink-0 text-right">
            <Delta value={sector.avg_change_percent} className="text-lg font-semibold" />
            <div className="text-[11px] text-muted-foreground">rata-rata</div>
          </div>
        </div>
        <Breadth sector={sector} />
      </CardHeader>
      <CardContent className="min-w-0 flex-1 overflow-hidden">
        {/* Same height for every card; longer sectors scroll inside. */}
        <ul className="h-72 min-w-0 divide-y overflow-x-hidden overflow-y-auto pr-1">
          {sector.stocks.map((s) => <StockRow key={s.symbol} s={s} />)}
        </ul>
      </CardContent>
    </Card>
  )
}

interface SectorCardsProps {
  sectors: Sector[]
  query: string
  membership: "ALL" | "IDX30" | "LQ45" | "JII70"
  priced: number
  total: number
}

/** One card per IDX-IC sector, strongest sector first; the search filters stocks inside cards. */
export function SectorCards({ sectors, query, membership, priced, total }: SectorCardsProps) {
  const filtered = sectors
    .map((sector) => ({
      ...sector,
      stocks: sector.stocks.filter(
        (s) =>
          (membership === "ALL" || s.indices.includes(membership)) &&
          (!query || s.symbol.includes(query) || s.name.toUpperCase().includes(query)),
      ),
    }))
    .filter((sector) => sector.stocks.length > 0)

  if (!filtered.length) {
    return (
      <EmptyState>
        <span className="font-medium text-foreground">Saham tidak ditemukan</span>
        Tidak ada hasil untuk "{query}". Coba kode atau nama lain, atau hapus pencarian.
      </EmptyState>
    )
  }
  const priceDate = sectors.map((s) => s.price_date).filter(Boolean).sort().at(-1)
  return (
    <>
      {priceDate && (
        <p className="mb-3 text-xs text-muted-foreground">
          Harga penutupan per {dateLabel(priceDate)}, dibandingkan dengan hari bursa sebelumnya.
        </p>
      )}
      {priced < total && (
        <p className="mb-3 text-xs text-muted-foreground">Harga tersedia untuk {priced} dari {total} saham; data nama dan sektor berasal dari direktori BEI.</p>
      )}
      <div className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map((sector) => <SectorCard key={sector.sector} sector={sector} />)}
      </div>
    </>
  )
}
