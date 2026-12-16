'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import { Spinner } from '@/ui/components/LoadState'
import type {
  AssistantType,
  AssistantUnit,
  CatalogPresentation,
  CatalogProduct,
  Proposal,
  ProposalItem,
  ProposalLookup,
  ProposalMovement,
  ProposalNewProduct,
  ProposalPriceChange,
} from '@backend/API/assistant'
import { receiptSummary } from '@backend/API/receipt-fields'
import { presentationEditText, productEditText } from '@backend/API/catalog-report'
import styles from './asistente.module.css'
import { isAdminRole } from '@backend/API/roles'

interface AsistenteViewProps {
  user: { fullName: string; role: string }
  hasKey: boolean
  pendingNotes: number
}

type Phase = 'idle' | 'recording' | 'thinking' | 'saving'
type PayChoice = 'EFECTIVO' | 'YAPE' | 'TARJETA' | 'TRANSFERENCIA'

interface Turn {
  role: 'user' | 'assistant'
  content: string
}

interface SavedResult {
  movements: { type: AssistantType; number: string; total?: number }[]
  notes?: number
  lines: { name: string; text: string }[]
  /** Guardado a medias: qué no se guardó */
  error?: string
}

type CardState = 'viva' | 'reemplazada' | 'guardada' | 'cancelada'

type ChatEntry =
  | { id: number; kind: 'user'; text: string; audio: boolean; history: Turn[] }
  | { id: number; kind: 'assistant'; text: string; lookups: ProposalLookup[]; card: CardState | null }
  | { id: number; kind: 'saved'; result: SavedResult }
  | { id: number; kind: 'info'; text: string }
  | { id: number; kind: 'error'; text: string }

const MAX_SECONDS = 60

const TYPE_LABEL: Record<AssistantType, string> = {
  ENTRADA: '📥 Llegó mercadería',
  VENTA: '🧾 Venta',
  SALIDA: '📤 Salida sin venta',
}

const SAVED_LABEL: Record<AssistantType, string> = {
  ENTRADA: 'Entrada',
  VENTA: 'Venta',
  SALIDA: 'Salida',
}

/** Orden en que se guardan: lo que llegó ya cuenta para vender */
const TYPE_ORDER: Record<AssistantType, number> = { ENTRADA: 0, VENTA: 1, SALIDA: 2 }

const UNIT_OPTIONS: AssistantUnit[] = ['UNIDAD', 'METRO', 'KILO', 'LITRO', 'PAQUETE', 'CAJA', 'ROLLO']

const CARD_NOTE: Record<Exclude<CardState, 'viva'>, string> = {
  reemplazada: 'Esta propuesta se reemplazó por la de abajo.',
  guardada: 'Guardada.',
  cancelada: 'Cancelada, no se guardó.',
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

function parseNum(text: string | undefined) {
  const n = Number((text ?? '').trim().replace(',', '.'))
  return text !== undefined && text.trim() !== '' && Number.isFinite(n) ? n : null
}

function norm(s: string) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
}

/** "caja de 25 kg" → "caja": la palabra del empaque */
function packageWord(said: string) {
  const skip = new Set(['de', 'del', 'con', 'los', 'las', 'una', 'uno', 'por'])
  const w = norm(said)
    .split(/[^a-z]+/)
    .find((x) => x.length > 2 && !skip.has(x))
  if (!w) return norm(said).trim()
  return w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w
}

function packageUnit(said: string): AssistantUnit {
  const w = packageWord(said)
  if (w.startsWith('caj')) return 'CAJA'
  if (w.startsWith('roll')) return 'ROLLO'
  return 'PAQUETE'
}

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  return options.find((t) => MediaRecorder.isTypeSupported(t)) ?? ''
}

function extensionFor(type: string) {
  if (type.includes('mp4')) return 'mp4'
  if (type.includes('ogg')) return 'ogg'
  return 'webm'
}

function presentationOf(product: CatalogProduct, presentationId: string | null) {
  return product.presentations.find((p) => p.id === presentationId) ?? product.presentations[0]
}

function defaultPresentation(product: CatalogProduct): CatalogPresentation | undefined {
  return product.presentations.find((p) => p.isDefault) ?? product.presentations[0]
}

/** La presentación de la unidad base (factor 1) */
function basePresentation(product: CatalogProduct) {
  return (
    product.presentations.find((p) => p.factor === 1 && p.id === null) ??
    product.presentations.find((p) => p.factor === 1) ??
    null
  )
}

/** Qué precio cambia (igual que en el servidor) */
function priceTarget(product: CatalogProduct, pres: CatalogPresentation | undefined) {
  if (!pres || pres.id === null || (pres.factor === 1 && !pres.override)) {
    return { presentationId: null, name: product.unit, factor: 1, oldPrice: product.basePrice }
  }
  return { presentationId: pres.id, name: pres.name, factor: pres.factor, oldPrice: pres.price }
}

/** Completa un cambio de precio cuando ya se sabe el producto */
function resolvePriceChange(c: ProposalPriceChange, product: CatalogProduct): ProposalPriceChange {
  const t = priceTarget(product, defaultPresentation(product))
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

/** "235 metro (2 rollo 100 m y 35 metro)": el stock en la unidad base y en la presentación más grande */
function stockText(product: CatalogProduct, stock: number) {
  const unit = product.unit.toLowerCase()
  const big = product.presentations.filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor)[0]
  const plain = `${fmtQty(stock)} ${unit}`
  if (!big || stock < big.factor) return plain
  const whole = Math.floor(stock / big.factor + 1e-9)
  const rest = Math.round((stock - whole * big.factor) * 1000) / 1000
  return `${plain} (${whole} ${big.name.toLowerCase()}${rest > 0 ? ` y ${fmtQty(rest)} ${unit}` : ''})`
}

/** "kilo S/ 10.00 · caja (25 kilo) S/ 230.00" */
function pricesText(product: CatalogProduct) {
  return product.presentations
    .map(
      (p) =>
        `${p.name.toLowerCase()}${p.factor !== 1 ? ` (${fmtQty(p.factor)} ${product.unit.toLowerCase()})` : ''} ${money(p.price)}`
    )
    .join(' · ')
}

function gainText(price: number, cost: number | null) {
  if (cost === null || !(cost > 0)) return null
  const gain = price - cost
  const pct = Math.round((gain / cost) * 100)
  return `costo ${money(cost)} · ganas ${money(gain)} (${pct}%)`
}

function hasContent(p: Proposal) {
  return (
    p.movements.some((m) => m.items.length > 0) ||
    p.priceChanges.length +
      p.newPresentations.length +
      p.counts.length +
      p.newProducts.length +
      p.deactivations.length +
      p.notes.length +
      catalogEdits(p) >
      0
  )
}

/** Cambios de catálogo y observaciones que se marcan revisadas */
function catalogEdits(p: Proposal) {
  return (
    (p.productEdits ?? []).length +
    (p.presentationEdits ?? []).length +
    (p.reactivations ?? []).filter((r) => r.product).length +
    (p.noteReviews ?? []).length
  )
}

