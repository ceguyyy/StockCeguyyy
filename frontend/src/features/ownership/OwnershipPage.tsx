import { useQuery } from "@tanstack/react-query"
import { ArrowRight, ArrowUpRight, Plus, Search, Share2, X } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"

import { ErrorState, LoadingRows, PageHeader } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"
import { num } from "@/lib/format"
import type { SectorsResponse, SectorStock } from "@/lib/types"

import { StockLogo } from "@/features/stocks/StockLogo"

interface OwnershipEntity {
  name: string
  percentage: number | null
  shares?: number | null
  category?: string | null
  controller?: boolean
  industry?: string | null
  status?: string | null
  listed_symbol?: string | null
  listed_name?: string | null
}

interface OwnershipCompany {
  symbol: string
  name: string
  sector: string | null
  logo_url: string | null
  shareholders: OwnershipEntity[]
  subsidiaries: OwnershipEntity[]
  source_url: string
  updated_at: string
}

interface OwnershipResponse {
  companies: OwnershipCompany[]
  source: string
  source_url: string
  updated_at: string
}

function percent(value: number | null) {
  return value == null ? "—" : `${num(value, 3)}%`
}

function entityKey(name: string) {
  return name.toLocaleLowerCase("id-ID").replace(/\b(pt|persero|tbk)\b/gi, " ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ")
}

