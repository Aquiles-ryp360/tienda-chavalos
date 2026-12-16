import { NextRequest, NextResponse, after } from 'next/server'
import { revalidateTag } from 'next/cache'
import { CACHE_TAGS } from '@/lib/cache-tags'
import { checkRateLimit } from '@/lib/rate-limit'
import { isValidSecret, sendReply, whileTyping, downloadFile, tg } from '@/lib/telegram'
import * as chat from '@backend/API/chat-assistant'
import type { SaveResult } from '@backend/API/assistant-save'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * POST /api/telegram/webhook
 * Telegram manda aquí cada mensaje al bot. Se responde 200 enseguida y el
 * mensaje se procesa después (la IA puede tardar unos segundos).
 * Solo chats privados conectados a un usuario de la tienda.
 */

interface TgUser {
  id: number
  first_name?: string
  last_name?: string
  username?: string
}
interface TgChat {
  id: number
  type: string
}
interface TgMessage {
  message_id: number
  chat: TgChat
  from?: TgUser
  text?: string
  voice?: { file_id: string; duration?: number; file_size?: number; mime_type?: string }
  audio?: { file_id: string; duration?: number; file_size?: number; mime_type?: string; file_name?: string }
}
interface TgCallback {
  id: string
  from: TgUser
  data?: string
  message?: { message_id: number; chat: TgChat }
}
interface TgUpdate {
  update_id: number
  message?: TgMessage
  callback_query?: TgCallback
}

const MAX_AUDIO_SECONDS = 180

function onSaved(result: SaveResult) {
  if (result.touchedProducts) {
    revalidateTag(CACHE_TAGS.productsList)
    revalidateTag(CACHE_TAGS.dashboardSummary)
  }
  if (result.touchedSales) revalidateTag(CACHE_TAGS.salesList)
}

function nameOf(u?: TgUser) {
  if (!u) return null
  return [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || null
}

async function handleMessage(msg: TgMessage) {
  if (msg.chat.type !== 'private') return
  const chatId = msg.chat.id
  const externalId = String(chatId)
  const text = msg.text?.trim() ?? ''

  // /start CODIGO: conectar este chat con un usuario
  const start = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/)
  if (start) {
    if (start[1]) {
      const name = await chat.redeemLinkCode(start[1], 'TELEGRAM', externalId, nameOf(msg.from))
      if (name) {
        await sendReply(chatId, { text: `¡Listo, ${name}! Este chat ya está conectado a la tienda.\n\n${chat.HELP_TEXT}` })
      } else {
        await sendReply(chatId, {
          text: 'Ese enlace ya se usó o venció. Pide uno nuevo en la web, en Asistente → Telegram.',
        })
      }
      return
    }
    const known = await chat.findContact('TELEGRAM', externalId)
    await sendReply(chatId, {
      text: known
        ? `Hola, ${known.user.fullName}.\n\n${chat.HELP_TEXT}`
        : 'Hola. Este chat todavía no está conectado a la tienda. Ábrelo con el enlace de la web (Asistente → Telegram).',
    })
    return
  }

  const contact = await chat.findContact('TELEGRAM', externalId)
  if (!contact) {
    await sendReply(chatId, {
      text: 'Este chat no está conectado a la tienda. Ábrelo con el enlace de la web (Asistente → Telegram).',
    })
    return
  }

  if (!checkRateLimit(`telegram:${contact.user.id}`, 40)) {
    await sendReply(chatId, { text: 'Muchos mensajes seguidos. Espera unos minutos y vuelve a intentar.' })
    return
  }

  if (/^\/(cancelar|cancel)\b/i.test(text)) {
    await chat.cancelDraft(contact.id)
    await sendReply(chatId, { text: 'Listo, empecemos de nuevo. No guardé nada pendiente.' })
    return
  }
  if (/^\/(ayuda|help)\b/i.test(text)) {
    await sendReply(chatId, { text: chat.HELP_TEXT })
    return
  }

  const media = msg.voice ?? msg.audio
  if (media) {
    if ((media.duration ?? 0) > MAX_AUDIO_SECONDS) {
      await sendReply(chatId, { text: 'El audio es muy largo. Mándalo en partes de menos de 3 minutos.' })
      return
    }
    const reply = await whileTyping(chatId, async () => {
      const { blob, path } = await downloadFile(media.file_id)
      const ext = path.split('.').pop()?.toLowerCase() || 'ogg'
      // Telegram guarda las notas de voz como .oga (ogg/opus): Whisper la acepta como .ogg
      const filename = `audio.${ext === 'oga' ? 'ogg' : ext}`
      return chat.handleAudio(contact, blob, filename, { onSaved })
    })
    await answer(chatId, contact.id, reply)
    return
  }

  if (!text) {
    await sendReply(chatId, { text: 'Por ahora entiendo textos y notas de voz.' })
    return
  }
  const reply = await whileTyping(chatId, () => chat.handleText(contact, text, { onSaved }))
  await answer(chatId, contact.id, reply)
}

/**
 * Manda la respuesta del asistente y quita los botones del mensaje anterior
 * que todavía los tenía, para que solo se pueda tocar lo último.
 */
async function answer(chatId: number, contactId: string, reply: Awaited<ReturnType<typeof chat.handleText>>) {
  const id = await sendReply(chatId, reply)
  const old = await chat.swapButtonsMessage(contactId, id).catch(() => null)
  if (old && old !== id) {
    await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: old, reply_markup: { inline_keyboard: [] } }).catch(
      () => undefined
    )
  }
}

async function handleCallback(cb: TgCallback) {
  await tg('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => undefined)
  const msg = cb.message
  if (!msg || msg.chat.type !== 'private' || !cb.data) return
  const chatId = msg.chat.id
  // Quitar los botones del mensaje tocado para que no se toquen dos veces
  await tg('editMessageReplyMarkup', {
    chat_id: chatId,
    message_id: msg.message_id,
    reply_markup: { inline_keyboard: [] },
  }).catch(() => undefined)
  const contact = await chat.findContact('TELEGRAM', String(chatId))
  if (!contact) return
  const data = cb.data
  const reply = await whileTyping(chatId, () => chat.handleButton(contact, data, { onSaved }))
  await answer(chatId, contact.id, reply)
}

export async function POST(request: NextRequest) {
  if (!isValidSecret(request.headers.get('x-telegram-bot-api-secret-token'))) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }
  const update = (await request.json().catch(() => null)) as TgUpdate | null
  if (!update) return NextResponse.json({ ok: true })

  after(async () => {
    const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id
    try {
      if (update.message) await handleMessage(update.message)
      else if (update.callback_query) await handleCallback(update.callback_query)
    } catch (error) {
      console.error('[telegram] Error procesando el mensaje:', error)
      if (chatId) {
        await sendReply(chatId, { text: 'Tuve un problema con ese mensaje. Intenta de nuevo en un momento.' }).catch(
          () => undefined
        )
      }
    }
  })
  return NextResponse.json({ ok: true })
}
