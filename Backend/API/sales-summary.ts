/**
 * Resumen de un día de ventas (o de un rango): total, cuántas ventas, cuánto por
 * forma de pago, cuánto por hora y lo más vendido. Puro, sin base de datos, para
 * probarlo y usarlo igual en la pantalla de Ventas y donde haga falta.
 */
import { limaHour } from './home'

export interface SummarySale {
  createdAt: Date | string
  paymentMethod: string
  total: number
}

export interface SummaryItem {
  productId: string
  productName: string
  unit: string
  /** Cantidad en la unidad base del producto */
  qty: number
  subtotal: number
}

export interface MethodTotal {
  method: string
  label: string
  count: number
  total: number
}

export interface HourTotal {
  /** Hora de 0 a 23 (hora de la tienda) */
  hour: number
  count: number
  total: number
}

export interface TopProduct {
  productId: string
  name: string
  unit: string
  qty: number
  total: number
}

export interface SalesSummary {
  count: number
  total: number
  byMethod: MethodTotal[]
  byHour: HourTotal[]
  topProducts: TopProduct[]
}

/** "EFECTIVO" → "Efectivo" (la misma etiqueta en la boleta y en la pantalla) */
export function paymentLabel(method: string | null | undefined): string {
  const m = (method ?? '').trim().toLowerCase()
  return m ? m.charAt(0).toUpperCase() + m.slice(1) : ''
}

/** Redondeo a céntimos para que las sumas no arrastren decimales sueltos */
const cents = (n: number) => Math.round(n * 100) / 100

/**
 * Horas que se muestran en el gráfico: de la primera a la última con ventas,
 * y como mínimo de 8 a 19 (el horario de la tienda), sin huecos.
 */
function hourRange(hours: number[]): [number, number] {
  const from = Math.min(8, ...hours)
  const to = Math.max(19, ...hours)
  return [from, to]
}

export function summarizeSales(sales: SummarySale[], items: SummaryItem[] = [], topCount = 5): SalesSummary {
  const methods = new Map<string, MethodTotal>()
  const hours = new Map<number, HourTotal>()
  let total = 0

  for (const s of sales) {
    total += s.total
    const m = methods.get(s.paymentMethod) ?? { method: s.paymentMethod, label: paymentLabel(s.paymentMethod), count: 0, total: 0 }
    m.count += 1
    m.total += s.total
    methods.set(s.paymentMethod, m)

    const hour = limaHour(new Date(s.createdAt))
    const h = hours.get(hour) ?? { hour, count: 0, total: 0 }
    h.count += 1
    h.total += s.total
    hours.set(hour, h)
  }

  const byHour: HourTotal[] = []
  if (sales.length > 0) {
    const [from, to] = hourRange([...hours.keys()])
    for (let hour = from; hour <= to; hour++) {
      const h = hours.get(hour)
      byHour.push({ hour, count: h?.count ?? 0, total: cents(h?.total ?? 0) })
    }
  }

  const products = new Map<string, TopProduct>()
  for (const it of items) {
    const p = products.get(it.productId) ?? { productId: it.productId, name: it.productName, unit: it.unit, qty: 0, total: 0 }
    p.qty += it.qty
    p.total += it.subtotal
    products.set(it.productId, p)
  }

  return {
    count: sales.length,
    total: cents(total),
    byMethod: [...methods.values()]
      .map((m) => ({ ...m, total: cents(m.total) }))
      .sort((a, b) => b.total - a.total),
    byHour,
    topProducts: [...products.values()]
      .map((p) => ({ ...p, total: cents(p.total), qty: Math.round(p.qty * 1000) / 1000 }))
      .sort((a, b) => b.total - a.total)
      .slice(0, topCount),
  }
}

/** "8 a. m." / "3 p. m.": etiqueta corta de una hora para el gráfico */
export function hourLabel(hour: number): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  return hour < 12 ? `${h12} a. m.` : `${h12} p. m.`
}

/** Mueve un día "AAAA-MM-DD" n días (−1 = ayer). Trabaja con la fecha sola, sin horas. */
export function shiftDayKey(dayKey: string, days: number): string {
  const [y, m, d] = dayKey.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d + days))
  return date.toISOString().slice(0, 10)
}
