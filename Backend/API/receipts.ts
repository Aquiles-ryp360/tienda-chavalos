import { prisma } from '@web/lib/prisma'
import { UserRole, type Prisma } from '@web/lib/db'
import { salePdfBytes, receiptFileName, type PdfFormat, type SaleData } from '@web/lib/pdf-generator'
import { getSaleById, listSales, type SaleWithDetails } from './sales'
import { hasReceiptFields, limaDayRange, parseReceiptFields, ReceiptFieldError, saleNumberFrom, type ReceiptDocType } from './receipt-fields'

/**
 * Boletas de venta: buscarlas, cambiar los datos del cliente y armar el PDF.
 * Lo usan la pantalla Ventas, el asistente y el bot, con los mismos permisos:
 * un cajero solo ve y edita sus propias ventas.
 */

export interface SaleViewer {
  id: string
  role: UserRole | string
}

export class ReceiptAccessError extends Error {
  constructor(
    message: string,
    public status: 403 | 404
  ) {
    super(message)
    this.name = 'ReceiptAccessError'
  }
}

export function canSeeSale(viewer: SaleViewer, sale: { userId: string }): boolean {
  return viewer.role !== UserRole.CAJERO || sale.userId === viewer.id
}

/** Cambia los datos del cliente de una venta (nunca los productos). */
export async function updateSaleReceipt<S extends Prisma.SaleSelect>(
  id: string,
  body: Record<string, unknown>,
  viewer: SaleViewer,
  select: S
): Promise<Prisma.SaleGetPayload<{ select: S }>> {
  const existing = await prisma.sale.findUnique({ where: { id }, select: { userId: true, customerDocType: true } })
  if (!existing) throw new ReceiptAccessError('Venta no encontrada', 404)
  if (!canSeeSale(viewer, existing)) throw new ReceiptAccessError('No autorizado para editar esta venta', 403)
  const fields = parseReceiptFields(body, (existing.customerDocType as ReceiptDocType | null) ?? null)
  if (!hasReceiptFields(fields)) throw new ReceiptFieldError('No hay datos para actualizar')
  return prisma.sale.update({ where: { id }, data: fields, select }) as Promise<Prisma.SaleGetPayload<{ select: S }>>
}

/** La venta de la base con números simples, como la pide el PDF */
export function toPdfSale(sale: SaleWithDetails): SaleData {
  return {
    ...sale,
    subtotal: Number(sale.subtotal),
    tax: Number(sale.tax),
    total: Number(sale.total),
    items: sale.items.map((it) => ({
      ...it,
      soldQty: Number(it.soldQty),
      baseQty: Number(it.baseQty),
      unitPrice: Number(it.unitPrice),
      subtotal: Number(it.subtotal),
      presentation: it.presentation
        ? { name: it.presentation.name, factorToBase: Number(it.presentation.factorToBase) }
        : null,
    })),
  }
}

export interface ReceiptFile {
  fileName: string
  bytes: Uint8Array
  saleNumber: string
}

/** El PDF de la boleta de una venta, revisando que la persona pueda verla */
export async function receiptPdf(saleId: string, viewer: SaleViewer, format: PdfFormat = 'A4'): Promise<ReceiptFile> {
  const sale = await getSaleById(saleId)
  if (!sale) throw new ReceiptAccessError('Venta no encontrada', 404)
  if (!canSeeSale(viewer, sale)) throw new ReceiptAccessError('No autorizado para ver esta venta', 403)
  return { fileName: receiptFileName(sale.saleNumber, format), bytes: salePdfBytes(toPdfSale(sale), format), saleNumber: sale.saleNumber }
}

// ── Buscar boletas ──────────────────────────────────────────────────────────

export interface ReceiptQuery {
  /** Cliente o institución */
  text?: string | null
  /** "hoy", "ayer", "anteayer", "2026-12-12" o "12/12" */
  date?: string | null
  /** "VTA-000123", "123" */
  number?: string | null
  /** La última venta */
  last?: boolean
}

export type FoundReceipt = Awaited<ReturnType<typeof listSales>>['sales'][number]

/** Busca boletas (las más nuevas primero) con lo que dijo */
export async function findReceipts(q: ReceiptQuery, viewer: SaleViewer, limit = 5): Promise<FoundReceipt[]> {
  const userId = viewer.role === UserRole.CAJERO ? viewer.id : undefined
  const range = q.date ? limaDayRange(q.date) : null
  const number = q.number ? saleNumberFrom(q.number) : null
  const { sales } = await listSales({
    userId,
    search: [number, q.text].filter(Boolean).join(' ') || undefined,
    startDate: range?.start,
    endDate: range?.end,
    limit: q.last ? 1 : limit,
  })
  return sales
}

/**
 * Busca en la base la venta de cada "ponle datos a la boleta" que armó el
 * asistente. Las que no encuentra se quitan y se avisa.
 */
export async function resolveReceiptEdits(
  edits: Array<{ target: { number: string | null; last: boolean }; sale: unknown }>,
  viewer: SaleViewer
): Promise<string[]> {
  const warnings: string[] = []
  for (const e of edits) {
    const number = e.target.number ? saleNumberFrom(e.target.number) : null
    const [found] = await findReceipts(number ? { number } : { last: true }, viewer, 1)
    if (found && (!number || found.saleNumber === number)) {
      e.sale = { id: found.id, saleNumber: found.saleNumber, total: Number(found.total), customerName: found.customerName }
    } else {
      warnings.push(number ? `No encontré la venta ${number}.` : 'No encontré ventas tuyas para ponerle esos datos.')
    }
  }
  return warnings
}
