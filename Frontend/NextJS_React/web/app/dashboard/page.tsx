import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth-session'
import { DashboardView } from '@/ui/pages/dashboard/DashboardView'
import { getDashboardSummary } from '@/lib/server-data'
import * as salesAPI from '@backend/API/sales'

export default async function DashboardPage() {
  let user
  try {
    user = await requireAuth()
  } catch {
    redirect('/login')
  }

  const [{ productsCount, lowStockProducts, todaySales, todayRevenue }, recent] = await Promise.all([
    getDashboardSummary(),
    // El cajero ve solo sus ventas, como en la pantalla de Ventas
    salesAPI.listSales({ userId: user.role === 'CAJERO' ? user.id : undefined, limit: 5 }),
  ])

  return (
    <DashboardView
      user={user}
      data={{
        productsCount,
        lowStockCount: lowStockProducts.length,
        todaySales,
        todayRevenue,
        lowStockProducts: lowStockProducts.map((p) => ({ ...p, unit: String(p.unit) })),
        recentSales: recent.sales.map((sale) => ({
          id: sale.id,
          saleNumber: sale.saleNumber,
          createdAt: sale.createdAt.toISOString(),
          customerName: sale.customerName,
          total: Number(sale.total ?? 0),
        })),
      }}
    />
  )
}
