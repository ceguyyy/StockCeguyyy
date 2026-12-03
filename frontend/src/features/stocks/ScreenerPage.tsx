import { useMemo, useState } from "react"
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Search, SlidersHorizontal } from "lucide-react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"

import { Delta } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "@/lib/api"
import { compact, dateTimeLabel, num } from "@/lib/format"

type Universe = "ALL" | "COMBINED" | "IDX30" | "LQ45" | "JII70"
interface ScreenerStock {
  symbol: string
  name: string
  sector: string | null
  price: number | null
  change_percent: number | null
  volume: number | null
  avg_volume_20d: number | null
  avg_turnover_20d: number | null
  rsi_14: number | null
  ma20: number | null
  ma50: number | null
  ma200: number | null
  price_date: string | null
}
interface ScreenerResponse {
  index: Universe
  source: string
  updated_at: string
  price_date: string | null
  count: number
  stocks: ScreenerStock[]
}

const UNIVERSES: { id: Universe; label: string }[] = [
  { id: "ALL", label: "Seluruh saham BEI" },
  { id: "COMBINED", label: "Gabungan IDX30, LQ45, JII70" },
  { id: "IDX30", label: "IDX30" },
  { id: "LQ45", label: "LQ45" },
  { id: "JII70", label: "JII70" },
]
const MISSING = "—"

type SortKey = "symbol" | "sector" | "price" | "change" | "turnover" | "rsi" | "ma20"
type SortDir = "asc" | "desc"
interface SortState { key: SortKey; dir: SortDir }

const SORT_OPTIONS: { key: SortKey; label: string; defaultDir: SortDir }[] = [
  { key: "turnover", label: "Nilai transaksi", defaultDir: "desc" },
  { key: "change", label: "Perubahan harian", defaultDir: "desc" },
  { key: "rsi", label: "RSI 14", defaultDir: "desc" },
  { key: "price", label: "Harga", defaultDir: "desc" },
  { key: "ma20", label: "Jarak ke MA 20", defaultDir: "desc" },
  { key: "symbol", label: "Kode saham", defaultDir: "asc" },
  { key: "sector", label: "Sektor", defaultDir: "asc" },
]
const DEFAULT_SORT: SortState = { key: "turnover", dir: "desc" }
const PAGE_SIZES = [10, 25, 50, 100] as const
const DEFAULT_PAGE_SIZE = 25
const defaultDir = (key: SortKey) => SORT_OPTIONS.find((option) => option.key === key)?.defaultDir ?? "desc"

function sortValue(stock: ScreenerStock, key: SortKey): number | string | null {
  switch (key) {
    case "symbol": return stock.symbol
    case "sector": return stock.sector
    case "price": return stock.price
    case "change": return stock.change_percent
    case "turnover": return stock.avg_turnover_20d
    case "rsi": return stock.rsi_14
    case "ma20": return stock.price == null || !stock.ma20 ? null : (stock.price / stock.ma20 - 1) * 100
  }
}

/** Sorted copy; rows without a value always go last, whatever the direction. */
function sortStocks(stocks: ScreenerStock[], { key, dir }: SortState): ScreenerStock[] {
  const sign = dir === "asc" ? 1 : -1
  return [...stocks].sort((a, b) => {
    const left = sortValue(a, key)
    const right = sortValue(b, key)
    if (left == null || right == null) return left == null ? (right == null ? 0 : 1) : -1
    const order = typeof left === "string" ? left.localeCompare(String(right), "id") : left - Number(right)
    return order * sign || a.symbol.localeCompare(b.symbol)
  })
}

interface SortableHeadProps {
  label: string
  sortKey: SortKey
  sort: SortState
  onSort: (key: SortKey) => void
  align?: "left" | "right"
  className?: string
}

function SortableHead({ label, sortKey, sort, onSort, align = "left", className = "" }: SortableHeadProps) {
  const active = sort.key === sortKey
  const Icon = !active ? ArrowDownUp : sort.dir === "asc" ? ArrowUp : ArrowDown
  return (
    <TableHead className={`${align === "right" ? "text-right" : ""} ${className}`} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`group inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${align === "right" ? "flex-row-reverse" : ""} ${active ? "text-foreground" : ""}`}
        title={`Urutkan berdasarkan ${label.replace("*", "")}`}
      >
        {label}
        <Icon className={`size-3.5 shrink-0 ${active ? "" : "opacity-40 group-hover:opacity-80"}`} />
      </button>
    </TableHead>
  )
}

