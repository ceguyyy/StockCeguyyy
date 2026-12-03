import { ExternalLink, Newspaper } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { dateLabel, num } from "@/lib/format"
import type { SentimentArticle } from "@/lib/types"

interface NewsPortal {
  name: string
  url: string
  focus: string
}

/** Indonesian market news portals; each URL was checked to open in a browser. */
const NEWS_PORTALS: NewsPortal[] = [
  { name: "CNBC Indonesia", url: "https://www.cnbcindonesia.com/market", focus: "Market, saham, dan IHSG harian" },
  { name: "Kontan", url: "https://investasi.kontan.co.id", focus: "Investasi, saham, dan rekomendasi analis" },
  { name: "Bisnis.com", url: "https://market.bisnis.com", focus: "Market, emiten, dan aksi korporasi" },
  { name: "IDX Channel", url: "https://www.idxchannel.com/market-news", focus: "Berita pasar dan emiten" },
  { name: "Investor.id", url: "https://investor.id/market", focus: "Pasar modal dan emiten" },
  { name: "EmitenNews", url: "https://www.emitennews.com", focus: "Kabar emiten dan keterbukaan informasi" },
  { name: "Bursa Efek Indonesia", url: "https://www.idx.co.id/id/berita/berita", focus: "Berita resmi BEI" },
  { name: "Bareksa", url: "https://www.bareksa.com/berita", focus: "Saham, reksa dana, dan obligasi" },
  { name: "detikFinance", url: "https://finance.detik.com/bursa-dan-valas", focus: "Bursa dan valas" },
  { name: "Katadata", url: "https://katadata.co.id/finansial/bursa", focus: "Bursa dan data ekonomi" },
  { name: "CNN Indonesia", url: "https://www.cnnindonesia.com/ekonomi", focus: "Ekonomi dan makro" },
  { name: "Cryptowave", url: "https://cryptowave.co.id", focus: "Berita kripto, blockchain, dan Web3" },
]

const LABEL_STYLE: Record<string, string> = {
  bullish: "text-gain ring-gain/30 bg-gain/10",
  positive: "text-gain ring-gain/30 bg-gain/10",
  bearish: "text-loss ring-loss/30 bg-loss/10",
  negative: "text-loss ring-loss/30 bg-loss/10",
}

const CARD_LINK =
  "group flex h-full flex-col rounded-lg border bg-card p-4 transition-colors hover:border-foreground/25 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"

export function safeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : undefined
  } catch {
    return undefined
  }
}

/** Calendar day in Jakarta (WIB) for a timestamp; date-only values are kept as they are. */
function jakartaDay(iso: string): string {
  if (iso.length <= 10) return iso
  const parsed = new Date(iso)
  return Number.isNaN(parsed.getTime()) ? iso.slice(0, 10) : parsed.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" })
}

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "")

export function NewsPortalsCard() {
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Newspaper className="size-4" /> Portal berita pasar</CardTitle>
        <CardDescription>Buka langsung portalnya untuk membaca berita lengkap · dibuka di tab baru</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {NEWS_PORTALS.map((portal) => (
            <li key={portal.url}>
              <a href={portal.url} target="_blank" rel="noopener noreferrer" className={CARD_LINK}>
                <span className="flex items-start gap-3">
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-sm font-semibold text-foreground">
                    {portal.name.charAt(0)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 font-medium">
                      {portal.name}
                      <ExternalLink className="size-3 opacity-50 transition-opacity group-hover:opacity-100" aria-hidden />
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{portal.focus}</span>
                  </span>
                </span>
                <span className="num mt-3 truncate text-xs text-muted-foreground">{hostOf(portal.url)}</span>
              </a>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

export function ArticleCard({ article }: { article: SentimentArticle }) {
  const href = safeUrl(article.url)
  const label = article.sentiment?.label?.toLowerCase() ?? ""
  const body = (
    <>
      <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">{article.source ?? "Sumber berita"}{article.published_at ? ` · ${dateLabel(jakartaDay(article.published_at))}` : ""}</span>
        {article.sentiment && (
          <Badge variant="outline" className={`shrink-0 capitalize ring-1 ${LABEL_STYLE[label] ?? ""}`}>
            {article.sentiment.label} {num(article.sentiment.sentiment_score, 2)}
          </Badge>
        )}
      </span>
      <span className="mt-2 block font-medium leading-snug group-hover:underline">{article.title}</span>
      {article.content && !article.content.startsWith(article.title) && (
        <span className="mt-2 line-clamp-3 block text-sm text-muted-foreground">{article.content}</span>
      )}
      {href && (
        <span className="mt-auto flex items-center gap-1 pt-3 text-xs font-medium text-foreground">
          Baca di {article.source || hostOf(href)} <ExternalLink className="size-3" aria-hidden />
        </span>
      )}
    </>
  )
  return (
    <li>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className={CARD_LINK}>{body}</a>
      ) : (
        <div className="flex h-full flex-col rounded-lg border bg-card p-4">{body}</div>
      )}
    </li>
  )
}

export function ArticleGrid({ articles }: { articles: SentimentArticle[] }) {
  return (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {articles.map((article, index) => <ArticleCard key={`${article.url ?? article.title}-${index}`} article={article} />)}
    </ul>
  )
}
