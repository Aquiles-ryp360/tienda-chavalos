import 'server-only'
import { createHmac, timingSafeEqual } from 'crypto'
import { richToHtml, type ChatFile, type ChatReply } from '@backend/API/chat-flow'

/**
 * Bot de Telegram del asistente. Solo necesita TELEGRAM_BOT_TOKEN (de
 * @BotFather). El secreto del webhook se deriva del token y de SESSION_SECRET,
 * salvo que se defina TELEGRAM_WEBHOOK_SECRET.
 */

const API = 'https://api.telegram.org'

export function telegramToken(): string | null {
  return process.env.TELEGRAM_BOT_TOKEN?.trim() || null
}

export function webhookSecret(): string | null {
  const explicit = process.env.TELEGRAM_WEBHOOK_SECRET?.trim()
  if (explicit) return explicit
  const token = telegramToken()
  const session = process.env.SESSION_SECRET
  if (!token || !session) return null
  // Telegram acepta A-Z a-z 0-9 _ - (hex sirve)
  return createHmac('sha256', session).update(`telegram-webhook:${token}`).digest('hex')
}

export function isValidSecret(header: string | null): boolean {
  const expected = webhookSecret()
  if (!expected || !header) return false
  const a = Buffer.from(header)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export class TelegramError extends Error {}

/** Llama a la API de Telegram con JSON, o con FormData cuando lleva un archivo */
export async function tg<T = unknown>(method: string, body: Record<string, unknown> | FormData = {}): Promise<T> {
  const token = telegramToken()
  if (!token) throw new TelegramError('Falta TELEGRAM_BOT_TOKEN')
  const isForm = body instanceof FormData
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: 'POST',
    ...(isForm ? {} : { headers: { 'Content-Type': 'application/json' } }),
    body: isForm ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(isForm ? 40_000 : 20_000),
  })
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string }
  if (!data.ok) throw new TelegramError(`Telegram ${method}: ${data.description ?? res.status}`)
  return data.result as T
}

const MAX_TEXT = 4000

function keyboard(reply: ChatReply) {
  return reply.buttons?.length
    ? {
        reply_markup: {
          inline_keyboard: reply.buttons.map((row) =>
            row.map((b) => ({ text: b.label.slice(0, 60), callback_data: b.data.slice(0, 64) }))
          ),
        },
      }
    : {}
}

/**
 * Respuestas a consultas: primero como mensaje enriquecido (Telegram dibuja la
 * tabla de verdad). Si Telegram no lo acepta, la tabla va en letra de ancho
 * fijo; y si eso también falla, el texto normal de siempre.
 */
type Sent = { message_id: number }

