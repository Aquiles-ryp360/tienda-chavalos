import { prisma } from '@web/lib/prisma'
import { Prisma, ProductUnit, StockMovementType } from '@web/lib/db'
import { slugToSkuPrefix } from '@web/lib/sku-generator'
import { createProduct } from './products'
import { unitName } from './catalog-report'

/**
 * Acciones que el asistente guarda después de que la persona toca "Sí, guardar":
 * productos nuevos, cambios de precio, presentaciones nuevas, conteos y
 * observaciones. Las rutas revisan los permisos antes de llamar aquí.
 */

const UNIT_VALUES = Object.values(ProductUnit) as string[]

export function isProductUnit(value: string): value is ProductUnit {
  return UNIT_VALUES.includes(value)
}

function round2(n: number) {
  return new Prisma.Decimal(n).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
}

function round3(n: number | Prisma.Decimal) {
  return new Prisma.Decimal(n).toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP)
}

function fmt(n: number | Prisma.Decimal) {
  const v = Number(n)
  return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

// ── Producto nuevo ─────────────────────────────────────────────────────────

async function nextSku(name: string): Promise<string> {
  const prefix = slugToSkuPrefix(name) || 'PRO'
  const rows = await prisma.product.findMany({
    where: { sku: { startsWith: `${prefix}-` } },
    select: { sku: true },
  })
  let max = 0
  for (const r of rows) {
    const m = r.sku.slice(prefix.length + 1).match(/^(\d+)$/)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return `${prefix}-${String(max + 1).padStart(3, '0')}`
}

/**
 * Crea un producto con su presentación base. Si ya existe uno con el mismo
 * nombre, devuelve ese; si está desactivado, avisa.
 */
export async function createQuickProduct(input: {
  name: string
  unit: ProductUnit
  price: number
  initialStock: number
}): Promise<{ id: string; name: string; created: boolean }> {
  const name = input.name.trim().replace(/\s+/g, ' ').slice(0, 120)
  if (!name) throw new Error('Falta el nombre del producto nuevo')
  if (!(input.price > 0)) throw new Error(`Pon el precio de venta de "${name}"`)

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const product = await createProduct({
        sku: await nextSku(name),
        name,
        description: 'Creado con el asistente. Revisar unidad y precio.',
        unit: input.unit,
        price: Number(round2(input.price)),
        stock: Number(round3(Math.max(0, input.initialStock))),
      })
      return { id: product.id, name: product.name, created: true }
    } catch (error: unknown) {
      const err = error as { code?: string; existing?: { id: string; name: string; isActive: boolean } }
      if (err?.code === 'DUPLICATE_PRODUCT_NAME' && err.existing) {
        if (!err.existing.isActive) {
          throw new Error(`"${err.existing.name}" ya existe pero está desactivado. Pídeme que lo vuelva a activar.`)
        }
        return { id: err.existing.id, name: err.existing.name, created: false }
      }
      // Dos productos con el mismo código al mismo tiempo: probar otro número
      if (err?.code === 'P2002' && attempt < 2) continue
      throw error
    }
  }
  throw new Error('No se pudo crear el producto nuevo')
}

// ── Desactivar productos ──────────────────────────────────────────────────

/**
 * "Quitar" un producto: se desactiva (deja de aparecer en Caja, Entradas y el
 * asistente) pero su historial de ventas y entradas se conserva. Solo admin.
 */
export async function deactivateProducts(ids: string[], userId?: string): Promise<Array<{ name: string; stock: number }>> {
  if (!ids.length) return []
  const unique = [...new Set(ids)]
  return prisma.$transaction(async (tx) => {
    const products = await tx.product.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true, stock: true, isActive: true },
    })
    if (products.length !== unique.length) throw new Error('Producto no encontrado')
    await tx.product.updateMany({ where: { id: { in: unique } }, data: { isActive: false } })
    if (userId) await logChanges(tx, products.map((p) => ({ productId: p.id, field: 'activo', oldValue: 'sí', newValue: 'no' })), userId)
    return products.map((p) => ({ name: p.name, stock: Number(p.stock) }))
  })
}

// ── Cambio de precio ───────────────────────────────────────────────────────

export interface PriceChangeInput {
  productId: string
  /** null = precio base del producto */
  presentationId: string | null
  newPrice: number
  said?: string
}

