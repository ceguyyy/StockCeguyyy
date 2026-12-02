import { useQuery } from "@tanstack/react-query"

import { Delta } from "@/components/common/market"
import { ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { PriceChart } from "@/components/common/price-chart"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { api } from "@/lib/api"
import { compact, dateLabel, num } from "@/lib/format"
import type { IndexSnapshot } from "@/lib/types"
import { Link } from "react-router-dom"

export function IhsgPage() {
  const { data, error, isLoading } = useQuery({
    queryKey: ["market", "ihsg"],
    queryFn: () => api.get<IndexSnapshot>("/api/market/ihsg"),
    staleTime: 5 * 60_000,
  })

  return (
    <>
      <PageHeader
        eyebrow="Indeks pasar"
        title="IHSG"
        description="Pergerakan Indeks Harga Saham Gabungan dan ringkasan perdagangan terbaru."
        actions={<Button variant="outline" asChild><Link to="/stocks">Lihat daftar saham</Link></Button>}
      />

      {error ? <ErrorState error={error} title="Data IHSG tidak tersedia" /> : isLoading || !data ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="IHSG" value={num(data.price, 2)} hint={`Data per ${dateLabel(data.date)}`} />
            <Stat label="Perubahan harian" value={<Delta value={data.change_percent} />} hint={data.change == null ? undefined : `${data.change > 0 ? "+" : ""}${num(data.change, 2)} poin`} />
            <Stat label="Tertinggi / terendah" value={<span className="text-xl">{num(data.high, 2)} / {num(data.low, 2)}</span>} hint={`Buka ${num(data.open, 2)}`} />
            <Stat label="Volume" value={compact(data.volume)} hint={`Penutupan sebelumnya ${num(data.previous_close, 2)}`} />
          </div>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle>Grafik IHSG</CardTitle>
              <CardDescription>Harga penutupan harian · data tiga bulan terakhir · sumber Yahoo Finance</CardDescription>
            </CardHeader>
            <CardContent>
              {data.history.length > 1 ? (
                <PriceChart data={data.history} defaultTimeframe="3m" height={420} />
              ) : (
                <p className="py-12 text-center text-sm text-muted-foreground">Riwayat IHSG belum cukup untuk menampilkan grafik.</p>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </>
  )
}
