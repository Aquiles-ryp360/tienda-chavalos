'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import type {
  AssistantType,
  AssistantUnit,
  CatalogProduct,
  Proposal,
  ProposalItem,
  ProposalMovement,
} from '@backend/API/assistant'
import styles from './asistente.module.css'

interface AsistenteViewProps {
  user: { fullName: string; role: string }
  hasKey: boolean
  pendingNotes: number
}

type Phase = 'idle' | 'recording' | 'thinking' | 'review' | 'saving' | 'done'
type PayChoice = 'EFECTIVO' | 'YAPE' | 'TARJETA' | 'TRANSFERENCIA'

interface SavedResult {
  movements: { type: AssistantType; number: string; total?: number }[]
  notes?: number
  lines: { name: string; text: string }[]
  /** Guardado a medias: qué no se guardó */
  error?: string
}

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

function fmtQty(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

function money(n: number) {
  return `S/ ${n.toFixed(2)}`
}

function parseNum(text: string | undefined) {
  const n = Number((text ?? '').trim().replace(',', '.'))
  return text !== undefined && text.trim() !== '' && Number.isFinite(n) ? n : null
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

function gainText(price: number, cost: number | null) {
  if (cost === null || !(cost > 0)) return null
  const gain = price - cost
  const pct = Math.round((gain / cost) * 100)
  return `costo ${money(cost)} · ganas ${money(gain)} (${pct}%)`
}

export function AsistenteView({ user, hasKey, pendingNotes }: AsistenteViewProps) {
  const isAdmin = user.role === 'ADMIN' || user.role === 'SUPERADMIN'
  const [phase, setPhase] = useState<Phase>('idle')
  const [text, setText] = useState('')
  const [transcript, setTranscript] = useState('')
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [qtyText, setQtyText] = useState<Record<string, string>>({})
  const [priceText, setPriceText] = useState<Record<string, string>>({})
  const [costText, setCostText] = useState<Record<string, string>>({})
  const [result, setResult] = useState<SavedResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [seconds, setSeconds] = useState(0)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      streamRef.current?.getTracks().forEach((t) => t.stop())
    }
  }, [])

  function resetAll() {
    setPhase('idle')
    setText('')
    setTranscript('')
    setProposal(null)
    setQtyText({})
    setPriceText({})
    setCostText({})
    setResult(null)
    setError(null)
  }

  function loadProposal(p: Proposal, heard: string) {
    setTranscript(heard)
    setProposal(p)
    const qty: Record<string, string> = {}
    const price: Record<string, string> = {}
    const cost: Record<string, string> = {}
    for (const it of p.movements.flatMap((m) => m.items)) {
      qty[it.key] = fmtQty(it.qty)
      if (it.unitPrice !== null) price[it.key] = it.unitPrice.toFixed(2)
      if (it.unitCost !== null) cost[it.key] = it.unitCost.toFixed(2)
    }
    for (const c of p.counts) qty[c.key] = fmtQty(c.qty)
    for (const c of p.priceChanges) price[c.key] = c.newPrice.toFixed(2)
    for (const r of p.newPresentations) {
      qty[r.key] = fmtQty(r.factor)
      if (r.price !== null) price[r.key] = r.price.toFixed(2)
    }
    setQtyText(qty)
    setPriceText(price)
    setCostText(cost)
    setPhase('review')
  }

  async function interpret(body: FormData | { text: string }) {
    setError(null)
    setPhase('thinking')
    try {
      const res = await fetch('/api/asistente/interpretar', {
        method: 'POST',
        ...(body instanceof FormData
          ? { body }
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'No se pudo procesar. Intenta de nuevo.')
        setPhase('idle')
        return
      }
      loadProposal(data.proposal as Proposal, String(data.transcript ?? ''))
    } catch {
      setError('No hay conexión. Revisa el internet e intenta de nuevo.')
      setPhase('idle')
    }
  }

  function reinterpret() {
    const t = transcript.trim()
    if (!t) return
    setText(t)
    void interpret({ text: t })
  }

  async function startRecording() {
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Este navegador no permite grabar audio. Puedes escribir el mensaje.')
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
          setError('No se grabó nada. Mantén el teléfono cerca y vuelve a intentar.')
          setPhase('idle')
          return
        }
        const form = new FormData()
        form.append('audio', blob, `voz.${extensionFor(type)}`)
        void interpret(form)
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
      setError('No tengo permiso para usar el micrófono. Actívalo en el navegador o escribe el mensaje.')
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
    const def = product.presentations.find((pr) => pr.isDefault) ?? product.presentations[0]
    updateItem(item.key, { product, status: 'ok', candidates: [], presentationId: def?.id ?? null })
  }

  function makeNew(item: ProposalItem) {
    updateItem(item.key, {
      status: 'nuevo',
      candidates: [],
      newProduct: { name: item.newProduct?.name ?? item.said, unit: item.newProduct?.unit ?? 'UNIDAD' },
    })
  }

  function removeFrom(list: 'items' | 'priceChanges' | 'newPresentations' | 'counts' | 'notes', key: string) {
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
      return next
    })
  }

  function qtyOf(key: string) {
    const n = parseNum(qtyText[key])
    return n !== null && n > 0 ? n : null
  }

  /** VENTA: precio c/u escrito (o null si se deja el de la base) */
  /** Costo de compra c/u escrito en la pantalla (opcional: null si lo dejan vacío) */
  function costOf(it: ProposalItem) {
    const n = parseNum(costText[it.key])
    return n !== null && n >= 0 ? n : null
  }

  function salePriceOf(it: ProposalItem) {
    const n = parseNum(priceText[it.key])
    return n !== null && n > 0 ? n : null
  }

  // ── Cálculos para la revisión ────────────────────────────────────────────
  const movements = proposal?.movements ?? []
  const entries = movements.flatMap((m) => m.items.map((it) => ({ it, m })))
  const items = entries.map((e) => e.it)
  const priceChanges = proposal?.priceChanges ?? []
  const newPresentations = proposal?.newPresentations ?? []
  const counts = proposal?.counts ?? []
  const notes = proposal?.notes ?? []
  const isReady = (it: ProposalItem) => it.status === 'ok' && !!it.product
  const isNew = (it: ProposalItem) => it.status === 'nuevo' && !!it.newProduct
  const pending = items.filter((it) => it.status === 'elegir')
  const notFound = items.filter((it) => it.status === 'no_encontrado')
  const movementItems = entries.filter((e) => isReady(e.it) || isNew(e.it))
  const nameOf = (it: ProposalItem) =>
    it.status === 'nuevo' ? it.newProduct?.name.trim() || 'el producto nuevo' : it.product!.name
  // Datos opcionales que faltan: se pregunta, pero nunca bloquean el guardado
  const missingCost = movementItems.filter((e) => e.m.type === 'ENTRADA' && costOf(e.it) === null).map((e) => nameOf(e.it))
  const badQty = movementItems.some((e) => qtyOf(e.it.key) === null)
  const badNew = movementItems.some(
    (e) => isNew(e.it) && ((e.it.newProduct?.name.trim().length ?? 0) < 2 || salePriceOf(e.it) === null)
  )
  const badPrice =
    priceChanges.some((c) => !((parseNum(priceText[c.key]) ?? 0) > 0)) ||
    newPresentations.some((r) => qtyOf(r.key) === null) ||
    counts.some((c) => parseNum(qtyText[c.key]) === null || (parseNum(qtyText[c.key]) ?? -1) < 0)
  const missingReason = movements.some(
    (m) => m.type === 'SALIDA' && m.items.some((it) => isReady(it) || isNew(it)) && !m.reason?.trim()
  )
  const salidaBlocked = movements.some(
    (m) => m.type === 'SALIDA' && m.items.length > 0 && (!isAdmin || m.items.some(isNew))
  )

  function linePrice(it: ProposalItem) {
    if (!it.product) return salePriceOf(it) ?? 0
    return salePriceOf(it) ?? presentationOf(it.product, it.presentationId).price
  }
  function totalOf(m: ProposalMovement) {
    return m.items.filter((it) => isReady(it) || isNew(it)).reduce((sum, it) => sum + linePrice(it) * (qtyOf(it.key) ?? 0), 0)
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
        const before = running.get(product.id) ?? product.stock
        const base = (qtyOf(it.key) ?? 0) * presentationOf(product, it.presentationId).factor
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
  const hasActions = priceChanges.length + newPresentations.length + counts.length + notes.length > 0
  const movementOk =
    !hasMovement || (!badQty && !badNew && !missingReason && !salidaBlocked && shortStock.length === 0)
  const canSave =
    phase === 'review' &&
    (hasMovement || hasActions) &&
    pending.length === 0 &&
    notFound.length === 0 &&
    movementOk &&
    !badPrice

  /** Costo de 1 unidad base: el que dijo en una entrada de este mensaje o el último registrado */
  function costBaseOf(product: CatalogProduct) {
    const e = entries.find(
      (x) => x.m.type === 'ENTRADA' && x.it.product?.id === product.id && isReady(x.it) && costOf(x.it) !== null
    )
    if (e) return costOf(e.it)! / presentationOf(product, e.it.presentationId).factor
    return product.lastCostBase
  }

  /** Cuántos movimientos del mismo tipo hay antes (para "Venta 2") */
  function movementTitle(m: ProposalMovement) {
    const same = movements.filter((x) => x.type === m.type)
    const n = same.findIndex((x) => x.key === m.key) + 1
    return same.length > 1 ? `${TYPE_LABEL[m.type]} ${n}` : TYPE_LABEL[m.type]
  }

  function costField(it: ProposalItem) {
    const c = costOf(it)
    return (
      <>
        <label className={styles.field}>
          <span>Costo de compra c/u (opcional)</span>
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

  async function save() {
    if (!proposal) return
    setError(null)
    const payloadItem = (it: ProposalItem, type: AssistantType) => {
      const qty = qtyOf(it.key)!
      if (it.status === 'nuevo') {
        return {
          productId: null,
          newProduct: {
            name: it.newProduct!.name.trim(),
            unit: it.newProduct!.unit,
            price: salePriceOf(it)!,
          },
          presentationId: null,
          qty,
          unitCost: type === 'ENTRADA' ? costOf(it) : null,
          unitPrice: null,
        }
      }
      const pres = presentationOf(it.product!, it.presentationId)
      const typed = type === 'VENTA' ? salePriceOf(it) : null
      return {
        productId: it.product!.id,
        presentationId: it.presentationId,
        qty,
        unitCost: type === 'ENTRADA' ? costOf(it) : null,
        unitPrice: typed !== null && Math.abs(typed - pres.price) >= 0.005 ? typed : null,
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
      }))
      .filter((m) => m.items.length > 0)
    setPhase('saving')
    try {
      const res = await fetch('/api/asistente/confirmar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawText: transcript,
          movements: payloadMovements,
          priceChanges: priceChanges.map((c) => ({
            productId: c.product.id,
            presentationId: c.presentationId,
            newPrice: parseNum(priceText[c.key])!,
            said: c.said,
          })),
          newPresentations: newPresentations.map((r) => ({
            productId: r.product.id,
            name: r.name,
            unit: r.unit,
            factor: qtyOf(r.key)!,
            price: (() => {
              const n = parseNum(priceText[r.key])
              return n !== null && n > 0 ? n : null
            })(),
          })),
          counts: counts.map((c) => ({
            productId: c.product.id,
            presentationId: c.presentationId,
            qty: parseNum(qtyText[c.key])!,
          })),
          notes: notes.map((n) => ({ text: n.text, productId: n.productId })),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'No se pudo guardar. Intenta de nuevo.')
        setPhase('review')
        return
      }
      setResult(data as SavedResult)
      setPhase('done')
    } catch {
      setError('No hay conexión. Revisa si se guardó en Ventas o Entradas antes de repetir.')
      setPhase('review')
    }
  }

  const removeBtn = (list: Parameters<typeof removeFrom>[0], key: string) => (
    <button type="button" className={styles.remove} onClick={() => removeFrom(list, key)} aria-label="Quitar">
      ✕
    </button>
  )

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
        <h1 className={styles.title}>🎤 Asistente</h1>
        <p className={styles.help}>
          Cuéntame qué llegó, qué vendiste o qué salió, todo junto si quieres: yo lo separo. También puedes cambiar
          precios, decir cuánto contaste o registrar un producto nuevo. Antes de guardar te muestro todo para que lo
          confirmes.
        </p>
        {isAdmin && (
          <Link href="/asistente/observaciones" className={styles.notesLink}>
            📝 Observaciones para revisar{pendingNotes > 0 ? ` (${pendingNotes})` : ''}
          </Link>
        )}

        {!hasKey && (
          <p className={styles.warning}>
            Todavía falta conectar la IA (la clave de Groq). Mientras tanto, usa Entradas o Caja.
          </p>
        )}

        {(phase === 'idle' || phase === 'recording' || phase === 'thinking') && (
          <section className={styles.card}>
            {phase === 'recording' ? (
              <button type="button" className={`${styles.mic} ${styles.recording}`} onClick={stopRecording}>
                <span className={styles.micIcon}>⏹</span>
                <span>Grabando… {seconds}s</span>
                <small>Toca para terminar</small>
              </button>
            ) : (
              <button
                type="button"
                className={styles.mic}
                onClick={startRecording}
                disabled={!hasKey || phase === 'thinking'}
              >
                <span className={styles.micIcon}>🎤</span>
                <span>{phase === 'thinking' ? 'Pensando…' : 'Toca para hablar'}</span>
                <small>Ej.: “Llegaron 5 calaminas a 20 soles y vendí un codo de 4 pulgadas”</small>
              </button>
            )}

            <div className={styles.or}>o escribe</div>
            <form
              className={styles.textForm}
              onSubmit={(e) => {
                e.preventDefault()
                if (text.trim()) void interpret({ text: text.trim() })
              }}
            >
              <textarea
                className={styles.input}
                rows={3}
                maxLength={2000}
                placeholder="Ej.: vendí 4 clavos de cemento a 2 soles, pagó con Yape"
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={!hasKey || phase !== 'idle'}
              />
              <Button type="submit" disabled={!hasKey || phase !== 'idle' || !text.trim()}>
                {phase === 'thinking' ? 'Pensando…' : 'Enviar'}
              </Button>
            </form>
          </section>
        )}

        {proposal && (phase === 'review' || phase === 'saving') && (
          <section className={styles.card}>
            <label className={styles.field}>
              <span>Entendí (puedes corregirlo):</span>
              <textarea
                className={styles.input}
                rows={2}
                maxLength={2000}
                value={transcript}
                onChange={(e) => setTranscript(e.target.value)}
                disabled={phase === 'saving'}
              />
            </label>
            <Button variant="outline" disabled={phase === 'saving' || !transcript.trim()} onClick={reinterpret}>
              🔄 Volver a interpretar
            </Button>
            {proposal.question && <p className={styles.question}>{proposal.question}</p>}

            {items.length === 0 && !hasActions && <p className={styles.empty}>No encontré nada para guardar en el mensaje.</p>}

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
                <ul className={styles.items}>
                  {m.items.map((it) => {
                    const type = m.type
                    if (it.status === 'elegir') {
                      return (
                        <li key={it.key} className={styles.item}>
                          <div className={styles.itemHead}>
                            <strong>¿Cuál es “{it.said}”?</strong>
                            {removeBtn('items', it.key)}
                          </div>
                          <div className={styles.choices}>
                            {it.candidates.map((c) => (
                              <button key={c.id} type="button" className={styles.choice} onClick={() => chooseCandidate(it, c)}>
                                {c.name}
                                <small>stock {stockText(c, c.stock)}</small>
                              </button>
                            ))}
                            {type !== 'SALIDA' && (
                              <button type="button" className={styles.choice} onClick={() => makeNew(it)}>
                                ➕ Ninguno, es un producto nuevo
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
                                onChange={(e) =>
                                  updateItem(it.key, { newProduct: { ...np, unit: e.target.value as AssistantUnit } })
                                }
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
                    const typedPrice = salePriceOf(it)
                    const unitPrice = typedPrice ?? pres.price
                    return (
                      <li key={it.key} className={styles.item}>
                        <div className={styles.itemHead}>
                          <strong>{product.name}</strong>
                          {removeBtn('items', it.key)}
                        </div>
                        <div className={styles.row}>
                          <label className={styles.field}>
                            <span>Cantidad</span>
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
                              <span>Precio c/u</span>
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
                        {type === 'VENTA' && (
                          <small>
                            {money(unitPrice)} c/u · subtotal {money(unitPrice * (q ?? 0))}
                            {typedPrice !== null && Math.abs(typedPrice - pres.price) >= 0.005
                              ? ` · precio de lista ${money(pres.price)}, solo para esta venta`
                              : ''}
                          </small>
                        )}
                        {type === 'ENTRADA' && costField(it)}
                        {type === 'ENTRADA' && costOf(it) !== null && (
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
                  })}
                </ul>

                {m.type === 'VENTA' && (
                  <div className={styles.row}>
                    <label className={styles.field}>
                      <span>Pago</span>
                      <select className={styles.input} value={payOf(m)} onChange={(e) => setPayOf(m, e.target.value as PayChoice)}>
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
                <ul className={styles.items}>
                  {priceChanges.map((c) => {
                    const n = parseNum(priceText[c.key])
                    const costBase = costBaseOf(c.product)
                    const gain = n !== null && costBase !== null ? gainText(n, costBase * c.targetFactor) : null
                    return (
                      <li key={c.key} className={styles.item}>
                        <div className={styles.itemHead}>
                          <strong>
                            {c.product.name} · {c.targetName.toLowerCase()}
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
                        {gain && <small>{gain}</small>}
                        {c.targetFactor !== 1 && (
                          <small className={styles.unit}>Solo cambia esta presentación; el precio por {c.product.unit.toLowerCase()} queda igual.</small>
                        )}
                      </li>
                    )
                  })}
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

            {shortStock.length > 0 && (
              <p className={styles.error}>
                No alcanza el stock de {shortStock.join(', ')}. Corrige la cantidad, o si también llegó, dilo en el
                mismo mensaje para que se sume primero.
              </p>
            )}
            {pending.length > 0 && <p className={styles.unit}>Elige el producto correcto donde pregunto “¿Cuál es…?”.</p>}
            {notFound.length > 0 && <p className={styles.unit}>Hay productos que no encontré: regístralos como nuevos o quítalos.</p>}

            {missingCost.length > 0 && (
              <div className={styles.askBox}>
                <strong>Me falta un dato (opcional)</strong>
                <span>
                  ¿A cuánto compraste {missingCost.join(', ')}? Escríbelo arriba en “Costo de compra”. Si no lo sabes,
                  puedes guardar igual.
                </span>
              </div>
            )}

            <div className={styles.actions}>
              <Button variant="success" size="large" disabled={!canSave} onClick={save}>
                {phase === 'saving' ? 'Guardando…' : 'Sí, guardar'}
              </Button>
              <Button variant="outline" disabled={phase === 'saving'} onClick={resetAll}>
                Cancelar
              </Button>
            </div>
          </section>
        )}

        {phase === 'done' && result && (
          <section className={`${styles.card} ${styles.doneCard}`}>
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
            <Button size="large" onClick={resetAll}>
              Registrar otra cosa
            </Button>
          </section>
        )}

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
