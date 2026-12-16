import { z } from '@web/lib/zod'
import { UserRole } from '@web/lib/db'
import * as entriesAPI from './entries'
import * as salesAPI from './sales'
import * as outflowsAPI from './stock-outflows'
import * as actions from './assistant-actions'
import { ReceiptAccessError, updateSaleReceipt } from './receipts'
import { parseReceiptFields, ReceiptFieldError } from './receipt-fields'
import { unitName } from './catalog-report'

/**
 * Guardar lo que el asistente propuso, una vez que la persona dijo "sí".
 * Lo usan la pantalla del asistente (/api/asistente/confirmar) y los chats
 * (Telegram y, más adelante, WhatsApp). Vuelve a validar todo en el servidor.
 * Un mensaje puede traer varias entradas, ventas y salidas.
 * Orden: entradas → ventas → salidas (cada una con sus productos nuevos) →
 * presentaciones nuevas → cambios de precio → conteos → observaciones.
 * Si algo falla a mitad, responde 207 con lo que sí se guardó.
 *
 * Cambiar precios guardados, agregar presentaciones, contar stock y quitar
 * (desactivar) productos: solo administradores. Productos nuevos, precio distinto en una venta y
 * observaciones: cualquier persona de la tienda.
 */
const Unit = z.enum(['UNIDAD', 'METRO', 'LITRO', 'KILO', 'CAJA', 'PAQUETE', 'ROLLO'])
const Id = z.string().min(1).max(50)
const Money = z.number().positive().max(9_999_999)

const MovementType = z.enum(['ENTRADA', 'VENTA', 'SALIDA'])
type MovementType = z.infer<typeof MovementType>

const MovementSchema = z.object({
  type: MovementType,
  items: z
    .array(
      z.object({
        productId: Id.nullable().optional(),
        newProduct: z
          .object({ name: z.string().trim().min(2).max(120), unit: Unit, price: Money })
          .nullable()
          .optional(),
        presentationId: Id.nullable().optional(),
        qty: z.number().positive().max(1_000_000),
        unitCost: z.number().min(0).max(9_999_999).nullable().optional(),
        unitPrice: Money.nullable().optional(),
      })
    )
    .min(1)
    .max(50),
  paymentMethod: z.enum(['EFECTIVO', 'TARJETA', 'TRANSFERENCIA']).optional(),
  paidWithYape: z.boolean().optional(),
  customerName: z.string().trim().max(100).nullable().optional(),
  supplierName: z.string().trim().max(120).nullable().optional(),
  reason: z.string().trim().max(200).nullable().optional(),
  /** VENTA: datos de la boleta; se validan con parseReceiptFields */
  receipt: z.record(z.string(), z.unknown()).nullable().optional(),
  /** VENTA: registrarla aunque el stock no alcance ("Vender igual"); solo administradores */
  forceStock: z.boolean().optional(),
})
type Movement = z.infer<typeof MovementSchema>

/** 26 → "26", 2.5 → "2.5" */
const fmtStock = (n: number) => String(Math.round(n * 1000) / 1000)

