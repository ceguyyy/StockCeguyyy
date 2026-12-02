import { useQuery } from "@tanstack/react-query"
import { ExternalLink, Search } from "lucide-react"
import { useState } from "react"
import { useSearchParams } from "react-router-dom"

import { EmptyState, ErrorState, LoadingRows, PageHeader, Stat } from "@/components/common/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api, qs } from "@/lib/api"
import { dateLabel, num } from "@/lib/format"
import type { SentimentArticle, SentimentResponse } from "@/lib/types"

const DAY_OPTIONS = ["3", "7", "14", "30"]
const SYMBOL_RE = /^[A-Z0-9]{2,10}$/

function safeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : undefined
  } catch {
    return undefined
  }
}

const LABEL_STYLE: Record<string, string> = {
  bullish: "text-gain ring-gain/30 bg-gain/10",
  positive: "text-gain ring-gain/30 bg-gain/10",
  bearish: "text-loss ring-loss/30 bg-loss/10",
  negative: "text-loss ring-loss/30 bg-loss/10",
}

function Distribution({ data }: { data: SentimentResponse }) {
  const parts = [
    { key: "bullish", label: "Bullish", count: data.bullish_count ?? 0, className: "bg-gain", mark: "▲" },
    { key: "neutral", label: "Netral", count: data.neutral_count ?? 0, className: "bg-muted-foreground/40", mark: "●" },
    { key: "bearish", label: "Bearish", count: data.bearish_count ?? 0, className: "bg-loss", mark: "▼" },
  ]
  const total = parts.reduce((s, p) => s + p.count, 0) || 1
  return (
    <div>
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" role="img" aria-label="Sebaran sentimen">
        {parts.map((p) =>
          p.count ? <div key={p.key} className={p.className} style={{ width: `${(p.count / total) * 100}%` }} /> : null,
        )}
      </div>
      <div className="num mt-2 flex flex-wrap gap-4 text-sm">
        {parts.map((p) => (
          <span key={p.key} className="flex items-center gap-1.5">
            <span className={`size-2.5 rounded-sm ${p.className}`} aria-hidden />
            {p.mark} {p.label} {p.count} ({num((p.count / total) * 100, 0)}%)
          </span>
        ))}
      </div>
    </div>
  )
}

function ArticleItem({ article }: { article: SentimentArticle }) {
  const href = safeUrl(article.url)
  const label = article.sentiment?.label?.toLowerCase() ?? ""
  return (
    <li className="py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">
              {article.title} <ExternalLink className="inline size-3 opacity-60" aria-hidden />
            </a>
          ) : (
            <span className="font-medium">{article.title}</span>
          )}
          <div className="mt-0.5 text-xs text-muted-foreground">
            {article.source ?? "–"} · {dateLabel(article.published_at)}
          </div>
          {article.content && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{article.content}</p>}
        </div>
        {article.sentiment && (
          <Badge variant="outline" className={`shrink-0 capitalize ring-1 ${LABEL_STYLE[label] ?? ""}`}>
            {article.sentiment.label} {num(article.sentiment.sentiment_score, 2)}
          </Badge>
        )}
      </div>
    </li>
  )
}

export function SentimentPage() {
  const [params, setParams] = useSearchParams()
  const symbol = (params.get("symbol") ?? "").toUpperCase()
  const days = DAY_OPTIONS.includes(params.get("days") ?? "") ? params.get("days")! : "7"
  const [draft, setDraft] = useState(symbol)

  const { data, isFetching, error } = useQuery({
    queryKey: ["sentiment", symbol, Number(days)],
    queryFn: () => api.get<SentimentResponse>(`/api/sentiment/${symbol}${qs({ days })}`),
    enabled: SYMBOL_RE.test(symbol),
    staleTime: 10 * 60_000,
  })

  const update = (next: { symbol?: string; days?: string }) => {
    const p = new URLSearchParams(params)
    if (next.symbol !== undefined) p.set("symbol", next.symbol)
    if (next.days !== undefined) p.set("days", next.days)
    setParams(p)
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    const s = draft.trim().toUpperCase()
    if (SYMBOL_RE.test(s)) update({ symbol: s })
  }

  return (
    <>
      <PageHeader eyebrow="Pasar" title="Sentimen berita" description="Berita terbaru dinilai oleh model AI aktif." />

      <form onSubmit={handleSubmit} className="mb-6 flex flex-wrap items-center gap-3">
        <div className="relative w-40">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value.toUpperCase())}
            placeholder="BBCA"
            className="num pl-8 uppercase"
            aria-label="Kode saham"
          />
        </div>
        <Select value={days} onValueChange={(v) => update({ days: v })}>
          <SelectTrigger className="w-36" aria-label="Rentang hari">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DAY_OPTIONS.map((d) => <SelectItem key={d} value={d}>{d} hari terakhir</SelectItem>)}
          </SelectContent>
        </Select>
        <Button type="submit" disabled={!SYMBOL_RE.test(draft.trim()) || isFetching}>
          {isFetching ? "Menganalisa…" : "Analisa"}
        </Button>
      </form>

      {!symbol ? (
        <Card><EmptyState>Masukkan kode saham untuk melihat sentimennya.</EmptyState></Card>
      ) : error ? (
        <ErrorState error={error} />
      ) : !data ? (
        <LoadingRows rows={6} />
      ) : data.article_count === 0 ? (
        <Card><EmptyState>{data.message ?? "Tidak ada berita terbaru."}</EmptyState></Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Dominan" value={<span className="capitalize">{data.dominant_label ?? "–"}</span>} hint={data.signal_strength} />
            <Stat label="Skor rata-rata" value={num(data.avg_sentiment_score, 2)} hint="−1 bearish … +1 bullish" />
            <Stat label="Keyakinan" value={data.confidence == null ? "–" : `${num(data.confidence * 100, 0)}%`} />
            <Stat label="Artikel" value={num(data.article_count)} hint={`${days} hari terakhir`} />
          </div>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle>Sebaran</CardTitle>
            </CardHeader>
            <CardContent>
              <Distribution data={data} />
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle>Artikel</CardTitle>
              <CardDescription>Tautan dibuka di tab baru</CardDescription>
            </CardHeader>
            <CardContent>
              {data.articles?.length ? (
                <ul className="divide-y">
                  {data.articles.map((a, i) => <ArticleItem key={`${a.url ?? a.title}-${i}`} article={a} />)}
                </ul>
              ) : (
                <EmptyState>Daftar artikel tidak tersedia (hasil dari cache).</EmptyState>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </>
  )
}
