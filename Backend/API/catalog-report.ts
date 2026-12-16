/**
 * Informes del asistente (historial, ventas, costos, lo que se acaba,
 * observaciones, categorías): solo arman la tabla a partir de datos ya
 * leídos, sin base de datos, para poder probarlos.
 */
import type { CatalogProduct, ProposalPresentationEdit, ProposalProductEdit, ReportPeriod } from './assistant'
import { limaDayRange } from './receipt-fields'
import { needsRestock } from './stock-status'

export interface ReportTable {
  title: string
  columns: string[]
  rows: string[][]
  /** Líneas debajo de la tabla (totales, precio actual) */
  footer: string[]
  /** Qué decir si no hay filas */
  empty: string
}

const DAY_MS = 86_400_000

/** Plurales que no siguen la regla (sin tilde al agregar "es") */
const PLURAL: Record<string, string> = { galón: 'galones', galon: 'galones' }

/**
 * Nombre de una unidad o forma de venta, en plural si la cantidad no es 1:
 * ("UNIDAD", 10) → "unidades", ("KILO", 1) → "kilo", ("Caja", 2) → "cajas".
 * Sin cantidad, en singular ("por kilo").
 */
export function unitName(unit: string, qty = 1): string {
  const one = unit.trim().toLowerCase()
  if (Math.abs(qty - 1) < 1e-9 || !one) return one
  const words = one.split(' ')
  const w = words[0]
  words[0] = PLURAL[w] ?? (/[aeiouáéó]$/.test(w) ? `${w}s` : /[sx]$/.test(w) ? w : `${w}es`)
  return words.join(' ')
}


const n2 = (v: number) => v.toFixed(2)
const qty = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000))
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
const day = (d: Date) => d.toLocaleDateString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit' })
const plain = (t: string) =>
  t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()

/** Desde cuándo hasta cuándo es "hoy", "ayer", "esta semana" (7 días) o "este mes" (hora de Lima) */
export function periodRange(period: ReportPeriod, now = new Date()): { start: Date; end: Date; label: string } {
  const today = limaDayRange('hoy', now)!
  if (period === 'AYER') return { ...limaDayRange('ayer', now)!, label: 'ayer' }
  if (period === 'SEMANA') return { start: new Date(today.start.getTime() - 6 * DAY_MS), end: today.end, label: 'los últimos 7 días' }
  if (period === 'MES') {
    const limaToday = new Date(today.start.getTime() + 5 * 3_600_000)
    const first = limaDayRange(`${limaToday.getUTCFullYear()}-${limaToday.getUTCMonth() + 1}-1`, now)!
    return { start: first.start, end: today.end, label: 'este mes' }
  }
  return { ...today, label: 'hoy' }
}

const MOVE_LABEL: Record<string, string> = { ENTRADA: 'Entró', SALIDA: 'Salió', AJUSTE: 'Ajuste' }

export function movementsReport(
  product: Pick<CatalogProduct, 'name' | 'unit'>,
  rows: Array<{ type: string; quantity: number; newStock: number; reference: string | null; createdAt: Date }>
): ReportTable {
  return {
    title: `Últimos movimientos de ${product.name}`,
    columns: ['Fecha', 'Qué', 'Cant.', 'Quedó'],
    rows: rows.map((r) => [
      day(r.createdAt),
      r.reference && /^VTA-/.test(r.reference) ? `Venta ${r.reference.replace(/^VTA-0*/, '')}` : (MOVE_LABEL[r.type] ?? r.type),
      `${r.quantity > 0 && r.type !== 'SALIDA' ? '+' : ''}${qty(r.type === 'SALIDA' ? -Math.abs(r.quantity) : r.quantity)}`,
      qty(r.newStock),
    ]),
    footer: [],
    empty: `${product.name} no tiene movimientos registrados.`,
  }
}

export function salesReport(
  label: string,
  sales: Array<{ total: number; items: Array<{ name: string; qty: number; unit: string; subtotal: number }> }>
): ReportTable {
  const byProduct = new Map<string, { qty: number; unit: string; total: number }>()
  for (const s of sales) {
    for (const it of s.items) {
      const cur = byProduct.get(it.name) ?? { qty: 0, unit: it.unit, total: 0 }
      cur.qty += it.qty
      cur.total += it.subtotal
      byProduct.set(it.name, cur)
    }
  }
  const total = sales.reduce((a, s) => a + s.total, 0)
  const rows = [...byProduct.entries()]
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 10)
    .map(([name, v]) => [name, `${qty(Math.round(v.qty * 1000) / 1000)} ${unitName(v.unit, v.qty)}`, n2(v.total)])
  return {
    title: `Ventas de ${label}`,
    columns: ['Producto', 'Cant.', 'S/'],
    rows,
    footer: sales.length ? [`${sales.length} ${sales.length === 1 ? 'venta' : 'ventas'} · Total S/ ${n2(total)}`] : [],
    empty: `No hay ventas de ${label}.`,
  }
}