export const ConfirmSchema = z.object({
  rawText: z.string().trim().max(2000).optional(),
  movements: z.array(MovementSchema).max(10).default([]),
  priceChanges: z
    .array(
      z.object({
        productId: Id,
        presentationId: Id.nullable(),
        newPrice: Money,
        said: z.string().trim().max(200).optional(),
      })
    )
    .max(30)
    .default([]),
  newPresentations: z
    .array(
      z.object({
        productId: Id,
        name: z.string().trim().min(1).max(40),
        unit: Unit,
        factor: z.number().positive().max(100_000),
        price: Money.nullable(),
      })
    )
    .max(20)
    .default([]),
  counts: z
    .array(z.object({ productId: Id, presentationId: Id.nullable(), qty: z.number().min(0).max(1_000_000) }))
    .max(30)
    .default([]),
  notes: z
    .array(z.object({ text: z.string().trim().min(1).max(300), productId: Id.nullable().optional() }))
    .max(20)
    .default([]),
  newProducts: z
    .array(
      z.object({
        name: z.string().trim().min(2).max(120),
        unit: Unit,
        price: Money,
        /** Cuántos hay al crearlo */
        stock: z.number().min(0).max(1_000_000).default(0),
      })
    )
    .max(10)
    .default([]),
  deactivations: z.array(z.object({ productId: Id })).max(10).default([]),
  productEdits: z
    .array(
      z.object({
        productId: Id,
        name: z.string().trim().min(2).max(120).nullable().optional(),
        unit: Unit.nullable().optional(),
        unitFactor: z.number().positive().max(100_000).default(1),
        description: z.string().trim().max(300).nullable().optional(),
        minStock: z.number().min(0).max(1_000_000).nullable().optional(),
        category: z.string().trim().max(40).nullable().optional(),
      })
    )
    .max(10)
    .default([]),
  presentationEdits: z
    .array(
      z.object({
        presentationId: Id,
        factor: z.number().positive().max(100_000).nullable().optional(),
        makeDefault: z.boolean().default(false),
        remove: z.boolean().default(false),
      })
    )
    .max(10)
    .default([]),
  reactivations: z.array(z.object({ productId: Id })).max(10).default([]),
  noteReviews: z.array(z.object({ id: Id })).max(50).default([]),
  /** Datos del cliente para ventas ya hechas (nunca cambia los productos) */
  receiptEdits: z
    .array(z.object({ saleId: Id, fields: z.record(z.string(), z.unknown()) }))
    .max(3)
    .default([]),
})

export type ConfirmInput = z.input<typeof ConfirmSchema>

export interface SaveUser {
  id: string
  role: UserRole
  fullName: string
}

export interface SaveResultBody {
  movements?: Array<{ type: 'ENTRADA' | 'VENTA' | 'SALIDA'; number: string; total?: number; id?: string }>
  /** Ventas a las que se les pusieron datos de boleta */
  receipts?: Array<{ id: string; number: string }>
  lines?: Array<{ name: string; text: string }>
  notes?: number
  error?: string
  code?: string
}

export interface SaveResult {
  status: number
  body: SaveResultBody
  /** Para que la ruta refresque las listas en caché */
  touchedProducts?: boolean
  touchedSales?: boolean
}

type Line = { name: string; text: string }
type Saved = { type: MovementType; number: string; total?: number; id?: string }

const ORDER: Record<MovementType, number> = { ENTRADA: 0, VENTA: 1, SALIDA: 2 }
const LABEL: Record<MovementType, string> = { ENTRADA: 'la entrada', VENTA: 'la venta', SALIDA: 'la salida' }

function getErrorMessage(error: unknown): string | undefined {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return undefined
}

function fmt(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

function money(n: number) {
  return `S/ ${n.toFixed(2)}`
}

function isInsufficientStock(error: unknown): error is salesAPI.InsufficientStockError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'INSUFFICIENT_STOCK'
  )
}

