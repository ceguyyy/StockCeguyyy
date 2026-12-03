import { useQuery } from "@tanstack/react-query"
import {
  Bot,
  BriefcaseBusiness,
  Activity,
  ArrowLeftRight,
  CalendarClock,
  CalendarDays,
  ChartCandlestick,
  ExternalLink,
  Filter,
  LayoutDashboard,
  Waves,
  Coins,
  ListOrdered,
  Moon,
  Network,
  Newspaper,
  SlidersHorizontal,
  Sun,
} from "lucide-react"
import { useTheme } from "next-themes"
import { NavLink, Outlet, useLocation } from "react-router-dom"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import { api } from "@/lib/api"
import type { LLMConfig } from "@/lib/types"

const NAV = [
  {
    label: "Pasar",
    items: [
      { to: "/", label: "Ringkasan", icon: LayoutDashboard, end: true },
      { to: "/stocks", label: "Saham", icon: ListOrdered },
      { to: "/screener", label: "Screener saham", icon: Filter },
      { to: "/liquidity", label: "Heatmap likuiditas", icon: Waves },
      { to: "/dividends", label: "Musim dividen", icon: Coins },
      { to: "/calendar", label: "Kalender emiten", icon: CalendarDays },
      { to: "/sentiment", label: "Berita pasar", icon: Newspaper },
    ],
  },
  {
    label: "Analisis",
    items: [
      { to: "/backdate", label: "Uji strategi", icon: CalendarClock },
      { to: "/portfolio", label: "Portofolio", icon: BriefcaseBusiness },
      { to: "/ownership", label: "Peta kepemilikan", icon: Network, end: true },
      { to: "/ownership/activity", label: "Aksi kepemilikan", icon: ArrowLeftRight },
    ],
  },
  {
    label: "Pengaturan",
    items: [
      { to: "/judgment", label: "Profil analisis", icon: SlidersHorizontal },
      { to: "/monitoring", label: "Monitoring", icon: Activity },
      { to: "/settings", label: "Model AI", icon: Bot },
    ],
  },
]

export const LLM_CONFIG_KEY = ["llm-config"] as const

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme()
  const isDark = resolvedTheme === "dark"
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => setTheme(isDark ? "light" : "dark")}
      aria-label={isDark ? "Ganti ke tema terang" : "Ganti ke tema gelap"}
    >
      {isDark ? <Sun /> : <Moon />}
    </Button>
  )
}

function ActiveModel() {
  const { data } = useQuery({ queryKey: LLM_CONFIG_KEY, queryFn: () => api.get<LLMConfig>("/api/llm/config") })
  if (!data) return null
  return (
    <NavLink to="/settings" className="hidden items-center gap-2 text-sm sm:flex" title="Model AI aktif">
      <span className={`size-2 rounded-full ${data.ready ? "bg-gain" : "bg-hold"}`} aria-hidden />
      <span className="text-muted-foreground">{data.provider}</span>
      <Badge variant="outline" className="num max-w-56 truncate font-normal">
        {data.model || "model belum dipilih"}
      </Badge>
    </NavLink>
  )
}

function NavigationItem({ item, pathname }: {
  item: (typeof NAV)[number]["items"][number]
  pathname: string
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const isActive = item.end
    ? pathname === item.to
    : pathname.startsWith(item.to) || (item.to === "/stocks" && pathname.startsWith("/market/"))

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        isActive={isActive}
        tooltip={item.label}
        className="h-11 rounded-lg px-3 text-sm data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent group-data-[collapsible=icon]:px-2"
      >
        <NavLink to={item.to} end={item.end} onClick={() => isMobile && setOpenMobile(false)}>
          <item.icon />
          <span>{item.label}</span>
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

export function AppShell() {
  const { pathname } = useLocation()
  return (
    <SidebarProvider>
      <Sidebar collapsible="offcanvas" className="border-sidebar-border bg-sidebar">
        <SidebarHeader className="px-2 pt-3 pb-4">
          <NavLink to="/" className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-sidebar-accent">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-sidebar-border bg-sidebar-accent text-sidebar-accent-foreground">
              <ChartCandlestick className="size-5" aria-hidden />
            </span>
            <span className="min-w-0 group-data-[collapsible=icon]:hidden">
              <span className="block truncate font-heading text-sm font-semibold">StockAI <span className="font-normal text-muted-foreground">IDX</span></span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">Saham Indonesia</span>
            </span>
          </NavLink>
        </SidebarHeader>
        <SidebarContent>
          {NAV.map((group) => (
            <SidebarGroup key={group.label} className="px-3 py-2">
              <SidebarGroupLabel className="h-7 px-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-sidebar-foreground/55">
                {group.label}
              </SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu className="gap-1">
                  {group.items.map((item) => <NavigationItem key={item.to} item={item} pathname={pathname} />)}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>
        <SidebarFooter className="p-3 pt-2">
          <a
            href="/api/docs"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-between rounded-lg border border-sidebar-border/70 px-3 py-2 text-xs font-medium text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-2"
          >
            <span className="group-data-[collapsible=icon]:hidden">Dokumentasi</span>
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
          <p className="px-3 pt-2 text-[10px] text-muted-foreground group-data-[collapsible=icon]:hidden">Ctrl+B untuk buka atau tutup menu</p>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b bg-background/85 px-4 backdrop-blur sm:px-6">
          <SidebarTrigger />
          <Separator orientation="vertical" className="mr-1 h-5" />
          <div className="flex-1" />
          <ActiveModel />
          <ThemeToggle />
        </header>
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6 sm:py-6 xl:px-8">
          <Outlet />
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}
