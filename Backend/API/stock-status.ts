/**
 * Estado del stock de un producto, con el texto que se muestra en Vender,
 * Productos y su ficha. Una sola regla para todas las pantallas. Puro, sin base de datos.
 */
import { unitName } from './catalog-report'

export type StockKind = 'ok' | 'low' | 'out' | 'inactive'

export interface StockStatus {
  kind: StockKind
  /** Estado en una palabra o dos: "Disponible", "Por reponer", "Agotado", "Inactivo" */
  label: string
  /** Lo que queda, para la lista: "Quedan 49 kilos", "Agotado", "Inactivo" */
  short: string
}

/** Hay que reponer cuando lo que queda llega al mínimo */
export function needsRestock(stock: number, minStock: number): boolean {
  return stock <= minStock
}

const qty = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000))

export function stockStatus(p: { stock: number; minStock: number; unit: string; isActive?: boolean }): StockStatus {
  const stock = Number(p.stock)
  if (p.isActive === false) return { kind: 'inactive', label: 'Inactivo', short: 'Inactivo' }
  if (stock <= 0) return { kind: 'out', label: 'Agotado', short: 'Agotado' }
  const short = `Quedan ${qty(stock)} ${unitName(String(p.unit), stock)}`
  if (needsRestock(stock, Number(p.minStock))) return { kind: 'low', label: 'Por reponer', short }
  return { kind: 'ok', label: 'Disponible', short }
}

/** Filtros de la lista de Productos en la computadora: todos o un estado del stock */
export type StockFilter = 'all' | 'low' | 'out' | 'inactive'

type StockInput = Parameters<typeof stockStatus>[0]

/** ¿El producto entra en el filtro elegido? Usa la misma regla que el texto de estado */
export function matchesStockFilter(p: StockInput, filter: StockFilter): boolean {
  return filter === 'all' || stockStatus(p).kind === filter
}

/** Cuántos productos hay en cada filtro, para mostrarlo junto a cada botón */
export function countStockFilters(products: StockInput[]): Record<StockFilter, number> {
  const counts: Record<StockFilter, number> = { all: products.length, low: 0, out: 0, inactive: 0 }
  for (const p of products) {
    const kind = stockStatus(p).kind
    if (kind !== 'ok') counts[kind] += 1
  }
  return counts
}