export async function saveConfirmed(input: unknown, user: SaveUser): Promise<SaveResult> {
  try {
    const parsed = ConfirmSchema.safeParse(input)
    if (!parsed.success) {
      return { status: 400, body: { error: 'Faltan datos o hay una cantidad o precio inválido.' } }
    }
    const data = parsed.data
    const isAdmin = user.role === UserRole.ADMIN || user.role === UserRole.SUPERADMIN
    const movements = [...data.movements].sort((x, y) => ORDER[x.type] - ORDER[y.type])
    const allItems = movements.flatMap((m) => m.items)

    if (
      !allItems.length &&
      !data.priceChanges.length &&
      !data.newPresentations.length &&
      !data.counts.length &&
      !data.notes.length &&
      !data.newProducts.length &&
      !data.deactivations.length &&
      !data.receiptEdits.length &&
      !data.productEdits.length &&
      !data.presentationEdits.length &&
      !data.reactivations.length &&
      !data.noteReviews.length
    ) {
      return { status: 400, body: { error: 'No hay nada para guardar.' } }
    }
    if (allItems.length > 50) {
      return { status: 400, body: { error: 'Son demasiados productos para un solo mensaje (máximo 50).' } }
    }
    if (allItems.some((i) => !i.productId && !i.newProduct)) {
      return { status: 400, body: { error: 'Hay un producto sin elegir.' } }
    }
    if (!isAdmin && movements.some((m) => m.forceStock)) {
      return { status: 403, body: { error: 'Solo un administrador puede vender sin stock suficiente.' } }
    }
    for (const m of movements) {
      if (m.type !== 'SALIDA') continue
      if (!isAdmin) {
        return { status: 403, body: { error: 'Solo un administrador puede sacar productos sin venta.' } }
      }
      if (m.items.some((i) => !i.productId)) {
        return { status: 400, body: { error: 'Una salida solo puede ser de productos que ya existen.' } }
      }
      if (!m.reason) {
        return { status: 400, body: { error: 'Escribe el motivo de la salida (por ejemplo: se rompió).' } }
      }
    }
    if (
      !isAdmin &&
      (data.priceChanges.length ||
        data.newPresentations.length ||
        data.counts.length ||
        data.deactivations.length ||
        data.productEdits.length ||
        data.presentationEdits.length ||
        data.reactivations.length ||
        data.noteReviews.length)
    ) {
      return { status: 403, body: { error: 'Solo un administrador puede cambiar el catálogo, el stock contado o las observaciones.' } }
    }
    const usedIds = new Set([
      ...allItems.map((i) => i.productId).filter(Boolean),
      ...data.priceChanges.map((c) => c.productId),
      ...data.newPresentations.map((p) => p.productId),
      ...data.counts.map((c) => c.productId),
    ])
    if (data.deactivations.some((d) => usedIds.has(d.productId))) {
      return { status: 400, body: { error: 'No puedes quitar un producto que estás usando en el mismo mensaje.' } }
    }
    if (data.productEdits.some((e) => e.unit && usedIds.has(e.productId))) {
      return { status: 400, body: { error: 'Cambia la unidad de un producto en un mensaje aparte, sin venderlo ni contarlo en el mismo.' } }
    }

    // Datos de boleta: se revisan antes de guardar nada
    const saleReceipts = movements.map((m) => (m.type === 'VENTA' && m.receipt ? parseReceiptFields(m.receipt) : undefined))

    const lines: Line[] = []
    const autoNotes: Array<{ text: string; productId: string | null }> = []
    const saved: Saved[] = []
    let touchedProducts = false
    let touchedSales = false

    async function saveMovement(m: Movement, index: number) {
      // Productos nuevos de este movimiento
      const items: Array<{
        productId: string
        presentationId?: string
        qty: number
        unitCost?: number
        unitPrice?: number
      }> = []
      for (const item of m.items) {
        if (item.productId) {
          items.push({
            productId: item.productId,
            presentationId: item.presentationId ?? undefined,
            qty: item.qty,
            unitCost: item.unitCost ?? undefined,
            unitPrice: item.unitPrice ?? undefined,
          })
          continue
        }
        const np = item.newProduct!
        const created = await actions.createQuickProduct({
          name: np.name,
          unit: np.unit,
          price: np.price,
          initialStock: m.type === 'VENTA' ? item.qty : 0,
        })
        touchedProducts = true
        if (created.created) {
          lines.push({ name: created.name, text: `producto nuevo · ${unitName(np.unit)} a ${money(np.price)}` })
          autoNotes.push({
            text:
              `Producto nuevo creado con el asistente: ${created.name} (${unitName(np.unit)}, ${money(np.price)}). Revisar unidad, presentaciones y precio.` +
              (m.type === 'VENTA' ? ' Se vendió sin registrar su llegada: contar el stock.' : ''),
            productId: created.id,
          })
        }
        items.push({
          productId: created.id,
          qty: item.qty,
          unitCost: item.unitCost ?? undefined,
          // Si ya existía, respetar el precio que dijo en esta venta
          unitPrice: created.created || m.type !== 'VENTA' ? undefined : np.price,
        })
      }

      if (m.type === 'ENTRADA') {
        const entry = await entriesAPI.createEntry({
          userId: user.id,
          source: 'CHAT',
          supplierName: m.supplierName || undefined,
          rawText: data.rawText || undefined,
          items: items.map((i) => ({
            productId: i.productId,
            presentationId: i.presentationId,
            qty: i.qty,
            unitCost: i.unitCost,
          })),
        })
        const serialized = entriesAPI.serializeEntry(entry)
        saved.push({ type: 'ENTRADA', number: serialized.entryNumber })
        touchedProducts = true
        for (const it of serialized.items) {
          lines.push({
            name: it.product.name,
            text: `llegó +${fmt(it.baseQty)} ${unitName(it.product.unit, it.baseQty)} · ahora hay ${fmt(it.product.stock)}`,
          })
        }
      } else if (m.type === 'VENTA') {
        const sale = await salesAPI.createSale({
          userId: user.id,
          userRole: user.role,
          customerName: m.customerName || undefined,
          receipt: saleReceipts[index],
          paymentMethod: m.paymentMethod ?? 'EFECTIVO',
          observations: m.paidWithYape ? 'Pagó con Yape (registrada con el asistente)' : 'Registrada con el asistente',
          ...(m.forceStock ? { forcePhysicalStock: true, overrideNote: 'Vendido sin stock suficiente con el asistente' } : {}),
          items: items.map((i) => ({
            productId: i.productId,
            presentationId: i.presentationId,
            soldQty: i.qty,
            ...(i.unitPrice !== undefined
              ? { unitPriceOverride: i.unitPrice, priceAdjustNote: 'Precio dicho en el asistente' }
              : {}),
          })),
        })
        saved.push({ type: 'VENTA', number: sale.saleNumber, total: Number(sale.total), id: sale.id })
        touchedProducts = true
        touchedSales = true
        for (const it of sale.items) {
          lines.push({
            name: it.product.name,
            text: `vendido ${fmt(Number(it.soldQty))} ${unitName(it.presentation?.name ?? it.soldUnit, Number(it.soldQty))} · ${money(Number(it.subtotal))}`,
          })
        }
      } else {
        const outflow = await outflowsAPI.createStockOutflow({
          userName: user.fullName,
          reason: m.reason!,
          items: items.map((i) => ({ productId: i.productId, presentationId: i.presentationId, qty: i.qty })),
        })
        saved.push({ type: 'SALIDA', number: outflow.reference })
        touchedProducts = true
        for (const l of outflow.lines) {
          lines.push({ name: l.productName, text: `salió -${fmt(l.baseQty)} ${unitName(l.unit, l.baseQty)} · ahora hay ${fmt(l.newStock)}` })
        }
      }
    }

    // 1. Conteos primero: lo contado es lo que había antes de las ventas y llegadas
    //    del mismo mensaje ("vendí 10, tengo 24" → 24 y luego la venta deja 14)
    if (data.counts.length) {
      const counted = await actions.applyCounts(data.counts, user.fullName)
      touchedProducts = true
      for (const c of counted) {
        lines.push({
          name: c.productName,
          text: `contado: ${fmt(c.newStock)} ${unitName(c.unit, c.newStock)} (el sistema decía ${fmt(c.previousStock)})`,
        })
      }
    }

    // 2. Entradas, ventas y salidas, en ese orden (lo que llegó ya suma para vender)
    for (let i = 0; i < movements.length; i++) {
      try {
        await saveMovement(movements[i], i)
      } catch (error) {
        // Nada guardado todavía: el error normal. Si ya se guardó algo, avisar qué sí y qué no.
        if (!saved.length && !touchedProducts) throw error
        const pending = movements.slice(i).map((m) => LABEL[m.type])
        const reason = isInsufficientStock(error)
          ? `no alcanza el stock de "${error.productName}"`
          : getErrorMessage(error) || 'error inesperado'
        console.error('[asistente] Guardado parcial:', error)
        await actions.createNotes(autoNotes, user.id, data.rawText).catch(() => 0)
        return { status: 207, touchedProducts, touchedSales, body: {
            movements: saved,
            lines,
            notes: 0,
            error: `No se guardó ${pending.join(', ')} (${reason}). Los cambios de precio y observaciones tampoco. Lo de arriba sí quedó guardado: no lo repitas.`,
          } }
      }
    }

    // 3. Productos nuevos sueltos (sin entrada ni venta)
    for (const np of data.newProducts) {
      const created = await actions.createQuickProduct({ name: np.name, unit: np.unit, price: np.price, initialStock: np.stock })
      touchedProducts = true
      lines.push({
        name: created.name,
        text: created.created
          ? `producto nuevo · ${unitName(np.unit)} a ${money(np.price)} · hay ${fmtStock(np.stock)}`
          : 'ya existía, no se creó otro',
      })
    }

    // 4. Presentaciones nuevas
    if (data.newPresentations.length) {
      const added = await actions.addPresentations(
        data.newPresentations.map((p) => ({ ...p, price: p.price ?? null }))
      )
      touchedProducts = true
      for (const text of added) lines.push({ name: 'Nueva forma de venta', text })
    }

    // 5. Cambios de precio
    if (data.priceChanges.length) {
      const changed = await actions.applyPriceChanges(data.priceChanges, user.id)
      touchedProducts = true
      for (const c of changed) {
        lines.push({
          name: c.productName,
          text: `precio ${c.targetName.toLowerCase()}: ${money(c.oldPrice)} → ${money(c.newPrice)}`,
        })
      }
    }

    // 5b. Quitar (desactivar) productos
    if (data.deactivations.length) {
      const off = await actions.deactivateProducts(data.deactivations.map((d) => d.productId), user.id)
      touchedProducts = true
      for (const d of off) {
        lines.push({
          name: d.name,
          text: `quitado del catálogo${d.stock > 0 ? ` (tenía ${fmt(d.stock)} en stock)` : ''}; el historial se guarda`,
        })
      }
    }

    // 5c. Volver a activar, datos de productos y formas de venta (con registro de cambios)
    if (data.reactivations.length) {
      const on = await actions.reactivateProducts(data.reactivations.map((r) => r.productId), user.id)
      touchedProducts = true
      for (const r of on) lines.push({ name: r.name, text: `activo otra vez (hay ${fmt(r.stock)})` })
    }
    if (data.productEdits.length) {
      lines.push(...(await actions.editProducts(data.productEdits, user.id)))
      touchedProducts = true
    }
    if (data.presentationEdits.length) {
      lines.push(...(await actions.editPresentations(data.presentationEdits, user.id)))
      touchedProducts = true
    }
    for (const n of data.noteReviews) await actions.setNoteStatus(n.id, 'REVISADA')
    if (data.noteReviews.length) {
      lines.push({ name: 'Observaciones', text: `${data.noteReviews.length} marcada${data.noteReviews.length === 1 ? '' : 's'} como revisada${data.noteReviews.length === 1 ? '' : 's'}` })
    }

    // 5d. Datos de boletas de ventas ya hechas
    const receipts: Array<{ id: string; number: string }> = []
    for (const e of data.receiptEdits) {
      const sale = await updateSaleReceipt(e.saleId, e.fields, user, { id: true, saleNumber: true })
      receipts.push({ id: sale.id, number: sale.saleNumber })
      lines.push({ name: `Boleta ${sale.saleNumber}`, text: 'datos del cliente actualizados' })
      touchedSales = true
    }

    // 6. Observaciones
    const noteCount = await actions.createNotes(
      [...data.notes.map((n) => ({ text: n.text, productId: n.productId ?? null })), ...autoNotes],
      user.id,
      data.rawText
    )

    return {
      status: 201,
      touchedProducts,
      touchedSales,
      body: { movements: saved, lines, notes: noteCount, ...(receipts.length ? { receipts } : {}) },
    }
  } catch (error: unknown) {
    if (error instanceof ReceiptFieldError) return { status: 400, body: { error: error.message } }
    if (error instanceof ReceiptAccessError) return { status: 400, body: { error: error.message } }
    if (isInsufficientStock(error)) {
      return { status: 409, body: {
          error: `No alcanza el stock de "${error.productName}": hay ${fmt(error.available)} ${String(error.unitBase).toLowerCase()} y la venta necesita ${fmt(error.requiredBaseQty)}.`,
          code: 'INSUFFICIENT_STOCK',
        } }
    }
    const message = getErrorMessage(error)
    if (
      message &&
      /no encontrad|desactivad|cantidad|costo|precio|Máximo|al menos|alcanza|motivo|requiere|decimales|ya tiene|ya existe|Falta|nombre|negativa|presentación/i.test(
        message
      )
    ) {
      return { status: 400, body: { error: message } }
    }
    console.error('[asistente] Error al guardar:', error)
    return { status: 500, body: { error: 'No se pudo guardar. Intenta de nuevo.' } }
  }
}
