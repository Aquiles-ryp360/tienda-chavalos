import { prisma } from '@web/lib/prisma'
import { UserRole } from '@web/lib/db'
import type { CatalogProduct, Proposal } from './assistant'
import { listInactiveProducts, listNotes } from './assistant-actions'
import { findSimilar } from './assistant-match'
import {
  categoryReport,
  costReport,
  lowStockReport,
  movementsReport,
  notesReport,
  periodRange,
  salesReport,
  type ReportTable,
} from './catalog-report'
import { mdEscape, mdTable } from './chat-flow'

/**
 * Lo que la propuesta necesita de la base antes de mostrarse: qué producto
 * quitado se reactiva, qué observaciones se marcan y los informes
 * (historial, ventas, costos…). La web y el bot lo llaman igual.
 */

interface Viewer {
  id: string
  role: UserRole | string
}

/** El informe en los dos formatos: texto simple y tabla Markdown */
export function reportReply(t: ReportTable): { text: string; rich: string } {
  if (!t.rows.length) return { text: t.empty, rich: mdEscape(t.empty) }
  const text = [`${t.title}:`, ...t.rows.map((r) => `• ${r.join(' · ')}`), ...t.footer].join('\n')
  const rich = [`**${mdEscape(t.title)}**`, '', ...mdTable(t.columns, t.rows), ...(t.footer.length ? ['', ...t.footer.map(mdEscape)] : [])].join('\n')
  return { text, rich }
}

function pickProduct(said: string, given: CatalogProduct | null, catalog: CatalogProduct[]) {
  return given ?? findSimilar(said, said, catalog, 1)[0] ?? null
}

async function buildReport(p: Proposal, catalog: CatalogProduct[], viewer: Viewer): Promise<ReportTable | string> {
  const ask = p.reportAsk!
  const product = ask.kind === 'MOVIMIENTOS' || ask.kind === 'COSTO' ? pickProduct(ask.said, ask.product, catalog) : null
  switch (ask.kind) {
    case 'MOVIMIENTOS': {
      if (!product) return `No encontré “${ask.said}” en el catálogo.`
      const rows = await prisma.stockMovement.findMany({
        where: { productId: product.id },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { type: true, quantity: true, newStock: true, reference: true, createdAt: true },
      })
      return movementsReport(
        product,
        rows.map((r) => ({ ...r, quantity: Number(r.quantity), newStock: Number(r.newStock) }))
      )
    }
    case 'COSTO': {
      if (!product) return `No encontré “${ask.said}” en el catálogo.`
      const rows = await prisma.stockEntryItem.findMany({
        where: { productId: product.id, unitCost: { not: null }, entry: { voidedAt: null } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { qty: true, unit: true, unitCost: true, createdAt: true, entry: { select: { supplierName: true } } },
      })
      return costReport(
        product,
        rows.map((r) => ({ createdAt: r.createdAt, supplier: r.entry.supplierName, qty: Number(r.qty), unit: r.unit, unitCost: Number(r.unitCost) }))
      )
    }
    case 'VENTAS': {
      const range = periodRange(ask.period)
      // Un cajero ve solo sus ventas, como en Boletas
      const userId = viewer.role === UserRole.CAJERO ? viewer.id : undefined
      const sales = await prisma.sale.findMany({
        where: { createdAt: { gte: range.start, lte: range.end }, ...(userId ? { userId } : {}) },
        select: {
          total: true,
          items: { select: { baseQty: true, subtotal: true, product: { select: { name: true, unit: true } } } },
        },
        take: 2000,
      })
      return salesReport(
        range.label,
        sales.map((s) => ({
          total: Number(s.total),
          items: s.items.map((i) => ({ name: i.product.name, unit: i.product.unit, qty: Number(i.baseQty), subtotal: Number(i.subtotal) })),
        }))
      )
    }
    case 'POR_ACABARSE':
      return lowStockReport(catalog)
    case 'OBSERVACIONES':
      return notesReport(await listNotes('PENDIENTE', 100))
    case 'CATEGORIA':
      return categoryReport(catalog, ask.category)
  }
}

/**
 * Completa la propuesta con datos de la base. Devuelve avisos para mostrar
 * (lo que no se encontró).
 */
export async function resolveProposalExtras(p: Proposal, catalog: CatalogProduct[], viewer: Viewer): Promise<string[]> {
  const warnings: string[] = []

  if (p.reactivations?.length) {
    const inactive = await listInactiveProducts()
    for (const r of p.reactivations) {
      const found = findSimilar(r.said, r.said, inactive, 1)[0]
      if (found) r.product = { id: found.id, name: found.name, stock: found.stock }
      else warnings.push(`No encontré “${r.said}” entre los productos quitados.`)
    }
  }

  if (p.noteReviewAsk) {
    // Mismo orden y números que el informe de observaciones
    const notes = await listNotes('PENDIENTE', 100)
    const pick = p.noteReviewAsk.all ? notes : p.noteReviewAsk.numbers.map((n) => notes[n - 1]).filter(Boolean)
    if (!notes.length) warnings.push('No hay observaciones pendientes.')
    else if (!pick.length) warnings.push('No encontré esas observaciones. Pídeme “¿qué observaciones hay?” para ver sus números.')
    p.noteReviews = pick.map((n, i) => ({ key: `nr${i}`, id: n.id, text: `${n.product ? `${n.product.name}: ` : ''}${n.text}` }))
    p.noteReviewAsk = null
  }

  if (p.reportAsk) {
    const report = await buildReport(p, catalog, viewer)
    const out = typeof report === 'string' ? { text: report, rich: mdEscape(report) } : reportReply(report)
    const lead = p.answer?.trim()
    p.answer = lead ? `${lead}\n\n${out.text}` : out.text
    p.answerRich = lead ? `${mdEscape(lead)}\n\n${out.rich}` : out.rich
  }
  return warnings
}