export interface PriceChangeLine {
  productName: string
  targetName: string
  oldPrice: number
  newPrice: number
}

export async function applyPriceChanges(items: PriceChangeInput[], userId: string): Promise<PriceChangeLine[]> {
  if (!items.length) return []
  return prisma.$transaction(async (tx) => {
    const lines: PriceChangeLine[] = []
    for (const item of items) {
      if (!(item.newPrice > 0)) throw new Error('El precio nuevo debe ser mayor que cero')
      const newPrice = round2(item.newPrice)
      const product = await tx.product.findUnique({
        where: { id: item.productId },
        select: { id: true, name: true, unit: true, price: true, isActive: true },
      })
      if (!product || !product.isActive) throw new Error('Producto no encontrado para cambiar el precio')
      const reason = `Asistente${item.said ? `: ${item.said.slice(0, 150)}` : ''}`

      if (item.presentationId) {
        const pres = await tx.productPresentation.findFirst({
          where: { id: item.presentationId, productId: product.id, isActive: true },
          select: { id: true, name: true, factorToBase: true, priceOverride: true },
        })
        if (!pres) throw new Error(`Presentación no encontrada para "${product.name}"`)
        const oldPrice =
          pres.priceOverride !== null
            ? new Prisma.Decimal(pres.priceOverride)
            : round2(Number(product.price) * Number(pres.factorToBase))
        await tx.productPresentation.update({ where: { id: pres.id }, data: { priceOverride: newPrice } })
        await tx.priceChange.create({
          data: { productId: product.id, presentationId: pres.id, oldPrice, newPrice, reason, userId },
        })
        lines.push({ productName: product.name, targetName: pres.name, oldPrice: Number(oldPrice), newPrice: Number(newPrice) })
      } else {
        const oldPrice = new Prisma.Decimal(product.price)
        await tx.product.update({ where: { id: product.id }, data: { price: newPrice } })
        await tx.priceChange.create({
          data: { productId: product.id, presentationId: null, oldPrice, newPrice, reason, userId },
        })
        lines.push({ productName: product.name, targetName: product.unit, oldPrice: Number(oldPrice), newPrice: Number(newPrice) })
      }
    }
    return lines
  })
}

// ── Presentación nueva ─────────────────────────────────────────────────────

export interface NewPresentationInput {
  productId: string
  name: string
  unit: ProductUnit
  factor: number
  price: number | null
}

/** Agrega una forma de venta. Nunca cambia la unidad base ni el stock. */
export async function addPresentations(items: NewPresentationInput[]): Promise<string[]> {
  if (!items.length) return []
  return prisma.$transaction(async (tx) => {
    const lines: string[] = []
    for (const item of items) {
      const name = item.name.trim().toUpperCase().slice(0, 40)
      if (!name) throw new Error('Falta el nombre de la presentación')
      if (!(item.factor > 0)) throw new Error(`"${name}" debe traer más de cero unidades`)
      const product = await tx.product.findUnique({
        where: { id: item.productId },
        select: { id: true, name: true, unit: true, isActive: true },
      })
      if (!product || !product.isActive) throw new Error('Producto no encontrado para la presentación nueva')
      const existing = await tx.productPresentation.findUnique({
        where: { productId_name: { productId: product.id, name } },
        select: { id: true, isActive: true },
      })
      if (existing?.isActive) throw new Error(`"${product.name}" ya tiene la presentación ${name}`)
      const data = {
        unit: item.unit,
        factorToBase: round3(item.factor),
        priceOverride: item.price !== null && item.price > 0 ? round2(item.price) : null,
        isDefault: false,
        isActive: true,
      }
      if (existing) {
        await tx.productPresentation.update({ where: { id: existing.id }, data })
      } else {
        await tx.productPresentation.create({ data: { ...data, productId: product.id, name } })
      }
      lines.push(`${product.name}: ${name} = ${fmt(item.factor)} ${unitName(product.unit, item.factor)}`)
    }
    return lines
  })
}

// ── Conteo de stock ────────────────────────────────────────────────────────

export interface CountInput {
  productId: string
  presentationId: string | null
  qty: number
}

export interface CountLine {
  productName: string
  unit: string
  previousStock: number
  newStock: number
}

