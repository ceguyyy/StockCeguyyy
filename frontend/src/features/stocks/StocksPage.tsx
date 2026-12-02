import { useQuery } from "@tanstack/react-query"
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, Grid2X2, List, Search, X } from "lucide-react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"

import { Delta } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader } from "@/components/common/page"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api, qs } from "@/lib/api"
import { compact, num } from "@/lib/format"
import type { IndexStock, IndexStocksResponse, SectorsResponse } from "@/lib/types"

import { IhsgCard } from "./IhsgCard"
import { SectorCards } from "./SectorCards"
import { StockLogo } from "./StockLogo"

const TABS = [
  { id: "ALL", label: "Semua saham" },
  { id: "IDX30", label: "IDX30" },
  { id: "LQ45", label: "LQ45" },
  { id: "JII70", label: "JII70" },
  { id: "SECTOR", label: "Per sektor" },
] as const
type TabId = (typeof TABS)[number]["id"]
const isTab = (v: string | null): v is TabId => TABS.some((t) => t.id === v)
const SECTOR_MEMBERSHIPS = ["ALL", "IDX30", "LQ45", "JII70"] as const
type SectorMembership = (typeof SECTOR_MEMBERSHIPS)[number]

const SORT_KEYS = ["symbol", "price", "change_percent", "change", "volume"] as const
type SortKey = (typeof SORT_KEYS)[number]
type SortDir = "asc" | "desc"
const isSortKey = (v: string | null): v is SortKey => SORT_KEYS.some((k) => k === v)

/** Sorted copy; stocks without a value always go last, whatever the direction. */
function sortStocks(stocks: IndexStock[], key: SortKey | null, dir: SortDir): IndexStock[] {
  if (!key) return stocks
  const sign = dir === "asc" ? 1 : -1
  return [...stocks].sort((a, b) => {
    if (key === "symbol") return sign * a.symbol.localeCompare(b.symbol)
    const va = a[key]
    const vb = b[key]
    if (va == null || vb == null) return va == null ? (vb == null ? 0 : 1) : -1
    return sign * (va - vb)
  })
}

interface SortHeadProps {
  label: string
  column: SortKey
  sort: SortKey | null
  dir: SortDir
  onSort: (column: SortKey) => void
  className?: string
  disabled?: boolean
}

function SortHead({ label, column, sort, dir, onSort, className, disabled = false }: SortHeadProps) {
  const active = sort === column
  const Icon = !active ? ArrowUpDown : dir === "asc" ? ArrowUp : ArrowDown
  const alignRight = column !== "symbol"
  return (
    <TableHead className={className} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(column)}
        disabled={disabled}
        className={`inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${alignRight ? "flex-row-reverse" : ""} ${active ? "text-foreground" : ""}`}
      >
        {label}
        <Icon className={`size-3.5 ${active ? "" : "opacity-40"}`} aria-hidden />
      </button>
    </TableHead>
  )
}

interface ListedStocksResponse {
  total: number
  page: number
  page_size: number
  pages: number
  stocks: IndexStock[]
}

