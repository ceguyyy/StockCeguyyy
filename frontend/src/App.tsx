import { lazy, Suspense } from "react"
import { Route, Routes } from "react-router-dom"

import { EmptyState, LoadingRows, PageHeader } from "@/components/common/page"
import { AppShell } from "@/components/layout/AppShell"

// One chunk per page: recharts / react-markdown load only where they are used.
const HomePage = lazy(() => import("@/features/home/HomePage").then((m) => ({ default: m.HomePage })))
const StocksPage = lazy(() => import("@/features/stocks/StocksPage").then((m) => ({ default: m.StocksPage })))
const ScreenerPage = lazy(() => import("@/features/stocks/ScreenerPage").then((m) => ({ default: m.ScreenerPage })))
const CorporateCalendarPage = lazy(() => import("@/features/calendar/CorporateCalendarPage").then((m) => ({ default: m.CorporateCalendarPage })))
const IhsgPage = lazy(() => import("@/features/stocks/IhsgPage").then((m) => ({ default: m.IhsgPage })))
const AnalyzePage = lazy(() => import("@/features/analyze/AnalyzePage").then((m) => ({ default: m.AnalyzePage })))
const PortfolioPage = lazy(() => import("@/features/portfolio/PortfolioPage").then((m) => ({ default: m.PortfolioPage })))
const SentimentPage = lazy(() => import("@/features/sentiment/SentimentPage").then((m) => ({ default: m.SentimentPage })))
const BackdatePage = lazy(() => import("@/features/backdate/BackdatePage").then((m) => ({ default: m.BackdatePage })))
const JudgmentPage = lazy(() => import("@/features/judgment/JudgmentPage").then((m) => ({ default: m.JudgmentPage })))
const SettingsPage = lazy(() => import("@/features/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })))
const MonitoringPage = lazy(() => import("@/features/monitoring/MonitoringPage").then((m) => ({ default: m.MonitoringPage })))
const OwnershipPage = lazy(() => import("@/features/ownership/OwnershipPage").then((m) => ({ default: m.OwnershipPage })))
const OwnershipActivityPage = lazy(() => import("@/features/ownership/OwnershipActivityPage").then((m) => ({ default: m.OwnershipActivityPage })))
const LiquidityPage = lazy(() => import("@/features/liquidity/LiquidityPage").then((m) => ({ default: m.LiquidityPage })))
const DividendSeasonalityPage = lazy(() => import("@/features/dividends/DividendSeasonalityPage").then((m) => ({ default: m.DividendSeasonalityPage })))

function NotFound() {
  return (
    <>
      <PageHeader title="Halaman tidak ditemukan" />
      <EmptyState>Alamat ini tidak ada. Pilih menu di samping.</EmptyState>
    </>
  )
}

const page = (node: React.ReactNode) => <Suspense fallback={<LoadingRows rows={6} />}>{node}</Suspense>

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={page(<HomePage />)} />
        <Route path="stocks" element={page(<StocksPage />)} />
        <Route path="screener" element={page(<ScreenerPage />)} />
        <Route path="liquidity" element={page(<LiquidityPage />)} />
        <Route path="dividends" element={page(<DividendSeasonalityPage />)} />
        <Route path="calendar" element={page(<CorporateCalendarPage />)} />
        <Route path="market/ihsg" element={page(<IhsgPage />)} />
        <Route path="analyze/:symbol" element={page(<AnalyzePage />)} />
        <Route path="portfolio" element={page(<PortfolioPage />)} />
        <Route path="sentiment" element={page(<SentimentPage />)} />
        <Route path="backdate" element={page(<BackdatePage />)} />
        <Route path="judgment" element={page(<JudgmentPage />)} />
        <Route path="settings" element={page(<SettingsPage />)} />
        <Route path="monitoring" element={page(<MonitoringPage />)} />
        <Route path="ownership" element={page(<OwnershipPage />)} />
        <Route path="ownership/activity" element={page(<OwnershipActivityPage />)} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