function OwnershipEntityRow({ entity }: { entity: OwnershipEntity }) {
  return (
    <li className="flex min-w-0 items-start gap-3 py-3">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium" title={entity.name}>{entity.name}</span>
        <span className="flex flex-wrap items-center gap-1.5 pt-1">
          {entity.category && <span className="text-xs text-muted-foreground">{entity.category}</span>}
          {entity.controller && <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">Pengendali</Badge>}
          {entity.industry && <span className="text-xs text-muted-foreground">{entity.industry}</span>}
          {entity.listed_symbol && (
            <Link to={`/analyze/${entity.listed_symbol}`} className="inline-flex items-center gap-0.5 text-xs underline underline-offset-4 hover:text-foreground">
              {entity.listed_symbol}<ArrowUpRight className="size-3" aria-hidden />
            </Link>
          )}
        </span>
      </span>
      <span className="num shrink-0 text-sm font-medium">{percent(entity.percentage)}</span>
    </li>
  )
}

function CompanyOwnershipCard({ company }: { company: OwnershipCompany }) {
  const [showAllShareholders, setShowAllShareholders] = useState(false)
  const [showAllSubsidiaries, setShowAllSubsidiaries] = useState(false)
  const shareholders = showAllShareholders ? company.shareholders : company.shareholders.slice(0, 5)
  const subsidiaries = showAllSubsidiaries ? company.subsidiaries : company.subsidiaries.slice(0, 5)
  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader>
        <div className="flex min-w-0 items-center gap-3">
          <StockLogo symbol={company.symbol} logoUrl={company.logo_url} />
          <div className="min-w-0 flex-1">
            <CardTitle className="truncate" title={company.name}>{company.name}</CardTitle>
            <CardDescription className="mt-1 flex flex-wrap items-center gap-2">
              <span className="num font-semibold text-foreground">{company.symbol}</span>
              {company.sector && <span>{company.sector}</span>}
            </CardDescription>
          </div>
          <Button asChild size="sm" variant="outline" className="shrink-0">
            <Link to={`/analyze/${company.symbol}`}>Analisis</Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-5 md:grid-cols-2">
        <section className="min-w-0">
          <h2 className="mb-1 text-sm font-semibold">Pemegang saham <span className="font-normal text-muted-foreground">({company.shareholders.length})</span></h2>
          {company.shareholders.length ? (
            <ul className="divide-y">
              {shareholders.map((entity, index) => <OwnershipEntityRow key={`${entity.name}-${index}`} entity={entity} />)}
            </ul>
          ) : <p className="py-3 text-sm text-muted-foreground">Data pemegang saham belum dicantumkan.</p>}
          {company.shareholders.length > 5 && <Button type="button" variant="ghost" size="sm" className="mt-1 px-0" onClick={() => setShowAllShareholders((value) => !value)}>{showAllShareholders ? "Tampilkan lebih sedikit" : `Lihat semua ${company.shareholders.length}`}</Button>}
        </section>
        <section className="min-w-0">
          <h2 className="mb-1 text-sm font-semibold">Anak perusahaan <span className="font-normal text-muted-foreground">({company.subsidiaries.length})</span></h2>
          {company.subsidiaries.length ? (
            <ul className="divide-y">
              {subsidiaries.map((entity, index) => <OwnershipEntityRow key={`${entity.name}-${index}`} entity={entity} />)}
            </ul>
          ) : <p className="py-3 text-sm text-muted-foreground">Tidak ada anak perusahaan yang dicantumkan.</p>}
          {company.subsidiaries.length > 5 && <Button type="button" variant="ghost" size="sm" className="mt-1 px-0" onClick={() => setShowAllSubsidiaries((value) => !value)}>{showAllSubsidiaries ? "Tampilkan lebih sedikit" : `Lihat semua ${company.subsidiaries.length}`}</Button>}
        </section>
      </CardContent>
      <div className="border-t px-6 py-2 text-xs text-muted-foreground">
        Sumber: <a href={company.source_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">Profil BEI</a>
      </div>
    </Card>
  )
}

export function OwnershipPage() {
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState("")
  const searchRef = useRef<HTMLInputElement>(null)
  const symbols = [...new Set((params.get("symbols") ?? "").split(",").map((symbol) => symbol.trim().toUpperCase()).filter((symbol) => /^[A-Z0-9]{2,10}$/.test(symbol)))].slice(0, 4)
  const directory = useQuery({
    queryKey: ["ownership-directory"],
    queryFn: () => api.get<SectorsResponse>("/api/sectors?prices=false"),
    staleTime: 60 * 60_000,
  })
  const ownership = useQuery({
    queryKey: ["ownership-map", symbols.join(",")],
    queryFn: () => api.get<OwnershipResponse>(`/api/ownership?symbols=${encodeURIComponent(symbols.join(","))}`),
    enabled: symbols.length > 0,
    staleTime: 10 * 60_000,
  })

  const companies: SectorStock[] = useMemo(
    () => directory.data?.sectors.flatMap((sector) => sector.stocks) ?? [],
    [directory.data],
  )
  const matches = useMemo(() => {
    const query = search.trim().toLocaleUpperCase("id-ID")
    if (query.length < 2) return []
    return companies.filter((company) => !symbols.includes(company.symbol) && (company.symbol.includes(query) || company.name.toLocaleUpperCase("id-ID").includes(query))).slice(0, 8)
  }, [companies, search, symbols.join(",")])

  const updateSymbols = (nextSymbols: string[]) => {
    const next = new URLSearchParams(params)
    if (nextSymbols.length) next.set("symbols", nextSymbols.join(","))
    else next.delete("symbols")
    setParams(next, { replace: true })
  }

  const addCompany = (symbol: string) => {
    if (symbols.length >= 4 || symbols.includes(symbol)) return
    updateSymbols([...symbols, symbol])
    setSearch("")
  }

  const removeCompany = (symbol: string) => updateSymbols(symbols.filter((value) => value !== symbol))

  const sharedShareholders = useMemo(() => {
    const owners = new Map<string, { name: string; companies: { symbol: string; name: string; percentage: number | null }[] }>()
    for (const company of ownership.data?.companies ?? []) {
      for (const shareholder of company.shareholders) {
        const key = entityKey(shareholder.name)
        if (!key || key.startsWith("masyarakat") || key === "saham treasury") continue
        const entry = owners.get(key) ?? { name: shareholder.name, companies: [] }
        entry.companies.push({ symbol: company.symbol, name: company.name, percentage: shareholder.percentage })
        owners.set(key, entry)
      }
    }
    return [...owners.values()].filter((owner) => owner.companies.length > 1).sort((a, b) => b.companies.length - a.companies.length)
  }, [ownership.data])

  return (
    <>
      <PageHeader
        eyebrow="Analisis"
        title="Peta kepemilikan"
        description="Bandingkan pemegang saham dan anak perusahaan dari profil emiten BEI. Tambahkan beberapa emiten untuk melihat nama pemilik yang sama."
      />

      <Card className="mb-5 min-w-0">
        <CardHeader>
          <CardTitle>Pilih emiten</CardTitle>
          <CardDescription>Cari kode atau nama perusahaan, lalu pilih hasilnya. Kamu bisa membandingkan sampai empat emiten.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-xl">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input ref={searchRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Contoh: BBCA atau Bank Central Asia" className="pl-8" aria-label="Cari emiten untuk peta kepemilikan" />
            </div>
            {matches.length > 0 && (
              <ul className="mt-1 max-h-72 w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-md">
                {matches.map((company) => (
                  <li key={company.symbol}>
                    <button type="button" onClick={() => addCompany(company.symbol)} className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <StockLogo symbol={company.symbol} logoUrl={company.logo_url} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold">{company.symbol}</span>
                        <span className="block truncate text-xs text-muted-foreground">{company.name}</span>
                      </span>
                      <Plus className="size-4 shrink-0" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Dipilih: {symbols.length}/4</span>
            {symbols.length === 0 && <span>Mulai dari satu emiten; tambahkan emiten lain untuk membandingkan pemiliknya.</span>}
            {symbols.length === 1 && <span>Tambahkan satu emiten lagi untuk melihat nama pemegang saham yang sama.</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            {symbols.map((symbol) => {
              const company = companies.find((item) => item.symbol === symbol)
              return (
                <Badge key={symbol} variant="secondary" className="gap-1.5 py-1 pl-2">
                  <span className="num">{symbol}</span>
                  {company?.name && <span className="max-w-48 truncate font-normal text-muted-foreground">{company.name}</span>}
                  <button type="button" onClick={() => removeCompany(symbol)} className="ml-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Hapus ${symbol}`}><X className="size-3" /></button>
                </Badge>
              )
            })}
          </div>
          {directory.error && <ErrorState error={directory.error} title="Daftar emiten tidak dapat dimuat" />}
        </CardContent>
      </Card>

      {symbols.length === 0 ? (
        <Card>
          <CardContent className="grid justify-items-center gap-2 py-12 text-center">
            <span className="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><Share2 className="size-5" aria-hidden /></span>
            <p className="font-medium">Peta akan muncul setelah kamu memilih emiten</p>
            <p className="max-w-md text-sm text-muted-foreground">Tambahkan satu kode untuk melihat struktur kepemilikannya, atau pilih beberapa untuk mencari pemegang saham yang sama.</p>
          </CardContent>
        </Card>
      ) : ownership.error ? (
        <ErrorState error={ownership.error} title="Data kepemilikan belum tersedia" />
      ) : ownership.isLoading || !ownership.data ? (
        <Card><CardContent><LoadingRows rows={8} /></CardContent></Card>
      ) : (
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Pemegang saham yang sama</CardTitle>
              <CardDescription>Hubungan berdasarkan nama pemegang saham yang cocok di profil BEI emiten terpilih.</CardDescription>
            </CardHeader>
            <CardContent>
              {sharedShareholders.length ? (
                <ul className="grid gap-3 lg:grid-cols-2">
                  {sharedShareholders.map((owner) => (
                    <li key={entityKey(owner.name)} className="grid min-w-0 gap-3 rounded-xl border bg-muted/10 p-3 sm:grid-cols-[minmax(0,0.9fr)_auto_minmax(0,1.1fr)] sm:items-center">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><Share2 className="size-4" aria-hidden /></span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold" title={owner.name}>{owner.name}</span>
                          <span className="text-xs text-muted-foreground">Pemegang saham</span>
                        </span>
                      </div>
                      <ArrowRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden />
                      <div className="flex min-w-0 flex-wrap gap-2 border-l pl-3 sm:border-l-0 sm:pl-0">
                        {owner.companies.map((company) => (
                          <Link key={company.symbol} to={`/analyze/${company.symbol}`} className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs hover:bg-muted/70">
                            <span className="num font-semibold">{company.symbol}</span>
                            <span className="num text-muted-foreground">{percent(company.percentage)}</span>
                          </Link>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex flex-col items-start gap-3 rounded-lg bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    {symbols.length < 2 ? "Tambahkan emiten lain untuk mencari pemegang saham yang sama." : "Belum ada nama pemegang saham yang sama pada emiten pilihanmu."}
                  </p>
                  {symbols.length < 4 && <Button type="button" variant="outline" size="sm" onClick={() => searchRef.current?.focus()}>Tambah emiten <Plus className="ml-1 size-3.5" /></Button>}
                </div>
              )}
            </CardContent>
          </Card>
          <div className="grid min-w-0 gap-4 xl:grid-cols-2">
            {ownership.data.companies.map((company) => <CompanyOwnershipCard key={company.symbol} company={company} />)}
          </div>
          <p className="text-xs text-muted-foreground">
            Data bersumber dari profil perusahaan tercatat BEI dan dapat mengikuti tanggal pembaruan masing-masing emiten. Kesamaan nama menunjukkan kecocokan teks pada data BEI; periksa profil sumber untuk memastikan hubungan hukum.
          </p>
        </div>
      )}
    </>
  )
}
