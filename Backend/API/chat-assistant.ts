import { randomBytes } from 'crypto'
import { prisma } from '@web/lib/prisma'
import { Prisma, UserRole } from '@web/lib/db'
import * as assistant from './assistant'
import { saveConfirmed, type SaveResult } from './assistant-save'
import { resolveProposalExtras } from './catalog-tools'
import { findReceipts, receiptPdf, resolveReceiptEdits } from './receipts'
import type { ReceiptFormat } from './receipt-fields'
import {
  answerAwaiting,
  applyButton,
  buildPayload,
  conversationReply,
  dropProposal,
  emptyState,
  evaluate,
  historyForAi,
  isNo,
  linkExpiresAt,
  linkNeverExpires,
  isYes,
  loadProposal,
  pruneTalk,
  rememberDropped,
  rememberReply,
  rememberUserText,
  replyFor,
  savedText,
  type ChatFile,
  type ChatReply,
  type ChatState,
  mdEscape,
  parseReceiptButton,
  prependReply,
  receiptListReply,
  receiptsToSend,
} from './chat-flow'

export { linkNeverExpires }

/**
 * Conversación del asistente por chat, con la base de datos. El canal
 * (Telegram, WhatsApp) solo traduce mensajes, audios y botones a estas
 * funciones y manda la respuesta. Lo que se guarda pasa por el mismo
 * saveConfirmed() que la pantalla /asistente, con el usuario conectado al chat.
 */

export type ChatChannel = 'TELEGRAM' | 'WHATSAPP'

const DRAFT_MINUTES = 30

export interface ChatUser {
  id: string
  role: UserRole
  fullName: string
}

export interface ContactWithUser {
  id: string
  channel: string
  externalId: string
  user: ChatUser & { isActive: boolean }
}

// ── Conectar un chat con un usuario ─────────────────────────────────────────

export async function createLinkCode(userId: string, channel: ChatChannel, opts: { forOther?: boolean } = {}) {
  // 12 bytes → 16 caracteres [A-Za-z0-9_-]: sirve en el enlace de Telegram
  const code = randomBytes(12).toString('base64url')
  const expiresAt = linkExpiresAt(Boolean(opts.forOther))
  await prisma.chatLinkCode.create({ data: { code, userId, channel, expiresAt } })
  return { code, expiresAt }
}

/** Enlaces que todavía nadie usó y siguen sirviendo (para verlos y anularlos) */
export async function listPendingLinks(channel: ChatChannel) {
  const rows = await prisma.chatLinkCode.findMany({
    where: { channel, usedAt: null, expiresAt: { gt: new Date() } },
    include: { user: { select: { fullName: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })
  return rows.map((r) => ({
    code: r.code,
    userName: r.user.fullName,
    createdAt: r.createdAt.toISOString(),
    expiresAt: linkNeverExpires(r.expiresAt) ? null : r.expiresAt.toISOString(),
  }))
}

/** Anula un enlace sin usar (lo deja vencido). Devuelve false si ya se usó o no existe. */
export async function revokeLinkCode(code: string, channel: ChatChannel) {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(code)) return false
  const r = await prisma.chatLinkCode.updateMany({
    where: { code, channel, usedAt: null, expiresAt: { gt: new Date() } },
    data: { expiresAt: new Date() },
  })
  return r.count === 1
}

/** Usa el código (una sola vez) y conecta el chat. Devuelve el nombre del usuario o null. */
export async function redeemLinkCode(
  code: string,
  channel: ChatChannel,
  externalId: string,
  displayName: string | null
): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(code)) return null
  return prisma.$transaction(async (tx) => {
    const used = await tx.chatLinkCode.updateMany({
      where: { code, channel, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    })
    if (used.count !== 1) return null
    const link = await tx.chatLinkCode.findUnique({ where: { code }, include: { user: true } })
    if (!link || !link.user.isActive) return null
    await tx.chatContact.upsert({
      where: { channel_externalId: { channel, externalId } },
      create: { channel, externalId, userId: link.userId, displayName: displayName?.slice(0, 100) ?? null },
      update: { userId: link.userId, isActive: true, displayName: displayName?.slice(0, 100) ?? null },
    })
    // Un chat nuevo empieza sin nada pendiente
    await tx.chatDraft.deleteMany({ where: { contact: { channel, externalId } } })
    return link.user.fullName
  })
}

export async function findContact(channel: ChatChannel, externalId: string): Promise<ContactWithUser | null> {
  const c = await prisma.chatContact.findUnique({
    where: { channel_externalId: { channel, externalId } },
    include: { user: { select: { id: true, role: true, fullName: true, isActive: true } } },
  })
  if (!c || !c.isActive || !c.user.isActive) return null
  prisma.chatContact.update({ where: { id: c.id }, data: { lastSeenAt: new Date() } }).catch(() => undefined)
  return c
}

export async function listContacts(userId?: string) {
  const rows = await prisma.chatContact.findMany({
    where: { isActive: true, ...(userId ? { userId } : {}) },
    include: { user: { select: { fullName: true } } },
    orderBy: { createdAt: 'desc' },
  })
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel,
    displayName: r.displayName,
    userId: r.userId,
    userName: r.user.fullName,
    createdAt: r.createdAt.toISOString(),
    lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
  }))
}

