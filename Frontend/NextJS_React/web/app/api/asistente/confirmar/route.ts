import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { z } from 'zod'
import { UserRole } from '@prisma/client'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { getErrorMessage, readJsonObject } from '@/lib/api-utils'
import { CACHE_TAGS } from '@/lib/cache-tags'
import * as entriesAPI from '@backend/API/entries'
import * as salesAPI from '@backend/API/sales'
import * as outflowsAPI from '@backend/API/stock-outflows'
import * as actions from '@backend/API/assistant-actions'

export const dynamic = 'force-dynamic'

/**
 * POST /api/asistente/confirmar
 * Se llama solo cuando la persona tocó "Sí, guardar". Vuelve a validar todo en
 * el servidor. Un mensaje puede traer varias entradas, ventas y salidas.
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
})
type Movement = z.infer<typeof MovementSchema>

const ConfirmSchema = z.object({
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
    .array(z.object({ name: z.string().trim().min(2).max(120), unit: Unit, price: Money }))
    .max(10)
    .default([]),
  deactivations: z.array(z.object({ productId: Id })).max(10).default([]),
})

type Line = { name: string; text: string }
type Saved = { type: MovementType; number: string; total?: number }

const ORDER: Record<MovementType, number> = { ENTRADA: 0, VENTA: 1, SALIDA: 2 }
const LABEL: Record<MovementType, string> = { ENTRADA: 'la entrada', VENTA: 'la venta', SALIDA: 'la salida' }

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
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

export async function POST(request: NextRequest) {
  try {
    const user = await requireCajeroOrAdmin()
    const parsed = ConfirmSchema.safeParse(await readJsonObject(request))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Faltan datos o hay una cantidad o precio inválido.' }, { status: 400 })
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
      !data.deactivations.length
    ) {
      return NextResponse.json({ error: 'No hay nada para guardar.' }, { status: 400 })
    }
    if (allItems.length > 50) {
      return NextResponse.json({ error: 'Son demasiados productos para un solo mensaje (máximo 50).' }, { status: 400 })
    }
    if (allItems.some((i) => !i.productId && !i.newProduct)) {
      return NextResponse.json({ error: 'Hay un producto sin elegir.' }, { status: 400 })
    }
    for (const m of movements) {
      if (m.type !== 'SALIDA') continue
      if (!isAdmin) {
        return NextResponse.json({ error: 'Solo un administrador puede sacar productos sin venta.' }, { status: 403 })
      }
      if (m.items.some((i) => !i.productId)) {
        return NextResponse.json({ error: 'Una salida solo puede ser de productos que ya existen.' }, { status: 400 })
      }
      if (!m.reason) {
        return NextResponse.json({ error: 'Escribe el motivo de la salida (por ejemplo: se rompió).' }, { status: 400 })
      }
    }
    if (!isAdmin && (data.priceChanges.length || data.newPresentations.length || data.counts.length || data.deactivations.length)) {
      return NextResponse.json(
        { error: 'Solo un administrador puede cambiar precios, presentaciones, el stock contado o quitar productos.' },
        { status: 403 }
      )
    }
    const usedIds = new Set([
      ...allItems.map((i) => i.productId).filter(Boolean),
      ...data.priceChanges.map((c) => c.productId),
      ...data.newPresentations.map((p) => p.productId),
      ...data.counts.map((c) => c.productId),
    ])
    if (data.deactivations.some((d) => usedIds.has(d.productId))) {
      return NextResponse.json(
        { error: 'No puedes quitar un producto que estás usando en el mismo mensaje.' },
        { status: 400 }
      )
    }

    const lines: Line[] = []
    const autoNotes: Array<{ text: string; productId: string | null }> = []
    const saved: Saved[] = []
    let touchedProducts = false
    let touchedSales = false

    async function saveMovement(m: Movement) {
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
          lines.push({ name: created.name, text: `producto nuevo · ${np.unit.toLowerCase()} a ${money(np.price)}` })
          autoNotes.push({
            text:
              `Producto nuevo creado con el asistente: ${created.name} (${np.unit.toLowerCase()}, ${money(np.price)}). Revisar unidad, presentaciones y precio.` +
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
            text: `llegó +${fmt(it.baseQty)} ${it.product.unit.toLowerCase()} · ahora hay ${fmt(it.product.stock)}`,
          })
        }
      } else if (m.type === 'VENTA') {
        const sale = await salesAPI.createSale({
          userId: user.id,
          userRole: user.role,
          customerName: m.customerName || undefined,
          paymentMethod: m.paymentMethod ?? 'EFECTIVO',
          observations: m.paidWithYape ? 'Pagó con Yape (registrada con el asistente)' : 'Registrada con el asistente',
          items: items.map((i) => ({
            productId: i.productId,
            presentationId: i.presentationId,
            soldQty: i.qty,
            ...(i.unitPrice !== undefined
              ? { unitPriceOverride: i.unitPrice, priceAdjustNote: 'Precio dicho en el asistente' }
              : {}),
          })),
        })
        saved.push({ type: 'VENTA', number: sale.saleNumber, total: Number(sale.total) })
        touchedProducts = true
        touchedSales = true
        for (const it of sale.items) {
          lines.push({
            name: it.product.name,
            text: `vendido ${fmt(Number(it.soldQty))} ${(it.presentation?.name ?? it.soldUnit).toLowerCase()} · ${money(Number(it.subtotal))}`,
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
          lines.push({ name: l.productName, text: `salió -${fmt(l.baseQty)} ${l.unit.toLowerCase()} · ahora hay ${fmt(l.newStock)}` })
        }
      }
    }

    // 1. Entradas, ventas y salidas, en ese orden (lo que llegó ya suma para vender)
    for (let i = 0; i < movements.length; i++) {
      try {
        await saveMovement(movements[i])
      } catch (error) {
        // Nada guardado todavía: el error normal. Si ya se guardó algo, avisar qué sí y qué no.
        if (!saved.length && !touchedProducts) throw error
        const pending = movements.slice(i).map((m) => LABEL[m.type])
        const reason = isInsufficientStock(error)
          ? `no alcanza el stock de "${error.productName}"`
          : getErrorMessage(error) || 'error inesperado'
        console.error('Guardado parcial en /api/asistente/confirmar:', error)
        if (touchedProducts) {
          revalidateTag(CACHE_TAGS.productsList)
          revalidateTag(CACHE_TAGS.dashboardSummary)
        }
        if (touchedSales) revalidateTag(CACHE_TAGS.salesList)
        await actions.createNotes(autoNotes, user.id, data.rawText).catch(() => 0)
        return NextResponse.json(
          {
            movements: saved,
            lines,
            notes: 0,
            error: `No se guardó ${pending.join(', ')} (${reason}). Los cambios de precio, conteos y observaciones tampoco. Lo de arriba sí quedó guardado: no lo repitas.`,
          },
          { status: 207 }
        )
      }
    }

    // 2. Productos nuevos sueltos (sin entrada ni venta)
    for (const np of data.newProducts) {
      const created = await actions.createQuickProduct({ name: np.name, unit: np.unit, price: np.price, initialStock: 0 })
      touchedProducts = true
      lines.push({
        name: created.name,
        text: created.created ? `producto nuevo · ${np.unit.toLowerCase()} a ${money(np.price)} · stock 0` : 'ya existía, no se creó otro',
      })
      if (created.created) {
        autoNotes.push({
          text: `Producto nuevo creado con el asistente: ${created.name} (${np.unit.toLowerCase()}, ${money(np.price)}). Revisar unidad, presentaciones y stock.`,
          productId: created.id,
        })
      }
    }

    // 3. Presentaciones nuevas
    if (data.newPresentations.length) {
      const added = await actions.addPresentations(
        data.newPresentations.map((p) => ({ ...p, price: p.price ?? null }))
      )
      touchedProducts = true
      for (const text of added) lines.push({ name: 'Nueva forma de venta', text })
    }

    // 4. Cambios de precio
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

    // 5. Conteos
    if (data.counts.length) {
      const counted = await actions.applyCounts(data.counts, user.fullName)
      touchedProducts = true
      for (const c of counted) {
        lines.push({
          name: c.productName,
          text: `contado: ${fmt(c.newStock)} ${c.unit.toLowerCase()} (antes ${fmt(c.previousStock)})`,
        })
      }
    }

    // 5b. Quitar (desactivar) productos
    if (data.deactivations.length) {
      const off = await actions.deactivateProducts(data.deactivations.map((d) => d.productId))
      touchedProducts = true
      for (const d of off) {
        lines.push({
          name: d.name,
          text: `quitado del catálogo${d.stock > 0 ? ` (tenía ${fmt(d.stock)} en stock)` : ''}; el historial se guarda`,
        })
      }
    }

    // 6. Observaciones
    const noteCount = await actions.createNotes(
      [...data.notes.map((n) => ({ text: n.text, productId: n.productId ?? null })), ...autoNotes],
      user.id,
      data.rawText
    )

    if (touchedProducts) {
      revalidateTag(CACHE_TAGS.productsList)
      revalidateTag(CACHE_TAGS.dashboardSummary)
    }
    if (touchedSales) revalidateTag(CACHE_TAGS.salesList)

    return NextResponse.json({ movements: saved, lines, notes: noteCount }, { status: 201 })
  } catch (error: unknown) {
    if (isInsufficientStock(error)) {
      return NextResponse.json(
        {
          error: `No alcanza el stock de "${error.productName}": hay ${fmt(error.available)} ${String(error.unitBase).toLowerCase()} y la venta necesita ${fmt(error.requiredBaseQty)}.`,
          code: 'INSUFFICIENT_STOCK',
        },
        { status: 409 }
      )
    }
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    if (
      message &&
      /no encontrad|desactivad|cantidad|costo|precio|Máximo|al menos|alcanza|motivo|requiere|decimales|ya tiene|ya existe|Falta|nombre|negativa|presentación/i.test(
        message
      )
    ) {
      return NextResponse.json({ error: message }, { status: 400 })
    }
    console.error('Error en POST /api/asistente/confirmar:', error)
    return NextResponse.json({ error: 'No se pudo guardar. Intenta de nuevo.' }, { status: 500 })
  }
}
