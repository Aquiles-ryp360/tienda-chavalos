import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { z } from 'zod'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { getErrorMessage, readJsonObject } from '@/lib/api-utils'
import { CACHE_TAGS } from '@/lib/cache-tags'
import * as entriesAPI from '@backend/API/entries'

export const dynamic = 'force-dynamic'

const CreateEntrySchema = z.object({
  supplierName: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1).max(50),
        presentationId: z.string().min(1).max(50).optional(),
        qty: z.number().positive().max(1_000_000),
        unitCost: z.number().min(0).max(9_999_999).optional(),
      })
    )
    .min(1)
    .max(100),
})

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
}

/** GET /api/entradas - historial de entradas */
export async function GET(request: NextRequest) {
  try {
    await requireCajeroOrAdmin()
    const { searchParams } = new URL(request.url)
    const limit = parseInt(searchParams.get('limit') || '30', 10)
    const offset = parseInt(searchParams.get('offset') || '0', 10)
    const result = await entriesAPI.listEntries({ limit, offset })
    return NextResponse.json({
      total: result.total,
      entries: result.entries.map(entriesAPI.serializeEntry),
    })
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    console.error('Error en GET /api/entradas:', error)
    return NextResponse.json({ error: 'Error al obtener entradas' }, { status: 500 })
  }
}

/** POST /api/entradas - registrar "llegó mercadería" */
export async function POST(request: NextRequest) {
  try {
    const user = await requireCajeroOrAdmin()
    const body = await readJsonObject(request)
    const parsed = CreateEntrySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Datos inválidos', details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      )
    }

    const entry = await entriesAPI.createEntry({
      userId: user.id,
      source: 'WEB',
      supplierName: parsed.data.supplierName || undefined,
      notes: parsed.data.notes || undefined,
      items: parsed.data.items,
    })

    revalidateTag(CACHE_TAGS.productsList)
    revalidateTag(CACHE_TAGS.dashboardSummary)

    return NextResponse.json(entriesAPI.serializeEntry(entry), { status: 201 })
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    if (
      message &&
      /no encontrad|desactivado|cantidad|costo|Máximo|al menos/i.test(message)
    ) {
      return NextResponse.json({ error: message }, { status: 400 })
    }
    console.error('Error en POST /api/entradas:', error)
    return NextResponse.json({ error: 'Error al registrar la entrada' }, { status: 500 })
  }
}
