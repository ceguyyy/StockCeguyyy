import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, ArrowRight, CalendarDays, ExternalLink, List, Search } from "lucide-react"
import { Link } from "react-router-dom"
import { useMemo, useState } from "react"

import { EmptyState, ErrorState, LoadingRows, PageHeader } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api } from "@/lib/api"
import { dateLabel } from "@/lib/format"

type CalendarFilter = "all" | "action" | "meeting" | "report"
type CalendarView = "month" | "list"
type EventCategory = "dividend" | "split" | "rights" | "meeting" | "expose" | "other" | "report"

interface CalendarItem {
  id: string
  date: string
  code: string
  description: string
  company_name?: string
  location?: string
  period?: string
  category: EventCategory
  category_label: string
  source_url: string
  attachments?: { name: string; url: string }[]
}

interface CalendarResponse {
  month: string
  events: CalendarItem[]
  reports: CalendarItem[]
  warnings: string[]
  source: string
  updated_at: string
}

const FILTERS: { id: CalendarFilter; label: string }[] = [
  { id: "all", label: "Semua" },
  { id: "action", label: "Aksi korporasi" },
  { id: "meeting", label: "RUPS" },
  { id: "report", label: "Laporan keuangan" },
]

const ACTION_CATEGORIES: EventCategory[] = ["dividend", "split", "rights"]
const monthNow = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
}

function shiftMonth(value: string, amount: number) {
  const [year, month] = value.split("-").map(Number)
  const shifted = new Date(year, month - 1 + amount, 1)
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}`
}

function monthTitle(value: string) {
  const [year, month] = value.split("-").map(Number)
  return new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1))
}

function monthGrid(value: string) {
  const [year, month] = value.split("-").map(Number)
  const firstDay = new Date(year, month - 1, 1)
  const mondayOffset = (firstDay.getDay() + 6) % 7
  const start = new Date(year, month - 1, 1 - mondayOffset)
  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`
  })
}

function matchesFilter(item: CalendarItem, filter: CalendarFilter) {
  if (filter === "all") return true
  if (filter === "action") return ACTION_CATEGORIES.includes(item.category)
  if (filter === "meeting") return item.category === "meeting"
  return item.category === "report"
}

