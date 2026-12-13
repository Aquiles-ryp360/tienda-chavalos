import { NextRequest, NextResponse } from 'next/server'
import { UserRole } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { getErrorMessage } from '@/lib/api-utils'
import { getBot } from '@/lib/telegram'
import * as chat from '@backend/API/chat-assistant'

export const dynamic = 'force-dynamic'

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
}

/**
 * POST /api/telegram/vincular  { userId? }
 * Crea un enlace de un solo uso (vence en 15 minutos) que conecta un chat de
 * Telegram con un usuario. Cada persona puede pedir el suyo; un administrador
 * puede pedirlo para otra persona de la tienda (y mandárselo).
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireCajeroOrAdmin()
    const body = (await request.json().catch(() => ({}))) as { userId?: unknown }
    const isAdmin = user.role === UserRole.ADMIN || user.role === UserRole.SUPERADMIN
    let targetId = user.id
    if (typeof body.userId === 'string' && body.userId && body.userId !== user.id) {
      if (!isAdmin) return NextResponse.json({ error: 'Solo un administrador puede conectar a otra persona.' }, { status: 403 })
      targetId = body.userId
    }
    const target = await prisma.user.findUnique({ where: { id: targetId }, select: { fullName: true, isActive: true } })
    if (!target || !target.isActive) return NextResponse.json({ error: 'Ese usuario no existe o está desactivado.' }, { status: 400 })

    const bot = await getBot()
    if (!bot) {
      return NextResponse.json(
        { error: 'El bot de Telegram todavía no está configurado (falta TELEGRAM_BOT_TOKEN).' },
        { status: 503 }
      )
    }
    const { code, expiresAt } = await chat.createLinkCode(targetId, 'TELEGRAM')
    return NextResponse.json({
      url: `https://t.me/${bot.username}?start=${code}`,
      bot: bot.username,
      userName: target.fullName,
      expiresAt: expiresAt.toISOString(),
    })
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    console.error('Error en POST /api/telegram/vincular:', error)
    return NextResponse.json({ error: 'No se pudo crear el enlace.' }, { status: 500 })
  }
}
