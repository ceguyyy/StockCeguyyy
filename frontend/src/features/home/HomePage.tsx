import { useQuery } from "@tanstack/react-query"
import { ArrowRight, CalendarClock } from "lucide-react"
import { Link } from "react-router-dom"

import { Delta, SignalBadge } from "@/components/common/market"
import { EmptyState, ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { LLM_CONFIG_KEY } from "@/components/layout/AppShell"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { api, qs } from "@/lib/api"
import { dateLabel, num } from "@/lib/format"
import type { IndexStock, IndexStocksResponse, LLMConfig, SavedBackdate } from "@/lib/types"

import { IhsgCard } from "@/features/stocks/IhsgCard"
import { Idx30Heatmap } from "./Idx30Heatmap"

const MOVERS = 5

function MoverList({ title, stocks }: { title: string; stocks: IndexStock[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {stocks.map((s) => (
            <li key={s.symbol}>
              <Link
                to={`/analyze/${s.symbol}`}
                className="flex items-center justify-between gap-3 py-2 hover:bg-muted/50 -mx-2 px-2 rounded-md"
              >
                <span className="num font-semibold">{s.symbol}</span>
                <span className="num ml-auto text-muted-foreground">{num(s.price)}</span>
                <Delta value={s.change_percent} className="w-20 justify-end" />
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

export function HomePage() {
  const stocks = useQuery({
    queryKey: ["stocks", "IDX30"],
    queryFn: () => api.get<IndexStocksResponse>(`/api/stocks${qs({ index: "IDX30", include_prices: true })}`),
  })
  const llm = useQuery({ queryKey: LLM_CONFIG_KEY, queryFn: () => api.get<LLMConfig>("/api/llm/config") })
  const history = useQuery({
    queryKey: ["backdate-history", "", 5],
    queryFn: () => api.get<SavedBackdate[]>(`/api/backdate/history${qs({ limit: 5 })}`),
  })

  const priced = (stocks.data?.stocks ?? []).filter((s) => typeof s.change_percent === "number")
  const sorted = [...priced].sort((a, b) => (b.change_percent ?? 0) - (a.change_percent ?? 0))
  const gainers = sorted.filter((s) => (s.change_percent ?? 0) > 0).length
  const losers = sorted.filter((s) => (s.change_percent ?? 0) < 0).length
  const avg = priced.length ? priced.reduce((sum, s) => sum + (s.change_percent ?? 0), 0) / priced.length : null

  return (
    <>
      <PageHeader
        eyebrow="Ringkasan"
        title="Pasar hari ini"
        description="Pantau IHSG, pergerakan saham IDX30, dan analisis terbarumu."
        actions={
          <Button asChild>
            <Link to="/backdate">
              <CalendarClock /> Analisis historis
            </Link>
          </Button>
        }
      />

      {stocks.error ? (
        <ErrorState error={stocks.error} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Rata-rata perubahan IDX30" value={stocks.isLoading ? "…" : <Delta value={avg} />} hint="perubahan harian" />
          <Stat label="Menguat" value={stocks.isLoading ? "…" : <span className="text-gain">▲ {gainers}</span>} hint={`dari ${priced.length} saham`} />
          <Stat label="Melemah" value={stocks.isLoading ? "…" : <span className="text-loss">▼ {losers}</span>} hint={`dari ${priced.length} saham`} />
          <Stat
            label="Status model AI"
            value={<span className="text-base">{llm.data?.ready ? "Siap digunakan" : llm.isLoading ? "…" : "Belum siap"}</span>}
            hint={llm.data ? `${llm.data.provider} · ${llm.data.model || "model belum dipilih"}` : "Atur model di Pengaturan"}
          />
        </div>
      )}

      <div className="mt-6">
        <IhsgCard />
      </div>

      <Idx30Heatmap stocks={priced} isLoading={stocks.isLoading} error={stocks.error} />

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        {stocks.isLoading ? (
          <Card className="lg:col-span-2"><CardContent><LoadingRows rows={6} /></CardContent></Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">
            <MoverList title="Kenaikan terbesar" stocks={sorted.slice(0, MOVERS)} />
            <MoverList title="Penurunan terbesar" stocks={sorted.slice(-MOVERS).reverse()} />
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Riwayat analisis</CardTitle>
            <CardDescription>Simulasi historis yang tersimpan</CardDescription>
            <CardAction>
              <Button variant="ghost" size="sm" asChild>
                <Link to="/backdate">Lihat semua <ArrowRight /></Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            {history.error ? (
              <ErrorState error={history.error} />
            ) : history.isLoading ? (
              <LoadingRows rows={4} />
            ) : !history.data?.length ? (
              <EmptyState>Belum ada simulasi tersimpan. Jalankan analisis historis pada saham pilihanmu untuk mulai mengisi riwayat.</EmptyState>
            ) : (
              <ul className="divide-y">
                {history.data.map((h) => (
                  <li key={h.id}>
                    <Link
                      to={`/backdate?id=${h.id}`}
                      className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2 hover:bg-muted/50"
                    >
                      <span className="num font-semibold">{h.symbol}</span>
                      <span className="text-xs text-muted-foreground">{dateLabel(h.as_of_date)}</span>
                      <span className="ml-auto"><SignalBadge signal={h.signal} /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

    </>
  )
}