export async function disconnectContact(id: string, onlyUserId?: string) {
  const r = await prisma.chatContact.updateMany({
    where: { id, ...(onlyUserId ? { userId: onlyUserId } : {}) },
    data: { isActive: false },
  })
  if (r.count) await prisma.chatDraft.deleteMany({ where: { contactId: id } })
  return r.count > 0
}

// ── Borrador por chat ───────────────────────────────────────────────────────

interface Draft {
  state: ChatState
  updatedAt: Date | null
}

async function loadDraft(contactId: string): Promise<Draft> {
  const row = await prisma.chatDraft.findUnique({ where: { contactId } })
  if (!row || row.expiresAt < new Date()) return { state: emptyState(), updatedAt: null }
  return { state: { ...emptyState(), ...(row.state as unknown as ChatState) }, updatedAt: row.updatedAt }
}

async function saveDraft(contactId: string, state: ChatState) {
  const data = {
    state: state as unknown as Prisma.InputJsonValue,
    expiresAt: new Date(Date.now() + DRAFT_MINUTES * 60_000),
  }
  await prisma.chatDraft.upsert({ where: { contactId }, create: { contactId, ...data }, update: data })
}

async function clearDraft(contactId: string) {
  await prisma.chatDraft.deleteMany({ where: { contactId } })
}

/** Toma el borrador para guardarlo; si otro mensaje ya lo tomó (doble toque), devuelve false */
async function claimDraft(contactId: string, updatedAt: Date | null) {
  if (!updatedAt) return false
  const r = await prisma.chatDraft.deleteMany({ where: { contactId, updatedAt } })
  return r.count === 1
}

// ── Mensajes ────────────────────────────────────────────────────────────────

const isAdminRole = (role: UserRole) => role === UserRole.ADMIN || role === UserRole.SUPERADMIN

export const HELP_TEXT =
  'Cuéntame en un mensaje o un audio lo que pasó en la tienda, por ejemplo:\n' +
  '• “Llegaron 10 bolsas de cemento Yura a 26 soles”\n' +
  '• “Vendí 2 palas truper, pagó con Yape”\n' +
  '• “¿A cuánto está el codo de 4?”\n' +
  '• “Boleta a nombre de Juan para la I.E. San Juan Bosco, 3 bolsas de cemento”\n' +
  '• “Busca las boletas de ayer”\n' +
  'Te muestro lo que voy a guardar y solo lo guardo cuando me dices “sí”.\n' +
  'Escribe /cancelar para empezar de nuevo.'

export interface SaveHooks {
  /** Para que la ruta refresque las listas en caché después de guardar */
  onSaved?: (result: SaveResult) => void
}

/** Guarda el borrador si queda algo pendiente o una charla reciente; si no, lo borra */
async function persist(contactId: string, state: ChatState, isAdmin: boolean, existed: boolean) {
  if (evaluate(state, isAdmin).hasContent || state.history.length || state.dropped) await saveDraft(contactId, state)
  else if (existed) await clearDraft(contactId)
}

// ── Boletas en PDF ──────────────────────────────────────────────────────────

/** Arma los PDF de las boletas; si alguna falla, lo dice en el texto */
async function receiptFiles(
  contact: ContactWithUser,
  list: Array<{ saleId: string; format: ReceiptFormat }>
): Promise<{ files: ChatFile[]; failed: number }> {
  const files: ChatFile[] = []
  let failed = 0
  for (const r of list.slice(0, 5)) {
    try {
      const pdf = await receiptPdf(r.saleId, contact.user, r.format)
      files.push({ name: pdf.fileName, bytes: pdf.bytes, caption: `🧾 Boleta ${pdf.saleNumber}` })
    } catch (error) {
      console.error('[chat] No se pudo armar la boleta:', error)
      failed++
    }
  }
  return { files, failed }
}

async function withReceipts(
  contact: ContactWithUser,
  reply: ChatReply,
  list: Array<{ saleId: string; format: ReceiptFormat }>
): Promise<ChatReply> {
  if (!list.length) return reply
  const { files, failed } = await receiptFiles(contact, list)
  if (files.length) reply.files = files
  if (failed) reply.text += `\n⚠️ No pude armar ${failed === 1 ? 'una boleta' : `${failed} boletas`}. Descárgala desde Ventas en la web.`
  return reply
}

