import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth-session'
import { getErrorMessage, readJsonObject } from '@/lib/api-utils'
import * as actions from '@backend/API/assistant-actions'

export const dynamic = 'force-dynamic'

/** PATCH /api/asistente/observaciones/[id]  { status: 'REVISADA' | 'PENDIENTE' } (solo administradores) */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin()
    const { id } = await params
    const body = await readJsonObject(request)
    const status = body.status === 'PENDIENTE' ? 'PENDIENTE' : body.status === 'REVISADA' ? 'REVISADA' : null
    if (!status) return NextResponse.json({ error: 'Estado inválido' }, { status: 400 })
    await actions.setNoteStatus(id, status)
    return NextResponse.json({ ok: true })
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    if (message === 'No autenticado') return NextResponse.json({ error: message }, { status: 401 })
    if (message?.startsWith('Requiere rol')) return NextResponse.json({ error: message }, { status: 403 })
    if (message === 'Observación no encontrada') return NextResponse.json({ error: message }, { status: 404 })
    console.error('Error en PATCH /api/asistente/observaciones/[id]:', error)
    return NextResponse.json({ error: 'No se pudo actualizar' }, { status: 500 })
  }
}