/** Deja el stock igual a lo contado, con un movimiento AJUSTE por la diferencia */
export async function applyCounts(items: CountInput[], userName: string): Promise<CountLine[]> {
  if (!items.length) return []
  const reference = `CONTEO-${Date.now().toString(36).toUpperCase()}`
  return prisma.$transaction(async (tx) => {
    const lines: CountLine[] = []
    for (const item of items) {
      if (!(item.qty >= 0)) throw new Error('La cantidad contada no puede ser negativa')
      const product = await tx.product.findUnique({
        where: { id: item.productId },
        select: {
          id: true,
          name: true,
          unit: true,
          stock: true,
          isActive: true,
          presentations: { where: { isActive: true }, select: { id: true, factorToBase: true, isDefault: true } },
        },
      })
      if (!product || !product.isActive) throw new Error('Producto no encontrado para el conteo')
      let factor = new Prisma.Decimal(1)
      if (item.presentationId) {
        const pres = product.presentations.find((p) => p.id === item.presentationId)
        if (!pres) throw new Error(`Presentación no encontrada para "${product.name}"`)
        factor = new Prisma.Decimal(pres.factorToBase)
      }
      const newStock = round3(new Prisma.Decimal(item.qty).mul(factor))
      const previousStock = new Prisma.Decimal(product.stock)
      const delta = newStock.sub(previousStock)
      if (!delta.isZero()) {
        await tx.product.update({ where: { id: product.id }, data: { stock: newStock } })
        await tx.stockMovement.create({
          data: {
            productId: product.id,
            type: StockMovementType.AJUSTE,
            quantity: delta,
            reference,
            notes: `Conteo con el asistente (por ${userName})`,
            previousStock,
            newStock,
          },
        })
      }
      lines.push({
        productName: product.name,
        unit: product.unit,
        previousStock: Number(previousStock),
        newStock: Number(newStock),
      })
    }
    return lines
  })
}

// ── Observaciones ──────────────────────────────────────────────────────────

export async function createNotes(
  notes: Array<{ text: string; productId: string | null }>,
  userId: string,
  rawText?: string
): Promise<number> {
  const rows = notes
    .map((n) => ({ text: n.text.trim().slice(0, 300), productId: n.productId }))
    .filter((n) => n.text)
  if (!rows.length) return 0
  // Solo guardar productId de productos que existen
  const ids = [...new Set(rows.map((r) => r.productId).filter((id): id is string => Boolean(id)))]
  const found = ids.length
    ? new Set((await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((p) => p.id))
    : new Set<string>()
  const result = await prisma.assistantNote.createMany({
    data: rows.map((r) => ({
      userId,
      productId: r.productId && found.has(r.productId) ? r.productId : null,
      text: r.text,
      rawText: rawText?.slice(0, 2000) || null,
    })),
  })
  return result.count
}

export async function listNotes(status: 'PENDIENTE' | 'REVISADA' = 'PENDIENTE', limit = 100) {
  const rows = await prisma.assistantNote.findMany({
    where: { status },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      text: true,
      rawText: true,
      status: true,
      createdAt: true,
      resolvedAt: true,
      user: { select: { fullName: true } },
      product: { select: { id: true, name: true } },
    },
  })
  return rows.map((r) => ({
    id: r.id,
    text: r.text,
    rawText: r.rawText,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
    userName: r.user.fullName,
    product: r.product,
  }))
}

export async function countPendingNotes(): Promise<number> {
  return prisma.assistantNote.count({ where: { status: 'PENDIENTE' } })
}

export async function setNoteStatus(id: string, status: 'PENDIENTE' | 'REVISADA') {
  const note = await prisma.assistantNote.findUnique({ where: { id }, select: { id: true } })
  if (!note) throw new Error('Observación no encontrada')
  await prisma.assistantNote.update({
    where: { id },
    data: { status, resolvedAt: status === 'REVISADA' ? new Date() : null },
  })
}

// ── Cambios de datos del catálogo (con registro) ─────────────────────────────

type Tx = Prisma.TransactionClient

/** Un cambio del catálogo: queda quién, cuándo y qué había antes */
interface ChangeRow {
  productId: string
  field: string
  oldValue: string | null
  newValue: string | null
}

async function logChanges(tx: Tx, rows: ChangeRow[], userId: string) {
  if (!rows.length) return
  await tx.productChange.createMany({
    data: rows.map((r) => ({ ...r, userId, oldValue: r.oldValue?.slice(0, 300) ?? null, newValue: r.newValue?.slice(0, 300) ?? null })),
  })
}