export function costReport(
  product: Pick<CatalogProduct, 'name' | 'unit' | 'basePrice'>,
  rows: Array<{ createdAt: Date; supplier: string | null; qty: number; unit: string; unitCost: number }>
): ReportTable {
  return {
    title: `Últimas compras de ${product.name}`,
    columns: ['Fecha', 'Proveedor', 'Cant.', 'Costo c/u'],
    rows: rows.map((r) => [day(r.createdAt), cut(r.supplier ?? '-', 20), `${qty(r.qty)} ${unitName(r.unit, r.qty)}`, n2(r.unitCost)]),
    footer: [`Se vende a S/ ${n2(product.basePrice)} por ${unitName(product.unit)}.`],
    empty: `No encontré compras de ${product.name} con costo anotado.`,
  }
}

/** Los que tienen igual o menos que su stock mínimo, los más urgentes primero */
export function lowStockReport(catalog: CatalogProduct[]): ReportTable {
  const low = catalog
    .filter((p) => p.minStock !== undefined && needsRestock(p.stock, p.minStock))
    .sort((a, b) => a.stock - (a.minStock ?? 0) - (b.stock - (b.minStock ?? 0)))
    .slice(0, 15)
  return {
    title: 'Se está acabando',
    columns: ['Producto', 'Hay', 'Mínimo'],
    rows: low.map((p) => [p.name, `${qty(p.stock)} ${unitName(p.unit, p.stock)}`, qty(p.minStock ?? 0)]),
    footer: [],
    empty: 'Ningún producto está por debajo de su stock mínimo.',
  }
}

/** Observaciones pendientes numeradas: el número es el que se usa para marcarlas revisadas */
export function notesReport(notes: Array<{ text: string; createdAt: string | Date; product: { name: string } | null }>): ReportTable {
  return {
    title: 'Observaciones pendientes',
    columns: ['N°', 'Observación', 'Fecha'],
    rows: notes.slice(0, 15).map((n, i) => [String(i + 1), cut(`${n.product ? `${n.product.name}: ` : ''}${n.text}`, 90), day(new Date(n.createdAt))]),
    footer: notes.length ? ['Para cerrarlas dime, por ejemplo, “marca revisadas la 1 y la 3” o “márcalas todas”.'] : [],
    empty: 'No hay observaciones pendientes.',
  }
}

/** Productos de una categoría; sin categoría, cuántos hay en cada una */
export function categoryReport(catalog: CatalogProduct[], category: string | null): ReportTable {
  if (!category) {
    const counts = new Map<string, number>()
    for (const p of catalog) counts.set(p.category || 'Sin categoría', (counts.get(p.category || 'Sin categoría') ?? 0) + 1)
    return {
      title: 'Categorías',
      columns: ['Categoría', 'Productos'],
      rows: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => [c, String(n)]),
      footer: [],
      empty: 'No hay productos.',
    }
  }
  const want = plain(category)
  const list = catalog.filter((p) => p.category && plain(p.category) === want)
  return {
    title: `Categoría ${category}`,
    columns: ['Producto', 'Precio', 'Hay'],
    rows: list.slice(0, 30).map((p) => [p.name, `${n2(p.basePrice)} / ${unitName(p.unit)}`, qty(p.stock)]),
    footer: list.length > 30 ? [`Y ${list.length - 30} más.`] : [],
    empty: `No hay productos en la categoría ${category}.`,
  }
}

// ── Cambios de catálogo en una línea (resumen del bot y de la web) ─────────


/** "nombre → X, unidad kilo → metro (1 kilo = 2 metros), categoría Y" */
export function productEditText(e: ProposalProductEdit): string {
  const parts: string[] = []
  if (e.name) parts.push(`nombre → ${e.name}`)
  if (e.unit) {
    const eq = e.unitFactor !== 1 ? ` (1 ${unitName(e.product.unit)} = ${qty(e.unitFactor)} ${unitName(e.unit, e.unitFactor)}, hay ${qty(Math.round(e.product.stock * e.unitFactor * 1000) / 1000)})` : ''
    parts.push(`unidad ${unitName(e.product.unit)} → ${unitName(e.unit)}${eq}`)
  }
  if (e.description !== null) parts.push(e.description ? `comentario “${cut(e.description, 80)}”` : 'sin comentario')
  if (e.minStock !== null) parts.push(`stock mínimo ${qty(e.minStock)}`)
  if (e.category !== null) parts.push(e.category ? `categoría ${e.category}` : 'sin categoría')
  return parts.join(', ')
}

export function presentationEditText(e: ProposalPresentationEdit): string {
  if (e.remove) return 'quitar esta forma de venta'
  const parts: string[] = []
  if (e.factor !== null) parts.push(`trae ${qty(e.factor)} ${unitName(e.product.unit, e.factor)} (antes ${qty(e.presentation.factor)})`)
  if (e.makeDefault) parts.push('que sea la de siempre')
  return parts.join(', ')
}