export function ScreenerPage() {
  const [universe, setUniverse] = useState<Universe>("ALL")
  const [query, setQuery] = useState("")
  const [stockPickerSearch, setStockPickerSearch] = useState("")
  const [selectedSymbols, setSelectedSymbols] = useState<Set<string>>(new Set())
  const [sector, setSector] = useState("ALL")
  const [liquidity, setLiquidity] = useState("ALL")
  const [change, setChange] = useState("ALL")
  const [rsi, setRsi] = useState("ALL")
  const [movingAverage, setMovingAverage] = useState("ALL")
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT)
  const toggleSort = (key: SortKey) =>
    setSort((current) => current.key === key ? { key, dir: current.dir === "asc" ? "desc" : "asc" } : { key, dir: defaultDir(key) })

  const { data, error, isLoading, dataUpdatedAt, isFetching } = useQuery({
    queryKey: ["screener", universe],
    queryFn: () => api.get<ScreenerResponse>(`/api/screener?index=${universe}`),
    staleTime: 10 * 60_000,
  })

  const sectors = useMemo(() => [...new Set((data?.stocks ?? []).map((stock) => stock.sector).filter((value): value is string => !!value))].sort(), [data])
  const rows = useMemo(() => {
    const filtered = (data?.stocks ?? []).filter((stock) => {
      if (selectedSymbols.size > 0 && !selectedSymbols.has(stock.symbol)) return false
      const search = query.trim().toUpperCase()
      if (search && !stock.symbol.includes(search) && !stock.name.toUpperCase().includes(search)) return false
      if (sector !== "ALL" && stock.sector !== sector) return false
      if (liquidity !== "ALL" && (stock.avg_turnover_20d == null || stock.avg_turnover_20d < Number(liquidity))) return false
      if (change === "UP" && (stock.change_percent == null || stock.change_percent <= 0)) return false
      if (change === "DOWN" && (stock.change_percent == null || stock.change_percent >= 0)) return false
      if (change === "UP3" && (stock.change_percent == null || stock.change_percent < 3)) return false
      if (change === "DOWN3" && (stock.change_percent == null || stock.change_percent > -3)) return false
      if (rsi === "LOW" && (stock.rsi_14 == null || stock.rsi_14 >= 30)) return false
      if (rsi === "MID" && (stock.rsi_14 == null || stock.rsi_14 < 30 || stock.rsi_14 > 70)) return false
      if (rsi === "HIGH" && (stock.rsi_14 == null || stock.rsi_14 <= 70)) return false
      if (movingAverage.startsWith("ABOVE") && (stock.price == null || stock[movingAverage.slice(5).toLowerCase() as "ma20" | "ma50" | "ma200"] == null || stock.price! <= stock[movingAverage.slice(5).toLowerCase() as "ma20" | "ma50" | "ma200"]!)) return false
      if (movingAverage.startsWith("BELOW") && (stock.price == null || stock[movingAverage.slice(5).toLowerCase() as "ma20" | "ma50" | "ma200"] == null || stock.price! >= stock[movingAverage.slice(5).toLowerCase() as "ma20" | "ma50" | "ma200"]!)) return false
      return true
    })
    return sortStocks(filtered, sort)
  }, [data, query, selectedSymbols, sector, liquidity, change, rsi, movingAverage, sort])

  // Any change to the list (universe, filters, sort, page size) goes back to page 1.
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE)
  const listKey = JSON.stringify([universe, query, [...selectedSymbols], sector, liquidity, change, rsi, movingAverage, sort, pageSize])
  const [pageState, setPageState] = useState({ key: listKey, page: 1 })
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const page = pageState.key === listKey ? Math.min(pageState.page, pageCount) : 1
  const setPage = (next: number) => setPageState({ key: listKey, page: Math.max(1, Math.min(next, pageCount)) })
  const pagedRows = rows.slice((page - 1) * pageSize, page * pageSize)

  const setUniverseAndReset = (value: string) => {
    setUniverse(value as Universe)
    setSelectedSymbols(new Set())
  }
  const pickerRows = (data?.stocks ?? []).filter((stock) => {
    const search = stockPickerSearch.trim().toUpperCase()
    return !search || stock.symbol.includes(search) || stock.name.toUpperCase().includes(search)
  })
  const selectPickerResults = () => setSelectedSymbols((current) => new Set([...current, ...pickerRows.map((stock) => stock.symbol)]))
  const missingTechnicalCount = rows.filter((stock) => stock.rsi_14 == null || stock.ma20 == null || stock.ma50 == null).length

  return (
    <>
      <PageHeader
        eyebrow="Pasar"
        title="Screener saham"
        description="Saring saham berdasarkan sektor, nilai transaksi rata-rata, perubahan harga, RSI, dan posisi harga terhadap moving average."
      />

      <Card className="mb-4">
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">Daftar saham
            <Select value={universe} onValueChange={setUniverseAndReset}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>{UNIVERSES.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent></Select>
          </label>
          <details className="rounded-md border px-3 py-2 sm:col-span-2 xl:col-span-4">
            <summary className="cursor-pointer select-none text-sm font-medium text-foreground">Pilih saham dengan checkbox <span className="ml-1 text-xs font-normal text-muted-foreground">{selectedSymbols.size ? `${selectedSymbols.size} dipilih` : "semua saham ditampilkan"}</span></summary>
            <div className="mt-3 space-y-3 border-t pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Input value={stockPickerSearch} onChange={(event) => setStockPickerSearch(event.target.value)} placeholder="Cari kode atau nama saham" className="max-w-sm" />
                <button type="button" className="rounded-md border px-3 py-2 text-xs font-medium hover:bg-muted" onClick={selectPickerResults}>Pilih {pickerRows.length} hasil</button>
                <button type="button" className="rounded-md border px-3 py-2 text-xs font-medium hover:bg-muted" onClick={() => setSelectedSymbols(new Set())}>Hapus pilihan</button>
                <span className="text-xs text-muted-foreground">Tanpa pilihan aktif, screener menampilkan semua saham dalam daftar.</span>
              </div>
              <div className="grid max-h-72 gap-x-4 gap-y-1 overflow-y-auto rounded-md bg-muted/20 p-3 sm:grid-cols-2 lg:grid-cols-3">
                {pickerRows.map((stock) => <label key={stock.symbol} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 text-sm hover:bg-muted">
                  <Checkbox checked={selectedSymbols.has(stock.symbol)} onCheckedChange={(checked) => setSelectedSymbols((current) => {
                    const next = new Set(current)
                    if (checked) next.add(stock.symbol)
                    else next.delete(stock.symbol)
                    return next
                  })} />
                  <span className="num font-medium">{stock.symbol}</span><span className="truncate text-xs text-muted-foreground">{stock.name}</span>
                </label>)}
                {pickerRows.length === 0 && <p className="text-sm text-muted-foreground">Tidak ada kode atau nama yang cocok.</p>}
              </div>
            </div>
          </details>
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">Sektor
            <Select value={sector} onValueChange={setSector}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">Semua sektor</SelectItem>{sectors.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select>
          </label>
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">Likuiditas · nilai transaksi/hari
            <Select value={liquidity} onValueChange={setLiquidity}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">Semua nilai</SelectItem><SelectItem value="1000000000">≥ Rp 1 miliar</SelectItem><SelectItem value="5000000000">≥ Rp 5 miliar</SelectItem><SelectItem value="10000000000">≥ Rp 10 miliar</SelectItem></SelectContent></Select>
          </label>
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">Perubahan harian
            <Select value={change} onValueChange={setChange}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">Semua perubahan</SelectItem><SelectItem value="UP">Naik</SelectItem><SelectItem value="DOWN">Turun</SelectItem><SelectItem value="UP3">Naik ≥ 3%</SelectItem><SelectItem value="DOWN3">Turun ≥ 3%</SelectItem></SelectContent></Select>
          </label>
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">RSI 14
            <Select value={rsi} onValueChange={setRsi}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">Semua nilai</SelectItem><SelectItem value="LOW">Di bawah 30</SelectItem><SelectItem value="MID">30 sampai 70</SelectItem><SelectItem value="HIGH">Di atas 70</SelectItem></SelectContent></Select>
          </label>
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">Posisi harga vs MA
            <Select value={movingAverage} onValueChange={setMovingAverage}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="ALL">Semua posisi</SelectItem>{([20, 50, 200] as const).flatMap((period) => [<SelectItem key={`ABOVE${period}`} value={`ABOVEMA${period}`}>Harga di atas MA {period}</SelectItem>, <SelectItem key={`BELOW${period}`} value={`BELOWMA${period}`}>Harga di bawah MA {period}</SelectItem>])}</SelectContent></Select>
          </label>
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">Urutkan
            <span className="flex gap-2">
              <Select value={sort.key} onValueChange={(value) => setSort({ key: value as SortKey, dir: defaultDir(value as SortKey) })}><SelectTrigger className="w-full min-w-0"><SelectValue /></SelectTrigger><SelectContent>{SORT_OPTIONS.map((option) => <SelectItem key={option.key} value={option.key}>{option.label}</SelectItem>)}</SelectContent></Select>
              <Button type="button" variant="outline" size="icon" className="shrink-0" onClick={() => setSort((current) => ({ ...current, dir: current.dir === "asc" ? "desc" : "asc" }))} aria-label={sort.dir === "asc" ? "Urutan naik, klik untuk urutan turun" : "Urutan turun, klik untuk urutan naik"} title={sort.dir === "asc" ? "Kecil ke besar" : "Besar ke kecil"}>{sort.dir === "asc" ? <ArrowUp /> : <ArrowDown />}</Button>
            </span>
          </label>
          <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">Cari saham
            <span className="relative"><Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" /><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Kode atau nama emiten" className="pl-8" /></span>
          </label>
        </CardContent>
      </Card>

      <Card className="py-0">
        <CardContent className="p-0">
          {error ? <div className="p-4"><ErrorState error={error} /></div> : isLoading ? <div className="p-4"><LoadingRows rows={8} /></div> : rows.length === 0 ? <EmptyState><span className="font-medium text-foreground">Tidak ada saham yang cocok</span>Ubah atau hapus beberapa filter untuk melihat hasil.</EmptyState> : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-sm">
                <span><b className="num">{rows.length}</b> saham cocok dari {data?.count ?? 0} · menampilkan <span className="num">{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, rows.length)}</span></span>
                <span className="inline-flex items-center gap-2 text-xs text-muted-foreground"><span className={`size-2 rounded-full ${isFetching ? "animate-pulse bg-hold" : "bg-gain"}`} />{isFetching ? "Memperbarui data…" : "Data tersedia"}</span>
              </div>
              <div className="grid gap-2 p-3 md:hidden">
                {pagedRows.map((stock) => <Link key={stock.symbol} to={`/analyze/${stock.symbol}`} className="rounded-lg border p-3 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-semibold">{stock.symbol}</p><p className="truncate text-xs text-muted-foreground">{stock.name}</p></div><div className="shrink-0 text-right"><p className="num text-sm font-medium">{stock.price == null ? MISSING : num(stock.price)}</p><Delta value={stock.change_percent} /></div></div>
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t pt-2 text-xs"><div><p className="text-muted-foreground">Nilai transaksi/hari</p><p className="num mt-0.5">{stock.avg_turnover_20d == null ? MISSING : `Rp ${compact(stock.avg_turnover_20d)}`}</p></div><div><p className="text-muted-foreground">RSI 14 · vs MA20/50</p><p className="num mt-0.5">{stock.rsi_14 == null ? MISSING : num(stock.rsi_14, 1)} · {stock.price == null || stock.ma20 == null || stock.ma50 == null ? MISSING : `${stock.price >= stock.ma20 ? "atas" : "bawah"}/${stock.price >= stock.ma50 ? "atas" : "bawah"}`}</p></div></div>
                </Link>)}
              </div>
              <div className="hidden overflow-x-auto md:block">
                <Table>
                  <TableHeader><TableRow>
                    <SortableHead label="Saham" sortKey="symbol" sort={sort} onSort={toggleSort} className="pl-4" />
                    <SortableHead label="Sektor" sortKey="sector" sort={sort} onSort={toggleSort} />
                    <SortableHead label="Harga" sortKey="price" sort={sort} onSort={toggleSort} align="right" />
                    <SortableHead label="Perubahan" sortKey="change" sort={sort} onSort={toggleSort} align="right" />
                    <SortableHead label="Nilai transaksi/hari*" sortKey="turnover" sort={sort} onSort={toggleSort} align="right" />
                    <SortableHead label="RSI 14" sortKey="rsi" sort={sort} onSort={toggleSort} align="right" />
                    <SortableHead label="Vs MA 20 / 50" sortKey="ma20" sort={sort} onSort={toggleSort} align="right" className="pr-4" />
                  </TableRow></TableHeader>
                  <TableBody>{pagedRows.map((stock) => {
                    const maStatus = stock.price == null || stock.ma20 == null || stock.ma50 == null ? null : `${stock.price >= stock.ma20 ? "Di atas" : "Di bawah"} / ${stock.price >= stock.ma50 ? "di atas" : "di bawah"}`
                    return <TableRow key={stock.symbol}>
                      <TableCell className="pl-4"><Link to={`/analyze/${stock.symbol}`} className="font-medium hover:underline">{stock.symbol}</Link><div className="max-w-52 truncate text-xs text-muted-foreground">{stock.name}</div></TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{stock.sector ?? MISSING}</TableCell>
                      <TableCell className="num text-right">{stock.price == null ? MISSING : num(stock.price)}</TableCell>
                      <TableCell className="text-right"><Delta value={stock.change_percent} /></TableCell>
                      <TableCell className="num text-right">{stock.avg_turnover_20d == null ? MISSING : `Rp ${compact(stock.avg_turnover_20d)}`}</TableCell>
                      <TableCell className="text-right">{stock.rsi_14 == null ? MISSING : <Badge variant={stock.rsi_14 < 30 ? "secondary" : stock.rsi_14 > 70 ? "destructive" : "outline"} className="num">{num(stock.rsi_14, 1)}</Badge>}</TableCell>
                      <TableCell className="pr-4 text-right text-xs text-muted-foreground">{maStatus ?? MISSING}</TableCell>
                    </TableRow>
                  })}</TableBody>
                </Table>
              </div>
              <div className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span>Tampilkan</span>
                  <Select value={String(pageSize)} onValueChange={(value) => setPageSize(Number(value))}>
                    <SelectTrigger className="w-20" aria-label="Jumlah saham per halaman"><SelectValue /></SelectTrigger>
                    <SelectContent>{PAGE_SIZES.map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}</SelectContent>
                  </Select>
                  <span>per halaman</span>
                </div>
                <div className="flex items-center justify-between gap-3 sm:justify-end">
                  <span className="text-sm text-muted-foreground">Halaman <span className="num">{page}</span> dari <span className="num">{pageCount}</span></span>
                  <div className="flex gap-1">
                    <Button type="button" variant="outline" size="icon" aria-label="Halaman pertama" disabled={page <= 1} onClick={() => setPage(1)}><ChevronsLeft /></Button>
                    <Button type="button" variant="outline" size="icon" aria-label="Halaman sebelumnya" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
                    <Button type="button" variant="outline" size="icon" aria-label="Halaman berikutnya" disabled={page >= pageCount} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
                    <Button type="button" variant="outline" size="icon" aria-label="Halaman terakhir" disabled={page >= pageCount} onClick={() => setPage(pageCount)}><ChevronsRight /></Button>
                  </div>
                </div>
              </div>
              <div className="space-y-1 border-t px-4 py-3 text-xs text-muted-foreground">
                <p>* Rata-rata nilai transaksi 20 hari bursa, dihitung dari harga × volume.</p>
                <p>Sumber: {data?.source ?? "Yahoo Finance"} · harga terakhir {data?.price_date ?? "belum tersedia"}{data?.updated_at && ` · data screener diperbarui ${dateTimeLabel(data.updated_at)}`}{dataUpdatedAt ? ` · diterima ${dateTimeLabel(new Date(dataUpdatedAt).toISOString())}` : ""}.</p>
                {missingTechnicalCount > 0 && <p>{missingTechnicalCount} baris belum memiliki histori cukup untuk semua indikator.</p>}
                <p>Klik judul kolom untuk mengurutkan, klik lagi untuk membalik arah. Kolom Vs MA diurutkan menurut jarak harga ke MA 20 (%). Baris tanpa nilai selalu di bawah.</p>
                <p>RSI dan posisi MA adalah ringkasan data historis, bukan instruksi transaksi.</p>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><SlidersHorizontal className="size-3.5" />Cakupan awal: seluruh saham tercatat di BEI; gunakan pilihan daftar untuk mempersempit ke indeks. <ArrowDownUp className="ml-1 size-3.5" />Nilai RSI dan MA dihitung dari data harian.</div>
    </>
  )
}