export function AsistenteView({ user, hasKey, pendingNotes }: AsistenteViewProps) {
  const isAdmin = isAdminRole(user.role)
  const [phase, setPhase] = useState<Phase>('idle')
  const [text, setText] = useState('')
  const [entries, setEntries] = useState<ChatEntry[]>([])
  const [turns, setTurns] = useState<Turn[]>([])
  /** Última vez que se habló: la charla se olvida a los 15 minutos (lo pendiente no) */
  const lastTalkAt = useRef(0)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [cardId, setCardId] = useState<number | null>(null)
  const [qtyText, setQtyText] = useState<Record<string, string>>({})
  const [priceText, setPriceText] = useState<Record<string, string>>({})
  const [costText, setCostText] = useState<Record<string, string>>({})
  const [packText, setPackText] = useState<Record<string, string>>({})
  const [packSkip, setPackSkip] = useState<Record<string, boolean>>({})
  const [packAddPres, setPackAddPres] = useState<Record<string, boolean>>({})
  const [newOk, setNewOk] = useState<Record<string, boolean>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [seconds, setSeconds] = useState(0)
  const [replaceFrom, setReplaceFrom] = useState<Turn[] | null>(null)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const idRef = useRef(1)
  const endRef = useRef<HTMLDivElement | null>(null)
  /** Lo que ya eligió en esta conversación, para no volver a preguntarlo */
  const chosenBySaid = useRef(new Map<string, string>())
  const chosenIds = useRef(new Set<string>())
  const packMemory = useRef(new Map<string, string>())
  const newOkMemory = useRef(new Set<string>())

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      streamRef.current?.getTracks().forEach((t) => t.stop())
    }
  }, [])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [entries.length, phase])

  function nextId() {
    idRef.current += 1
    return idRef.current
  }

  function push(entry: ChatEntry) {
    setEntries((list) => [...list, entry])
  }

  function closeCard(state: Exclude<CardState, 'viva'>) {
    if (cardId === null) return
    const id = cardId
    setEntries((list) => list.map((e) => (e.kind === 'assistant' && e.id === id ? { ...e, card: state } : e)))
  }

  function clearContext() {
    setTurns([])
    setProposal(null)
    setCardId(null)
    setQtyText({})
    setPriceText({})
    setCostText({})
    setPackText({})
    setPackSkip({})
    setPackAddPres({})
    setNewOk({})
    setSaveError(null)
    setReplaceFrom(null)
    chosenBySaid.current.clear()
    chosenIds.current.clear()
    packMemory.current.clear()
    newOkMemory.current.clear()
  }

  // ── Cálculos sobre la propuesta viva ─────────────────────────────────────
  const movements = proposal?.movements ?? []
  const entriesOf = movements.flatMap((m) => m.items.map((it) => ({ it, m })))
  const items = entriesOf.map((e) => e.it)
  const priceChanges = proposal?.priceChanges ?? []
  const newPresentations = proposal?.newPresentations ?? []
  const counts = proposal?.counts ?? []
  const newProducts = proposal?.newProducts ?? []
  const deactivations = proposal?.deactivations ?? []
  const notes = proposal?.notes ?? []
  const productEdits = proposal?.productEdits ?? []
  const presentationEdits = proposal?.presentationEdits ?? []
  const reactivations = (proposal?.reactivations ?? []).filter((r) => r.product)
  const noteReviews = proposal?.noteReviews ?? []
  const understood = proposal?.understood ?? []
  const isReady = (it: ProposalItem) => it.status === 'ok' && !!it.product
  const isNew = (it: ProposalItem) => it.status === 'nuevo' && !!it.newProduct
  const pending = items.filter((it) => it.status === 'elegir')
  const notFound = items.filter((it) => it.status === 'no_encontrado')
  const movementItems = entriesOf.filter((e) => isReady(e.it) || isNew(e.it))

  function qtyOf(key: string) {
    const n = parseNum(qtyText[key])
    return n !== null && n > 0 ? n : null
  }

  /** Costo de compra c/u escrito en la pantalla (opcional: null si lo dejan vacío) */
  function costOf(it: ProposalItem) {
    const n = parseNum(costText[it.key])
    return n !== null && n >= 0 ? n : null
  }

  function salePriceOf(it: ProposalItem) {
    const n = parseNum(priceText[it.key])
    return n !== null && n > 0 ? n : null
  }

  /** Presentaciones del producto que coinciden con el empaque que dijo ("caja") */
  function packMatches(it: ProposalItem) {
    if (!it.packageSaid || !it.product) return []
    const w = packageWord(it.packageSaid)
    return it.product.presentations.filter((p) => p.factor > 1 && norm(p.name).includes(w))
  }

  /** Dijo un empaque ("una caja") y no sabemos cuánto trae */
  function needsPack(it: ProposalItem) {
    if (!it.packageSaid || !isReady(it) || packSkip[it.key]) return false
    return presentationOf(it.product!, it.presentationId).factor === 1
  }

  function packSize(it: ProposalItem) {
    const n = parseNum(packText[it.key])
    return n !== null && n > 0 ? n : null
  }

  /** Lo que de verdad se guarda: si dijo "cajas" y cuánto trae cada una, se pasa a la unidad base */
  function effective(it: ProposalItem) {
    const product = it.product!
    const q = qtyOf(it.key)
    const x = needsPack(it) ? packSize(it) : null
    if (x !== null) {
      const base = basePresentation(product)
      const cost = costOf(it)
      const price = salePriceOf(it)
      return {
        qty: q !== null ? q * x : null,
        presentationId: base?.id ?? null,
        factor: 1,
        unitCost: cost !== null ? cost / x : null,
        unitPrice: price !== null ? price / x : null,
        listPrice: base?.price ?? product.basePrice,
      }
    }
    const pres = presentationOf(product, it.presentationId)
    return {
      qty: q,
      presentationId: it.presentationId,
      factor: pres.factor,
      unitCost: costOf(it),
      unitPrice: salePriceOf(it),
      listPrice: pres.price,
    }
  }

  const nameOf = (it: ProposalItem) =>
    it.status === 'nuevo' ? it.newProduct?.name.trim() || 'el producto nuevo' : it.product!.name
  // Datos opcionales que faltan: se pregunta, pero nunca bloquean el guardado
  const missingCost = movementItems
    .filter((e) => e.m.type === 'ENTRADA' && costOf(e.it) === null)
    .map((e) => nameOf(e.it))
  const badQty = movementItems.some((e) => qtyOf(e.it.key) === null)
  const packPending = movementItems.some((e) => needsPack(e.it) && packSize(e.it) === null)
  const badNew = movementItems.some(
    (e) => isNew(e.it) && ((e.it.newProduct?.name.trim().length ?? 0) < 2 || salePriceOf(e.it) === null)
  )
  const unresolvedPrice = priceChanges.some((c) => !c.product)
  const badPrice =
    priceChanges.some((c) => c.product && !((parseNum(priceText[c.key]) ?? 0) > 0)) ||
    newPresentations.some((r) => qtyOf(r.key) === null) ||
    counts.some((c) => parseNum(qtyText[c.key]) === null || (parseNum(qtyText[c.key]) ?? -1) < 0)
  const badNewProducts = newProducts.some(
    (n) =>
      n.name.trim().length < 2 ||
      !((parseNum(priceText[n.key]) ?? 0) > 0) ||
      (n.similar.length > 0 && !newOk[n.key]) ||
      (parseNum(qtyText[n.key]) ?? 0) < 0
  )
  const usedIds = new Set<string>([
    ...items.filter(isReady).map((it) => it.product!.id),
    ...priceChanges.filter((c) => c.product).map((c) => c.product!.id),
    ...newPresentations.map((r) => r.product.id),
    ...counts.map((c) => c.product.id),
  ])
  const deactivationClash = deactivations.some((d) => usedIds.has(d.product.id))
  const missingReason = movements.some(
    (m) => m.type === 'SALIDA' && m.items.some((it) => isReady(it) || isNew(it)) && !m.reason?.trim()
  )
  const salidaBlocked = movements.some(
    (m) => m.type === 'SALIDA' && m.items.length > 0 && (!isAdmin || m.items.some(isNew))
  )

  function lineQty(it: ProposalItem) {
    return (it.product ? effective(it).qty : qtyOf(it.key)) ?? 0
  }
  function linePrice(it: ProposalItem) {
    if (!it.product) return salePriceOf(it) ?? 0
    const e = effective(it)
    return e.unitPrice ?? e.listPrice
  }
  function totalOf(m: ProposalMovement) {
    return m.items.filter((it) => isReady(it) || isNew(it)).reduce((sum, it) => sum + linePrice(it) * lineQty(it), 0)
  }

  // Stock antes y después de cada línea, en el orden en que se guarda
  // (entradas, ventas, salidas): varias líneas del mismo producto se suman.
  const stockBefore = new Map<string, number>()
  const stockAfterMap = new Map<string, number>()
  {
    const running = new Map<string, number>()
    const ordered = [...movements].sort((x, y) => TYPE_ORDER[x.type] - TYPE_ORDER[y.type])
    for (const m of ordered) {
      for (const it of m.items) {
        if (!isReady(it)) continue
        const product = it.product!
        const e = effective(it)
        const before = running.get(product.id) ?? product.stock
        const base = (e.qty ?? 0) * e.factor
        const after = before + (m.type === 'ENTRADA' ? base : -base)
        running.set(product.id, after)
        stockBefore.set(it.key, before)
        stockAfterMap.set(it.key, after)
      }
    }
  }
  const shortStock = movementItems
    .filter((e) => e.m.type !== 'ENTRADA' && isReady(e.it) && (stockAfterMap.get(e.it.key) ?? 0) < 0)
    .map((e) => e.it.product!.name)

  const hasMovement = movementItems.length > 0
  const hasActions =
    priceChanges.length + newPresentations.length + counts.length + newProducts.length + deactivations.length + notes.length >
      0 || (proposal ? catalogEdits(proposal) > 0 : false)
  const movementOk =
    !hasMovement || (!badQty && !packPending && !badNew && !missingReason && !salidaBlocked && shortStock.length === 0)
  const canSave =
    phase === 'idle' &&
    (hasMovement || hasActions) &&
    pending.length === 0 &&
    notFound.length === 0 &&
    !unresolvedPrice &&
    movementOk &&
    !badPrice &&
    !badNewProducts &&
    !deactivationClash

  /** Costo de 1 unidad base: el que dijo en una entrada de este mensaje o el último registrado */
  function costBaseOf(product: CatalogProduct) {
    const e = entriesOf.find(
      (x) => x.m.type === 'ENTRADA' && x.it.product?.id === product.id && isReady(x.it) && costOf(x.it) !== null
    )
    if (e) {
      const eff = effective(e.it)
      return eff.unitCost !== null ? eff.unitCost / eff.factor : null
    }
    return product.lastCostBase
  }

  /** Cuántos movimientos del mismo tipo hay antes (para "Venta 2") */
  function movementTitle(m: ProposalMovement) {
    const same = movements.filter((x) => x.type === m.type)
    const n = same.findIndex((x) => x.key === m.key) + 1
    return same.length > 1 ? `${TYPE_LABEL[m.type]} ${n}` : TYPE_LABEL[m.type]
  }

  /** Resumen de la tarjeta tal como está (con lo que editó) para que la IA siga la conversación */
  function describeCard(): string {
    if (!proposal) return ''
    const L: string[] = [
      'Así está la propuesta en pantalla ahora, con lo que el usuario ya eligió o corrigió. Devuelve el resultado completo actualizado y respeta lo elegido:',
    ]
    for (const m of movements) {
      for (const it of m.items) {
        const q = qtyText[it.key] ?? fmtQty(it.qty)
        if (it.status === 'elegir') {
          L.push(
            `- ${m.type}: “${it.said}”, cantidad ${q}: falta elegir entre ${it.candidates.map((c) => `“${c.name}”`).join(', ')}`
          )
        } else if (it.status === 'no_encontrado') {
          L.push(`- ${m.type}: “${it.said}”: no está en el catálogo`)
        } else if (it.status === 'nuevo' && it.newProduct) {
          const p = parseNum(priceText[it.key])
          const c = costOf(it)
          L.push(
            `- ${m.type}: producto nuevo “${it.newProduct.name}” (${it.newProduct.unit.toLowerCase()}), cantidad ${q}` +
              (p !== null ? `, precio de venta ${money(p)}` : '') +
              (c !== null ? `, costo ${money(c)} c/u` : '')
          )
        } else if (it.product) {
          const pres = presentationOf(it.product, it.presentationId)
          const c = costOf(it)
          const p = m.type === 'VENTA' ? salePriceOf(it) : null
          let line = `- ${m.type}: ${q} ${pres.name.toLowerCase()} de “${it.product.name}” (elegido)`
          if (c !== null) line += `, costo ${money(c)} c/u`
          if (p !== null) line += `, precio ${money(p)} c/u`
          if (it.packageSaid) {
            const x = packSize(it)
            if (packSkip[it.key]) line += `, la cantidad ya está en ${it.product.unit.toLowerCase()}`
            else if (needsPack(it))
              line +=
                x !== null
                  ? `, cada ${it.packageSaid} trae ${fmtQty(x)} ${it.product.unit.toLowerCase()}`
                  : `, empaque “${it.packageSaid}”: falta saber cuánto trae`
          }
          L.push(line)
        }
      }
      if (m.type === 'ENTRADA' && m.supplierName) L.push(`  proveedor: ${m.supplierName}`)
      if (m.type === 'VENTA')
        L.push(`  pago: ${m.paidWithYape ? 'YAPE' : m.paymentMethod}${m.customerName ? `, cliente ${m.customerName}` : ''}`)
      if (m.type === 'VENTA' && m.receipt) L.push(`  boleta: ${receiptSummary(m.receipt)}`)
      if (m.type === 'SALIDA' && m.reason) L.push(`  motivo: ${m.reason}`)
    }
    for (const c of priceChanges) {
      if (c.product) {
        const n = parseNum(priceText[c.key])
        L.push(
          `- Cambio de precio de “${c.product.name}” (${c.targetName.toLowerCase()}): ${money(c.oldPrice)} → ${n !== null ? money(n) : '?'}`
        )
      } else {
        L.push(`- Cambio de precio “${c.said}”: falta elegir entre ${c.candidates.map((p) => `“${p.name}”`).join(', ')}`)
      }
    }
    for (const r of newPresentations)
      L.push(`- Nueva forma de venta de “${r.product.name}”: ${r.name}, trae ${qtyText[r.key] ?? r.factor}`)
    for (const c of counts) L.push(`- Conteo de “${c.product.name}”: hay ${qtyText[c.key] ?? c.qty}`)
    for (const n of newProducts)
      L.push(`- Producto nuevo “${n.name}” (${n.unit.toLowerCase()}), precio ${priceText[n.key] || '?'}, hay ${qtyText[n.key] || '?'}`)
    for (const d of deactivations) L.push(`- Quitar del catálogo “${d.product.name}”`)
    for (const n of notes) L.push(`- Observación: ${n.text}`)
    for (const e of productEdits) L.push(`- Cambiar “${e.product.name}”: ${productEditText(e)}`)
    for (const e of presentationEdits) L.push(`- “${e.product.name}”, ${e.presentation.name.toLowerCase()}: ${presentationEditText(e)}`)
    for (const r of reactivations) L.push(`- Volver a activar “${r.product!.name}”`)
    for (const n of noteReviews) L.push(`- Marcar revisada: ${n.text}`)
    if (proposal.question) L.push(`Pregunta que hice: ${proposal.question}`)
    return L.join('\n').slice(0, 2900)
  }

  /** Aplica lo que ya eligió antes a una propuesta nueva (la IA la devuelve completa otra vez) */
  function applyMemory(p: Proposal): Proposal {
    const pick = (said: string, candidates: CatalogProduct[]) => {
      const mem = chosenBySaid.current.get(norm(said))
      if (mem && mem !== 'nuevo') {
        const hit = candidates.find((c) => c.id === mem)
        if (hit) return hit
      }
      const hits = candidates.filter((c) => chosenIds.current.has(c.id))
      return hits.length === 1 ? hits[0] : null
    }
    const movementsNext = p.movements.map((m) => ({
      ...m,
      items: m.items.map((it): ProposalItem => {
        if (it.status !== 'elegir') return it
        if (chosenBySaid.current.get(norm(it.said)) === 'nuevo' && m.type !== 'SALIDA') {
          return {
            ...it,
            status: 'nuevo',
            candidates: [],
            ask: null,
            newProduct: { name: it.newProduct?.name ?? it.said, unit: it.newProduct?.unit ?? 'UNIDAD' },
          }
        }
        const hit = pick(it.said, it.candidates)
        if (!hit) return it
        return {
          ...it,
          product: hit,
          status: 'ok',
          candidates: [],
          ask: null,
          presentationId: defaultPresentation(hit)?.id ?? null,
        }
      }),
    }))
    const resolvedItems = new Map(movementsNext.flatMap((m) => m.items).map((it) => [it.key, it]))
    const priceNext = p.priceChanges.map((c) => {
      if (c.product) return c
      const linked = c.linkedItemKey ? resolvedItems.get(c.linkedItemKey) : undefined
      if (linked && linked.status === 'ok' && linked.product) return resolvePriceChange(c, linked.product)
      const hit = pick(c.said, c.candidates)
      return hit ? resolvePriceChange(c, hit) : c
    })
    return { ...p, movements: movementsNext, priceChanges: priceNext }
  }

  function loadProposal(raw: Proposal) {
    const p = applyMemory(raw)
    setProposal(p)
    const qty: Record<string, string> = {}
    const price: Record<string, string> = {}
    const cost: Record<string, string> = {}
    const pack: Record<string, string> = {}
    const ok: Record<string, boolean> = {}
    for (const it of p.movements.flatMap((m) => m.items)) {
      qty[it.key] = fmtQty(it.qty)
      if (it.unitPrice !== null) price[it.key] = it.unitPrice.toFixed(2)
      if (it.unitCost !== null) cost[it.key] = it.unitCost.toFixed(2)
      if (it.product && it.packageSaid) {
        const mem = packMemory.current.get(`${it.product.id}|${packageWord(it.packageSaid)}`)
        if (mem) pack[it.key] = mem
      }
    }
    for (const c of p.counts) qty[c.key] = fmtQty(c.qty)
    for (const c of p.priceChanges) if (c.product) price[c.key] = c.newPrice.toFixed(2)
    for (const r of p.newPresentations) {
      qty[r.key] = fmtQty(r.factor)
      if (r.price !== null) price[r.key] = r.price.toFixed(2)
    }
    for (const n of p.newProducts) {
      if (n.price !== null) price[n.key] = n.price.toFixed(2)
      if (n.stock !== null) qty[n.key] = fmtQty(n.stock)
      if (newOkMemory.current.has(norm(n.name))) ok[n.key] = true
    }
    setQtyText(qty)
    setPriceText(price)
    setCostText(cost)
    setPackText(pack)
    setPackSkip({})
    setPackAddPres({})
    setNewOk(ok)
    setSaveError(null)
  }

  async function interpret(input: { text: string } | { audio: Blob; filename: string }) {
    // La conversación hasta ahora: lo que dijo y cómo quedó la tarjeta
    const stale = !replaceFrom && Date.now() - lastTalkAt.current > 15 * 60_000
    const base = replaceFrom ?? (stale ? [] : turns).slice(-6)
    const history: Turn[] = replaceFrom || !proposal ? base : [...base, { role: 'assistant', content: describeCard() }]
    lastTalkAt.current = Date.now()
    const isText = 'text' in input
    setReplaceFrom(null)
    setSaveError(null)
    if (isText) {
      push({ id: nextId(), kind: 'user', text: input.text, audio: false, history })
      setText('')
    }
    setPhase('thinking')
    try {
      let res: Response
      if (isText) {
        res = await fetch('/api/asistente/interpretar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: input.text, history }),
        })
      } else {
        const form = new FormData()
        form.append('audio', input.audio, input.filename)
        form.append('history', JSON.stringify(history))
        res = await fetch('/api/asistente/interpretar', { method: 'POST', body: form })
      }
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        push({ id: nextId(), kind: 'error', text: data.error || 'No se pudo procesar. Intenta de nuevo.' })
        if (isText) setText(input.text)
        setPhase('idle')
        return
      }
      const heard = String(data.transcript ?? (isText ? input.text : '')).trim()
      if (!isText) push({ id: nextId(), kind: 'user', text: heard || '(audio)', audio: true, history })
      const p = data.proposal as Proposal
      // Sin lo pendiente (va aparte al final): solo la charla
      const talk = history.filter((t) => !t.content.startsWith('Así está la propuesta'))
      const lookups = p.lookups ?? []
      const remember = (said: string) =>
        setTurns(([...talk, { role: 'user', content: heard }, ...(said ? [{ role: 'assistant' as const, content: said.slice(0, 500) }] : [])] as Turn[]).slice(-6))

      // Pregunta o charla: se responde y lo que está en pantalla sigue igual
      if (p.keepPending) {
        const say = p.answer ?? (lookups.length ? '' : 'No guardé nada. Cuéntame qué llegó, qué se vendió o pregúntame un precio.')
        remember([say, ...lookups.map((l) => `${l.query}: ${l.products.slice(0, 4).map((x) => x.name).join(', ')}`)].filter(Boolean).join('\n'))
        push({ id: nextId(), kind: 'assistant', text: say, lookups, card: null })
        setPhase('idle')
        return
      }

      const content = hasContent(p)
      const said =
        p.question ??
        (content
          ? 'Esto entendí. Revisa abajo y, si está bien, toca «Sí, guardar». También puedes seguir escribiéndome para corregir.'
          : lookups.length
            ? ''
            : 'No encontré nada para guardar en el mensaje. ¿Me lo dices de otra forma?')
      const say = p.answer ? (said ? `${p.answer}\n\n${said}` : p.answer) : said
      remember(say)
      closeCard('reemplazada')
      const id = nextId()
      push({ id, kind: 'assistant', text: say, lookups, card: content ? 'viva' : null })
      if (content) {
        loadProposal(p)
        setCardId(id)
      } else {
        setProposal(null)
        setCardId(null)
      }
      setPhase('idle')
    } catch {
      push({ id: nextId(), kind: 'error', text: 'No hay conexión. Revisa el internet e intenta de nuevo.' })
      if (isText) setText(input.text)
      setPhase('idle')
    }
  }

  // El grabador termina fuera del render: usa siempre la versión actual de interpret
  const interpretRef = useRef(interpret)
  useEffect(() => {
    interpretRef.current = interpret
  })

  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      push({ id: nextId(), kind: 'error', text: 'Este navegador no permite grabar audio. Puedes escribir el mensaje.' })
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const mimeType = pickMimeType()
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      chunksRef.current = []
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        streamRef.current = null
        if (timerRef.current) clearInterval(timerRef.current)
        const type = recorder.mimeType || mimeType || 'audio/webm'
        const blob = new Blob(chunksRef.current, { type })
        if (blob.size < 1000) {
          push({ id: nextId(), kind: 'error', text: 'No se grabó nada. Mantén el teléfono cerca y vuelve a intentar.' })
          setPhase('idle')
          return
        }
        void interpretRef.current({ audio: blob, filename: `voz.${extensionFor(type)}` })
      }
      recorderRef.current = recorder
      recorder.start()
      setSeconds(0)
      setPhase('recording')
      let elapsed = 0
      timerRef.current = setInterval(() => {
        elapsed += 1
        setSeconds(elapsed)
        if (elapsed >= MAX_SECONDS) stopRecording()
      }, 1000)
    } catch {
      push({
        id: nextId(),
        kind: 'error',
        text: 'No tengo permiso para usar el micrófono. Actívalo en el navegador o escribe el mensaje.',
      })
      setPhase('idle')
    }
  }

  function stopRecording() {
    if (timerRef.current) clearInterval(timerRef.current)
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  function updateItem(key: string, change: Partial<ProposalItem>) {
    setProposal((p) =>
      p
        ? {
            ...p,
            movements: p.movements.map((m) => ({
              ...m,
              items: m.items.map((it) => (it.key === key ? { ...it, ...change } : it)),
            })),
          }
        : p
    )
  }

  function updateMovement(key: string, change: Partial<ProposalMovement>) {
    setProposal((p) => (p ? { ...p, movements: p.movements.map((m) => (m.key === key ? { ...m, ...change } : m)) } : p))
  }

  function updateNewProduct(key: string, change: Partial<ProposalNewProduct>) {
    setProposal((p) =>
      p ? { ...p, newProducts: p.newProducts.map((n) => (n.key === key ? { ...n, ...change } : n)) } : p
    )
  }

  function payOf(m: ProposalMovement): PayChoice {
    return m.paidWithYape ? 'YAPE' : m.paymentMethod
  }

  function setPayOf(m: ProposalMovement, choice: PayChoice) {
    updateMovement(m.key, {
      paidWithYape: choice === 'YAPE',
      paymentMethod: choice === 'YAPE' ? 'TRANSFERENCIA' : choice,
    })
  }

  function chooseCandidate(item: ProposalItem, product: CatalogProduct) {
    if (!proposal) return
    chosenBySaid.current.set(norm(item.said), product.id)
    chosenIds.current.add(product.id)
    const def = defaultPresentation(product)
    const newPrices: Record<string, string> = {}
    // El cambio de precio del mismo producto se calcula al elegir
    const nextPrices = proposal.priceChanges.map((c) => {
      if (c.product || c.linkedItemKey !== item.key) return c
      const resolved = resolvePriceChange(c, product)
      newPrices[c.key] = resolved.newPrice.toFixed(2)
      return resolved
    })
    setProposal({
      ...proposal,
      movements: proposal.movements.map((m) => ({
        ...m,
        items: m.items.map((it) =>
          it.key === item.key
            ? { ...it, product, status: 'ok', candidates: [], ask: null, presentationId: def?.id ?? null }
            : it
        ),
      })),
      priceChanges: nextPrices,
    })
    if (Object.keys(newPrices).length) setPriceText((t) => ({ ...t, ...newPrices }))
    if (item.packageSaid) {
      const mem = packMemory.current.get(`${product.id}|${packageWord(item.packageSaid)}`)
      if (mem) setPackText((t) => ({ ...t, [item.key]: mem }))
    }
  }

  function choosePriceProduct(change: ProposalPriceChange, product: CatalogProduct) {
    chosenBySaid.current.set(norm(change.said), product.id)
    chosenIds.current.add(product.id)
    const resolved = resolvePriceChange(change, product)
    setProposal((p) => (p ? { ...p, priceChanges: p.priceChanges.map((c) => (c.key === change.key ? resolved : c)) } : p))
    setPriceText((t) => ({ ...t, [change.key]: resolved.newPrice.toFixed(2) }))
  }

  function makeNew(item: ProposalItem) {
    chosenBySaid.current.set(norm(item.said), 'nuevo')
    updateItem(item.key, {
      status: 'nuevo',
      candidates: [],
      ask: null,
      newProduct: { name: item.newProduct?.name ?? item.said, unit: item.newProduct?.unit ?? 'UNIDAD' },
    })
  }

  function setPack(it: ProposalItem, value: string) {
    setPackText((t) => ({ ...t, [it.key]: value }))
    if (it.product && it.packageSaid) {
      const k = `${it.product.id}|${packageWord(it.packageSaid)}`
      if (parseNum(value)) packMemory.current.set(k, value)
      else packMemory.current.delete(k)
    }
  }

  /** "No sé cuánto trae": no registra la línea y la deja anotada para revisarla */
  function packToNote(it: ProposalItem, type: AssistantType) {
    const product = it.product!
    const q = qtyText[it.key] ?? fmtQty(it.qty)
    const c = costOf(it)
    const verb = type === 'ENTRADA' ? 'Llegó' : type === 'VENTA' ? 'Se vendió' : 'Salió'
    const textNote = `${verb} ${q} ${it.packageSaid} de ${product.name}${c !== null ? ` a ${money(c)} c/u` : ''} y no se sabe cuánto trae cada una: falta registrarlo en el stock.`
    setProposal((p) => {
      if (!p) return p
      const nextMovements = p.movements
        .map((m) => ({ ...m, items: m.items.filter((x) => x.key !== it.key) }))
        .filter((m) => m.items.length > 0)
      return {
        ...p,
        movements: nextMovements,
        notes: [...p.notes, { key: `n-pack-${it.key}`, text: textNote.slice(0, 300), productId: product.id }],
      }
    })
  }

  function removeFrom(
    list:
      | 'items'
      | 'priceChanges'
      | 'newPresentations'
      | 'counts'
      | 'notes'
      | 'newProducts'
      | 'deactivations'
      | 'productEdits'
      | 'presentationEdits'
      | 'reactivations'
      | 'noteReviews',
    key: string
  ) {
    setProposal((p) => {
      if (!p) return p
      const next = { ...p }
      if (list === 'items') {
        next.movements = p.movements
          .map((m) => ({ ...m, items: m.items.filter((x) => x.key !== key) }))
          .filter((m) => m.items.length > 0)
      }
      if (list === 'priceChanges') next.priceChanges = p.priceChanges.filter((x) => x.key !== key)
      if (list === 'newPresentations') next.newPresentations = p.newPresentations.filter((x) => x.key !== key)
      if (list === 'counts') next.counts = p.counts.filter((x) => x.key !== key)
      if (list === 'notes') next.notes = p.notes.filter((x) => x.key !== key)
      if (list === 'newProducts') next.newProducts = p.newProducts.filter((x) => x.key !== key)
      if (list === 'deactivations') next.deactivations = p.deactivations.filter((x) => x.key !== key)
      if (list === 'productEdits') next.productEdits = (p.productEdits ?? []).filter((x) => x.key !== key)
      if (list === 'presentationEdits') next.presentationEdits = (p.presentationEdits ?? []).filter((x) => x.key !== key)
      if (list === 'reactivations') next.reactivations = (p.reactivations ?? []).filter((x) => x.key !== key)
      if (list === 'noteReviews') next.noteReviews = (p.noteReviews ?? []).filter((x) => x.key !== key)
      return next
    })
  }

  function cancel() {
    closeCard('cancelada')
    push({ id: nextId(), kind: 'info', text: 'Listo, no guardé nada. Cuéntame otra cosa cuando quieras.' })
    clearContext()
  }

  async function save() {
    if (!proposal || !canSave) return
    setSaveError(null)
    const payloadItem = (it: ProposalItem, type: AssistantType) => {
      if (it.status === 'nuevo') {
        return {
          productId: null,
          newProduct: {
            name: it.newProduct!.name.trim(),
            unit: it.newProduct!.unit,
            price: salePriceOf(it)!,
          },
          presentationId: null,
          qty: qtyOf(it.key)!,
          unitCost: type === 'ENTRADA' ? costOf(it) : null,
          unitPrice: null,
        }
      }
      const e = effective(it)
      const typed = type === 'VENTA' ? e.unitPrice : null
      return {
        productId: it.product!.id,
        presentationId: e.presentationId,
        qty: round3(e.qty!),
        unitCost: type === 'ENTRADA' && e.unitCost !== null ? round3(e.unitCost) : null,
        unitPrice: typed !== null && Math.abs(typed - e.listPrice) >= 0.005 ? round2(typed) : null,
      }
    }
    const payloadMovements = movements
      .map((m) => ({
        type: m.type,
        items: m.items.filter((it) => isReady(it) || isNew(it)).map((it) => payloadItem(it, m.type)),
        paymentMethod: m.paymentMethod,
        paidWithYape: m.paidWithYape,
        customerName: m.type === 'VENTA' ? m.customerName : null,
        supplierName: m.type === 'ENTRADA' ? m.supplierName : null,
        reason: m.type === 'SALIDA' ? m.reason : null,
        receipt: m.type === 'VENTA' ? (m.receipt ?? null) : null,
      }))
      .filter((m) => m.items.length > 0)
    // "Guardar la caja como forma de venta" (solo admin)
    const packPresentations = isAdmin
      ? movementItems
          .filter((e) => needsPack(e.it) && packSize(e.it) !== null && packAddPres[e.it.key])
          .map((e) => {
            const product = e.it.product!
            const x = packSize(e.it)!
            const word = packageWord(e.it.packageSaid!)
            return {
              productId: product.id,
              name: `${word.toUpperCase()} de ${fmtQty(x)} ${product.unit.toLowerCase()}`.slice(0, 40),
              unit: packageUnit(e.it.packageSaid!),
              factor: x,
              price: null,
            }
          })
      : []
    const rawText = turns
      .filter((t) => t.role === 'user')
      .map((t) => t.content)
      .join(' / ')
      .slice(-2000)
    setPhase('saving')
    try {
      const res = await fetch('/api/asistente/confirmar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawText,
          movements: payloadMovements,
          priceChanges: priceChanges
            .filter((c) => c.product)
            .map((c) => ({
              productId: c.product!.id,
              presentationId: c.presentationId,
              newPrice: parseNum(priceText[c.key])!,
              said: c.said,
            })),
          newPresentations: [
            ...newPresentations.map((r) => ({
              productId: r.product.id,
              name: r.name,
              unit: r.unit,
              factor: qtyOf(r.key)!,
              price: (() => {
                const n = parseNum(priceText[r.key])
                return n !== null && n > 0 ? n : null
              })(),
            })),
            ...packPresentations,
          ],
          counts: counts.map((c) => ({
            productId: c.product.id,
            presentationId: c.presentationId,
            qty: parseNum(qtyText[c.key])!,
          })),
          newProducts: newProducts.map((n) => ({
            name: n.name.trim(),
            unit: n.unit,
            price: parseNum(priceText[n.key])!,
            stock: parseNum(qtyText[n.key]) ?? 0,
          })),
          deactivations: deactivations.map((d) => ({ productId: d.product.id })),
          notes: notes.map((n) => ({ text: n.text, productId: n.productId })),
          productEdits: productEdits.map((e) => ({
            productId: e.product.id,
            ...(e.name ? { name: e.name } : {}),
            ...(e.unit ? { unit: e.unit, unitFactor: e.unitFactor } : {}),
            ...(e.description !== null ? { description: e.description } : {}),
            ...(e.minStock !== null ? { minStock: e.minStock } : {}),
            ...(e.category !== null ? { category: e.category } : {}),
          })),
          presentationEdits: presentationEdits.map((e) => ({
            presentationId: e.presentation.id,
            ...(e.factor !== null ? { factor: e.factor } : {}),
            makeDefault: e.makeDefault,
            remove: e.remove,
          })),
          reactivations: reactivations.map((r) => ({ productId: r.product!.id })),
          noteReviews: noteReviews.map((n) => ({ id: n.id })),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setSaveError(data.error || 'No se pudo guardar. Intenta de nuevo.')
        setPhase('idle')
        return
      }
      closeCard('guardada')
      push({ id: nextId(), kind: 'saved', result: data as SavedResult })
      clearContext()
      setPhase('idle')
    } catch {
      setSaveError('No hay conexión. Revisa si se guardó en Ventas o Entradas antes de repetir.')
      setPhase('idle')
    }
  }

  const removeBtn = (list: Parameters<typeof removeFrom>[0], key: string) => (
    <button type="button" className={styles.remove} onClick={() => removeFrom(list, key)} aria-label="Quitar">
      ✕
    </button>
  )

  function costField(it: ProposalItem) {
    const c = costOf(it)
    const perPack = !!it.packageSaid && needsPack(it)
    return (
      <>
        <label className={styles.field}>
          <span>
            Costo de compra c/u{perPack ? ` (por ${it.packageSaid})` : ''} (opcional)
          </span>
          <input
            className={styles.input}
            inputMode="decimal"
            placeholder="S/"
            value={costText[it.key] ?? ''}
            onChange={(e) => setCostText({ ...costText, [it.key]: e.target.value })}
          />
        </label>
        {c === null && (
          <small className={styles.askHint}>¿A cuánto lo compraste? Si no sabes, déjalo vacío y se guarda igual.</small>
        )}
      </>
    )
  }

  /** "Llegó una caja": cuánto trae y cómo registrarla */
  function packBox(it: ProposalItem, type: AssistantType) {
    const product = it.product!
    const unit = product.unit.toLowerCase()
    const pkg = it.packageSaid!
    const x = packSize(it)
    const q = qtyOf(it.key)
    const cost = costOf(it)
    const matches = packMatches(it)
    return (
      <div className={styles.askBox}>
        <strong>
          ¿Cuántos {unit} trae cada {pkg}?
        </strong>
        {matches.length > 0 && (
          <div className={styles.choices}>
            {matches.map((pr) => (
              <button
                key={pr.id ?? pr.name}
                type="button"
                className={styles.choice}
                onClick={() => updateItem(it.key, { presentationId: pr.id })}
              >
                Es «{pr.name}» ({fmtQty(pr.factor)} {unit})
              </button>
            ))}
          </div>
        )}
        <label className={styles.field}>
          <span>
            Cada {pkg} trae ({unit})
          </span>
          <input
            className={styles.input}
            inputMode="decimal"
            placeholder="Ej.: 25"
            value={packText[it.key] ?? ''}
            onChange={(e) => setPack(it, e.target.value)}
          />
        </label>
        {x !== null && q !== null && (
          <small>
            Se registran {fmtQty(round3(q * x))} {unit}
            {type === 'ENTRADA' && cost !== null ? ` a ${money(cost / x)} el ${unit}` : ''}.
          </small>
        )}
        {isAdmin && x !== null && (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={!!packAddPres[it.key]}
              onChange={(e) => setPackAddPres({ ...packAddPres, [it.key]: e.target.checked })}
            />
            <span>
              Guardar también «{packageWord(pkg).toUpperCase()} de {fmtQty(x)} {unit}» como forma de venta
            </span>
          </label>
        )}
        <div className={styles.choices}>
          <button type="button" className={styles.choice} onClick={() => packToNote(it, type)}>
            No sé cuánto trae: solo anotarlo para después
            <small>No suma al stock; queda en observaciones.</small>
          </button>
          <button type="button" className={styles.choice} onClick={() => setPackSkip({ ...packSkip, [it.key]: true })}>
            La cantidad ya está en {unit}
          </button>
        </div>
      </div>
    )
  }

  function renderItem(it: ProposalItem, type: AssistantType) {
    if (it.status === 'elegir') {
      return (
        <li key={it.key} className={styles.item}>
          <div className={styles.itemHead}>
            <strong>{it.ask ?? `¿Cuál es “${it.said}”?`}</strong>
            {removeBtn('items', it.key)}
          </div>
          <div className={styles.choices}>
            {it.candidates.map((c) => (
              <button key={c.id} type="button" className={styles.choice} onClick={() => chooseCandidate(it, c)}>
                {c.name}
                <small>
                  {money(defaultPresentation(c)?.price ?? c.basePrice)} · stock {stockText(c, c.stock)}
                </small>
              </button>
            ))}
            {type !== 'SALIDA' && (
              <button type="button" className={styles.choice} onClick={() => makeNew(it)}>
                ➕ Ninguno, es nuevo{it.newProduct ? `: “${it.newProduct.name}”` : ''}
              </button>
            )}
          </div>
        </li>
      )
    }
    if (it.status === 'no_encontrado') {
      return (
        <li key={it.key} className={`${styles.item} ${styles.missing}`}>
          <div className={styles.itemHead}>
            <strong>No encontré “{it.said}”</strong>
            {removeBtn('items', it.key)}
          </div>
          {type !== 'SALIDA' ? (
            <Button variant="outline" onClick={() => makeNew(it)}>
              ➕ Registrarlo como producto nuevo
            </Button>
          ) : (
            <small>Quítalo de esta lista para seguir.</small>
          )}
        </li>
      )
    }
    if (it.status === 'nuevo' && it.newProduct) {
      const np = it.newProduct
      const q = qtyOf(it.key)
      const price = salePriceOf(it)
      return (
        <li key={it.key} className={`${styles.item} ${styles.newItem}`}>
          <div className={styles.itemHead}>
            <strong>➕ Producto nuevo</strong>
            {removeBtn('items', it.key)}
          </div>
          <label className={styles.field}>
            <span>Nombre</span>
            <input
              className={styles.input}
              maxLength={120}
              value={np.name}
              onChange={(e) => updateItem(it.key, { newProduct: { ...np, name: e.target.value } })}
            />
          </label>
          <div className={styles.row}>
            <label className={styles.field}>
              <span>Se vende por</span>
              <select
                className={styles.input}
                value={np.unit}
                onChange={(e) => updateItem(it.key, { newProduct: { ...np, unit: e.target.value as AssistantUnit } })}
              >
                {UNIT_OPTIONS.map((u) => (
                  <option key={u} value={u}>
                    {u.toLowerCase()}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              <span>Precio de venta c/u</span>
              <input
                className={styles.input}
                inputMode="decimal"
                placeholder="S/"
                value={priceText[it.key] ?? ''}
                onChange={(e) => setPriceText({ ...priceText, [it.key]: e.target.value })}
              />
            </label>
            <label className={styles.field}>
              <span>Cantidad</span>
              <input
                className={styles.input}
                inputMode="decimal"
                value={qtyText[it.key] ?? ''}
                onChange={(e) => setQtyText({ ...qtyText, [it.key]: e.target.value })}
              />
            </label>
          </div>
          {it.packageSaid && (
            <small className={styles.askHint}>
              Dijiste “{it.packageSaid}”: revisa si se vende por {np.unit.toLowerCase()} o cambia la unidad arriba.
            </small>
          )}
          {price === null && <small className={styles.error}>Escribe el precio de venta.</small>}
          {q === null && <small className={styles.error}>Escribe una cantidad mayor que cero.</small>}
          {type === 'ENTRADA' && costField(it)}
          {type === 'ENTRADA' && costOf(it) !== null && (
            <small>
              Costo {money(costOf(it)!)} c/u{price !== null ? ` · ${gainText(price, costOf(it)!)}` : ''}
            </small>
          )}
          {type === 'VENTA' && price !== null && <small>Subtotal {money(price * (q ?? 0))}</small>}
          <small className={styles.unit}>Lo anoto en observaciones para revisar la unidad y el precio.</small>
        </li>
      )
    }
    if (!it.product) return null
    const product = it.product
    const pres = presentationOf(product, it.presentationId)
    const q = qtyOf(it.key)
    const before = stockBefore.get(it.key) ?? product.stock
    const after = stockAfterMap.get(it.key) ?? product.stock
    const eff = effective(it)
    const unitPrice = eff.unitPrice ?? eff.listPrice
    const packing = needsPack(it)
    return (
      <li key={it.key} className={styles.item}>
        <div className={styles.itemHead}>
          <strong>{product.name}</strong>
          {removeBtn('items', it.key)}
        </div>
        <div className={styles.row}>
          <label className={styles.field}>
            <span>Cantidad{packing ? ` (${it.packageSaid})` : ''}</span>
            <input
              className={styles.input}
              inputMode="decimal"
              value={qtyText[it.key] ?? ''}
              onChange={(e) => setQtyText({ ...qtyText, [it.key]: e.target.value })}
            />
          </label>
          {product.presentations.length > 1 ? (
            <label className={styles.field}>
              <span>Presentación</span>
              <select
                className={styles.input}
                value={it.presentationId ?? ''}
                onChange={(e) => updateItem(it.key, { presentationId: e.target.value || null })}
              >
                {product.presentations.map((pr) => (
                  <option key={pr.id ?? 'base'} value={pr.id ?? ''}>
                    {pr.name} ({fmtQty(pr.factor)} {product.unit.toLowerCase()})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className={styles.field}>
              <span>Presentación</span>
              <span className={styles.static}>{pres.name}</span>
            </div>
          )}
          {type === 'VENTA' && (
            <label className={styles.field}>
              <span>Precio c/u{packing ? ` (por ${it.packageSaid})` : ''}</span>
              <input
                className={styles.input}
                inputMode="decimal"
                placeholder={pres.price.toFixed(2)}
                value={priceText[it.key] ?? ''}
                onChange={(e) => setPriceText({ ...priceText, [it.key]: e.target.value })}
              />
            </label>
          )}
        </div>
        {q === null && <small className={styles.error}>Escribe una cantidad mayor que cero.</small>}
        {packing && packBox(it, type)}
        {type === 'VENTA' && (
          <small>
            {money(unitPrice)} c/u · subtotal {money(unitPrice * (eff.qty ?? 0))}
            {eff.unitPrice !== null && Math.abs(eff.unitPrice - eff.listPrice) >= 0.005
              ? ` · precio de lista ${money(eff.listPrice)}, solo para esta venta`
              : ''}
          </small>
        )}
        {type === 'ENTRADA' && costField(it)}
        {type === 'ENTRADA' && costOf(it) !== null && !packing && (
          <small>
            Costo {money(costOf(it)!)} c/u · se vende a {money(pres.price)}
            {costOf(it)! > 0 ? ` · ganas ${money(pres.price - costOf(it)!)}` : ''}
          </small>
        )}
        <small className={after < 0 ? styles.error : styles.unit}>
          Stock: {stockText(product, before)} → {stockText(product, after)}
          {after < 0 && type !== 'ENTRADA' ? ' (no alcanza)' : ''}
        </small>
      </li>
    )
  }

  function renderPriceChange(c: ProposalPriceChange) {
    if (!c.product) {
      const what =
        c.mode === 'FIJO'
          ? `a ${money(c.value)}`
          : c.mode === 'MONTO'
            ? `${c.value >= 0 ? '+' : '-'}${money(Math.abs(c.value))}`
            : `${c.value >= 0 ? '+' : ''}${c.value}%`
      return (
        <li key={c.key} className={styles.item}>
          <div className={styles.itemHead}>
            <strong>¿A cuál le cambio el precio ({what})?</strong>
            {removeBtn('priceChanges', c.key)}
          </div>
          {c.linkedItemKey && <small className={styles.unit}>Se elige solo cuando eliges el producto de arriba.</small>}
          <div className={styles.choices}>
            {c.candidates.map((p) => (
              <button key={p.id} type="button" className={styles.choice} onClick={() => choosePriceProduct(c, p)}>
                {p.name}
                <small>ahora {money(defaultPresentation(p)?.price ?? p.basePrice)}</small>
              </button>
            ))}
          </div>
        </li>
      )
    }
    const product = c.product
    const n = parseNum(priceText[c.key])
    const costBase = costBaseOf(product)
    const gain = n !== null && costBase !== null ? gainText(n, costBase * c.targetFactor) : null
    return (
      <li key={c.key} className={styles.item}>
        <div className={styles.itemHead}>
          <strong>
            {product.name} · {c.targetName.toLowerCase()}
          </strong>
          {removeBtn('priceChanges', c.key)}
        </div>
        <div className={styles.row}>
          <div className={styles.field}>
            <span>Antes</span>
            <span className={styles.static}>{money(c.oldPrice)}</span>
          </div>
          <label className={styles.field}>
            <span>Ahora</span>
            <input
              className={styles.input}
              inputMode="decimal"
              value={priceText[c.key] ?? ''}
              onChange={(e) => setPriceText({ ...priceText, [c.key]: e.target.value })}
            />
          </label>
        </div>
        {(n === null || n <= 0) && <small className={styles.error}>Escribe un precio mayor que cero.</small>}
        {n !== null && Math.abs(n - c.oldPrice) < 0.005 && (
          <small className={styles.unit}>Es el mismo precio de antes.</small>
        )}
        {gain && <small>{gain}</small>}
        {c.targetFactor !== 1 && (
          <small className={styles.unit}>
            Solo cambia esta presentación; el precio por {product.unit.toLowerCase()} queda igual.
          </small>
        )}
      </li>
    )
  }

  function renderCard() {
    if (!proposal) return null
    const saving = phase === 'saving'
    return (
      <div className={styles.proposal}>
        {movements.map((m) => (
          <div key={m.key} className={`${styles.movement} ${styles['mov' + m.type]}`}>
            <div className={styles.movementHead}>
              <strong>{movementTitle(m)}</strong>
              <select
                className={styles.typeSelect}
                aria-label="Cambiar qué es"
                value={m.type}
                onChange={(e) => updateMovement(m.key, { type: e.target.value as AssistantType })}
              >
                {(Object.keys(TYPE_LABEL) as AssistantType[]).map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </div>
            <ul className={styles.items}>{m.items.map((it) => renderItem(it, m.type))}</ul>

            {m.type === 'VENTA' && (
              <div className={styles.row}>
                <label className={styles.field}>
                  <span>Pago</span>
                  <select
                    className={styles.input}
                    value={payOf(m)}
                    onChange={(e) => setPayOf(m, e.target.value as PayChoice)}
                  >
                    <option value="EFECTIVO">Efectivo</option>
                    <option value="YAPE">Yape</option>
                    <option value="TRANSFERENCIA">Transferencia</option>
                    <option value="TARJETA">Tarjeta</option>
                  </select>
                </label>
                <label className={styles.field}>
                  <span>Cliente (opcional)</span>
                  <input
                    className={styles.input}
                    maxLength={100}
                    value={m.customerName ?? ''}
                    onChange={(e) => updateMovement(m.key, { customerName: e.target.value })}
                  />
                </label>
              </div>
            )}
            {m.type === 'ENTRADA' && (
              <label className={styles.field}>
                <span>Proveedor (opcional)</span>
                <input
                  className={styles.input}
                  maxLength={120}
                  value={m.supplierName ?? ''}
                  onChange={(e) => updateMovement(m.key, { supplierName: e.target.value })}
                />
              </label>
            )}
            {m.type === 'SALIDA' && (
              <>
                <label className={styles.field}>
                  <span>Motivo (por ejemplo: se rompió, uso de la casa)</span>
                  <input
                    className={styles.input}
                    maxLength={200}
                    value={m.reason ?? ''}
                    onChange={(e) => updateMovement(m.key, { reason: e.target.value })}
                  />
                </label>
                {!isAdmin && <p className={styles.error}>Solo un administrador puede registrar salidas sin venta.</p>}
                {m.items.some(isNew) && (
                  <p className={styles.error}>Una salida solo puede ser de productos que ya existen.</p>
                )}
              </>
            )}

            {m.type === 'VENTA' && <p className={styles.total}>Total: {money(totalOf(m))}</p>}
          </div>
        ))}

        {priceChanges.length > 0 && (
          <div className={styles.block}>
            <div className={styles.label}>💲 Cambiar precio de venta</div>
            <ul className={styles.items}>{priceChanges.map(renderPriceChange)}</ul>
          </div>
        )}

        {newProducts.length > 0 && (
          <div className={styles.block}>
            <div className={styles.label}>➕ Producto nuevo en el catálogo</div>
            <ul className={styles.items}>
              {newProducts.map((n) => (
                <li key={n.key} className={`${styles.item} ${styles.newItem}`}>
                  <div className={styles.itemHead}>
                    <strong>{n.name || n.said}</strong>
                    {removeBtn('newProducts', n.key)}
                  </div>
                  {n.similar.length > 0 && (
                    <div className={styles.askBox}>
                      <strong>Ya hay productos parecidos. ¿Es alguno de estos?</strong>
                      <div className={styles.choices}>
                        {n.similar.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            className={styles.choice}
                            onClick={() => removeFrom('newProducts', n.key)}
                          >
                            Es «{s.name}», no crear otro
                            <small>{pricesText(s)}</small>
                          </button>
                        ))}
                      </div>
                      <label className={styles.check}>
                        <input
                          type="checkbox"
                          checked={!!newOk[n.key]}
                          onChange={(e) => {
                            setNewOk({ ...newOk, [n.key]: e.target.checked })
                            if (e.target.checked) newOkMemory.current.add(norm(n.name))
                            else newOkMemory.current.delete(norm(n.name))
                          }}
                        />
                        <span>No, es un producto distinto: créalo</span>
                      </label>
                    </div>
                  )}
                  <label className={styles.field}>
                    <span>Nombre</span>
                    <input
                      className={styles.input}
                      maxLength={120}
                      value={n.name}
                      onChange={(e) => updateNewProduct(n.key, { name: e.target.value })}
                    />
                  </label>
                  <div className={styles.row}>
                    <label className={styles.field}>
                      <span>Se vende por</span>
                      <select
                        className={styles.input}
                        value={n.unit}
                        onChange={(e) => updateNewProduct(n.key, { unit: e.target.value as AssistantUnit })}
                      >
                        {UNIT_OPTIONS.map((u) => (
                          <option key={u} value={u}>
                            {u.toLowerCase()}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={styles.field}>
                      <span>Precio de venta</span>
                      <input
                        className={styles.input}
                        inputMode="decimal"
                        placeholder="S/"
                        value={priceText[n.key] ?? ''}
                        onChange={(e) => setPriceText({ ...priceText, [n.key]: e.target.value })}
                      />
                    </label>
                    <label className={styles.field}>
                      <span>Cuántos hay</span>
                      <input
                        className={styles.input}
                        inputMode="decimal"
                        placeholder="0"
                        value={qtyText[n.key] ?? ''}
                        onChange={(e) => setQtyText({ ...qtyText, [n.key]: e.target.value })}
                      />
                    </label>
                  </div>
                  {!((parseNum(priceText[n.key]) ?? 0) > 0) && (
                    <small className={styles.error}>Escribe el precio de venta.</small>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {newPresentations.length > 0 && (
          <div className={styles.block}>
            <div className={styles.label}>📦 Nueva forma de venta (mismo stock)</div>
            <ul className={styles.items}>
              {newPresentations.map((r) => (
                <li key={r.key} className={styles.item}>
                  <div className={styles.itemHead}>
                    <strong>
                      {r.product.name} · {r.name}
                    </strong>
                    {removeBtn('newPresentations', r.key)}
                  </div>
                  <div className={styles.row}>
                    <label className={styles.field}>
                      <span>Trae ({r.product.unit.toLowerCase()})</span>
                      <input
                        className={styles.input}
                        inputMode="decimal"
                        value={qtyText[r.key] ?? ''}
                        onChange={(e) => setQtyText({ ...qtyText, [r.key]: e.target.value })}
                      />
                    </label>
                    <label className={styles.field}>
                      <span>Precio (vacío = calculado)</span>
                      <input
                        className={styles.input}
                        inputMode="decimal"
                        placeholder={money(r.product.basePrice * (qtyOf(r.key) ?? 0))}
                        value={priceText[r.key] ?? ''}
                        onChange={(e) => setPriceText({ ...priceText, [r.key]: e.target.value })}
                      />
                    </label>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {counts.length > 0 && (
          <div className={styles.block}>
            <div className={styles.label}>🔢 Conteo (deja el stock igual a lo contado)</div>
            <ul className={styles.items}>
              {counts.map((c) => {
                const pres = presentationOf(c.product, c.presentationId)
                const n = parseNum(qtyText[c.key])
                const newStock = n !== null ? n * pres.factor : null
                return (
                  <li key={c.key} className={styles.item}>
                    <div className={styles.itemHead}>
                      <strong>{c.product.name}</strong>
                      {removeBtn('counts', c.key)}
                    </div>
                    <label className={styles.field}>
                      <span>Hay ({pres.name.toLowerCase()})</span>
                      <input
                        className={styles.input}
                        inputMode="decimal"
                        value={qtyText[c.key] ?? ''}
                        onChange={(e) => setQtyText({ ...qtyText, [c.key]: e.target.value })}
                      />
                    </label>
                    <small className={styles.unit}>
                      Sistema: {stockText(c.product, c.product.stock)}
                      {newStock !== null && newStock >= 0 ? ` → ${stockText(c.product, newStock)}` : ''}
                    </small>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {deactivations.length > 0 && (
          <div className={styles.block}>
            <div className={styles.label}>🗑️ Quitar del catálogo (el historial se guarda)</div>
            <ul className={styles.items}>
              {deactivations.map((d) => (
                <li key={d.key} className={`${styles.item} ${styles.missing}`}>
                  <div className={styles.itemHead}>
                    <strong>{d.product.name}</strong>
                    {removeBtn('deactivations', d.key)}
                  </div>
                  {d.product.stock > 0 && (
                    <small className={styles.error}>
                      Todavía tiene {stockText(d.product, d.product.stock)} en stock. Ya no aparecerá para vender.
                    </small>
                  )}
                  {usedIds.has(d.product.id) && (
                    <small className={styles.error}>
                      Este producto también está en otra línea de arriba: quita una de las dos.
                    </small>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {notes.length > 0 && (
          <div className={styles.block}>
            <div className={styles.label}>📝 Anotaré para revisar después</div>
            <ul className={styles.items}>
              {notes.map((n) => (
                <li key={n.key} className={`${styles.item} ${styles.noteItem}`}>
                  <div className={styles.itemHead}>
                    <span>{n.text}</span>
                    {removeBtn('notes', n.key)}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {productEdits.length + presentationEdits.length + reactivations.length + noteReviews.length > 0 && (
          <div className={styles.block}>
            <div className={styles.label}>✏️ Cambios del catálogo</div>
            <ul className={styles.items}>
              {productEdits.map((e) => (
                <li key={e.key} className={styles.item}>
                  <div className={styles.itemHead}>
                    <span>
                      <strong>{e.product.name}</strong>: {productEditText(e)}
                    </span>
                    {removeBtn('productEdits', e.key)}
                  </div>
                </li>
              ))}
              {presentationEdits.map((e) => (
                <li key={e.key} className={styles.item}>
                  <div className={styles.itemHead}>
                    <span>
                      <strong>{e.product.name}</strong>, {e.presentation.name.toLowerCase()}: {presentationEditText(e)}
                    </span>
                    {removeBtn('presentationEdits', e.key)}
                  </div>
                </li>
              ))}
              {reactivations.map((r) => (
                <li key={r.key} className={styles.item}>
                  <div className={styles.itemHead}>
                    <span>
                      ♻️ Volver a activar <strong>{r.product!.name}</strong>
                    </span>
                    {removeBtn('reactivations', r.key)}
                  </div>
                </li>
              ))}
              {noteReviews.map((n) => (
                <li key={n.key} className={`${styles.item} ${styles.noteItem}`}>
                  <div className={styles.itemHead}>
                    <span>✅ Marcar revisada: {n.text}</span>
                    {removeBtn('noteReviews', n.key)}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {understood.length > 0 && <p className={styles.empty}>🔎 Entendí: {understood.join('; ')}</p>}

        {!hasMovement && !hasActions && pending.length + notFound.length === 0 && (
          <p className={styles.empty}>Ya no queda nada para guardar.</p>
        )}

        {shortStock.length > 0 && (
          <p className={styles.error}>
            No alcanza el stock de {shortStock.join(', ')}. Corrige la cantidad, o si también llegó, dilo en el mismo
            mensaje para que se sume primero.
          </p>
        )}
        {(pending.length > 0 || unresolvedPrice) && (
          <p className={styles.unit}>Elige el producto donde te pregunto “¿Cuál…?”.</p>
        )}
        {notFound.length > 0 && (
          <p className={styles.unit}>Hay productos que no encontré: regístralos como nuevos o quítalos.</p>
        )}
        {packPending && <p className={styles.unit}>Dime cuánto trae cada caja o paquete, o elige “solo anotarlo”.</p>}

        {missingCost.length > 0 && (
          <div className={styles.askBox}>
            <strong>Me falta un dato (opcional)</strong>
            <span>
              ¿A cuánto compraste {missingCost.join(', ')}? Escríbelo arriba en “Costo de compra”. Si no lo sabes, puedes
              guardar igual.
            </span>
          </div>
        )}

        {saveError && (
          <p className={styles.error} role="alert">
            {saveError}
          </p>
        )}

        <div className={styles.actions}>
          <Button variant="success" size="large" disabled={!canSave} onClick={save}>
            {saving ? 'Guardando…' : 'Sí, guardar'}
          </Button>
          <Button variant="outline" disabled={saving} onClick={cancel}>
            Cancelar
          </Button>
        </div>
      </div>
    )
  }

  function renderLookups(lookups: ProposalLookup[]) {
    return lookups.map((l, i) => (
      <div key={i} className={styles.lookup}>
        <strong>Precios de “{l.query}”</strong>
        {l.products.length === 0 ? (
          <span>No encontré productos con ese nombre.</span>
        ) : (
          <ul className={styles.lookupList}>
            {l.products.map((p) => (
              <li key={p.id}>
                <strong>{p.name}</strong>: {pricesText(p)}
                <small className={styles.unit}> · stock {stockText(p, p.stock)}</small>
              </li>
            ))}
          </ul>
        )}
        {(l.related ?? []).length > 0 && (
          <small className={styles.unit}>
            También tenemos: {(l.related ?? []).map((p) => `${p.name} (${money(p.basePrice)})`).join(', ')}
          </small>
        )}
      </div>
    ))
  }

  function renderSaved(result: SavedResult) {
    return (
      <>
        <p className={styles.ok}>✅ {result.error ? 'Guardé solo una parte' : 'Listo, guardé todo'}</p>
        {result.movements.length > 0 && (
          <ul className={styles.lines}>
            {result.movements.map((mv) => (
              <li key={mv.number}>
                <strong>
                  {SAVED_LABEL[mv.type]} {mv.number}
                </strong>
                {typeof mv.total === 'number' ? ` · total ${money(mv.total)}` : ''}
              </li>
            ))}
          </ul>
        )}
        {result.error && (
          <p className={styles.error} role="alert">
            {result.error}
          </p>
        )}
        {result.lines.length > 0 && (
          <ul className={styles.lines}>
            {result.lines.map((l, i) => (
              <li key={i}>
                <strong>{l.name}</strong>: {l.text}
              </li>
            ))}
          </ul>
        )}
        {result.notes ? (
          <p className={styles.unit}>
            📝 Anoté {result.notes} {result.notes === 1 ? 'observación' : 'observaciones'} para revisar después.
          </p>
        ) : null}
      </>
    )
  }

  const lastUserId = [...entries].reverse().find((e) => e.kind === 'user')?.id ?? null
  const busy = phase === 'thinking' || phase === 'saving'

  function submitText() {
    const t = text.trim()
    if (!t || !hasKey || phase !== 'idle') return
    void interpret({ text: t })
  }

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
        <div className={styles.topRow}>
          <h1 className={styles.title}>🎤 Asistente</h1>
          <Link href="/asistente/telegram" className={styles.notesLink}>
            ✈️ Telegram
          </Link>
          {isAdmin && (
            <Link href="/asistente/observaciones" className={styles.notesLink}>
              📝 Observaciones{pendingNotes > 0 ? ` (${pendingNotes})` : ''}
            </Link>
          )}
        </div>

        {!hasKey && (
          <p className={styles.warning}>
            Todavía falta conectar la IA (la clave de Groq). Mientras tanto, usa Entradas o Caja.
          </p>
        )}

        <div className={styles.log}>
          <div className={`${styles.bubble} ${styles.bot}`}>
            <p>
              Hola, {user.fullName.split(' ')[0]}. Cuéntame qué llegó, qué vendiste o qué salió, todo junto si quieres.
              También puedo cambiar precios, anotar un conteo o decirte a cuánto está algo.
            </p>
            <small className={styles.unit}>
              Ej.: “Llegaron 20 calaminas JR a 28 soles” · “¿A cuánto está el clavo?” · “Vendí 2 kilos de clavo de 2
              pulgadas, pagó con Yape”. Antes de guardar te muestro todo para que lo confirmes.
            </small>
          </div>

          {entries.map((e) => {
            if (e.kind === 'user') {
              return (
                <div key={e.id} className={styles.userWrap}>
                  <div className={`${styles.bubble} ${styles.me}`}>
                    <p>
                      {e.audio ? '🎤 ' : ''}
                      {e.text}
                    </p>
                  </div>
                  {e.id === lastUserId && phase === 'idle' && hasKey && (
                    <button
                      type="button"
                      className={styles.fix}
                      onClick={() => {
                        setText(e.text)
                        setReplaceFrom(e.history)
                      }}
                    >
                      ✏️ Corregir lo que dije
                    </button>
                  )}
                </div>
              )
            }
            if (e.kind === 'assistant') {
              const live = e.id === cardId && !!proposal
              return (
                <div key={e.id} className={`${styles.bubble} ${styles.bot} ${live ? styles.wide : ''}`}>
                  {e.text && <p className={live && proposal?.question ? styles.question : undefined}>{e.text}</p>}
                  {e.lookups.length > 0 && renderLookups(e.lookups)}
                  {live && renderCard()}
                  {!live && e.card && e.card !== 'viva' && <small className={styles.unit}>{CARD_NOTE[e.card]}</small>}
                </div>
              )
            }
            if (e.kind === 'saved') {
              return (
                <div key={e.id} className={`${styles.bubble} ${styles.bot} ${styles.savedBubble}`}>
                  {renderSaved(e.result)}
                </div>
              )
            }
            if (e.kind === 'info') {
              return (
                <div key={e.id} className={`${styles.bubble} ${styles.bot}`}>
                  <p>{e.text}</p>
                </div>
              )
            }
            return (
              <div key={e.id} className={`${styles.bubble} ${styles.bot} ${styles.errorBubble}`} role="alert">
                <p>{e.text}</p>
              </div>
            )
          })}

          {phase === 'thinking' && (
            <div className={`${styles.bubble} ${styles.bot} ${styles.thinking}`} role="status">
              <Spinner size="sm" />
              <p>Pensando…</p>
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form
          className={styles.composer}
          onSubmit={(e) => {
            e.preventDefault()
            submitText()
          }}
        >
          {replaceFrom && (
            <div className={styles.replacing}>
              <span>Corrigiendo tu último mensaje</span>
              <button
                type="button"
                aria-label="No corregir"
                onClick={() => {
                  setReplaceFrom(null)
                  setText('')
                }}
              >
                ✕
              </button>
            </div>
          )}
          <div className={styles.composerRow}>
            {phase === 'recording' ? (
              <button type="button" className={`${styles.micBtn} ${styles.recording}`} onClick={stopRecording}>
                ⏹ {seconds}s
              </button>
            ) : (
              <button
                type="button"
                className={styles.micBtn}
                onClick={startRecording}
                disabled={!hasKey || busy}
                aria-label="Hablar"
              >
                🎤
              </button>
            )}
            <textarea
              className={`${styles.input} ${styles.composerInput}`}
              rows={2}
              maxLength={2000}
              placeholder={proposal ? 'Responde o corrige aquí…' : 'Escribe o toca el micrófono…'}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  submitText()
                }
              }}
              disabled={!hasKey || phase === 'recording'}
            />
            <button
              type="submit"
              className={styles.sendBtn}
              disabled={!hasKey || phase !== 'idle' || !text.trim()}
              aria-label="Enviar"
            >
              ➤
            </button>
          </div>
        </form>
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