/** Busca boletas ya hechas. Si pidió una sola (por número o la última), manda su PDF de frente. */
async function receiptSearchReply(contact: ContactWithUser, search: NonNullable<assistant.Proposal['receiptSearch']>): Promise<ChatReply> {
  const rows = await findReceipts(search, contact.user)
  const direct = rows.length === 1 && (search.last || Boolean(search.number))
  if (!direct) return receiptListReply(rows, search.format)
  const r = rows[0]
  return withReceipts(contact, { text: `🧾 Boleta ${r.saleNumber}${r.customerName ? ` de ${r.customerName}` : ''}.` }, [
    { saleId: r.id, format: search.format },
  ])
}

async function doSave(contact: ContactWithUser, draft: Draft, hooks: SaveHooks): Promise<ChatReply> {
  const isAdmin = isAdminRole(contact.user.role)
  if (!evaluate(draft.state, isAdmin).ready) return replyFor(draft.state, isAdmin)
  if (!(await claimDraft(contact.id, draft.updatedAt))) {
    return { text: 'Eso ya se guardó o se canceló. Cuéntame lo siguiente cuando quieras.' }
  }
  const result = await saveConfirmed(buildPayload(draft.state), contact.user)
  hooks.onSaved?.(result)
  if (result.status === 201 || result.status === 207) {
    const text = savedText({ ...result.body, skipped: draft.state.proposal?.skipped })
    const toSend = receiptsToSend(draft.state.proposal!, result.body)
    // Lo guardado se suelta, pero la charla sigue (para preguntas como "¿y cuánto quedó?")
    const s = draft.state
    dropProposal(s)
    if (result.body.movements?.length) s.dropped = undefined
    rememberReply(s, text)
    await saveDraft(contact.id, s).catch(() => undefined)
    return withReceipts(contact, { text }, toSend)
  }
  // No se guardó nada: se devuelve el borrador para corregir
  await saveDraft(contact.id, draft.state)
  const again = replyFor(draft.state, isAdmin)
  return {
    text: `⚠️ No se guardó: ${result.body.error ?? 'error inesperado'}\n\nCorrígelo con un mensaje o cancela.`,
    buttons: again.buttons,
  }
}

const CANCELLED_TEXT = 'Listo, no guardé nada. Cuéntame otra cosa cuando quieras.'

function friendlyError(error: unknown): string {
  if (error instanceof assistant.AssistantError) return error.message
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'La IA tardó mucho. Intenta de nuevo.'
  }
  console.error('[chat] Error del asistente:', error)
  return 'No pude procesar el mensaje. Intenta de nuevo en un momento.'
}

