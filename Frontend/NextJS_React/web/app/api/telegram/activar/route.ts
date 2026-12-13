import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin } from '@/lib/auth-session'
import { getErrorMessage } from '@/lib/api-utils'
import { getBot, getWebhookInfo, telegramToken, tg, webhookSecret } from '@/lib/telegram'

export const dynamic = 'force-dynamic'

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
}

/**
 * POST /api/telegram/activar (solo SUPERADMIN)
 * Le dice a Telegram que mande los mensajes del bot a esta web. Se toca una vez
 * después de poner TELEGRAM_BOT_TOKEN en Vercel (y si cambia el dominio).
 */
export async function POST(request: NextRequest) {
  try {
    await requireSuperAdmin()
    if (!telegramToken()) {
      return NextResponse.json(
        { error: 'Falta TELEGRAM_BOT_TOKEN en Vercel. Agrégalo y vuelve a publicar.' },
        { status: 503 }
      )
    }
    const secret = webhookSecret()
    if (!secret) return NextResponse.json({ error: 'Falta SESSION_SECRET en el servidor.' }, { status: 503 })
    const bot = await getBot()
    if (!bot) return NextResponse.json({ error: 'Telegram no reconoce la clave del bot. Revísala.' }, { status: 400 })

    const origin = new URL(request.url).origin
    if (!origin.startsWith('https://')) {
      return NextResponse.json({ error: 'Actívalo desde la web publicada (https).' }, { status: 400 })
    }
    await tg('setWebhook', {
      url: `${origin}/api/telegram/webhook`,
      secret_token: secret,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: true,
      max_connections: 10,
    })
    await tg('setMyCommands', {
      commands: [
        { command: 'ayuda', description: 'Cómo usar el asistente' },
        { command: 'cancelar', description: 'Cancelar lo pendiente' },
      ],
    }).catch(() => undefined)
    return NextResponse.json({ bot, webhook: await getWebhookInfo() })
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    console.error('Error en POST /api/telegram/activar:', error)
    return NextResponse.json({ error: 'No se pudo activar el bot.' }, { status: 500 })
  }
}
