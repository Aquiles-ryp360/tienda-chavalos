import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { requireAdmin } from '@/lib/auth-session'
import { getErrorMessage, parseNonEmptyString, readJsonObject } from '@/lib/api-utils'
import { CACHE_TAGS } from '@/lib/cache-tags'
import * as entriesAPI from '@backend/API/entries'

export const dynamic = 'force-dynamic'

/** POST /api/entradas/:id/anular - anula una entrada con un ajuste inverso (solo admin) */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireAdmin()
    const { id } = await params
    const body = await readJsonObject(request).catch(() => ({}))
    const reason = parseNonEmptyString((body as Record<string, unknown>).reason)?.slice(0, 300)

    const entry = await entriesAPI.voidEntry({ entryId: id, userId: user.id, reason })

    revalidateTag(CACHE_TAGS.productsList)
    revalidateTag(CACHE_TAGS.dashboardSummary)

    return NextResponse.json(entriesAPI.serializeEntry(entry))
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    if (message === 'No autenticado') return NextResponse.json({ error: message }, { status: 401 })
    if (message?.startsWith('Requiere rol')) return NextResponse.json({ error: message }, { status: 403 })
    if (message === 'Entrada no encontrada') return NextResponse.json({ error: message }, { status: 404 })
    if (message === 'La entrada ya está anulada') return NextResponse.json({ error: message }, { status: 409 })
    console.error('Error en POST /api/entradas/[id]/anular:', error)
    return NextResponse.json({ error: 'Error al anular la entrada' }, { status: 500 })
  }
}
