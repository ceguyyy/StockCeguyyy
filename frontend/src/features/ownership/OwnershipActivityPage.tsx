import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ExternalLink, Search, ShieldCheck } from "lucide-react"
import { Link } from "react-router-dom"

import { ErrorState, EmptyState, LoadingRows, PageHeader } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"
import { dateLabel, num } from "@/lib/format"
import type { SectorStock, SectorsResponse } from "@/lib/types"

interface Owner { name: string; percentage: number | null; shares?: number | null; category?: string | null; controller?: boolean }
interface Company { symbol: string; name: string; shareholders: Owner[]; source_url: string; updated_at: string }
interface OwnershipResponse { companies: Company[]; source: string; source_url: string; updated_at: string }
interface OwnershipActivity { id: string; date: string; symbol: string; title: string; number: string | null; documents: { name: string; url: string }[] }
interface ActivityResponse { symbol: string; activities: OwnershipActivity[]; period_from: string; period_to: string; source: string; source_url: string; updated_at: string }

function percent(value: number | null) { return value == null ? "–" : `${num(value, 3)}%` }

export function OwnershipActivityPage() {
  const [search, setSearch] = useState("")
  const [selected, setSelected] = useState<SectorStock | null>(null)
  const directory = useQuery({
    queryKey: ["ownership-activity-directory"],
    queryFn: () => api.get<SectorsResponse>("/api/sectors?prices=false"),
    staleTime: 60 * 60_000,
  })
  const companies = useMemo(() => directory.data?.sectors.flatMap((group) => group.stocks) ?? [], [directory.data])
  const matches = useMemo(() => {
    const term = search.trim().toLocaleUpperCase("id-ID")
    if (term.length < 2) return []
    return companies.filter((company) => company.symbol.includes(term) || company.name.toLocaleUpperCase("id-ID").includes(term)).slice(0, 8)
  }, [companies, search])
  const activity = useQuery({
    queryKey: ["ownership-activity", selected?.symbol],
    queryFn: () => api.get<ActivityResponse>(`/api/ownership/activity?symbol=${encodeURIComponent(selected!.symbol)}`),
    enabled: Boolean(selected),
    staleTime: 30 * 60_000,
  })
  const profile = useQuery({
    queryKey: ["ownership-map", selected?.symbol],
    queryFn: () => api.get<OwnershipResponse>(`/api/ownership?symbols=${encodeURIComponent(selected!.symbol)}`),
    enabled: Boolean(selected),
    staleTime: 12 * 60 * 60_000,
  })
  const holders = profile.data?.companies[0]?.shareholders ?? []

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Keterbukaan informasi BEI"
        title="Aksi insider & pemegang saham besar"
        description="Telusuri laporan kepemilikan yang dipublikasikan emiten dan lihat daftar pemegang saham utama terbaru jika tersedia."
        actions={<Button variant="outline" asChild><Link to="/ownership">Peta kepemilikan</Link></Button>}
      />

      <Card>
        <CardHeader><CardTitle>Pilih emiten</CardTitle><CardDescription>Cari kode atau nama perusahaan untuk memuat laporan satu tahun terakhir.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <div className="relative max-w-xl">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Contoh: BBCA atau Bank Central Asia" className="pl-8" aria-label="Cari emiten" />
          </div>
          {directory.isLoading && <p className="text-xs text-muted-foreground">Memuat daftar emiten BEI…</p>}
          {directory.error && <ErrorState error={directory.error} title="Daftar emiten tidak tersedia" />}
          {matches.length > 0 && <div className="grid max-w-xl gap-1 rounded-lg border p-1" role="listbox" aria-label="Hasil pencarian emiten">
            {matches.map((company) => <button key={company.symbol} type="button" onClick={() => { setSelected(company); setSearch("") }} className="flex min-w-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0"><span className="num mr-2 font-semibold">{company.symbol}</span><span className="truncate text-sm text-muted-foreground">{company.name}</span></span>
              <span className="shrink-0 text-xs text-muted-foreground">Pilih</span>
            </button>)}
          </div>}
          {search.trim().length >= 2 && !directory.isLoading && matches.length === 0 && <p className="text-sm text-muted-foreground">Emiten tidak ditemukan. Coba kode atau nama lain.</p>}
          {selected && <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm"><Badge variant="secondary" className="num">{selected.symbol}</Badge><span>{selected.name}</span><Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setSelected(null)}>Ganti emiten</Button></div>}
        </CardContent>
      </Card>

      {!selected ? <Card><CardContent><EmptyState icon={<ShieldCheck className="size-8 opacity-40" aria-hidden />}>Pilih emiten untuk melihat daftar pemegang saham utama dan laporan kepemilikannya.</EmptyState></CardContent></Card> : (
        <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <Card className="min-w-0">
            <CardHeader><CardTitle>Riwayat laporan kepemilikan</CardTitle><CardDescription>Dokumen resmi BEI dalam 12 bulan terakhir untuk {selected.symbol}.</CardDescription></CardHeader>
            <CardContent>
              {activity.error ? <ErrorState error={activity.error} title="Laporan kepemilikan belum tersedia" /> : activity.isLoading || !activity.data ? <LoadingRows rows={5} /> : activity.data.activities.length ? (
                <div className="max-h-[34rem] divide-y overflow-y-auto rounded-lg border">
                  {activity.data.activities.map((item) => <article key={item.id} className="space-y-2 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2"><Badge variant="outline">Laporan BEI</Badge><time className="num text-xs text-muted-foreground">{dateLabel(item.date)}</time></div>
                    <h3 className="text-sm font-medium leading-relaxed">{item.title}</h3>
                    {item.number && <p className="text-xs text-muted-foreground">No. {item.number}</p>}
                    {item.documents.length > 0 && <div className="flex flex-wrap gap-x-4 gap-y-2">{item.documents.map((document, index) => <a key={`${document.url}-${index}`} href={document.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"><span className="max-w-56 truncate">{document.name}</span><ExternalLink className="size-3 shrink-0" /></a>)}</div>}
                  </article>)}
                </div>
              ) : <EmptyState>Belum ada laporan kepemilikan yang ditemukan untuk emiten ini pada periode tersebut.</EmptyState>}
              {activity.data?.source_url && <p className="mt-3 text-xs text-muted-foreground">Sumber: <a href={activity.data.source_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">Pengumuman BEI</a></p>}
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader><CardTitle>Pemegang saham utama terbaru</CardTitle><CardDescription>Snapshot profil emiten BEI. Nilai ini bukan riwayat transaksi.</CardDescription></CardHeader>
            <CardContent>
              {profile.error ? <ErrorState error={profile.error} title="Data pemegang saham tidak tersedia" /> : profile.isLoading || !profile.data ? <LoadingRows rows={5} /> : holders.length ? <div className="max-h-[34rem] divide-y overflow-y-auto rounded-lg border">
                {holders.map((holder, index) => <div key={`${holder.name}-${index}`} className="flex min-w-0 items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-1.5"><span className="text-sm font-medium">{holder.name}</span>{holder.controller && <Badge variant="secondary" className="text-[10px]">Pengendali</Badge>}</div><p className="mt-1 text-xs text-muted-foreground">{holder.category ?? "Pemegang saham"}{holder.shares != null && ` · ${num(holder.shares)} lembar`}</p></div>
                  <span className="num shrink-0 text-sm font-semibold">{percent(holder.percentage)}</span>
                </div>)}
              </div> : <EmptyState>Profil BEI tidak mencantumkan pemegang saham utama untuk emiten ini.</EmptyState>}
              {profile.data?.companies[0]?.source_url && <p className="mt-3 text-xs text-muted-foreground">Snapshot BEI diperbarui {dateLabel(profile.data.updated_at)}.</p>}
            </CardContent>
          </Card>
        </div>
      )}

      <p className="text-xs leading-relaxed text-muted-foreground">Daftar aktivitas menampilkan pengumuman kepemilikan dan registrasi pemegang efek dari BEI beserta dokumen sumbernya. Rincian jumlah sebelum/sesudah transaksi hanya tersedia jika dicantumkan di dokumen. Daftar pemegang saham di samping adalah snapshot terbaru, bukan perbandingan historis.</p>
    </div>
  )
}