export function StocksPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const tabParam = params.get("index")
  const tab: TabId = isTab(tabParam) ? tabParam : "IDX30"
  const isSectorView = tab === "SECTOR"
  const isAllStocks = tab === "ALL"
  const membershipParam = params.get("members")
  const membership: SectorMembership = SECTOR_MEMBERSHIPS.includes(membershipParam as SectorMembership)
    ? membershipParam as SectorMembership
    : "ALL"
  const query = (params.get("q") ?? "").toUpperCase()
  const stockView = params.get("view") === "card" ? "card" : "list"
  const pageSizeParam = Number(params.get("size"))
  const pageSize = [10, 25, 50, 100].includes(pageSizeParam) ? pageSizeParam : 25
  const requestedPage = Math.max(1, Number(params.get("page")) || 1)
  const sortParam = params.get("sort")
  const sort: SortKey | null = isSortKey(sortParam) ? sortParam : null
  const dir: SortDir = params.get("dir") === "asc" ? "asc" : "desc"

  const { data, isLoading, error } = useQuery({
    queryKey: ["stocks", tab],
    queryFn: () => api.get<IndexStocksResponse>(`/api/stocks${qs({ index: tab, include_prices: true })}`),
    enabled: !isSectorView && !isAllStocks,
  })
  const listedStocks = useQuery({
    queryKey: ["listed-stocks", requestedPage, pageSize, query, sort, dir],
    queryFn: () => api.get<ListedStocksResponse>(`/api/listed-stocks${qs({
      page: requestedPage,
      page_size: pageSize,
      search: query,
      sort: "symbol",
      order: sort === "symbol" ? dir : "asc",
    })}`),
    enabled: isAllStocks,
    staleTime: 5 * 60_000,
  })
  const sectors = useQuery({
    queryKey: ["sectors"],
    queryFn: () => api.get<SectorsResponse>("/api/sectors"),
    enabled: isSectorView,
    staleTime: 5 * 60_000,
  })
  const stockNames = useQuery({
    queryKey: ["stock-names"],
    queryFn: () => api.get<SectorsResponse>("/api/sectors?prices=false"),
    enabled: !isAllStocks && !isSectorView,
    staleTime: 60 * 60_000,
  })

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    if (["q", "index", "sort", "dir", "size"].includes(key)) next.delete("page")
    setParams(next, { replace: true })
  }

  const issuersBySymbol = new Map(
    stockNames.data?.sectors
      ?.flatMap((sector) => sector.stocks)
      .map((stock) => [stock.symbol, stock] as const) ?? [],
  )
  const rows = sortStocks(
    (isAllStocks ? listedStocks.data?.stocks ?? [] : data?.stocks ?? []).filter(
      (s) => isAllStocks || !query || s.symbol.includes(query) || (s.name ?? issuersBySymbol.get(s.symbol)?.name ?? "").toUpperCase().includes(query),
    ).map((stock) => ({
      ...stock,
      name: stock.name || issuersBySymbol.get(stock.symbol)?.name,
      logo_url: stock.logo_url || issuersBySymbol.get(stock.symbol)?.logo_url,
    })),
    isAllStocks && sort !== "symbol" ? null : sort,
    dir,
  )
  const totalRows = isAllStocks ? listedStocks.data?.total ?? 0 : rows.length
  const pageCount = isAllStocks ? listedStocks.data?.pages ?? 1 : Math.max(1, Math.ceil(rows.length / pageSize))
  const page = isAllStocks ? listedStocks.data?.page ?? requestedPage : Math.min(requestedPage, pageCount)
  const paginatedRows = isAllStocks ? rows : rows.slice((page - 1) * pageSize, page * pageSize)
  const tableError = isAllStocks ? listedStocks.error : error
  const tableLoading = isAllStocks ? listedStocks.isLoading : isLoading

  /** Click a column: sort by it (numbers high→low first, code A→Z); click again to flip; third time back to index order. */
  const handleSort = (column: SortKey) => {
    if (isAllStocks && column !== "symbol") return
    const next = new URLSearchParams(params)
    const firstDir: SortDir = column === "symbol" ? "asc" : "desc"
    if (sort !== column) {
      next.set("sort", column)
      next.set("dir", firstDir)
    } else if (dir === firstDir) {
      next.set("dir", firstDir === "asc" ? "desc" : "asc")
    } else {
      next.delete("sort")
      next.delete("dir")
    }
    next.delete("page")
    setParams(next, { replace: true })
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (/^[A-Z0-9]{2,10}$/.test(query)) navigate(`/analyze/${query}`)
  }

  return (
    <>
      <PageHeader
        eyebrow="Pasar"
        title="Daftar saham"
        description={isSectorView
          ? "Jelajahi saham berdasarkan sektor. Cari berdasarkan kode atau nama, lalu pilih saham untuk membuka analisis."
          : isAllStocks
            ? "Jelajahi seluruh emiten saham yang tercatat di BEI. Cari berdasarkan kode atau nama, lalu buka analisisnya."
            : `Jelajahi saham ${tab}. Cari berdasarkan kode atau nama, atau urutkan daftar dengan memilih judul kolom.`
        }
      />
      <IhsgCard />
      <div className="mb-4 grid min-w-0 gap-3 rounded-xl border bg-card p-3 xl:grid-cols-[13rem_minmax(0,1fr)] xl:items-end">
        <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">
          Daftar saham
          <Select value={tab} onValueChange={(value) => {
            const next = new URLSearchParams(params)
            if (value === "IDX30") next.delete("index")
            else next.set("index", value)
            next.delete("page")
            next.delete("sort")
            next.delete("dir")
            setParams(next, { replace: true })
          }}>
            <SelectTrigger className="w-full" aria-label="Pilih daftar saham"><SelectValue /></SelectTrigger>
            <SelectContent>
              {TABS.map((option) => <SelectItem key={option.id} value={option.id}>{option.label === "Per sektor" ? "Sektor" : option.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
        <div className="grid min-w-0 gap-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-end">
        {!isSectorView && (
          <div className="flex items-center rounded-lg border p-0.5" aria-label="Tampilan semua saham">
            <Button type="button" size="sm" variant={stockView === "list" ? "secondary" : "ghost"} onClick={() => setParam("view", "list")} aria-pressed={stockView === "list"}>
              <List className="mr-1.5 size-4" /> Daftar
            </Button>
            <Button type="button" size="sm" variant={stockView === "card" ? "secondary" : "ghost"} onClick={() => setParam("view", "card")} aria-pressed={stockView === "card"}>
              <Grid2X2 className="mr-1.5 size-4" /> Kartu
            </Button>
          </div>
        )}
        <form onSubmit={handleSubmit} className="relative w-full min-w-0" role="search">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setParam("q", e.target.value.toUpperCase())}
            placeholder="Cari kode atau nama saham"
            className={`pl-8 ${query ? "pr-9" : ""}`}
            aria-label="Cari berdasarkan kode atau nama saham"
          />
          {query && (
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => setParam("q", "")}
              className="absolute top-1/2 right-1 -translate-y-1/2" aria-label="Hapus pencarian" title="Hapus pencarian">
              <X />
            </Button>
          )}
        </form>
        </div>
      </div>

      {isSectorView ? (
        sectors.error ? (
          <ErrorState error={sectors.error} />
        ) : sectors.isLoading || !sectors.data ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => <Card key={i}><CardContent><LoadingRows rows={5} /></CardContent></Card>)}
          </div>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              {query ? `Hasil pencarian untuk "${query}"` : `${sectors.data.total} saham - dikelompokkan menurut IDX-IC`}
            </p>
            <div className="mb-4 flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <p className="text-sm font-medium">Anggota indeks di setiap sektor</p>
              <label className="grid w-full min-w-0 gap-1.5 text-xs font-medium text-muted-foreground sm:w-56">
                Filter indeks
                <Select value={membership} onValueChange={(value) => setParam("members", value)}>
                  <SelectTrigger className="w-full" aria-label="Filter saham berdasarkan indeks"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SECTOR_MEMBERSHIPS.map((value) => <SelectItem key={value} value={value}>{value === "ALL" ? "Semua saham" : value}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
            </div>
            <SectorCards sectors={sectors.data.sectors} query={query} membership={membership} priced={sectors.data.priced} total={sectors.data.total} />
          </>
        )
      ) : (
      <Card className="py-0">
        <CardContent className="p-0">
          {tableError ? (
            <div className="p-4"><ErrorState error={tableError} /></div>
          ) : tableLoading ? (
            <div className="p-4"><LoadingRows rows={10} /></div>
          ) : rows.length === 0 ? (
            <EmptyState>
              <span className="font-medium text-foreground">Saham tidak ditemukan</span>
              Tidak ada hasil untuk "{query}". Coba kode atau nama lain, atau hapus pencarian.
            </EmptyState>
          ) : (
            <>
            <div className="border-b px-4 py-2 text-xs text-muted-foreground">
              Menampilkan {totalRows ? (page - 1) * pageSize + 1 : 0}–{Math.min(page * pageSize, totalRows)} dari {query ? `${totalRows} hasil` : `${totalRows} saham`}. Harga Yahoo Finance dapat tertunda sekitar 15 menit.
            </div>
            {stockView === "card" ? (
              <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {paginatedRows.map((stock) => (
                  <Link key={stock.symbol} to={`/analyze/${stock.symbol}`} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Card className="h-full transition-colors hover:bg-muted/40">
                      <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-3">
                            <StockLogo symbol={stock.symbol} logoUrl={stock.logo_url} />
                            <div className="min-w-0">
                            <p className="num text-lg font-semibold">{stock.symbol}</p>
                            <p className="truncate text-xs text-muted-foreground">{stock.name}</p>
                            {stock.sector && <p className="truncate text-[11px] text-muted-foreground">{stock.sector}</p>}
                            </div>
                          </div>
                          <span className="num text-sm font-medium">{num(stock.price)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t pt-2">
                          <div className="flex flex-wrap gap-1">
                            {(stock as IndexStock & { indices?: string[] }).indices?.map((index) => <Badge key={index} variant="secondary" className="px-1.5 py-0 text-[10px]">{index}</Badge>)}
                          </div>
                          <Delta value={stock.change_percent} />
                        </div>
                      </CardContent>
                    </Card>
                  </Link>
                ))}
              </div>
            ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <SortHead label="Saham" column="symbol" className="pl-4" {...{ sort, dir }} onSort={handleSort} />
                  <SortHead label="Harga" column="price" className="text-right" {...{ sort, dir }} onSort={handleSort} disabled={isAllStocks} />
                  <SortHead label="Perubahan %" column="change_percent" className="text-right" {...{ sort, dir }} onSort={handleSort} disabled={isAllStocks} />
                  <SortHead label="Perubahan poin" column="change" className="text-right" {...{ sort, dir }} onSort={handleSort} disabled={isAllStocks} />
                  <SortHead label="Volume" column="volume" className="pr-4 text-right" {...{ sort, dir }} onSort={handleSort} disabled={isAllStocks} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginatedRows.map((s) => (
                  <TableRow
                    key={s.symbol}
                    className="cursor-pointer"
                    onClick={() => navigate(`/analyze/${s.symbol}`)}
                  >
                    <TableCell className="pl-4">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <StockLogo symbol={s.symbol} logoUrl={s.logo_url} size="sm" />
                        <div className="min-w-0">
                          <Link to={`/analyze/${s.symbol}`} className="num font-semibold hover:underline">{s.symbol}</Link>
                          {s.name && <div className="max-w-64 truncate text-xs text-muted-foreground">{s.name}</div>}
                          {isAllStocks && s.sector && <div className="max-w-64 truncate text-[11px] text-muted-foreground">{s.sector}</div>}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="num text-right">{num(s.price)}</TableCell>
                    <TableCell className="text-right"><Delta value={s.change_percent} /></TableCell>
                    <TableCell className="num text-right text-muted-foreground">
                      {s.change === null || s.change === undefined ? "–" : `${s.change > 0 ? "+" : ""}${num(s.change)}`}
                    </TableCell>
                    <TableCell className="num pr-4 text-right text-muted-foreground">{compact(s.volume)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            )}
            <div className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span>Tampilkan</span>
                <Select value={String(pageSize)} onValueChange={(value) => setParam("size", value)}>
                  <SelectTrigger className="w-20" aria-label="Jumlah saham per halaman"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[10, 25, 50, 100].map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}
                  </SelectContent>
                </Select>
                <span>per halaman</span>
              </div>
              <div className="flex items-center justify-between gap-3 sm:justify-end">
                <span className="text-sm text-muted-foreground">Halaman {page} dari {pageCount}</span>
                <div className="flex gap-1">
                  <Button type="button" variant="outline" size="icon" aria-label="Halaman sebelumnya" disabled={page <= 1}
                    onClick={() => setParam("page", String(page - 1))}><ArrowLeft /></Button>
                  <Button type="button" variant="outline" size="icon" aria-label="Halaman berikutnya" disabled={page >= pageCount}
                    onClick={() => setParam("page", String(page + 1))}><ArrowRight /></Button>
                </div>
              </div>
            </div>
            </>
          )}
        </CardContent>
      </Card>
      )}
    </>
  )
}
