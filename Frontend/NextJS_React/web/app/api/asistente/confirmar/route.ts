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

export const dynamic = 'force-dynamic'

/**
 * POST /api/asistente/confirmar
 * Se llama solo cuando la persona tocó "Sí, guardar". Vuelve a validar todo en
 * el servidor: los precios salen de la base, nunca del navegador ni de la IA.
 */
const ConfirmSchema = z.object({
  type: z.enum(['ENTRADA', 'VENTA', 'SALIDA']),
  rawText: z.string().trim().max(2000).optional(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1).max(50),
        presentationId: z.string().min(1).max(50).nullable().optional(),
        qty: z.number().positive().max(1_000_000),
        unitCost: z.number().min(0).max(9_999_999).nullable().optional(),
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

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
}

function fmt(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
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
      return NextResponse.json({ error: 'Faltan datos o hay una cantidad inválida.' }, { status: 400 })
    }
    const data = parsed.data

    if (data.type === 'ENTRADA') {
      const entry = await entriesAPI.createEntry({
        userId: user.id,
        source: 'CHAT',
        supplierName: data.supplierName || undefined,
        rawText: data.rawText || undefined,
        items: data.items.map((i) => ({
          productId: i.productId,
          presentationId: i.presentationId ?? undefined,
          qty: i.qty,
          unitCost: i.unitCost ?? undefined,
        })),
      })
      revalidateTag(CACHE_TAGS.productsList)
      revalidateTag(CACHE_TAGS.dashboardSummary)
      const serialized = entriesAPI.serializeEntry(entry)
      return NextResponse.json(
        {
          type: 'ENTRADA',
          number: serialized.entryNumber,
          lines: serialized.items.map((it) => ({
            name: it.product.name,
            text: `+${fmt(it.baseQty)} ${it.product.unit.toLowerCase()} · ahora hay ${fmt(it.product.stock)}`,
          })),
        },
        { status: 201 }
      )
    }

    if (data.type === 'VENTA') {
      const sale = await salesAPI.createSale({
        userId: user.id,
        userRole: user.role,
        customerName: data.customerName || undefined,
        paymentMethod: data.paymentMethod ?? 'EFECTIVO',
        observations: data.paidWithYape ? 'Pagó con Yape (registrada con el asistente)' : 'Registrada con el asistente',
        items: data.items.map((i) => ({
          productId: i.productId,
          presentationId: i.presentationId ?? undefined,
          soldQty: i.qty,
        })),
      })
      revalidateTag(CACHE_TAGS.productsList)
      revalidateTag(CACHE_TAGS.dashboardSummary)
      revalidateTag(CACHE_TAGS.salesList)
      return NextResponse.json(
        {
          type: 'VENTA',
          number: sale.saleNumber,
          total: Number(sale.total),
          lines: sale.items.map((it) => ({
            name: it.product.name,
            text: `${fmt(Number(it.soldQty))} ${(it.presentation?.name ?? it.soldUnit).toLowerCase()} · S/ ${Number(it.subtotal).toFixed(2)}`,
          })),
        },
        { status: 201 }
      )
    }

    // SALIDA sin venta: igual que cambiar el stock a mano, solo administradores
    if (user.role !== UserRole.ADMIN && user.role !== UserRole.SUPERADMIN) {
      return NextResponse.json(
        { error: 'Solo un administrador puede sacar productos sin venta.' },
        { status: 403 }
      )
    }
    if (!data.reason) {
      return NextResponse.json({ error: 'Escribe el motivo de la salida (por ejemplo: se rompió).' }, { status: 400 })
    }
    const outflow = await outflowsAPI.createStockOutflow({
      userName: user.fullName,
      reason: data.reason,
      items: data.items.map((i) => ({
        productId: i.productId,
        presentationId: i.presentationId ?? undefined,
        qty: i.qty,
      })),
    })
    revalidateTag(CACHE_TAGS.productsList)
    revalidateTag(CACHE_TAGS.dashboardSummary)
    return NextResponse.json(
      {
        type: 'SALIDA',
        number: outflow.reference,
        lines: outflow.lines.map((l) => ({
          name: l.productName,
          text: `-${fmt(l.baseQty)} ${l.unit.toLowerCase()} · ahora hay ${fmt(l.newStock)}`,
        })),
      },
      { status: 201 }
    )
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
    if (message && /no encontrad|desactivado|cantidad|costo|Máximo|al menos|alcanza|motivo|requiere|decimales/i.test(message)) {
      return NextResponse.json({ error: message }, { status: 400 })
    }
    console.error('Error en POST /api/asistente/confirmar:', error)
    return NextResponse.json({ error: 'No se pudo guardar. Intenta de nuevo.' }, { status: 500 })
  }
}
