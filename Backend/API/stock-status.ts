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
