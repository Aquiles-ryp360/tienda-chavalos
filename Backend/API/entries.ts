import { prisma } from '@web/lib/prisma'
import { Prisma, StockMovementType, ProductUnit } from '@web/lib/db'
import type { StockEntrySource } from '@web/lib/db'

/**
 * Entradas de mercadería ("llegó mercadería").
 *
 * - Confirmar una entrada suma el stock de cada producto y deja un movimiento
 *   ENTRADA con stock anterior y nuevo, todo en una sola transacción.
 * - Anular nunca borra: marca la entrada como ANULADA y resta lo que sumó con
 *   un movimiento AJUSTE (el stock puede quedar negativo si ya se vendió).
 *
 * Esta misma función la usará el asistente por chat (etapa 3) después de que
 * la persona confirme con "sí".
 */

export interface CreateEntryItem {
  productId: string
  presentationId?: string
  qty: number
  unitCost?: number
}

export interface CreateEntryInput {
  userId: string
  source?: StockEntrySource
  supplierName?: string
  notes?: string
  rawText?: string
  items: CreateEntryItem[]
}

const MAX_ITEMS = 100

export const entryDetailSelect = {
  id: true,
  entryNumber: true,
  source: true,
  status: true,
  supplierName: true,
  notes: true,
  rawText: true,
  voidedAt: true,
  voidReason: true,
  createdAt: true,
  user: { select: { fullName: true } },
  voidedBy: { select: { fullName: true } },
  items: {
    select: {
      id: true,
      unit: true,
      qty: true,
      factorToBase: true,
      baseQty: true,
      unitCost: true,
      product: { select: { id: true, sku: true, name: true, unit: true, stock: true } },
      presentation: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.StockEntrySelect

export type EntryDetail = Prisma.StockEntryGetPayload<{ select: typeof entryDetailSelect }>

function round3(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP)
}

async function nextEntryNumber(tx: Prisma.TransactionClient): Promise<string> {
  const last = await tx.stockEntry.findFirst({
    orderBy: { entryNumber: 'desc' },
    select: { entryNumber: true },
  })
  const lastNumber = last ? parseInt(last.entryNumber.split('-')[1] ?? '0', 10) || 0 : 0
  return `ENT-${String(lastNumber + 1).padStart(6, '0')}`
}

export async function createEntry(input: CreateEntryInput): Promise<EntryDetail> {
  if (!input.items.length) {
    throw new Error('Se requiere al menos un producto')
  }
  if (input.items.length > MAX_ITEMS) {
    throw new Error(`Máximo ${MAX_ITEMS} productos por entrada`)
  }
  for (const item of input.items) {
    if (!(item.qty > 0)) throw new Error('La cantidad debe ser mayor que cero')
    if (item.unitCost !== undefined && !(item.unitCost >= 0)) {
      throw new Error('El costo no puede ser negativo')
    }
  }

  return await prisma.$transaction(async (tx) => {
    const productIds = [...new Set(input.items.map((i) => i.productId))]
    const products = await tx.product.findMany({
      where: { id: { in: productIds } },
      select: {
        id: true,
        name: true,
        unit: true,
        stock: true,
        isActive: true,
        presentations: {
          where: { isActive: true },
          select: { id: true, unit: true, factorToBase: true, isDefault: true },
        },
      },
    })
    const byId = new Map(products.map((p) => [p.id, p]))

    const entryNumber = await nextEntryNumber(tx)
    const entry = await tx.stockEntry.create({
      data: {
        entryNumber,
        userId: input.userId,
        source: input.source ?? 'WEB',
        supplierName: input.supplierName || null,
        notes: input.notes || null,
        rawText: input.rawText || null,
      },
      select: { id: true },
    })

    for (const item of input.items) {
      const product = byId.get(item.productId)
      if (!product) throw new Error(`Producto ${item.productId} no encontrado`)
      if (!product.isActive) throw new Error(`El producto "${product.name}" está desactivado`)

      const presentationId =
        item.presentationId && item.presentationId !== 'virtual-default' ? item.presentationId : undefined
      let factor = new Prisma.Decimal(1)
      let unit: ProductUnit = product.unit
      let resolvedPresentationId: string | null = null

      if (presentationId) {
        const pres = product.presentations.find((p) => p.id === presentationId)
        if (!pres) throw new Error(`Presentación no encontrada para "${product.name}"`)
        factor = new Prisma.Decimal(pres.factorToBase)
        unit = pres.unit
        resolvedPresentationId = pres.id
      } else {
        const def = product.presentations.find((p) => p.isDefault)
        if (def) {
          factor = new Prisma.Decimal(def.factorToBase)
          unit = def.unit
          resolvedPresentationId = def.id
        }
      }

      const qty = round3(new Prisma.Decimal(item.qty))
      const baseQty = round3(qty.mul(factor))

      await tx.stockEntryItem.create({
        data: {
          entryId: entry.id,
          productId: product.id,
          presentationId: resolvedPresentationId,
          unit,
          qty,
          factorToBase: factor,
          baseQty,
          unitCost: item.unitCost !== undefined ? new Prisma.Decimal(item.unitCost) : null,
        },
      })

      // Leer el stock dentro de la transacción y sumarlo de forma atómica
      const updated = await tx.product.update({
        where: { id: product.id },
        data: { stock: { increment: baseQty } },
        select: { stock: true },
      })
      const newStock = new Prisma.Decimal(updated.stock)
      const previousStock = newStock.sub(baseQty)

      await tx.stockMovement.create({
        data: {
          productId: product.id,
          type: StockMovementType.ENTRADA,
          quantity: baseQty,
          reference: entryNumber,
          notes: `Entrada ${entryNumber}`,
          previousStock,
          newStock,
        },
      })
    }

    const created = await tx.stockEntry.findUnique({
      where: { id: entry.id },
      select: entryDetailSelect,
    })
    if (!created) throw new Error('No se pudo leer la entrada creada')
    return created
  })
}

export async function voidEntry(input: {
  entryId: string
  userId: string
  reason?: string
}): Promise<EntryDetail> {
  return await prisma.$transaction(async (tx) => {
    const entry = await tx.stockEntry.findUnique({
      where: { id: input.entryId },
      select: {
        id: true,
        entryNumber: true,
        status: true,
        items: { select: { productId: true, baseQty: true } },
      },
    })
    if (!entry) throw new Error('Entrada no encontrada')
    if (entry.status === 'ANULADA') throw new Error('La entrada ya está anulada')

    // Marcar primero (con condición) para que dos anulaciones no resten dos veces
    const marked = await tx.stockEntry.updateMany({
      where: { id: entry.id, status: 'CONFIRMADA' },
      data: {
        status: 'ANULADA',
        voidedAt: new Date(),
        voidedById: input.userId,
        voidReason: input.reason || null,
      },
    })
    if (marked.count === 0) throw new Error('La entrada ya está anulada')

    for (const item of entry.items) {
      const baseQty = new Prisma.Decimal(item.baseQty)
      const updated = await tx.product.update({
        where: { id: item.productId },
        data: { stock: { decrement: baseQty } },
        select: { stock: true },
      })
      const newStock = new Prisma.Decimal(updated.stock)
      await tx.stockMovement.create({
        data: {
          productId: item.productId,
          type: StockMovementType.AJUSTE,
          quantity: baseQty.neg(),
          reference: entry.entryNumber,
          notes: `Anulación de ${entry.entryNumber}${input.reason ? ': ' + input.reason : ''}`,
          previousStock: newStock.add(baseQty),
          newStock,
        },
      })
    }

    const result = await tx.stockEntry.findUnique({
      where: { id: entry.id },
      select: entryDetailSelect,
    })
    if (!result) throw new Error('Entrada no encontrada')
    return result
  })
}

export async function listEntries(options: { limit?: number; offset?: number } = {}) {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100)
  const offset = Math.max(options.offset ?? 0, 0)
  const [entries, total] = await Promise.all([
    prisma.stockEntry.findMany({
      select: entryDetailSelect,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    }),
    prisma.stockEntry.count(),
  ])
  return { entries, total }
}

/** Convierte Decimal y Date a tipos simples para enviar al cliente. */
export function serializeEntry(entry: EntryDetail) {
  return {
    ...entry,
    voidedAt: entry.voidedAt ? entry.voidedAt.toISOString() : null,
    createdAt: entry.createdAt.toISOString(),
    items: entry.items.map((item) => ({
      ...item,
      qty: Number(item.qty),
      factorToBase: Number(item.factorToBase),
      baseQty: Number(item.baseQty),
      unitCost: item.unitCost !== null ? Number(item.unitCost) : null,
      product: { ...item.product, stock: Number(item.product.stock) },
    })),
  }
}

export type SerializedEntry = ReturnType<typeof serializeEntry>