export interface ProductEditInput {
  productId: string
  name?: string | null
  unit?: ProductUnit | null
  /** Unidades nuevas en 1 de la antigua (1 = solo cambia el nombre de la unidad) */
  unitFactor?: number
  description?: string | null
  minStock?: number | null
  category?: string | null
}

/**
 * Cambia nombre, unidad, descripción, stock mínimo o categoría. Al cambiar de
 * unidad con equivalencia, el stock se multiplica, el precio base se divide y
 * cada forma de venta sigue trayendo lo mismo (en la unidad nueva).
 */
export async function editProducts(edits: ProductEditInput[], userId: string): Promise<Array<{ name: string; text: string }>> {
  if (!edits.length) return []
  return prisma.$transaction(async (tx) => {
    const lines: Array<{ name: string; text: string }> = []
    for (const e of edits) {
      const p = await tx.product.findUnique({
        where: { id: e.productId },
        select: { id: true, name: true, unit: true, price: true, stock: true, minStock: true, description: true, category: true, isActive: true },
      })
      if (!p || !p.isActive) throw new Error('Producto no encontrado para cambiar sus datos')
      const data: Prisma.ProductUpdateInput = {}
      const log: ChangeRow[] = []
      const parts: string[] = []
      const name = e.name?.trim().replace(/\s+/g, ' ').slice(0, 120)
      if (name && name !== p.name) {
        const dup = await tx.product.findFirst({
          where: { id: { not: p.id }, name: { equals: name, mode: 'insensitive' } },
          select: { name: true, isActive: true },
        })
        if (dup) throw new Error(`Ya existe un producto que se llama "${dup.name}"${dup.isActive ? '' : ' (desactivado)'}`)
        data.name = name
        log.push({ productId: p.id, field: 'nombre', oldValue: p.name, newValue: name })
        parts.push(`nombre: ${p.name} → ${name}`)
      }
      if (e.unit && e.unit !== p.unit) {
        const factor = e.unitFactor && e.unitFactor > 0 ? e.unitFactor : 1
        data.unit = e.unit
        log.push({ productId: p.id, field: 'unidad', oldValue: p.unit, newValue: `${e.unit} (1 ${p.unit.toLowerCase()} = ${fmt(factor)} ${unitName(e.unit, factor)})` })
        parts.push(`unidad: ${p.unit.toLowerCase()} → ${e.unit.toLowerCase()}`)
        if (factor !== 1) {
          const newStock = round3(new Prisma.Decimal(p.stock).mul(factor))
          const newPrice = round2(Number(p.price) / factor)
          data.stock = newStock
          data.price = newPrice
          parts.push(`stock ${fmt(p.stock)} → ${fmt(newStock)}, precio S/ ${Number(p.price).toFixed(2)} → S/ ${Number(newPrice).toFixed(2)}`)
          // Las formas de venta traen lo mismo, contado en la unidad nueva
          const presentations = await tx.productPresentation.findMany({ where: { productId: p.id }, select: { id: true, factorToBase: true } })
          for (const pr of presentations) {
            await tx.productPresentation.update({
              where: { id: pr.id },
              data: { factorToBase: round3(new Prisma.Decimal(pr.factorToBase).mul(factor)) },
            })
          }
          await tx.stockMovement.create({
            data: {
              productId: p.id,
              type: StockMovementType.AJUSTE,
              quantity: newStock.sub(p.stock),
              reference: 'CAMBIO-UNIDAD',
              notes: `Cambio de unidad ${p.unit} → ${e.unit} (1 = ${fmt(factor)}), con el asistente`,
              previousStock: p.stock,
              newStock,
            },
          })
          log.push({ productId: p.id, field: 'precio', oldValue: Number(p.price).toFixed(2), newValue: Number(newPrice).toFixed(2) })
        }
      }
      if (e.description !== undefined && e.description !== null && e.description !== (p.description ?? '')) {
        data.description = e.description || null
        log.push({ productId: p.id, field: 'descripción', oldValue: p.description, newValue: e.description || null })
        parts.push(e.description ? `descripción: ${e.description}` : 'descripción borrada')
      }
      if (e.minStock !== undefined && e.minStock !== null && !new Prisma.Decimal(p.minStock).equals(e.minStock)) {
        data.minStock = round3(e.minStock)
        log.push({ productId: p.id, field: 'stock mínimo', oldValue: fmt(p.minStock), newValue: fmt(e.minStock) })
        parts.push(`stock mínimo: ${fmt(p.minStock)} → ${fmt(e.minStock)}`)
      }
      if (e.category !== undefined && e.category !== null && e.category !== (p.category ?? '')) {
        data.category = e.category || null
        log.push({ productId: p.id, field: 'categoría', oldValue: p.category, newValue: e.category || null })
        parts.push(e.category ? `categoría: ${e.category}` : 'sin categoría')
      }
      if (!parts.length) continue
      await tx.product.update({ where: { id: p.id }, data })
      await logChanges(tx, log, userId)
      lines.push({ name: name || p.name, text: parts.join(' · ') })
    }
    return lines
  })
}

