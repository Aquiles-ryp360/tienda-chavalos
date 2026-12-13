import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { getErrorMessage, readJsonObject } from '@/lib/api-utils'
import { CACHE_TAGS } from '@/lib/cache-tags'
import { saveConfirmed } from '@backend/API/assistant-save'

export const dynamic = 'force-dynamic'

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
}

/**
 * POST /api/asistente/confirmar
 * Se llama solo cuando la persona tocó "Sí, guardar". La validación y el
 * guardado están en Backend/API/assistant-save.ts (los usa también el chat).
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireCajeroOrAdmin()
    const result = await saveConfirmed(await readJsonObject(request), user)
    if (result.touchedProducts) {
      revalidateTag(CACHE_TAGS.productsList)
      revalidateTag(CACHE_TAGS.dashboardSummary)
    }
    if (result.touchedSales) revalidateTag(CACHE_TAGS.salesList)
    return NextResponse.json(result.body, { status: result.status })
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    console.error('Error en POST /api/asistente/confirmar:', error)
    return NextResponse.json({ error: 'No se pudo guardar. Intenta de nuevo.' }, { status: 500 })
  }
}
