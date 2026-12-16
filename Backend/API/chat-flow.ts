import type {
  AssistantUnit,
  CatalogPresentation,
  CatalogProduct,
  ChatTurn,
  Proposal,
  ProposalItem,
  ProposalMovement,
  ProposalPriceChange,
} from './assistant'
import { priceTarget } from './assistant'
import type { ConfirmInput } from './assistant-save'
import { presentationEditText, productEditText, unitName } from './catalog-report'
import { receiptSummary, type ReceiptFormat } from './receipt-fields'

/**
 * El asistente por chat (Telegram ahora, WhatsApp después), sin depender del
 * canal: arma la conversación sobre la misma propuesta que usa la pantalla
 * /asistente. Aquí no hay base de datos ni red, para poder probarlo.
 *
 * Flujo: la persona escribe o manda un audio → la IA arma la propuesta → el
 * bot pregunta lo que falta (de a una cosa, con botones cuando se puede) →
 * cuando todo está claro muestra el resumen con "Guardar" y "Cancelar".
 * Nada se guarda sin que la persona diga "sí" o toque "Guardar".
 */

export interface ChatButton {
  label: string
  /** Corto: Telegram acepta hasta 64 bytes */
  data: string
}

export interface ChatReply {
  text: string
  buttons?: ChatButton[][]
  /**
   * El mismo mensaje en Markdown con tablas (consultas de precio y resúmenes
   * para confirmar), para los canales que las dibujan (Telegram). Si no se
   * puede, se usa "text".
   */
  rich?: string
  /** Archivos para mandar después del texto (boletas en PDF) */
  files?: ChatFile[]
}

export interface ChatFile {
  name: string
  bytes: Uint8Array
  caption?: string
}

export type Awaiting =
  | { kind: 'pack'; key: string }
  | { kind: 'price'; key: string }
  /** Precio y/o stock de un producto nuevo, en una sola pregunta */
  | { kind: 'newinfo'; key: string }
  | { kind: 'reason'; key: string }
  /** Cuántos hay de verdad de un producto cuyo stock no alcanzó */
  | { kind: 'count'; key: string }
  | null

export interface ChatState {
  proposal: Proposal | null
  /** Conversación para la IA desde el último guardado (lo que escribió y el resumen) */
  history: ChatTurn[]
  /** Lo que la persona escribió o dictó (se guarda como texto original) */
  userTexts: string[]
  /** Lo que ya eligió o contestó, para no volver a preguntarlo si la IA rehace la propuesta */
  chosen: Record<string, string>
  packSize: Record<string, number>
  packSkip: Record<string, true>
  price: Record<string, number>
  newOk: Record<string, true>
  /** Cuántos hay de cada producto nuevo (clave `n|nombre`); opcional en borradores viejos */
  newStock?: Record<string, number>
  reason: Record<string, string>
  awaiting: Awaiting
  /** Última vez que se habló (ms): la charla se olvida a los 15 minutos */
  talkAt?: number
  /** Ventas que se registran aunque el stock no alcance ("Vender igual"), por línea */
  force?: Record<string, true>
  /** Línea cuyo stock se va a contar ("Contar el stock") */
  countAsk?: string | null
  /** Lo último que quedó sin guardar (se canceló), para retomarlo ("ahora sí haz la venta") */
  dropped?: { at: number; text: string }
  /** Mensaje del bot que todavía tiene botones (Telegram), para quitárselos si llega otro */
  buttonsMsg?: number
}

/** La charla (preguntas y respuestas) se recuerda 15 minutos */
export const TALK_MINUTES = 15
/** Cuántos mensajes de la charla se recuerdan (de la persona y del bot) */
export const TALK_TURNS = 6

export function emptyState(): ChatState {
  return {
    proposal: null,
    history: [],
    userTexts: [],
    chosen: {},
    packSize: {},
    packSkip: {},
    price: {},
    newOk: {},
    newStock: {},
    reason: {},
    awaiting: null,
  }
}

// ── Utilidades ──────────────────────────────────────────────────────────────

export function norm(s: string) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
}