/** Devuelve el id del mensaje enviado, o null si no se pudo como tabla */
async function sendRich(chatId: number | string, reply: ChatReply): Promise<number | null> {
  if (!reply.rich || reply.rich.length > 30_000) return null
  try {
    const sent = await tg<Sent>('sendRichMessage', { chat_id: chatId, rich_message: { markdown: reply.rich }, ...keyboard(reply) })
    console.info('[telegram] consulta enviada como tabla')
    return sent.message_id
  } catch (error) {
    console.warn('[telegram] sin tabla enriquecida, uso letra de ancho fijo:', error instanceof Error ? error.message : error)
  }
  const html = richToHtml(reply.rich)
  if (html.length > MAX_TEXT) return null
  try {
    const sent = await tg<Sent>('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...keyboard(reply) })
    return sent.message_id
  } catch (error) {
    console.warn('[telegram] HTML rechazado, mando texto normal:', error instanceof Error ? error.message : error)
    return null
  }
}

/** Manda un archivo (la boleta en PDF) para descargar */
export async function sendDocument(chatId: number | string, file: ChatFile) {
  const form = new FormData()
  form.set('chat_id', String(chatId))
  if (file.caption) form.set('caption', file.caption.slice(0, 1000))
  form.set('document', new Blob([file.bytes.slice()], { type: 'application/pdf' }), file.name)
  await tg('sendDocument', form)
}

/**
 * Manda la respuesta del asistente (texto y después los archivos, si hay).
 * Devuelve el id del mensaje que lleva botones, o null si no lleva.
 */
export async function sendReply(chatId: number | string, reply: ChatReply): Promise<number | null> {
  const id = await sendText(chatId, reply)
  for (const file of reply.files ?? []) {
    try {
      await sendDocument(chatId, file)
    } catch (error) {
      console.error('[telegram] No se pudo mandar el archivo:', error)
      await tg('sendMessage', { chat_id: chatId, text: `⚠️ No pude mandar ${file.name}. Descárgala desde Ventas en la web.` }).catch(() => undefined)
    }
  }
  return reply.buttons?.length ? id : null
}

/** El texto (en partes si es muy largo; los botones van en la última) */
async function sendText(chatId: number | string, reply: ChatReply): Promise<number> {
  const rich = await sendRich(chatId, reply)
  if (rich !== null) return rich
  const chunks: string[] = []
  let rest = reply.text || '…'
  while (rest.length > MAX_TEXT) {
    const cutAt = rest.lastIndexOf('\n', MAX_TEXT) > 1000 ? rest.lastIndexOf('\n', MAX_TEXT) : MAX_TEXT
    chunks.push(rest.slice(0, cutAt))
    rest = rest.slice(cutAt).trimStart()
  }
  chunks.push(rest)
  let id = 0
  for (let i = 0; i < chunks.length; i++) {
    const last = i === chunks.length - 1
    const sent = await tg<Sent>('sendMessage', {
      chat_id: chatId,
      text: chunks[i],
      link_preview_options: { is_disabled: true },
      ...(last ? keyboard(reply) : {}),
    })
    id = sent.message_id
  }
  return id
}

export async function typing(chatId: number | string, action: 'typing' | 'record_voice' = 'typing') {
  await tg('sendChatAction', { chat_id: chatId, action }).catch(() => undefined)
}

/**
 * Muestra "escribiendo…" mientras corre el trabajo. Telegram lo borra a los
 * 5 segundos, así que se repite cada 4 hasta que haya respuesta.
 */
export async function whileTyping<T>(chatId: number | string, work: () => Promise<T>): Promise<T> {
  void typing(chatId)
  const timer = setInterval(() => void typing(chatId), 4000)
  try {
    return await work()
  } finally {
    clearInterval(timer)
  }
}

/** Descarga un archivo (nota de voz). Telegram deja bajar hasta 20 MB. */
export async function downloadFile(fileId: string): Promise<{ blob: Blob; path: string }> {
  const file = await tg<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId })
  if (!file.file_path) throw new TelegramError('Telegram no dio la ruta del archivo')
  const res = await fetch(`${API}/file/bot${telegramToken()}/${file.file_path}`, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new TelegramError(`No se pudo bajar el audio (${res.status})`)
  return { blob: await res.blob(), path: file.file_path }
}

export interface BotInfo {
  username: string
  firstName: string
}

export async function getBot(): Promise<BotInfo | null> {
  if (!telegramToken()) return null
  try {
    const me = await tg<{ username?: string; first_name?: string }>('getMe')
    return me.username ? { username: me.username, firstName: me.first_name ?? me.username } : null
  } catch {
    return null
  }
}

export interface WebhookInfo {
  url: string
  pendingUpdates: number
  lastError: string | null
  lastErrorAt: string | null
}

export async function getWebhookInfo(): Promise<WebhookInfo | null> {
  if (!telegramToken()) return null
  try {
    const w = await tg<{ url?: string; pending_update_count?: number; last_error_message?: string; last_error_date?: number }>(
      'getWebhookInfo'
    )
    return {
      url: w.url ?? '',
      pendingUpdates: w.pending_update_count ?? 0,
      lastError: w.last_error_message ?? null,
      lastErrorAt: w.last_error_date ? new Date(w.last_error_date * 1000).toISOString() : null,
    }
  } catch {
    return null
  }
}
