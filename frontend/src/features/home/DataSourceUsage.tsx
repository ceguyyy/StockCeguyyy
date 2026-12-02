import { useQuery } from "@tanstack/react-query"
import { CircleAlert, CircleCheck, CircleDashed, CircleSlash } from "lucide-react"

import { ErrorState, LoadingRows } from "@/components/common/page"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { api } from "@/lib/api"
import { dateTimeLabel, num } from "@/lib/format"
import type { SourceUsage, UsageCounts, UsageResponse } from "@/lib/types"
import { cn } from "@/lib/utils"

const REFRESH_MS = 30_000
const SOURCES_WITH_CACHE = new Set(["yahoo", "idx"])

const STATUS = {
  ok: { label: "Normal", icon: CircleCheck, className: "text-gain" },
  throttled: { label: "Dibatasi (429)", icon: CircleSlash, className: "text-loss" },
  error: { label: "Error", icon: CircleAlert, className: "text-hold" },
  idle: { label: "Belum dipakai", icon: CircleDashed, className: "text-muted-foreground" },
} as const

const requests = (c: UsageCounts) => c.ok + c.error + c.rate_limited

function StatusCell({ s }: { s: SourceUsage }) {
  const { label, icon: Icon, className } = STATUS[s.status]
  const content = (
    <span className={cn("inline-flex items-center gap-1.5 text-sm", className)}>
      <Icon className="size-4" aria-hidden /> {label}
    </span>
  )
  if (!s.last_error) return content
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">{content}</button>
      </TooltipTrigger>
      <TooltipContent className="block max-w-sm text-left">
        <div className="font-medium">
          {s.last_error.rate_limited ? "Terakhir dibatasi" : "Error terakhir"} · {dateTimeLabel(s.last_error.at)}
        </div>
        <div className="opacity-70">{s.last_error.message || "–"}</div>
      </TooltipContent>
    </Tooltip>
  )
}

function UsageRow({ s }: { s: SourceUsage }) {
  const idle = s.status === "idle"
  return (
    <TableRow className={cn(idle && "text-muted-foreground")}>
      <TableCell className="pl-6 font-medium">{s.label}</TableCell>
      <TableCell><StatusCell s={s} /></TableCell>
      <TableCell className="num text-right">{num(requests(s.last_hour))}</TableCell>
      <TableCell className="num text-right">{num(requests(s.last_24h))}</TableCell>
      <TableCell className="num text-right">{s.success_pct_24h == null ? "–" : `${num(s.success_pct_24h, 1)}%`}</TableCell>
      <TableCell className={cn("num text-right", s.last_24h.rate_limited > 0 && "font-semibold text-loss")}>
        {num(s.last_24h.rate_limited)}
      </TableCell>
      <TableCell className="num pr-6 text-right">
        {SOURCES_WITH_CACHE.has(s.source) && s.cache_pct_24h != null ? `${num(s.cache_pct_24h, 1)}%` : "–"}
      </TableCell>
    </TableRow>
  )
}

/** Requests to configured data sources, since the server started. */
export function DataSourceUsage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.get<UsageResponse>("/api/usage"),
    refetchInterval: REFRESH_MS,
  })

  return (
    <Card className="mt-6 py-0">
      <CardHeader className="pt-6">
          <CardTitle>Status sumber data</CardTitle>
        <CardDescription>
          Aktivitas permintaan data dari server ini. Statistik dihitung sejak server menyala
          {data && <> pada {dateTimeLabel(data.started_at)}</>} dan diperbarui setiap 30 detik.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        {error ? (
          <div className="px-6 pb-4"><ErrorState error={error} /></div>
        ) : isLoading || !data ? (
          <div className="px-6 pb-4"><LoadingRows rows={4} /></div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">Sumber</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">1 jam terakhir</TableHead>
                <TableHead className="text-right">24 jam terakhir</TableHead>
                <TableHead className="text-right">Berhasil</TableHead>
                <TableHead className="text-right">Dibatasi (429)</TableHead>
                <TableHead className="pr-6 text-right">
                  <Tooltip>
                    <TooltipTrigger className="underline decoration-dotted underline-offset-4">Dari cache</TooltipTrigger>
                    <TooltipContent className="max-w-xs">
                      Persen pembacaan yang dilayani dari cache lokal tanpa menghubungi sumber data.
                    </TooltipContent>
                  </Tooltip>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.sources.map((s) => <UsageRow key={s.source} s={s} />)}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
