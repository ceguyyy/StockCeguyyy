import { PageHeader } from "@/components/common/page"
import { DataSourceUsage } from "@/features/home/DataSourceUsage"

export function MonitoringPage() {
  return (
    <>
      <PageHeader
        eyebrow="Sistem"
        title="Monitoring"
        description="Pantau jumlah request, keberhasilan, pembatasan, dan penggunaan cache dari sumber data aplikasi."
      />
      <DataSourceUsage />
    </>
  )
}
