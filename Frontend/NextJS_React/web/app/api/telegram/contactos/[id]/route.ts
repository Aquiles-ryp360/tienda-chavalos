import { NextRequest, NextResponse } from 'next/server'
import { UserRole } from '@prisma/client'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { getErrorMessage } from '@/lib/api-utils'
import * as chat from '@backend/API/chat-assistant'

export const dynamic = 'force-dynamic'

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
}

/** DELETE /api/telegram/contactos/[id]: desconecta un chat (el propio, o cualquiera si es administrador) */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCajeroOrAdmin()
    const { id } = await params
    const isAdmin = user.role === UserRole.ADMIN || user.role === UserRole.SUPERADMIN
    const ok = await chat.disconnectContact(id, isAdmin ? undefined : user.id)
    if (!ok) return NextResponse.json({ error: 'No se encontró ese chat.' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    console.error('Error en DELETE /api/telegram/contactos:', error)
    return NextResponse.json({ error: 'No se pudo desconectar.' }, { status: 500 })
  }
}
