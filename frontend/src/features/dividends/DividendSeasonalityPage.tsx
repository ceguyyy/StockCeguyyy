import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { CalendarDays, ExternalLink, Search } from "lucide-react"
import { Link, useSearchParams } from "react-router-dom"
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"

import { EmptyState, ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"
import { compact, dateLabel, num } from "@/lib/format"
import type { SectorStock, SectorsResponse } from "@/lib/types"

interface DividendEvent { date: string; amount: number }
interface DividendHistory { symbol: string; events: DividendEvent[]; source: string; updated_at: string }
interface CalendarEvent { id: string; date: string; code: string; description: string; category: string; source_url: string }
interface CalendarResponse { events: CalendarEvent[]; warnings: string[]; updated_at: string }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]
const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`
const nextMonthKey = (date: Date) => {
  const next = new Date(date.getFullYear(), date.getMonth() + 1, 1)
  return monthKey(next)
}

export function DividendSeasonalityPage() {
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState("")
  const symbol = (params.get("symbol") ?? "").toUpperCase()
  const directory = useQuery({
    queryKey: ["dividend-directory"],
    queryFn: () => api.get<SectorsResponse>("/api/sectors?prices=false"),
    staleTime: 60 * 60_000,
  })
  const companies: SectorStock[] = useMemo(() => directory.data?.sectors.flatMap((group) => group.stocks) ?? [], [directory.data])
  const matches = useMemo(() => {
    const term = search.trim().toLocaleUpperCase("id-ID")
    if (term.length < 2) return []
    return companies.filter((company) => company.symbol.includes(term) || company.name.toLocaleUpperCase("id-ID").includes(term)).slice(0, 8)
  }, [companies, search])
  const history = useQuery({
    queryKey: ["dividend-history", symbol],
    queryFn: () => api.get<DividendHistory>(`/api/dividends/${encodeURIComponent(symbol)}`),
    enabled: Boolean(symbol),
    staleTime: 6 * 60 * 60_000,
  })

  const now = new Date()
  const currentMonth = monthKey(now)
  const nextMonth = nextMonthKey(now)
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  const currentCalendar = useQuery({
    queryKey: ["dividend-calendar", currentMonth],
    queryFn: () => api.get<CalendarResponse>(`/api/calendar?month=${currentMonth}`),
    staleTime: 10 * 60_000,
  })
  const nextCalendar = useQuery({
    queryKey: ["dividend-calendar", nextMonth],
    queryFn: () => api.get<CalendarResponse>(`/api/calendar?month=${nextMonth}`),
    staleTime: 10 * 60_000,
  })

  const chooseCompany = (stock: SectorStock) => {
    const next = new URLSearchParams(params)
    next.set("symbol", stock.symbol)
    setParams(next, { replace: true })
    setSearch("")
  }
  const selected = companies.find((company) => company.symbol === symbol)
  const selectedSector = directory.data?.sectors.find((group) => group.stocks.some((company) => company.symbol === symbol))?.label
  const events = history.data?.events ?? []
  const monthly = useMemo(() => MONTHS.map((month, index) => {
    const payouts = events.filter((event) => Number(event.date.slice(5, 7)) === index + 1)
    return { month, occurrences: payouts.length, average: payouts.length ? payouts.reduce((sum, event) => sum + event.amount, 0) / payouts.length : 0 }
  }), [events])
  const annual = useMemo(() => {
    const totals = new Map<number, { year: number; total: number; count: number }>()
    for (const event of events) {
      const year = Number(event.date.slice(0, 4))
      const item = totals.get(year) ?? { year, total: 0, count: 0 }
      item.total += event.amount
      item.count += 1
      totals.set(year, item)
    }
    return [...totals.values()].sort((a, b) => a.year - b.year)
  }, [events])
  const dates = events.map((event) => event.date).sort()
  const upcoming = [...(currentCalendar.data?.events ?? []), ...(nextCalendar.data?.events ?? [])]
    .filter((event) => event.category === "dividend" && event.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Dividen emiten"
        title="Analisis musim dividen"
        description="Lihat bulan ex-dividen yang paling sering muncul, riwayat dividen per saham, dan agenda dividen BEI terdekat."
        actions={<Button variant="outline" asChild><Link to="/calendar"><CalendarDays className="mr-2 size-4" /> Kalender emiten</Link></Button>}
      />

      <Card>
        <CardHeader>
          <CardTitle>Pilih emiten</CardTitle>
          <CardDescription>Cari kode atau nama perusahaan untuk memuat riwayat dividen per saham.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="relative max-w-xl">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Contoh: BBCA atau Bank Central Asia" className="pl-8" aria-label="Cari emiten" />
          </div>
          {directory.isLoading && <p className="text-xs text-muted-foreground">Memuat daftar emiten BEI…</p>}
          {directory.error && <ErrorState error={directory.error} title="Daftar emiten tidak tersedia" />}
          {matches.length > 0 && <div className="grid max-w-xl gap-1 rounded-lg border p-1" role="listbox" aria-label="Hasil pencarian emiten">
            {matches.map((company) => <button key={company.symbol} type="button" onClick={() => chooseCompany(company)} className="flex min-w-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0"><span className="num mr-2 font-semibold">{company.symbol}</span><span className="truncate text-sm text-muted-foreground">{company.name}</span></span>
              <span className="shrink-0 text-xs text-muted-foreground">Pilih</span>
            </button>)}
          </div>}
          {search.trim().length >= 2 && !directory.isLoading && matches.length === 0 && <p className="text-sm text-muted-foreground">Emiten tidak ditemukan. Coba kode atau nama lain.</p>}
          {selected && <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm"><Badge variant="secondary" className="num">{selected.symbol}</Badge><span>{selected.name}</span>{selectedSector && <span className="text-muted-foreground">{selectedSector}</span>}</div>}
        </CardContent>
      </Card>

      {symbol && (history.error ? <ErrorState error={history.error} title={`Riwayat dividen ${symbol} tidak tersedia`} /> : history.isLoading || !history.data ? <LoadingRows rows={5} /> : events.length === 0 ? (
        <Card><CardContent><EmptyState>Belum ada riwayat dividen yang ditemukan untuk {symbol} pada sumber data ini.</EmptyState></CardContent></Card>
      ) : <>
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="Total kejadian" value={events.length} hint={`${dates[0]?.slice(0, 4)}–${dates.at(-1)?.slice(0, 4)} · tanggal ex-dividen`} />
          <Stat label="Total per saham" value={`Rp ${num(events.reduce((sum, event) => sum + event.amount, 0), 2)}`} hint="Akumulasi nominal historis, tidak disesuaikan inflasi" />
          <Stat label="Bulan paling sering" value={monthly.reduce((best, item) => item.occurrences > best.occurrences ? item : best, monthly[0]).month} hint={`${Math.max(...monthly.map((item) => item.occurrences))} kejadian tercatat`} />
        </div>

        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Pola menurut bulan</CardTitle><CardDescription>Rata-rata nominal per pembayaran pada bulan ex-dividen tersebut.</CardDescription></CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={monthly} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="month" tickLine={false} axisLine={false} />
                  <YAxis tickLine={false} axisLine={false} tickFormatter={(value: number) => compact(value)} width={58} />
                  <Tooltip content={({ active, payload, label }) => active && payload?.length ? <div className="min-w-36 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-lg"><div className="mb-1 text-xs text-muted-foreground">{label} · {monthly.find((item) => item.month === label)?.occurrences ?? 0} kejadian</div><div className="text-sm font-medium">Rata-rata per saham: Rp {num(Number(payload[0].value), 2)}</div></div> : null} />
                  <Bar dataKey="average" fill="var(--color-chart-1)" radius={[4, 4, 0, 0]} maxBarSize={32} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Riwayat per tahun</CardTitle><CardDescription>Akumulasi nominal dividen dan jumlah kejadian yang tercatat.</CardDescription></CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={annual} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="year" tickLine={false} axisLine={false} />
                  <YAxis tickLine={false} axisLine={false} tickFormatter={(value: number) => compact(value)} width={58} />
                  <Tooltip content={({ active, payload, label }) => active && payload?.length ? <div className="min-w-36 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-lg"><div className="mb-1 text-xs text-muted-foreground">{label} · {annual.find((item) => item.year === Number(label))?.count ?? 0} pembayaran</div><div className="text-sm font-medium">Total per saham: Rp {num(Number(payload[0].value), 2)}</div></div> : null} />
                  <Bar dataKey="total" fill="var(--color-chart-2)" radius={[4, 4, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader><CardTitle>Riwayat pembayaran</CardTitle><CardDescription>Tanggal ex-dividen dan nominal yang diumumkan per lembar saham.</CardDescription></CardHeader>
          <CardContent><div className="max-h-96 divide-y overflow-y-auto rounded-lg border">
            {[...events].reverse().map((event) => <div key={`${event.date}-${event.amount}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"><span className="num text-muted-foreground">{dateLabel(event.date)}</span><span className="num font-medium">Rp {num(event.amount, 4)}</span></div>)}
          </div></CardContent>
        </Card>
      </>)}

      <Card>
        <CardHeader>
          <CardTitle>Agenda dividen BEI terdekat</CardTitle>
          <CardDescription>Pengumuman kalender BEI untuk bulan ini dan bulan berikutnya.</CardDescription>
        </CardHeader>
        <CardContent>
          {currentCalendar.error && nextCalendar.error ? <ErrorState error={currentCalendar.error} title="Agenda BEI tidak tersedia" /> : currentCalendar.isLoading || nextCalendar.isLoading ? <LoadingRows rows={3} /> : upcoming.length ? <div className="divide-y rounded-lg border">
            {upcoming.map((event) => <div key={event.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Badge variant="secondary" className="num">{event.code}</Badge><span className="text-sm font-medium">{dateLabel(event.date)}</span></div><p className="mt-1 text-sm text-muted-foreground">{event.description}</p></div>
              <a href={event.source_url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">Info BEI <ExternalLink className="size-3" /></a>
            </div>)}
          </div> : <EmptyState icon={<CalendarDays className="size-7 opacity-40" aria-hidden />}>Belum ada agenda dividen terdekat yang tercantum di kalender BEI.</EmptyState>}
        </CardContent>
      </Card>
      <p className="text-xs leading-relaxed text-muted-foreground">Riwayat per saham memakai tanggal ex-dividen dan nominal dari Yahoo Finance. Agenda mendatang berasal dari kalender BEI jika diumumkan. Pola historis bukan jaminan jadwal atau besaran dividen berikutnya; periksa pengumuman resmi emiten sebelum mengambil keputusan.</p>
    </div>
  )
}