/** Un mensaje de texto (o un audio ya transcrito) */
export async function handleText(
  contact: ContactWithUser,
  text: string,
  opts: SaveHooks & { fromAudio?: boolean } = {}
): Promise<ChatReply> {
  const isAdmin = isAdminRole(contact.user.role)
  const clean = text.trim().slice(0, 2000)
  if (!clean) return { text: HELP_TEXT }
  const draft = await loadDraft(contact.id)
  const s = draft.state
  pruneTalk(s)

  if (s.proposal && isNo(clean)) {
    rememberDropped(s, isAdmin)
    dropProposal(s)
    rememberUserText(s, clean)
    rememberReply(s, CANCELLED_TEXT)
    await persist(contact.id, s, isAdmin, Boolean(draft.updatedAt))
    return { text: CANCELLED_TEXT }
  }
  if (s.proposal && isYes(clean)) return doSave(contact, draft, opts)

  // Respuesta corta a lo que pregunté (cuánto trae la caja, el precio, el motivo)
  if (answerAwaiting(s, clean)) {
    s.userTexts.push(clean.slice(0, 200))
    const reply = replyFor(s, isAdmin)
    await saveDraft(contact.id, s)
    return reply
  }

  // Todo lo demás lo interpreta la IA, con la charla reciente y lo pendiente
  try {
    if (!assistant.hasGroqKey()) return { text: 'Falta la clave de la IA en el servidor. Avísale al administrador.' }
    const catalog = await assistant.loadCatalog()
    if (!catalog.length) return { text: 'No hay productos activos en el catálogo.' }
    const ai = await assistant.interpretText(clean, catalog, historyForAi(s))
    const proposal = assistant.buildProposal(ai, catalog, isAdmin, clean)
    rememberUserText(s, clean)
    const editWarnings = proposal.receiptEdits?.length ? await resolveReceiptEdits(proposal.receiptEdits, contact.user) : []
    editWarnings.push(...(await resolveProposalExtras(proposal, catalog, contact.user)))
    if (proposal.keepPending && editWarnings.length) {
      const warn = editWarnings.map((w) => `⚠️ ${w}`).join('\n')
      proposal.answerRich = proposal.answer ? `${mdEscape(warn)}\n\n${proposal.answerRich ?? mdEscape(proposal.answer)}` : null
      proposal.answer = proposal.answer ? `${warn}\n\n${proposal.answer}` : warn
    }
    if (proposal.receiptEdits) proposal.receiptEdits = proposal.receiptEdits.filter((e) => e.sale)
    let reply: ChatReply
    if (proposal.receiptSearch && proposal.keepPending) {
      // Buscar boletas: se responde y lo pendiente queda igual
      reply = await receiptSearchReply(contact, proposal.receiptSearch)
      const pending = conversationReply(s, { ...proposal, answer: null, lookups: [] }, isAdmin)
      if (pending.buttons) {
        reply.text += `\n\n${pending.text.replace(/^No guardé nada[^\n]*\n\n/, '')}`
        reply.buttons = [...(reply.buttons ?? []), ...pending.buttons]
      }
    } else if (proposal.keepPending) {
      // Pregunta o charla: se responde y lo pendiente queda igual
      reply = conversationReply(s, proposal, isAdmin)
    } else {
      if (!s.proposal) s.userTexts = []
      s.userTexts.push(clean.slice(0, 1000))
      const warnings = [...editWarnings, ...loadProposal(s, proposal, isAdmin)]
      reply = replyFor(s, isAdmin, warnings)
      if (proposal.answer) prependReply(reply, proposal.answer)
    }
    rememberReply(s, reply.text)
    await persist(contact.id, s, isAdmin, Boolean(draft.updatedAt))
    if (opts.fromAudio) prependReply(reply, `🎤 Entendí: “${clean.slice(0, 300)}”`, `🎤 **Entendí:** “${mdEscape(clean.slice(0, 300))}”`)
    return reply
  } catch (error) {
    return { text: friendlyError(error) }
  }
}

/** Un audio (nota de voz): se transcribe con el mismo modelo que la pantalla */
export async function handleAudio(
  contact: ContactWithUser,
  audio: Blob,
  filename: string,
  hooks: SaveHooks = {}
): Promise<ChatReply> {
  try {
    if (!assistant.hasGroqKey()) return { text: 'Falta la clave de la IA en el servidor. Avísale al administrador.' }
    const catalog = await assistant.loadCatalog()
    const text = await assistant.transcribeAudio(audio, filename, catalog)
    return handleText(contact, text, { ...hooks, fromAudio: true })
  } catch (error) {
    return { text: friendlyError(error) }
  }
}

/** Un botón tocado */
export async function handleButton(contact: ContactWithUser, data: string, hooks: SaveHooks = {}): Promise<ChatReply> {
  const isAdmin = isAdminRole(contact.user.role)
  const receipt = parseReceiptButton(data)
  if (receipt) {
    // Boleta ya hecha: no toca lo pendiente
    return withReceipts(contact, { text: 'Aquí está la boleta.' }, [receipt])
  }
  const draft = await loadDraft(contact.id)
  if (data === 'x') {
    pruneTalk(draft.state)
    rememberDropped(draft.state, isAdmin)
    dropProposal(draft.state)
    rememberReply(draft.state, CANCELLED_TEXT)
    await persist(contact.id, draft.state, isAdmin, Boolean(draft.updatedAt))
    return { text: CANCELLED_TEXT }
  }
  if (!draft.state.proposal) return { text: 'Eso ya se guardó, se canceló o venció. Cuéntame de nuevo qué pasó.' }
  if (data === 'g') return doSave(contact, draft, hooks)
  if (!applyButton(draft.state, data)) return replyFor(draft.state, isAdmin)
  const reply = replyFor(draft.state, isAdmin)
  await saveDraft(contact.id, draft.state)
  return reply
}

/**
 * Anota cuál es ahora el mensaje del bot con botones (null si el último no
 * tiene) y devuelve el anterior, para quitarle los botones viejos.
 */
export async function swapButtonsMessage(contactId: string, next: number | null): Promise<number | null> {
  const draft = await loadDraft(contactId)
  const old = draft.state.buttonsMsg ?? null
  if (old === next) return null
  if (next === null) delete draft.state.buttonsMsg
  else draft.state.buttonsMsg = next
  if (draft.updatedAt || next !== null) await saveDraft(contactId, draft.state)
  return old
}

export async function cancelDraft(contactId: string) {
  await clearDraft(contactId)
}
