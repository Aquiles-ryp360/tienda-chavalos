import type { ComponentProps } from 'react'
import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth-session'
import { getBusinessDayKey, parseBusinessDateFilter } from '@/lib/business-time'
import { VentasView } from '@/ui/pages/ventas/VentasView'
import * as salesAPI from '@backend/API/sales'

type InitialSale = NonNullable<ComponentProps<typeof VentasView>['initialSales']>[number]

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Ventas y boletas. Abre en el día de hoy (o el de ?date=AAAA-MM-DD, el que usa
 * "Ver ventas de hoy" en Inicio); ?date=todas muestra las últimas ventas sin filtro.
 */
export default async function VentasPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  let user
  try {
    user = await requireAuth()
  } catch {
    redirect('/login')
  }

  const today = getBusinessDayKey(new Date())
  const asked = (await searchParams).date
  const day = asked === 'todas' ? null : asked && DAY_KEY.test(asked) ? asked : today
  const userId = user.role === 'CAJERO' ? user.id : undefined
  const startDate = day ? parseBusinessDateFilter(day, 'start') ?? undefined : undefined
  const endDate = day ? parseBusinessDateFilter(day, 'end') ?? undefined : undefined

  const [result, summary] = await Promise.all([
    salesAPI.listSales({ userId, startDate, endDate, limit: day ? 200 : 50, offset: 0 }),
    startDate && endDate ? salesAPI.getSalesSummary({ userId, startDate, endDate }) : Promise.resolve(null),
  ])

  const initialSales: InitialSale[] = result.sales.map((sale) => ({
    ...sale,
    createdAt: sale.createdAt.toISOString(),
    customerName: sale.customerName ?? undefined,
    total: Number(sale.total ?? 0),
  }))

  return (
    <VentasView
      user={user}
      today={today}
      initialDay={day}
      initialSales={initialSales}
      initialSummary={summary}
      initialTotal={result.total}
    />
  )
}