function fmtQty(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

function money(n: number) {
  return `S/ ${n.toFixed(2)}`
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

function round3(n: number) {
  return Math.round(n * 1000) / 1000
}

function cut(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** "caja de 25 kg" → "caja" */
export function packageWord(said: string) {
  const skip = new Set(['de', 'del', 'con', 'los', 'las', 'una', 'uno', 'por'])
  const w = norm(said)
    .split(/[^a-z]+/)
    .find((x) => x.length > 2 && !skip.has(x))
  if (!w) return norm(said)
  return w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w
}

function presentationOf(product: CatalogProduct, presentationId: string | null): CatalogPresentation {
  return product.presentations.find((p) => p.id === presentationId) ?? product.presentations[0]
}

function defaultPresentation(product: CatalogProduct): CatalogPresentation | undefined {
  return product.presentations.find((p) => p.isDefault) ?? product.presentations[0]
}

function basePresentation(product: CatalogProduct) {
  return (
    product.presentations.find((p) => p.factor === 1 && p.id === null) ??
    product.presentations.find((p) => p.factor === 1) ??
    null
  )
}

function resolvePriceChange(c: ProposalPriceChange, product: CatalogProduct): ProposalPriceChange {
  const pres = defaultPresentation(product)
  const t = pres
    ? priceTarget(product, pres)
    : { presentationId: null, name: product.unit, factor: 1, oldPrice: product.basePrice }
  const raw = c.mode === 'FIJO' ? c.value : c.mode === 'MONTO' ? t.oldPrice + c.value : t.oldPrice * (1 + c.value / 100)
  return {
    ...c,
    product,
    candidates: [],
    presentationId: t.presentationId,
    targetName: t.name,
    targetFactor: t.factor,
    oldPrice: t.oldPrice,
    newPrice: round2(raw),
  }
}

/** Un número suelto como respuesta ("12", "trae 12", "S/ 3.50", "a 4 soles") */
export function parseNumberAnswer(text: string): number | null {
  const t = text.trim()
  if (t.length > 40) return null
  const nums = t.match(/\d+(?:[.,]\d+)?/g)
  if (!nums || nums.length !== 1) return null
  const n = Number(nums[0].replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? n : null
}

export function isYes(text: string) {
  return /^(si+|sip|ok(ey|a)?|dale|ya|listo|correcto|confirm[oa]|guard(a|alo|ar)|si,? guard(a|alo))[\s.!👍✅]*$/u.test(norm(text))
}

export function isNo(text: string) {
  return /^(no+|cancel(a|ar|alo)|borr(a|alo)|olvid(a|alo)|nada)[\s.!❌]*$/u.test(norm(text))
}

const NUM = String.raw`(\d+(?:[.,]\d+)?)`
const toNum = (t: string) => Number(t.replace(',', '.'))

/**
 * Precio y stock de un producto nuevo en una respuesta corta:
 * "6 soles, hay 26", "a 6, tengo 26", "S/ 6 y 26 unidades", "6 y 26" (primero precio).
 */
export function parseNewInfo(text: string, need: { price: boolean; stock: boolean }): { price?: number; stock?: number } {
  let t = norm(text)
  if (t.length > 80) return {}
  const out: { price?: number; stock?: number } = {}
  const take = (re: RegExp) => {
    const m = t.match(re)
    if (!m) return null
    t = t.replace(m[0], ' ')
    return toNum(m[1])
  }
  if (/\b(no hay|ninguno|ninguna|todavia no|aun no|cero)\b/.test(t)) {
    out.stock = 0
    t = t.replace(/\b(no hay|ninguno|ninguna|todavia no|aun no|cero)\b/g, ' ')
  }
  const price =
    take(new RegExp(String.raw`s\/\.?\s*${NUM}`)) ??
    take(new RegExp(String.raw`${NUM}\s*(?:soles?|sol|lucas?)\b`)) ??
    take(new RegExp(String.raw`\b(?:a|cuesta|precio|vale)\s+${NUM}`))
  if (price !== null && price > 0) out.price = price
  const stock =
    take(new RegExp(String.raw`\b(?:hay|tengo|tenemos|quedan|son|stock)\s+${NUM}`)) ??
    take(new RegExp(String.raw`${NUM}\s*(?:unidades?|und|u|piezas?|kilos?|kg|metros?|rollos?|bolsas?|cajas?|paquetes?)\b`))
  if (stock !== null && out.stock === undefined) out.stock = stock
  const loose = (t.match(new RegExp(NUM, 'g')) ?? []).map(toNum)
  const wantPrice = need.price && out.price === undefined
  const wantStock = need.stock && out.stock === undefined
  if (wantPrice && wantStock && loose.length === 2) {
    if (loose[0] > 0) out.price = loose[0]
    out.stock = loose[1]
  } else if (loose.length === 1) {
    if (wantPrice && loose[0] > 0) out.price = loose[0]
    else if (wantStock) out.stock = loose[0]
  }
  return out
}

// ── Lectura de la propuesta (igual que la pantalla) ─────────────────────────

interface Entry {
  it: ProposalItem
  m: ProposalMovement
}

const isReady = (it: ProposalItem) => it.status === 'ok' && !!it.product
const isNew = (it: ProposalItem) => it.status === 'nuevo' && !!it.newProduct
const TYPE_ORDER = { ENTRADA: 0, VENTA: 1, SALIDA: 2 } as const

function packKey(it: ProposalItem) {
  return `${it.product?.id ?? ''}|${packageWord(it.packageSaid ?? '')}`
}

function needsPack(s: ChatState, it: ProposalItem) {
  if (!it.packageSaid || !isReady(it) || s.packSkip[packKey(it)]) return false
  return presentationOf(it.product!, it.presentationId).factor === 1
}

function newPriceOf(s: ChatState, it: ProposalItem) {
  return it.unitPrice ?? s.price[`n|${norm(it.newProduct?.name ?? it.said)}`] ?? null
}

/** Lo que de verdad se guarda: si dijo "cajas" y cuánto trae cada una, se pasa a la unidad base */
function effective(s: ChatState, it: ProposalItem) {
  const product = it.product!
  const x = needsPack(s, it) ? (s.packSize[packKey(it)] ?? null) : null
  if (x !== null) {
    const base = basePresentation(product)
    return {
      qty: it.qty * x,
      presentationId: base?.id ?? null,
      factor: 1,
      unitName: product.unit,
      unitCost: it.unitCost !== null ? it.unitCost / x : null,
      unitPrice: it.unitPrice !== null ? it.unitPrice / x : null,
      listPrice: base?.price ?? product.basePrice,
    }
  }
  const pres = presentationOf(product, it.presentationId)
  return {
    qty: it.qty,
    presentationId: it.presentationId,
    factor: pres.factor,
    unitName: pres.name,
    unitCost: it.unitCost,
    unitPrice: it.unitPrice,
    listPrice: pres.price,
  }
}

function entries(p: Proposal): Entry[] {
  return p.movements.flatMap((m) => m.items.map((it) => ({ it, m })))
}

function newProductPrice(s: ChatState, n: Proposal['newProducts'][number]) {
  return n.price ?? s.price[`n|${norm(n.name)}`] ?? null
}

function newProductStock(s: ChatState, n: Proposal['newProducts'][number]) {
  return n.stock ?? s.newStock?.[`n|${norm(n.name)}`] ?? null
}

/** "codos de 2" → "Codo de 2": nombre para un producto que se crea desde lo que dijo */
export function nameFromSaid(said: string) {
  const words = said.trim().replace(/\s+/g, ' ').split(' ')
  const first = words[0] ?? ''
  if (/[aeo]s$/i.test(first) && first.length > 3) words[0] = first.slice(0, -1)
  const name = words.join(' ')
  return name.charAt(0).toUpperCase() + name.slice(1)
}

function hasContent(p: Proposal) {
  return (
    p.movements.some((m) => m.items.length > 0) ||
    p.priceChanges.length + p.newPresentations.length + p.counts.length + p.newProducts.length + p.deactivations.length + p.notes.length >
      0 ||
    (p.receiptEdits ?? []).some((e) => e.sale) ||
    catalogEditCount(p) > 0
  )
}

/** Cambios de catálogo y observaciones (nombre, unidad, formas de venta, reactivar, revisadas) */
function catalogEditCount(p: Proposal) {
  return (
    (p.productEdits ?? []).length +
    (p.presentationEdits ?? []).length +
    (p.reactivations ?? []).filter((r) => r.product).length +
    (p.noteReviews ?? []).length
  )
}

// ── Recordar lo elegido cuando la IA rehace la propuesta ────────────────────

export function applyMemory(s: ChatState, p: Proposal): Proposal {
  const chosenIds = new Set(Object.values(s.chosen).filter((v) => v !== 'nuevo'))
  const pick = (said: string, candidates: CatalogProduct[]) => {
    const mem = s.chosen[norm(said)]
    if (mem && mem !== 'nuevo') {
      const hit = candidates.find((c) => c.id === mem)
      if (hit) return hit
    }
    const hits = candidates.filter((c) => chosenIds.has(c.id))
    return hits.length === 1 ? hits[0] : null
  }
  const movements = p.movements.map((m) => ({
    ...m,
    reason: m.type === 'SALIDA' ? m.reason || s.reason.SALIDA || null : m.reason,
    items: m.items.map((it): ProposalItem => {
      // Ya dijo "Crear producto" para esto: no volver a preguntar
      if (it.status === 'no_encontrado' && m.type !== 'SALIDA' && s.chosen[norm(it.said)] === 'nuevo')
        return { ...it, status: 'nuevo', candidates: [], ask: null, newProduct: { name: nameFromSaid(it.said), unit: 'UNIDAD' } }
      if (it.status !== 'elegir') return it
      const hit = pick(it.said, it.candidates)
      if (!hit) return it
      return { ...it, product: hit, status: 'ok', candidates: [], ask: null, presentationId: defaultPresentation(hit)?.id ?? null }
    }),
  }))
  const resolved = new Map(movements.flatMap((m) => m.items).map((it) => [it.key, it]))
  const priceChanges = p.priceChanges.map((c) => {
    if (c.product) return c
    const linked = c.linkedItemKey ? resolved.get(c.linkedItemKey) : undefined
    if (linked && linked.status === 'ok' && linked.product) return resolvePriceChange(c, linked.product)
    const hit = pick(c.said, c.candidates)
    return hit ? resolvePriceChange(c, hit) : c
  })
  return { ...p, movements, priceChanges, skipped: p.skipped ?? s.proposal?.skipped }
}

/** Quita lo que la persona no puede guardar con su rol, y avisa */
function dropForbidden(p: Proposal, isAdmin: boolean): { proposal: Proposal; warnings: string[] } {
  const warnings: string[] = []
  const movements = p.movements
    .map((m) => {
      if (m.type !== 'SALIDA') return m
      if (!isAdmin && m.items.length) {
        warnings.push('Las salidas sin venta solo las registra un administrador; esa parte no se guardará.')
        return { ...m, items: [] }
      }
      const kept = m.items.filter((it) => !isNew(it))
      if (kept.length < m.items.length) warnings.push('Una salida solo puede ser de productos que ya existen; dejé fuera los nuevos.')
      return { ...m, items: kept }
    })
    .filter((m) => m.items.length > 0)
  if (!isAdmin && catalogEditCount(p) > 0) {
    warnings.push('Los cambios del catálogo y de las observaciones solo los hace un administrador; esa parte no se guardará.')
    return { proposal: { ...p, movements, productEdits: [], presentationEdits: [], reactivations: [], noteReviews: [] }, warnings }
  }
  return { proposal: { ...p, movements }, warnings }
}

// ── Qué falta y cómo se muestra ─────────────────────────────────────────────

export interface Evaluation {
  /** listo para guardar */
  ready: boolean
  /** hay algo que guardar (aunque falten datos) */
  hasContent: boolean
  /** texto del resumen de lo que entendió */
  summary: string
  /** lo que se pregunta ahora (o null si está listo) */
  question: string | null
  /** productos parecidos entre los que hay que elegir (van en tabla si son 2 o más) */
  choices?: CatalogProduct[]
  buttons: ChatButton[][]
  awaiting: Awaiting
}

const CANCEL: ChatButton = { label: '❌ Cancelar', data: 'x' }

/**
 * Stock de partida de cada producto contado en este mensaje: lo que había
 * antes de sus ventas y llegadas. Si dijo lo que QUEDA ("vendí 10, quedan
 * 14"), se le suma lo vendido (24).
 */
function countedStart(s: ChatState, p: Proposal): Map<string, number> {
  const net = new Map<string, number>()
  for (const m of p.movements) {
    for (const it of m.items) {
      if (!isReady(it)) continue
      const e = effective(s, it)
      const base = e.qty * e.factor
      net.set(it.product!.id, (net.get(it.product!.id) ?? 0) + (m.type === 'ENTRADA' ? base : -base))
    }
  }
  const start = new Map<string, number>()
  for (const c of p.counts) {
    const counted = c.qty * presentationOf(c.product, c.presentationId).factor
    start.set(c.product.id, Math.max(0, round3(c.after ? counted - (net.get(c.product.id) ?? 0) : counted)))
  }
  return start
}

function stockAfter(s: ChatState, p: Proposal) {
  const running = countedStart(s, p)
  const after = new Map<string, number>()
  const ordered = [...p.movements].sort((x, y) => TYPE_ORDER[x.type] - TYPE_ORDER[y.type])
  for (const m of ordered) {
    for (const it of m.items) {
      if (!isReady(it)) continue
      const e = effective(s, it)
      const before = running.get(it.product!.id) ?? it.product!.stock
      const base = e.qty * e.factor
      const value = before + (m.type === 'ENTRADA' ? base : -base)
      running.set(it.product!.id, value)
      after.set(it.key, value)
    }
  }
  return after
}

const TITLE = { ENTRADA: '📥 Llegó mercadería', VENTA: '🧾 Venta', SALIDA: '📤 Salida sin venta' } as const

/** Una línea del resumen: el texto de siempre y, si se puede, sus celdas para la tabla */
interface SummaryItem {
  line: string
  cells: string[] | null
}

interface MovementSummary {
  head: string
  columns: string[]
  items: SummaryItem[]
  /** Líneas que van debajo (total, boleta) */
  after: string[]
}

const COLUMNS = {
  VENTA: ['Producto', 'Cant.', 'S/ c/u', 'S/ total', 'Quedan'],
  ENTRADA: ['Producto', 'Cant.', 'Costo S/', 'Habrá'],
  SALIDA: ['Producto', 'Cant.', 'Quedan'],
} as const

const n2 = (v: number) => v.toFixed(2)

/** Ventas, llegadas y salidas de la propuesta, listas para texto o tabla */
function movementSummaries(s: ChatState, p: Proposal): MovementSummary[] {
  const after = stockAfter(s, p)
  const out: MovementSummary[] = []
  for (const m of p.movements) {
    const items: SummaryItem[] = []
    let total = 0
    for (const it of m.items) {
      if (it.status === 'elegir') {
        items.push({ line: `• ${fmtQty(it.qty)} de “${cut(it.said, 50)}” (falta elegir cuál)`, cells: null })
      } else if (it.status === 'no_encontrado') {
        items.push({ line: `• “${cut(it.said, 50)}” (no está en el catálogo)`, cells: null })
      } else if (isNew(it)) {
        const np = it.newProduct!
        const price = newPriceOf(s, it)
        const qty = `${fmtQty(it.qty)} ${unitShort(np.unit)}`
        if (m.type === 'VENTA' && price !== null) total += price * it.qty
        const cells =
          m.type === 'VENTA'
            ? [`${np.name} (nuevo)`, qty, price !== null ? n2(price) : '?', price !== null ? n2(price * it.qty) : '?', '']
            : m.type === 'ENTRADA'
              ? [`${np.name} (nuevo)`, qty, '', fmtQty(it.qty)]
              : [`${np.name} (nuevo)`, qty, '']
        items.push({
          line: `• ${fmtQty(it.qty)} ${unitName(np.unit, it.qty)} de ${np.name} (producto nuevo${price !== null ? `, se vende a ${money(price)}` : ''})`,
          cells,
        })
      } else if (it.product) {
        const e = effective(s, it)
        const qty = `${fmtQty(e.qty)} ${unitShort(e.unitName)}`
        const st = after.get(it.key)
        const left = st !== undefined ? fmtQty(round3(st)) : ''
        let line = `• ${fmtQty(e.qty)} ${unitName(e.unitName, e.qty)} de ${it.product.name}`
        let cells: string[]
        if (m.type === 'ENTRADA') {
          if (e.unitCost !== null) line += ` · costo ${money(e.unitCost)} c/u`
          cells = [it.product.name, qty, e.unitCost !== null ? n2(e.unitCost) : '', left]
        } else if (m.type === 'VENTA') {
          const unit = e.unitPrice ?? e.listPrice
          line += ` × ${money(unit)} = ${money(unit * e.qty)}`
          total += unit * e.qty
          cells = [it.product.name, qty, n2(unit), n2(unit * e.qty), left]
        } else {
          cells = [it.product.name, qty, left]
        }
        if (st !== undefined) line += ` (quedan ${left})`
        if (s.force?.[it.key]) line += ' · se vende aunque el stock no alcance'
        items.push({ line, cells })
      }
    }
    if (!items.length) continue
    let head: string = TITLE[m.type]
    if (m.type === 'ENTRADA' && m.supplierName) head += ` de ${m.supplierName}`
    if (m.type === 'VENTA') {
      const pay = m.paidWithYape ? 'Yape' : m.paymentMethod === 'EFECTIVO' ? 'efectivo' : m.paymentMethod.toLowerCase()
      head += ` (${pay}${m.customerName ? `, ${m.customerName}` : ''})`
    }
    if (m.type === 'SALIDA' && m.reason) head += ` (${m.reason})`
    const afterLines: string[] = []
    if (m.type === 'VENTA' && total > 0) afterLines.push(`Total: ${money(total)}`)
    if (m.type === 'VENTA' && (m.wantsReceipt || m.receipt)) {
      const who = receiptSummary({ customerName: m.customerName, ...(m.receipt ?? {}) })
      afterLines.push(`🧾 Boleta${m.receiptFormat === 'TICKET' ? ' en ticket' : ''}: ${who || 'sin datos del cliente'}`)
    }
    out.push({ head, columns: [...COLUMNS[m.type]], items, after: afterLines })
  }
  return out
}

/** Lo demás del resumen (precios, conteos, productos nuevos…), siempre en líneas */
function otherSummaryLines(s: ChatState, p: Proposal): string[] {
  const L: string[] = []
  if (p.understood?.length) L.push(`🔎 Entendí: ${p.understood.slice(0, 6).join('; ')}`)
  for (const e of p.receiptEdits ?? []) {
    if (e.sale) L.push(`🧾 Boleta ${e.sale.saleNumber} (${money(e.sale.total)}): poner ${receiptSummary(e.fields)}`)
  }
  for (const c of p.priceChanges) {
    if (c.product) {
      const which = c.targetFactor !== 1 ? ` (${c.targetName.toLowerCase()})` : ''
      L.push(`💲 ${c.product.name}${which}: ${money(c.oldPrice)} → ${money(c.newPrice)}`)
    } else L.push(`💲 Cambio de precio de “${cut(c.said, 40)}” (falta elegir cuál)`)
  }
  for (const r of p.newPresentations)
    L.push(`📦 Nueva forma de venta de ${r.product.name}: ${r.name}, trae ${fmtQty(r.factor)} ${unitName(r.product.unit, r.factor)}${r.price !== null ? `, a ${money(r.price)}` : ''}`)
  const start = countedStart(s, p)
  const moved = new Set(entries(p).filter((e) => isReady(e.it)).map((e) => e.it.product!.id))
  for (const c of p.counts) {
    const pres = presentationOf(c.product, c.presentationId)
    const qty = `${fmtQty(c.qty)} ${unitName(pres.name, c.qty)}`
    const was = `el sistema decía ${fmtQty(c.product.stock)}`
    if (!moved.has(c.product.id)) L.push(`🔢 Conteo de ${c.product.name}: hay ${qty} (${was})`)
    else if (c.after) {
      const had = start.get(c.product.id) ?? 0
      L.push(`🔢 Conteo de ${c.product.name}: quedan ${qty} después de lo de arriba, o sea había ${fmtQty(had)} (${was})`)
    } else L.push(`🔢 Conteo de ${c.product.name}: había ${qty} antes de lo de arriba (${was})`)
  }
  for (const n of p.newProducts) {
    const price = newProductPrice(s, n)
    const stock = newProductStock(s, n)
    L.push(
      `🆕 Producto nuevo: ${n.name} (${n.unit.toLowerCase()}${price !== null ? `, ${money(price)}` : ''}${stock !== null ? `, hay ${fmtQty(stock)}` : ''})`
    )
    if (n.similar.length) L.push(`   Parecidos que ya existen: ${n.similar.slice(0, 3).map((x) => x.name).join(', ')}`)
  }
  if (p.skipped?.length) L.push(`➖ Queda fuera: ${p.skipped.map((x) => `“${cut(x, 40)}”`).join(', ')}`)
  for (const d of p.deactivations) L.push(`🗑️ Quitar del catálogo: ${d.product.name}`)
  for (const e of p.productEdits ?? []) L.push(`✏️ ${e.product.name}: ${productEditText(e)}`)
  for (const e of p.presentationEdits ?? []) L.push(`📦 ${e.product.name}, ${e.presentation.name.toLowerCase()}: ${presentationEditText(e)}`)
  for (const r of p.reactivations ?? []) {
    if (r.product) L.push(`♻️ Volver a activar: ${r.product.name} (hay ${fmtQty(r.product.stock)})`)
  }
  for (const n of p.noteReviews ?? []) L.push(`✅ Marcar revisada: ${cut(n.text, 80)}`)
  for (const n of p.notes) L.push(`📝 Anoto para revisar: ${cut(n.text, 160)}`)
  return L
}

export function summaryText(s: ChatState, p: Proposal): string {
  const L: string[] = []
  for (const m of movementSummaries(s, p)) L.push(m.head, ...m.items.map((i) => i.line), ...m.after, '')
  L.push(...otherSummaryLines(s, p))
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * ¿El resumen va con tablas? Lo decide la IA; si no dijo nada, cuando alguna
 * venta, llegada o salida tiene 2 o más productos.
 */
export function wantsSummaryTable(s: ChatState, p: Proposal): boolean {
  const rows = movementSummaries(s, p).map((m) => m.items.filter((i) => i.cells).length)
  if (!rows.some((n) => n > 0)) return false
  return p.table ?? rows.some((n) => n >= 2)
}

/** El mismo resumen en Markdown, con cada venta, llegada o salida como tabla */
export function summaryRich(s: ChatState, p: Proposal): string {
  const L: string[] = []
  for (const m of movementSummaries(s, p)) {
    L.push(`**${mdEscape(m.head)}**`)
    const rows = m.items.filter((i) => i.cells)
    if (rows.length) {
      L.push('', ...mdTable(m.columns, rows.map((r) => r.cells!)), '')
    }
    for (const i of m.items.filter((x) => !x.cells)) L.push(mdEscape(i.line))
    for (const a of m.after) L.push(a.startsWith('Total:') ? `**${mdEscape(a)}**` : mdEscape(a))
    L.push('')
  }
  L.push(...otherSummaryLines(s, p).map(mdEscape))
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function stockText(prod: CatalogProduct) {
  const unit = unitName(prod.unit, prod.stock)
  const big = prod.presentations.find((x) => x.factor > 1)
  const inBig = big && prod.stock > 0 ? ` (${fmtQty(Math.floor((prod.stock / big.factor) * 10) / 10)} ${big.name.toLowerCase()} de ${fmtQty(big.factor)})` : ''
  return `hay ${fmtQty(prod.stock)} ${unit}${inBig}`
}

const UNIT_SHORT: Record<string, string> = {
  UNIDAD: 'und',
  KILO: 'kg',
  METRO: 'm',
  LITRO: 'lt',
  CAJA: 'caja',
  BOLSA: 'bolsa',
  PAQUETE: 'paq',
  ROLLO: 'rollo',
  DOCENA: 'doc',
  PAR: 'par',
  JUEGO: 'juego',
  GALON: 'galón',
}
const unitShort = (u: string) => UNIT_SHORT[u] ?? u.toLowerCase()

/** Texto suelto dentro de Markdown: que un * o _ del nombre no cambie el formato */
export function mdEscape(t: string) {
  return t.replace(/([\\*_`[\]|<>])/g, '\\$1')
}

/** Tabla Markdown: la primera columna a la izquierda, las demás a la derecha */
export function mdTable(columns: string[], rows: string[][]): string[] {
  return [
    `| ${columns.join(' | ')} |`,
    `|:--|${columns.slice(1).map(() => '--:').join('|')}|`,
    ...rows.map((r) => `| ${r.map(mdEscape).join(' | ')} |`),
  ]
}

/** Filas de la tabla de precios: producto, precio por su unidad y cuánto hay */
function priceRows(prod: CatalogProduct): string[][] {
  const rows = [[prod.name, `${prod.basePrice.toFixed(2)} / ${unitShort(prod.unit)}`, `${fmtQty(round3(prod.stock))} ${unitShort(prod.unit)}`]]
  for (const pr of prod.presentations.filter((x) => x.factor !== 1).slice(0, 2)) {
    const n = Math.floor((prod.stock / pr.factor) * 10) / 10
    rows.push([`↳ ${pr.name.toLowerCase()} de ${fmtQty(pr.factor)}`, `${pr.price.toFixed(2)} / ${unitShort(pr.unit)}`, `${fmtQty(n)} ${unitShort(pr.unit)}`])
  }
  return rows
}

const PRICE_COLUMNS = ['Producto', 'Precio S/', 'Hay']

/** Opciones para elegir entre parecidos: nombre, precio y stock (los botones llevan solo el nombre) */
export function choicesRich(candidates: CatalogProduct[]): string {
  return mdTable(PRICE_COLUMNS, candidates.map((c) => priceRows(c)[0])).join('\n')
}

/** Consultas de precio como tablas Markdown (Telegram las dibuja como tabla) */
export function lookupRich(p: Proposal): string {
  const L: string[] = []
  for (const l of p.lookups) {
    if (!l.products.length) {
      L.push(`🔎 No encontré **${mdEscape(l.query)}** en el catálogo.`)
      continue
    }
    L.push(`🔎 **${mdEscape(l.query.charAt(0).toUpperCase() + l.query.slice(1))}**`, '')
    L.push(...mdTable(PRICE_COLUMNS, l.products.slice(0, 8).flatMap(priceRows)))
    const rel = (l.related ?? []).slice(0, 4)
    if (rel.length) {
      L.push('', '**También tenemos:**')
      for (const r of rel) L.push(`• ${mdEscape(r.name)}: ${money(r.basePrice)} / ${unitShort(r.unit)} (hay ${fmtQty(round3(r.stock))})`)
    }
    L.push('')
  }
  return L.join('\n').trim()
}

/**
 * Para cuando no se puede mandar la tabla de verdad: el Markdown pasa a HTML
 * de Telegram (negritas y la tabla en letra de ancho fijo, angosta para celular).
 */
export function richToHtml(md: string): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const unesc = (t: string) => t.replace(/\\([\\*_`[\]|<>])/g, '$1')
  const out: string[] = []
  const lines = md.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (/^\|.*\|$/.test(lines[i])) {
      const rows: string[][] = []
      while (i < lines.length && /^\|.*\|$/.test(lines[i])) {
        const cells = lines[i]
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((c) => unesc(c.trim()))
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells)
        i++
      }
      i--
      out.push(`<pre>${esc(monoTable(rows))}</pre>`)
      continue
    }
    out.push(
      esc(lines[i])
        .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
        .replace(/\\([\\*_`[\]|])/g, '$1')
        .replace(/\\(&lt;|&gt;)/g, '$1')
    )
  }
  return out.join('\n')
}

/**
 * Tabla de ancho fijo para pantalla de celular (cualquier número de columnas):
 * el nombre se parte en varias líneas y lo demás va alineado a la derecha.
 */
function monoTable(rows: string[][]): string {
  // En la tabla angosta el precio va sin "S/" ni unidad (la unidad ya está en "Hay")
  const priceOf = (t: string) => t.replace(/^S\/\s*/, '').replace(/\s*\/.*$/, '')
  const HEAD_SHORT: Record<string, string> = { 'Precio S/': 'S/', 'S/ c/u': 'c/u', 'S/ total': 'Total', 'Costo S/': 'Costo', Quedan: 'Qda' }
  const money = rows[0].map((h) => /S\//.test(h))
  const cells = rows.map((r, i) =>
    r.map((c, j) => (j === 0 ? c : i === 0 ? (HEAD_SHORT[c] ?? c) : money[j] ? priceOf(c) : c))
  )
  const widths = cells[0].map((_, j) => (j === 0 ? 0 : Math.max(...cells.map((r) => (r[j] ?? '').length))))
  // Unos 34 caracteres caben en un celular: el nombre usa lo que sobra (entre 10 y 16)
  const rest = widths.slice(1).reduce((a, w) => a + w + 1, 0)
  const NAME = Math.min(16, Math.max(10, 34 - rest))
  const wrap = (t: string) => {
    const parts: string[] = []
    let line = ''
    for (const w of t.split(/\s+/)) {
      if (!line) line = w
      else if ((line + ' ' + w).length <= NAME) line += ' ' + w
      else {
        parts.push(line)
        line = w
      }
    }
    if (line) parts.push(line)
    return parts.flatMap((x) => x.match(new RegExp(`.{1,${NAME}}`, 'g')) ?? [''])
  }
  const out: string[] = []
  for (const r of cells) {
    const name = wrap(r[0] ?? '')
    const others = r.slice(1).map((c, j) => (c ?? '').padStart(widths[j + 1]))
    out.push(`${(name[0] ?? '').padEnd(NAME)} ${others.join(' ')}`.trimEnd())
    for (const extra of name.slice(1)) out.push(extra)
  }
  return out.join('\n')
}

function lookupText(p: Proposal): string {
  const L: string[] = []
  for (const l of p.lookups) {
    if (!l.products.length) {
      L.push(`🔎 “${l.query}”: no lo encontré en el catálogo.`)
      continue
    }
    L.push(`🔎 ${l.query}:`)
    for (const prod of l.products.slice(0, 6)) {
      const extra = prod.presentations
        .filter((x) => x.factor !== 1)
        .slice(0, 2)
        .map((x) => `${x.name.toLowerCase()} ${money(x.price)}`)
      L.push(
        `• ${prod.name}: ${money(prod.basePrice)} por ${prod.unit.toLowerCase()}${extra.length ? ` (${extra.join(', ')})` : ''} · ${stockText(prod)}`
      )
    }
  }
  return L.join('\n')
}

/** Botón de una opción: solo el nombre del producto, claro (el precio va en la tabla) */
const choiceLabel = (c: CatalogProduct) => cut(c.name, 60)

export function evaluate(s: ChatState, isAdmin: boolean): Evaluation {
  const p = s.proposal
  const none: Evaluation = { ready: false, hasContent: false, summary: '', question: null, buttons: [], awaiting: null }
  if (!p || !hasContent(p)) return none
  const summary = summaryText(s, p)
  const ask = (question: string, buttons: ChatButton[][], awaiting: Awaiting = null, choices?: CatalogProduct[]): Evaluation => ({
    ready: false,
    hasContent: true,
    summary,
    question,
    buttons: [...buttons, [CANCEL]],
    awaiting,
    ...(choices ? { choices } : {}),
  })
  const all = entries(p)

  // 1. Elegir entre parecidos
  const pick = all.find((e) => e.it.status === 'elegir')
  if (pick) {
    const it = pick.it
    const shown = it.candidates.slice(0, 8)
    const rows = shown.map((c, i) => [{ label: choiceLabel(c), data: `c:${it.key}:${i}` }])
    rows.push([{ label: 'Ninguno de estos', data: `z:${it.key}` }])
    return ask(it.ask || `¿Cuál es “${cut(it.said, 60)}”?`, rows, null, shown)
  }
  const pc = p.priceChanges.find((c) => !c.product)
  if (pc) {
    const shown = pc.candidates.slice(0, 8)
    const rows = shown.map((c, i) => [{ label: choiceLabel(c), data: `q:${pc.key}:${i}` }])
    return ask('¿A cuál le cambio el precio?', rows, null, shown)
  }
  // 2. No encontrado
  const missing = all.find((e) => e.it.status === 'no_encontrado')
  if (missing) {
    const row: ChatButton[] = []
    if (missing.m.type !== 'SALIDA') row.push({ label: '➕ Crear producto', data: `n:${missing.it.key}` })
    row.push({ label: 'Seguir sin eso', data: `s:${missing.it.key}` })
    return ask(`No encontré “${cut(missing.it.said, 60)}” en el catálogo. Escríbeme cómo se llama, o créalo como producto nuevo.`, [row])
  }
  // 3. Cuánto trae el empaque
  const pack = all.find((e) => needsPack(s, e.it) && s.packSize[packKey(e.it)] === undefined)
  if (pack) {
    const it = pack.it
    const unit = it.product!.unit.toLowerCase()
    const word = packageWord(it.packageSaid!)
    return ask(
      `Dijiste “${it.packageSaid}” de ${it.product!.name}. ¿Cuántos ${unit} trae cada ${word}? Escribe solo el número.`,
      [[{ label: `Ya está contado en ${unit}`, data: `k:${it.key}` }]],
      { kind: 'pack', key: it.key }
    )
  }
  // 4. Precio de productos nuevos
  const noPrice = all.find((e) => isNew(e.it) && newPriceOf(s, e.it) === null)
  if (noPrice) {
    const np = noPrice.it.newProduct!
    return ask(`¿A cuánto se vende ${np.name} (por ${np.unit.toLowerCase()})? Escribe solo el precio.`, [], {
      kind: 'price',
      key: noPrice.it.key,
    })
  }
  const npMissing = p.newProducts.find((n) => newProductPrice(s, n) === null || newProductStock(s, n) === null)
  if (npMissing) {
    const unit = npMissing.unit.toLowerCase()
    const noPriceYet = newProductPrice(s, npMissing) === null
    const noStockYet = newProductStock(s, npMissing) === null
    const question =
      noPriceYet && noStockYet
        ? `Para crear ${npMissing.name} dime a cuánto se vende (por ${unit}) y cuántos hay ahora. Por ejemplo: 6 soles, hay 26.`
        : noPriceYet
          ? `¿A cuánto se vende ${npMissing.name} (por ${unit})? Escribe solo el precio.`
          : `¿Cuántos hay ahora de ${npMissing.name}? Escribe solo el número.`
    const buttons = noStockYet ? [[{ label: 'Todavía no hay', data: `t:${npMissing.key}` }]] : []
    return ask(question, buttons, { kind: 'newinfo', key: npMissing.key })
  }
  // 5. Motivo de la salida
  const noReason = p.movements.find((m) => m.type === 'SALIDA' && m.items.length > 0 && !m.reason?.trim())
  if (noReason) {
    return ask('¿Por qué salió? Por ejemplo: se rompió, se usó en la tienda, se regaló.', [], { kind: 'reason', key: noReason.key })
  }
  // 6. Stock que no alcanza
  const after = stockAfter(s, p)
  const short = all.find((e) => e.m.type !== 'ENTRADA' && isReady(e.it) && !s.force?.[e.it.key] && (after.get(e.it.key) ?? 0) < -1e-9)
  if (short) {
    const prod = short.it.product!
    const key = short.it.key
    if (isAdmin && s.countAsk === key) {
      return ask(`¿Cuántos hay de ${prod.name} ahora, antes de esta ${short.m.type === 'VENTA' ? 'venta' : 'salida'}? Escribe solo el número (en ${unitName(prod.unit, 2)}).`, [], {
        kind: 'count',
        key,
      })
    }
    const had = countedStart(s, p).get(prod.id) ?? prod.stock
    const lack = `No alcanza el stock de ${prod.name}: hay ${fmtQty(had)} ${unitName(prod.unit, had)}.`
    if (!isAdmin) return ask(`${lack} Corrige la cantidad, o pídele a un administrador que cuente el stock.`, [])
    const row: ChatButton[] = [{ label: '🔢 Contar el stock', data: `h:${key}` }]
    if (short.m.type === 'VENTA') row.push({ label: 'Vender igual', data: `v:${key}` })
    return ask(
      `${lack} Si hay más, cuéntalo${short.m.type === 'VENTA' ? ', o véndelo igual y el stock queda en negativo hasta que lo cuentes' : ''}.`,
      [row]
    )
  }
  // 7. Quitar un producto que se usa en el mismo mensaje
  const used = new Set<string>([
    ...all.filter((e) => isReady(e.it)).map((e) => e.it.product!.id),
    ...p.priceChanges.filter((c) => c.product).map((c) => c.product!.id),
    ...p.newPresentations.map((r) => r.product.id),
    ...p.counts.map((c) => c.product.id),
  ])
  const clash = p.deactivations.find((d) => used.has(d.product.id))
  if (clash) {
    return ask(`No puedo quitar ${clash.product.name} y usarlo en el mismo mensaje. Dime cuál de las dos cosas quieres.`, [])
  }
  void isAdmin
  return {
    ready: true,
    hasContent: true,
    summary,
    question: null,
    buttons: [[{ label: '✅ Guardar', data: 'g' }, CANCEL]],
    awaiting: null,
  }
}

/**
 * Arma el mensaje: "text" normal y, si hay consultas de precio o un resumen
 * con tablas, "rich" con las mismas partes pero esas como tabla.
 */
class Parts {
  text: string[] = []
  rich: string[] = []
  tables = false
  add(t: string) {
    this.text.push(t)
    this.rich.push(mdEscape(t))
  }
  /** Respuesta de la IA o de un informe; los informes traen su tabla */
  addAnswer(p: Proposal | null | undefined) {
    if (!p?.answer) return false
    this.text.push(p.answer)
    if (p.answerRich) {
      this.rich.push(p.answerRich)
      this.tables = true
    } else this.rich.push(mdEscape(p.answer))
    return true
  }
  addLookup(p: Proposal) {
    const t = lookupText(p)
    if (!t) return false
    this.text.push(t)
    this.rich.push(lookupRich(p))
    this.tables = true
    return true
  }
  /** Resumen de lo que se va a guardar: tabla si la IA lo eligió o hay varios productos */
  addSummary(s: ChatState, p: Proposal, summary: string) {
    this.text.push(summary)
    if (wantsSummaryTable(s, p)) {
      this.rich.push(summaryRich(s, p))
      this.tables = true
    } else this.rich.push(mdEscape(summary))
  }
  /** Opciones parecidas: con 2 o más van en tabla (solo en el formato con tablas; el texto ya tiene los botones) */
  addChoices(choices: CatalogProduct[] | undefined) {
    if (!choices || choices.length < 2) return
    this.rich.push(choicesRich(choices))
    this.tables = true
  }
  reply(buttons?: ChatButton[][]): ChatReply {
    return {
      text: this.text.join('\n\n'),
      ...(buttons ? { buttons } : {}),
      ...(this.tables ? { rich: this.rich.join('\n\n') } : {}),
    }
  }
}

export function replyFor(s: ChatState, isAdmin: boolean, warnings: string[] = []): ChatReply {
  const p = s.proposal
  const ev = evaluate(s, isAdmin)
  s.awaiting = ev.awaiting
  const parts = new Parts()
  if (warnings.length) parts.add(warnings.map((w) => `⚠️ ${w}`).join('\n'))
  const looks = p ? parts.addLookup(p) : false
  if (!ev.hasContent) {
    const q = p?.question
    const answered = parts.addAnswer(p)
    if (q) parts.add(q)
    else if (!looks && !answered) parts.add('No entendí qué registrar. Cuéntame qué llegó, qué se vendió o qué precio cambia.')
    return parts.reply()
  }
  if (p) parts.addSummary(s, p, ev.summary)
  else parts.add(ev.summary)
  if (ev.ready) {
    if (p?.question) parts.add(p.question)
    parts.add(p?.question ? '¿Guardo lo demás?' : '¿Lo guardo?')
  } else if (ev.question) {
    parts.add(ev.question)
    parts.addChoices(ev.choices)
  }
  return parts.reply(ev.buttons)
}

/** Antepone un texto a la respuesta (en los dos formatos) */
export function prependReply(reply: ChatReply, plain: string, rich = mdEscape(plain)): ChatReply {
  reply.text = `${plain}\n\n${reply.text}`
  if (reply.rich) reply.rich = `${rich}\n\n${reply.rich}`
  return reply
}

/** Resumen para la IA: así está la propuesta con lo ya elegido */
export function describeState(s: ChatState): string {
  const p = s.proposal
  if (!p) return ''
  return `Así está la propuesta ahora, con lo que la persona ya eligió o corrigió. Devuelve el resultado completo actualizado y respeta lo elegido:\n${summaryText(s, p)}${p.question ? `\nPregunta que hice: ${p.question}` : ''}`.slice(
    0,
    2900
  )
}

/** Pone una propuesta nueva de la IA en el estado */
export function loadProposal(s: ChatState, raw: Proposal, isAdmin: boolean): string[] {
  const { proposal, warnings } = dropForbidden(applyMemory(s, raw), isAdmin)
  s.proposal = proposal
  return warnings
}

/** Olvida la charla si pasaron más de 15 minutos desde el último mensaje */
export function pruneTalk(s: ChatState, now = Date.now()) {
  if (s.talkAt && now - s.talkAt > TALK_MINUTES * 60_000) {
    s.history = []
    s.talkAt = undefined
  }
}

/** La conversación para la IA: la charla reciente y, al final, lo pendiente */
export function historyForAi(s: ChatState, now = Date.now()): ChatTurn[] {
  pruneTalk(s, now)
  const h = s.history.slice(-TALK_TURNS)
  if (s.proposal) h.push({ role: 'assistant', content: describeState(s) })
  else if (s.dropped && now - s.dropped.at <= TALK_MINUTES * 60_000) {
    h.push({
      role: 'assistant',
      content: `Esto quedó sin guardar porque se canceló:\n${s.dropped.text.slice(0, 1200)}\nSi ahora pide hacerlo ("ahora sí", "haz la venta"), vuelve a armarlo igual, con lo que se dijo después.`,
    })
  } else s.dropped = undefined
  return h
}

function pushTurn(s: ChatState, turn: ChatTurn, now: number) {
  s.history.push(turn)
  if (s.history.length > TALK_TURNS) s.history = s.history.slice(-TALK_TURNS)
  s.talkAt = now
}

/** Agrega lo que escribió a la conversación */
export function rememberUserText(s: ChatState, text: string, now = Date.now()) {
  pushTurn(s, { role: 'user', content: text.slice(0, 600) }, now)
}

/** Agrega lo que respondió el bot (corto) a la conversación */
export function rememberReply(s: ChatState, text: string, now = Date.now()) {
  if (text.trim()) pushTurn(s, { role: 'assistant', content: text.slice(0, 500) }, now)
}

/** Suelta lo pendiente (cancelado o guardado) pero sigue recordando la charla */
export function dropProposal(s: ChatState) {
  s.proposal = null
  s.awaiting = null
  s.userTexts = []
  s.chosen = {}
  s.packSize = {}
  s.packSkip = {}
  s.price = {}
  s.newOk = {}
  s.newStock = {}
  s.reason = {}
  s.force = {}
  s.countAsk = null
}

/** Antes de cancelar: recordar lo que quedó sin guardar, por si dice "ahora sí" */
export function rememberDropped(s: ChatState, isAdmin: boolean, now = Date.now()) {
  if (s.proposal && evaluate(s, isAdmin).hasContent) s.dropped = { at: now, text: summaryText(s, s.proposal) }
}

/**
 * Respuesta a una pregunta o charla: no cambia lo pendiente. Si hay algo
 * pendiente de guardar, se recuerda debajo con sus botones.
 */
export function conversationReply(s: ChatState, p: Proposal, isAdmin: boolean): ChatReply {
  const parts = new Parts()
  parts.addAnswer(p)
  const looks = parts.addLookup(p)
  if (!p.answer && !looks) parts.add('No guardé nada. Cuéntame qué llegó, qué se vendió o pregúntame un precio.')
  const ev = evaluate(s, isAdmin)
  s.awaiting = ev.awaiting
  if (!ev.hasContent) return parts.reply()
  const pending = replyFor(s, isAdmin)
  parts.add(`Sigue pendiente de guardar:\n${pending.text}`)
  return parts.reply(pending.buttons)
}

// ── Respuestas sin IA (botones y números sueltos) ───────────────────────────

/** Responde la pregunta pendiente con un número o un texto. Devuelve true si la usó. */
export function answerAwaiting(s: ChatState, text: string): boolean {
  const a = s.awaiting
  const p = s.proposal
  if (!a || !p) return false
  if (a.kind === 'reason') {
    const reason = text.trim().slice(0, 200)
    if (reason.length < 2 || isYes(reason) || isNo(reason)) return false
    p.movements = p.movements.map((m) => (m.key === a.key ? { ...m, reason } : m))
    s.reason.SALIDA = reason
    return true
  }
  if (a.kind === 'newinfo') {
    const np = p.newProducts.find((x) => x.key === a.key)
    if (!np) return false
    const k = `n|${norm(np.name)}`
    const got = parseNewInfo(text, { price: newProductPrice(s, np) === null, stock: newProductStock(s, np) === null })
    if (got.price === undefined && got.stock === undefined) return false
    if (got.price !== undefined) s.price[k] = got.price
    if (got.stock !== undefined) (s.newStock ??= {})[k] = got.stock
    return true
  }
  const n = parseNumberAnswer(text)
  if (n === null) return false
  if (a.kind === 'count') {
    const product = entries(p).find((e) => e.it.key === a.key)?.it.product
    if (!product) return false
    const base = basePresentation(product)
    p.counts = [
      ...p.counts.filter((c) => c.product.id !== product.id),
      { key: `ck-${a.key}`, product, presentationId: base?.id ?? null, qty: round3(n), after: false },
    ]
    s.countAsk = null
    return true
  }
  if (a.kind === 'pack') {
    const it = entries(p).find((e) => e.it.key === a.key)?.it
    if (!it || !it.product) return false
    s.packSize[packKey(it)] = n
    return true
  }
  // price
  const item = entries(p).find((e) => e.it.key === a.key)?.it
  if (item?.newProduct) {
    s.price[`n|${norm(item.newProduct.name)}`] = n
    return true
  }
  const np = p.newProducts.find((x) => x.key === a.key)
  if (np) {
    s.price[`n|${norm(np.name)}`] = n
    return true
  }
  return false
}

/** Aplica un botón. Devuelve false si el botón ya no corresponde a lo que está en pantalla. */
export function applyButton(s: ChatState, data: string): boolean {
  const p = s.proposal
  if (!p) return false
  const [kind, key, idxText] = data.split(':')
  const findItem = () => entries(p).find((e) => e.it.key === key)?.it
  const replaceItem = (next: ProposalItem) => {
    p.movements = p.movements.map((m) => ({ ...m, items: m.items.map((it) => (it.key === next.key ? next : it)) }))
  }
  switch (kind) {
    case 'c': {
      const it = findItem()
      const product = it?.candidates[Number(idxText)]
      if (!it || it.status !== 'elegir' || !product) return false
      s.chosen[norm(it.said)] = product.id
      replaceItem({ ...it, product, status: 'ok', candidates: [], ask: null, presentationId: defaultPresentation(product)?.id ?? null })
      p.priceChanges = p.priceChanges.map((c) => (!c.product && c.linkedItemKey === it.key ? resolvePriceChange(c, product) : c))
      return true
    }
    case 'z': {
      const it = findItem()
      if (!it || it.status !== 'elegir') return false
      replaceItem({ ...it, status: 'no_encontrado', candidates: [], ask: null })
      return true
    }
    case 'q': {
      const c = p.priceChanges.find((x) => x.key === key)
      const product = c?.candidates[Number(idxText)]
      if (!c || c.product || !product) return false
      s.chosen[norm(c.said)] = product.id
      p.priceChanges = p.priceChanges.map((x) => (x.key === key ? resolvePriceChange(x, product) : x))
      return true
    }
    case 's': {
      const it = findItem()
      if (!it) return false
      p.skipped = [...(p.skipped ?? []), it.said]
      p.movements = p.movements
        .map((m) => ({ ...m, items: m.items.filter((x) => x.key !== key) }))
        .filter((m) => m.items.length > 0)
      return true
    }
    case 'k': {
      const it = findItem()
      if (!it || !it.product) return false
      s.packSkip[packKey(it)] = true
      return true
    }
    case 'h': {
      if (!findItem()?.product) return false
      s.countAsk = key
      return true
    }
    case 'v': {
      const m = p.movements.find((x) => x.items.some((y) => y.key === key))
      if (!findItem()?.product || m?.type !== 'VENTA') return false
      ;(s.force ??= {})[key] = true
      return true
    }
    case 'n': {
      const it = findItem()
      const m = p.movements.find((x) => x.items.some((y) => y.key === key))
      if (!it || it.status !== 'no_encontrado' || !m || m.type === 'SALIDA') return false
      s.chosen[norm(it.said)] = 'nuevo'
      replaceItem({ ...it, status: 'nuevo', candidates: [], ask: null, newProduct: { name: nameFromSaid(it.said), unit: 'UNIDAD' } })
      return true
    }
    case 't': {
      const n = p.newProducts.find((x) => x.key === key)
      if (!n) return false
      ;(s.newStock ??= {})[`n|${norm(n.name)}`] = 0
      return true
    }
    case 'o': {
      const n = p.newProducts.find((x) => x.key === key)
      if (!n) return false
      s.newOk[norm(n.name)] = true
      return true
    }
    default:
      return false
  }
}

// ── Lo que se manda a guardar ───────────────────────────────────────────────

export function buildPayload(s: ChatState): ConfirmInput {
  const p = s.proposal!
  const start = countedStart(s, p)
  const item = (it: ProposalItem, type: ProposalMovement['type']) => {
    if (isNew(it)) {
      return {
        productId: null,
        newProduct: { name: it.newProduct!.name.trim(), unit: it.newProduct!.unit as AssistantUnit, price: newPriceOf(s, it)! },
        presentationId: null,
        qty: round3(it.qty),
        unitCost: type === 'ENTRADA' ? it.unitCost : null,
        unitPrice: null,
      }
    }
    const e = effective(s, it)
    const typed = type === 'VENTA' ? e.unitPrice : null
    return {
      productId: it.product!.id,
      presentationId: e.presentationId,
      qty: round3(e.qty),
      unitCost: type === 'ENTRADA' && e.unitCost !== null ? round3(e.unitCost) : null,
      unitPrice: typed !== null && Math.abs(typed - e.listPrice) >= 0.005 ? round2(typed) : null,
    }
  }
  return {
    rawText: s.userTexts.join(' / ').slice(-2000),
    movements: p.movements
      .map((m) => ({
        type: m.type,
        items: m.items.filter((it) => isReady(it) || isNew(it)).map((it) => item(it, m.type)),
        paymentMethod: m.paymentMethod,
        paidWithYape: m.paidWithYape,
        customerName: m.type === 'VENTA' ? m.customerName : null,
        supplierName: m.type === 'ENTRADA' ? m.supplierName : null,
        reason: m.type === 'SALIDA' ? m.reason : null,
        receipt: m.type === 'VENTA' && m.receipt ? { ...m.receipt } : null,
        forceStock: m.type === 'VENTA' && m.items.some((it) => s.force?.[it.key]),
      }))
      .filter((m) => m.items.length > 0),
    priceChanges: p.priceChanges
      .filter((c) => c.product)
      .map((c) => ({ productId: c.product!.id, presentationId: c.presentationId, newPrice: c.newPrice, said: c.said })),
    newPresentations: p.newPresentations.map((r) => ({
      productId: r.product.id,
      name: r.name,
      unit: r.unit,
      factor: r.factor,
      price: r.price,
    })),
    // Todo conteo se manda como lo que había antes de las ventas y llegadas (se guarda primero)
    counts: p.counts.map((c) =>
      c.after
        ? { productId: c.product.id, presentationId: basePresentation(c.product)?.id ?? null, qty: start.get(c.product.id) ?? 0 }
        : { productId: c.product.id, presentationId: c.presentationId, qty: c.qty }
    ),
    newProducts: p.newProducts.map((n) => ({
      name: n.name.trim(),
      unit: n.unit,
      price: newProductPrice(s, n)!,
      stock: newProductStock(s, n) ?? 0,
    })),
    deactivations: p.deactivations.map((d) => ({ productId: d.product.id })),
    notes: p.notes.map((n) => ({ text: n.text, productId: n.productId })),
    productEdits: (p.productEdits ?? []).map((e) => ({
      productId: e.product.id,
      ...(e.name ? { name: e.name } : {}),
      ...(e.unit ? { unit: e.unit, unitFactor: e.unitFactor } : {}),
      ...(e.description !== null ? { description: e.description } : {}),
      ...(e.minStock !== null ? { minStock: e.minStock } : {}),
      ...(e.category !== null ? { category: e.category } : {}),
    })),
    presentationEdits: (p.presentationEdits ?? []).map((e) => ({
      presentationId: e.presentation.id,
      ...(e.factor !== null ? { factor: e.factor } : {}),
      makeDefault: e.makeDefault,
      remove: e.remove,
    })),
    reactivations: (p.reactivations ?? []).filter((r) => r.product).map((r) => ({ productId: r.product!.id })),
    noteReviews: (p.noteReviews ?? []).map((n) => ({ id: n.id })),
    receiptEdits: (p.receiptEdits ?? [])
      .filter((e) => e.sale)
      .map((e) => ({ saleId: e.sale!.id, fields: { ...e.fields } })),
  }
}

/** Boletas que hay que mandar en PDF después de guardar: las ventas que las pidieron y las corregidas */
export function receiptsToSend(
  p: Proposal,
  body: { movements?: Array<{ type: string; id?: string }>; receipts?: Array<{ id: string }> }
): Array<{ saleId: string; format: ReceiptFormat }> {
  // Mismo orden en que se guardaron las ventas
  const asked = p.movements.filter((m) => m.type === 'VENTA' && m.items.some((it) => (it.status === 'ok' && it.product) || (it.status === 'nuevo' && it.newProduct)))
  const savedSales = (body.movements ?? []).filter((m) => m.type === 'VENTA' && m.id)
  const out: Array<{ saleId: string; format: ReceiptFormat }> = []
  savedSales.forEach((m, i) => {
    const sale = asked[i]
    if (sale?.wantsReceipt) out.push({ saleId: m.id!, format: sale.receiptFormat ?? 'A4' })
  })
  const edits = (p.receiptEdits ?? []).filter((e) => e.sale)
  for (const r of body.receipts ?? []) {
    out.push({ saleId: r.id, format: edits.find((e) => e.sale!.id === r.id)?.format ?? 'A4' })
  }
  return out
}

// ── Boletas ya hechas ───────────────────────────────────────────────────────

export interface ReceiptRow {
  id: string
  saleNumber: string
  createdAt: Date | string
  customerName: string | null
  institutionName?: string | null
  total: number | string | { toString(): string }
}

/** Botón que manda el PDF de una boleta: "b:<id>:A" (A4) o "b:<id>:T" (ticket) */
export function receiptButtonData(saleId: string, format: ReceiptFormat) {
  return `b:${saleId}:${format === 'TICKET' ? 'T' : 'A'}`
}

export function parseReceiptButton(data: string): { saleId: string; format: ReceiptFormat } | null {
  const m = data.match(/^b:([A-Za-z0-9_-]{5,40}):([AT])$/)
  return m ? { saleId: m[1], format: m[2] === 'T' ? 'TICKET' : 'A4' } : null
}

function shortDate(d: Date | string) {
  return new Date(d).toLocaleDateString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit' })
}

/** Lista de boletas encontradas, con un botón para el PDF de cada una */
export function receiptListReply(rows: ReceiptRow[], format: ReceiptFormat, hint = 'Toca una para recibir su PDF.'): ChatReply {
  if (!rows.length) return { text: 'No encontré boletas con esos datos. Prueba con otro nombre, la fecha o el número.' }
  const lines = rows.map((r) => {
    const who = [r.customerName, r.institutionName].filter(Boolean).join(' · ') || 'sin nombre'
    return `• ${r.saleNumber} · ${shortDate(r.createdAt)} · ${who} · ${money(Number(r.total))}`
  })
  return {
    text: `🧾 ${rows.length === 1 ? 'Encontré esta boleta' : `Encontré ${rows.length} boletas`}:\n${lines.join('\n')}\n\n${hint}`,
    buttons: rows.map((r) => [
      { label: cut(`${r.saleNumber} · ${r.customerName ?? 'sin nombre'} · ${money(Number(r.total))}`, 60), data: receiptButtonData(r.id, format) },
    ]),
  }
}

/** Texto de lo que se guardó */
export function savedText(body: {
  movements?: Array<{ type: 'ENTRADA' | 'VENTA' | 'SALIDA'; number: string; total?: number }>
  lines?: Array<{ name: string; text: string }>
  notes?: number
  error?: string
  /** Lo que se dejó fuera con "Seguir sin eso" */
  skipped?: string[]
}): string {
  const L: string[] = []
  const label = { ENTRADA: 'Entrada', VENTA: 'Venta', SALIDA: 'Salida' } as const
  const heads = (body.movements ?? []).map(
    (m) => `${label[m.type]} ${m.number}${m.total !== undefined ? ` (${money(m.total)})` : ''}`
  )
  L.push(heads.length ? `✅ Guardado: ${heads.join(', ')}` : '✅ Guardado')
  for (const l of (body.lines ?? []).slice(0, 25)) L.push(`• ${l.name}: ${l.text}`)
  if (body.notes) L.push(`📝 Anoté ${body.notes} ${body.notes === 1 ? 'observación' : 'observaciones'} para revisar.`)
  if (body.skipped?.length) L.push(`➖ No se guardó: ${body.skipped.map((x) => `“${cut(x, 40)}”`).join(', ')}`)
  if (body.error) L.push(`⚠️ ${body.error}`)
  return L.join('\n')
}

// ── Enlaces para conectar un chat ───────────────────────────────────────────

/** Fecha que se guarda en un enlace que no vence (la columna no admite vacío) */
export const LINK_NO_EXPIRY = new Date('9999-12-31T00:00:00.000Z')

const LINK_MINUTES = 15

/**
 * Cuándo vence un enlace nuevo. El de uno mismo, a los 15 minutos; el que un
 * administrador crea para otra persona no vence (se manda y puede tardar en
 * abrirlo). Los dos sirven una sola vez.
 */
export function linkExpiresAt(forOther: boolean, now = Date.now()): Date {
  return forOther ? LINK_NO_EXPIRY : new Date(now + LINK_MINUTES * 60_000)
}

export const linkNeverExpires = (expiresAt: Date | string) => new Date(expiresAt).getTime() >= LINK_NO_EXPIRY.getTime()