export interface PresentationEditInput {
  presentationId: string
  factor?: number | null
  makeDefault?: boolean
  remove?: boolean
}

/** Cambia lo que trae una forma de venta, cuál es la de siempre, o la quita (se desactiva) */
export async function editPresentations(edits: PresentationEditInput[], userId: string): Promise<Array<{ name: string; text: string }>> {
  if (!edits.length) return []
  return prisma.$transaction(async (tx) => {
    const lines: Array<{ name: string; text: string }> = []
    for (const e of edits) {
      const pr = await tx.productPresentation.findUnique({
        where: { id: e.presentationId },
        select: { id: true, name: true, factorToBase: true, isDefault: true, isActive: true, productId: true, product: { select: { name: true, unit: true } } },
      })
      if (!pr || !pr.isActive) throw new Error('Forma de venta no encontrada')
      const log: ChangeRow[] = []
      const parts: string[] = []
      if (e.remove) {
        await tx.productPresentation.update({ where: { id: pr.id }, data: { isActive: false, isDefault: false } })
        log.push({ productId: pr.productId, field: `forma de venta ${pr.name}`, oldValue: 'activa', newValue: 'quitada' })
        parts.push(`ya no se vende por ${pr.name.toLowerCase()}`)
      } else {
        if (e.factor && e.factor > 0 && !new Prisma.Decimal(pr.factorToBase).equals(e.factor)) {
          await tx.productPresentation.update({ where: { id: pr.id }, data: { factorToBase: round3(e.factor) } })
          log.push({ productId: pr.productId, field: `${pr.name} trae`, oldValue: fmt(pr.factorToBase), newValue: fmt(e.factor) })
          parts.push(`${pr.name.toLowerCase()} trae ${fmt(e.factor)} ${unitName(pr.product.unit, e.factor)} (antes ${fmt(pr.factorToBase)})`)
        }
        if (e.makeDefault && !pr.isDefault) {
          await tx.productPresentation.updateMany({ where: { productId: pr.productId }, data: { isDefault: false } })
          await tx.productPresentation.update({ where: { id: pr.id }, data: { isDefault: true } })
          log.push({ productId: pr.productId, field: 'forma de venta de siempre', oldValue: null, newValue: pr.name })
          parts.push(`se vende por ${pr.name.toLowerCase()} de siempre`)
        }
      }
      if (!parts.length) continue
      await logChanges(tx, log, userId)
      lines.push({ name: pr.product.name, text: parts.join(' · ') })
    }
    return lines
  })
}

/** Vuelve a activar productos quitados del catálogo */
export async function reactivateProducts(ids: string[], userId: string): Promise<Array<{ name: string; stock: number }>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return []
  return prisma.$transaction(async (tx) => {
    const products = await tx.product.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, stock: true } })
    if (products.length !== unique.length) throw new Error('Producto no encontrado para volver a activar')
    await tx.product.updateMany({ where: { id: { in: unique } }, data: { isActive: true } })
    await logChanges(tx, products.map((p) => ({ productId: p.id, field: 'activo', oldValue: 'no', newValue: 'sí' })), userId)
    return products.map((p) => ({ name: p.name, stock: Number(p.stock) }))
  })
}

/** Productos quitados del catálogo, para buscar cuál volver a activar */
export async function listInactiveProducts() {
  const rows = await prisma.product.findMany({ where: { isActive: false }, select: { id: true, name: true, stock: true }, take: 500 })
  return rows.map((r) => ({ id: r.id, name: r.name, stock: Number(r.stock) }))
}