function EventCard({ item }: { item: CalendarItem }) {
  return (
    <li className="border-b py-4 last:border-0">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
          <CalendarDays className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="num font-semibold">{item.code}</span>
            <Badge variant="secondary">{item.category_label}</Badge>
            {item.period && <Badge variant="outline">{item.period}</Badge>}
          </div>
          <p className="mt-1 text-sm leading-relaxed">{item.description}</p>
          {item.company_name && <p className="mt-0.5 text-xs text-muted-foreground">{item.company_name}</p>}
          {item.location && <p className="mt-0.5 text-xs text-muted-foreground">{item.location}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {item.code && /^[A-Z0-9]{2,10}$/i.test(item.code) && (
              <Button asChild type="button" size="sm" variant="outline" className="h-7 px-2.5 text-xs">
                <Link to={`/analyze/${encodeURIComponent(item.code.toUpperCase())}`}>Saham {item.code.toUpperCase()}</Link>
              </Button>
            )}
            {item.source_url && (
              <a href={item.source_url} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
                Lihat detail di BEI <ExternalLink className="size-3" aria-hidden />
              </a>
            )}
          </div>
          {item.attachments?.length ? (
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {item.attachments.slice(0, 3).map((attachment) => (
                <a key={`${attachment.name}-${attachment.url}`} href={attachment.url} target="_blank" rel="noopener noreferrer"
                  className="inline-flex max-w-full items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
                  <span className="truncate">{attachment.name}</span><ExternalLink className="size-3 shrink-0" aria-hidden />
                </a>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  )
}

export function CorporateCalendarPage() {
  const [month, setMonth] = useState(monthNow)
  const [filter, setFilter] = useState<CalendarFilter>("all")
  const [view, setView] = useState<CalendarView>("month")
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const changeMonth = (nextMonth: string) => {
    setMonth(nextMonth)
    setSelectedDay(null)
  }
  const [search, setSearch] = useState("")
  const { data, error, isLoading } = useQuery({
    queryKey: ["corporate-calendar", month],
    queryFn: () => api.get<CalendarResponse>(`/api/calendar?month=${month}`),
    staleTime: 5 * 60_000,
  })

  const items = useMemo(() => {
    const query = search.trim().toLocaleUpperCase("id-ID")
    return [...(data?.events ?? []), ...(data?.reports ?? [])]
      .filter((item) => matchesFilter(item, filter))
      .filter((item) => !query || item.code.toLocaleUpperCase("id-ID").includes(query) || item.description.toLocaleUpperCase("id-ID").includes(query) || item.company_name?.toLocaleUpperCase("id-ID").includes(query))
      .sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code))
  }, [data, filter, search])

  const groups = useMemo(() => {
    const byDate = new Map<string, CalendarItem[]>()
    for (const item of items) byDate.set(item.date, [...(byDate.get(item.date) ?? []), item])
    return [...byDate.entries()]
  }, [items])

  const dates = useMemo(() => monthGrid(month), [month])
  const byDate = useMemo(() => new Map(groups), [groups])
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`
  const selectedItems = selectedDay ? byDate.get(selectedDay) ?? [] : []

  return (
    <>
      <PageHeader
        eyebrow="Pasar"
        title="Kalender emiten"
        description="Pantau jadwal dividen, stock split, RUPS, dan tanggal dokumen laporan keuangan terbit di BEI."
      />

      <Card>
        <CardHeader>
          <CardTitle>Jadwal dan pengumuman</CardTitle>
          <CardDescription>{monthTitle(month)} · sumber data Bursa Efek Indonesia</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="icon" onClick={() => changeMonth(shiftMonth(month, -1))} aria-label="Bulan sebelumnya">
                <ArrowLeft />
              </Button>
              <Input type="month" value={month} onChange={(event) => event.target.value && changeMonth(event.target.value)} className="w-44" aria-label="Pilih bulan" />
              <Button type="button" variant="outline" size="icon" onClick={() => changeMonth(shiftMonth(month, 1))} aria-label="Bulan berikutnya">
                <ArrowRight />
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => changeMonth(monthNow())}>Bulan ini</Button>
            </div>
            <div className="relative w-full lg:max-w-sm">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cari kode atau nama emiten" aria-label="Cari kode atau nama emiten" className="pl-8" />
            </div>
          </div>

          <div className="mt-4 flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
            <Tabs value={filter} onValueChange={(value) => setFilter(value as CalendarFilter)}>
              <TabsList className="h-auto flex-wrap">
                {FILTERS.map((option) => <TabsTrigger key={option.id} value={option.id} className="px-3">{option.label}</TabsTrigger>)}
              </TabsList>
            </Tabs>
            <div className="flex items-center justify-between gap-3 sm:justify-end">
              <div className="flex items-center rounded-lg border p-0.5" aria-label="Tampilan kalender">
                <Button type="button" size="sm" variant={view === "month" ? "secondary" : "ghost"} onClick={() => setView("month")} aria-pressed={view === "month"}>
                  <CalendarDays className="mr-1.5 size-4" /> Bulan
                </Button>
                <Button type="button" size="sm" variant={view === "list" ? "secondary" : "ghost"} onClick={() => setView("list")} aria-pressed={view === "list"}>
                  <List className="mr-1.5 size-4" /> Daftar
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{isLoading ? "Memuat jadwal..." : `${items.length} agenda`}</p>
            </div>
          </div>

          {error ? (
            <div className="mt-4"><ErrorState error={error} title="Kalender BEI tidak dapat dimuat" /></div>
          ) : isLoading || !data ? (
            <div className="mt-4"><LoadingRows rows={6} /></div>
          ) : (
            <>
              {data.warnings.map((warning) => <p key={warning} className="mt-3 text-sm text-hold">{warning}</p>)}
              {!groups.length ? (
                <div className="mt-4 border-t">
                  <EmptyState>
                    <span className="font-medium text-foreground">Belum ada agenda yang cocok</span>
                    Coba jenis agenda lain, ubah pencarian, atau pilih bulan berbeda.
                  </EmptyState>
                </div>
              ) : view === "month" ? (
                <div className="mt-4 border-t pt-4">
                  <div className="grid grid-cols-7 border-l border-t text-center text-xs font-medium text-muted-foreground">
                    {["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"].map((day) => <div key={day} className="border-b border-r py-2">{day}</div>)}
                  </div>
                  <div className="grid grid-cols-7 border-l">
                    {dates.map((day) => {
                      const dayItems = byDate.get(day) ?? []
                      const inMonth = day.startsWith(`${month}-`)
                      const active = selectedDay === day
                      return (
                        <button key={day} type="button" onClick={() => setSelectedDay(day)} aria-pressed={active}
                          className={`min-h-24 overflow-hidden border-b border-r p-1.5 text-left transition-colors hover:bg-muted/60 sm:min-h-28 sm:p-2 ${inMonth ? "bg-card" : "bg-muted/20 text-muted-foreground/60"} ${active ? "ring-2 ring-inset ring-foreground/50" : ""}`}>
                          <span className={`grid size-6 place-items-center rounded-full text-xs ${day === todayKey ? "bg-primary text-primary-foreground" : ""}`}>{Number(day.slice(-2))}</span>
                          <span className="mt-1 grid gap-1">
                            {dayItems.slice(0, 3).map((item) => (
                              <span key={item.id} title={`${item.code} · ${item.description}`} className={`truncate rounded px-1 py-0.5 text-[10px] leading-tight sm:text-xs ${item.category === "report" ? "bg-muted text-muted-foreground" : item.category === "meeting" ? "bg-secondary text-secondary-foreground" : "bg-primary/10 text-foreground"}`}>
                                <span className="font-semibold">{item.code}</span> {item.category_label}
                              </span>
                            ))}
                            {dayItems.length > 3 && <span className="px-1 text-[10px] text-muted-foreground">+{dayItems.length - 3} agenda</span>}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  <Dialog open={selectedDay !== null} onOpenChange={(open) => { if (!open) setSelectedDay(null) }}>
                    <DialogContent className="max-h-[85vh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-4xl">
                      <DialogHeader>
                        <DialogTitle className="capitalize">{selectedDay ? dateLabel(selectedDay) : "Agenda"}</DialogTitle>
                        <DialogDescription>{selectedItems.length} agenda pada tanggal ini</DialogDescription>
                      </DialogHeader>
                      {selectedItems.length ? <ul className="divide-y">{selectedItems.map((item) => <EventCard key={item.id} item={item} />)}</ul> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">Tidak ada agenda pada tanggal ini.</p>}
                    </DialogContent>
                  </Dialog>
                </div>
              ) : (
                <div className="mt-4 divide-y border-t">
                  {groups.map(([day, dayItems]) => (
                    <section key={day} className="py-2">
                      <h2 className="sticky top-14 z-[1] bg-card py-2 text-sm font-semibold capitalize">{dateLabel(day)}</h2>
                      <ul className="divide-y-0">
                        {dayItems.map((item) => <EventCard key={item.id} item={item} />)}
                      </ul>
                    </section>
                  ))}
                </div>
              )}
            </>
          )}
          <p className="mt-4 border-t pt-3 text-xs text-muted-foreground">
            Jadwal mengikuti pengumuman BEI. Tanggal laporan menunjukkan tanggal dokumen terakhir diperbarui di situs BEI, bukan estimasi tanggal rilis berikutnya. Data diperbarui tiap 10 menit.
          </p>
        </CardContent>
      </Card>
    </>
  )
}
