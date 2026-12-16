import { NextRequest, NextResponse } from 'next/server'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { getErrorMessage } from '@/lib/api-utils'
import { checkRateLimit } from '@/lib/rate-limit'
import * as assistant from '@backend/API/assistant'
import { findReceipts } from '@backend/API/receipts'
import { resolveProposalExtras } from '@backend/API/catalog-tools'
import { receiptListReply } from '@backend/API/chat-flow'
import { isAdminRole } from '@backend/API/roles'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_TEXT = 2000

function authStatus(message?: string) {
  if (message === 'No autenticado') return 401
  if (message?.startsWith('Requiere rol')) return 403
  return null
}

/**
 * POST /api/asistente/interpretar
 * - multipart/form-data con el campo "audio" (grabación del micrófono), o
 * - JSON { text } con lo que escribió.
 * Devuelve lo que entendió y una propuesta. NO guarda nada.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireCajeroOrAdmin()

    if (!checkRateLimit(`asistente:${user.id}`, 40)) {
      return NextResponse.json(
        { error: 'Muchos mensajes seguidos. Espera unos minutos y vuelve a intentar.' },
        { status: 429 }
      )
    }

    if (!assistant.hasGroqKey()) {
      return NextResponse.json(
        {
          error: 'Falta la clave de Groq. Agrégala en Vercel como GROQ_API_KEY y vuelve a publicar.',
          code: 'NO_KEY',
        },
        { status: 503 }
      )
    }

    const catalog = await assistant.loadCatalog()
    if (catalog.length === 0) {
      return NextResponse.json({ error: 'No hay productos activos en el catálogo.' }, { status: 400 })
    }

    let text = ''
    let rawHistory: unknown = []
    const contentType = request.headers.get('content-type') || ''
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData()
      const audio = form.get('audio')
      if (!(audio instanceof Blob)) {
        return NextResponse.json({ error: 'No llegó el audio.' }, { status: 400 })
      }
      const name = audio instanceof File && audio.name ? audio.name : 'audio.webm'
      const h = form.get('history')
      if (typeof h === 'string') {
        try {
          rawHistory = JSON.parse(h)
        } catch {
          rawHistory = []
        }
      }
      text = await assistant.transcribeAudio(audio, name, catalog)
    } else {
      const body = (await request.json().catch(() => ({}))) as { text?: unknown; history?: unknown }
      text = typeof body.text === 'string' ? body.text.trim() : ''
      rawHistory = body.history ?? []
      if (!text) return NextResponse.json({ error: 'Escribe o graba lo que pasó.' }, { status: 400 })
    }

    if (text.length > MAX_TEXT) {
      return NextResponse.json({ error: 'El mensaje es muy largo. Divídelo en partes.' }, { status: 400 })
    }

    // Conversación previa (desde el último guardado): lo que escribió y el resumen de lo pendiente
    const history: assistant.ChatTurn[] = (Array.isArray(rawHistory) ? rawHistory : [])
      .filter(
        (t): t is { role: 'user' | 'assistant'; content: string } =>
          typeof t === 'object' &&
          t !== null &&
          ((t as { role?: unknown }).role === 'user' || (t as { role?: unknown }).role === 'assistant') &&
          typeof (t as { content?: unknown }).content === 'string'
      )
      .slice(-12)
      .map((t) => ({ role: t.role, content: t.content.slice(0, 3000) }))

    const ai = await assistant.interpretText(text, catalog, history)
    const canManage = isAdminRole(user.role)
    const proposal = assistant.buildProposal(ai, catalog, canManage, text)
    const warnings = await resolveProposalExtras(proposal, catalog, user)
    if (warnings.length) proposal.answer = [...warnings.map((w) => `⚠️ ${w}`), proposal.answer].filter(Boolean).join('\n\n')

    // Boletas ya hechas: aquí se listan; el PDF y los cambios de datos van en Ventas (o por Telegram)
    if (proposal.receiptSearch) {
      const rows = await findReceipts(proposal.receiptSearch, user)
      proposal.answer = receiptListReply(rows, proposal.receiptSearch.format, 'Ábrelas en Ventas para descargar el PDF.').text
    }
    if (proposal.receiptEdits?.length) {
      proposal.receiptEdits = []
      proposal.answer = 'Los datos de una boleta ya hecha se cambian en Ventas (abre la venta y toca Editar), o pídemelo por Telegram.'
      proposal.keepPending ||= !proposal.movements.length && !proposal.priceChanges.length
    }

    return NextResponse.json({ transcript: text, proposal })
  } catch (error: unknown) {
    if (error instanceof assistant.AssistantError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    const message = getErrorMessage(error)
    const status = authStatus(message)
    if (status) return NextResponse.json({ error: message }, { status })
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return NextResponse.json({ error: 'La IA tardó mucho. Intenta de nuevo.' }, { status: 504 })
    }
    console.error('Error en POST /api/asistente/interpretar:', error)
    return NextResponse.json({ error: 'No se pudo procesar el mensaje' }, { status: 500 })
  }
}
