'use client'

import { useEffect, useRef, useState } from 'react'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import type { CatalogProduct, Proposal, ProposalItem, AssistantType } from '@backend/API/assistant'
import styles from './asistente.module.css'

interface AsistenteViewProps {
  user: { fullName: string; role: string }
  hasKey: boolean
}

type Phase = 'idle' | 'recording' | 'thinking' | 'review' | 'saving' | 'done'
type PayChoice = 'EFECTIVO' | 'YAPE' | 'TARJETA' | 'TRANSFERENCIA'

interface SavedResult {
  type: AssistantType
  number: string
  total?: number
  lines: { name: string; text: string }[]
}

const MAX_SECONDS = 60

const TYPE_LABEL: Record<AssistantType, string> = {
  ENTRADA: '📥 Llegó mercadería',
  VENTA: '🧾 Venta',
  SALIDA: '📤 Salida sin venta',
}

const SAVED_LABEL: Record<AssistantType, string> = {
  ENTRADA: 'Listo, guardé la entrada',
  VENTA: 'Listo, guardé la venta',
  SALIDA: 'Listo, guardé la salida',
}

function fmtQty(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

function money(n: number) {
  return `S/ ${n.toFixed(2)}`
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

function presentationOf(item: ProposalItem) {
  if (!item.product) return null
  return item.product.presentations.find((p) => p.id === item.presentationId) ?? item.product.presentations[0]
}

export function AsistenteView({ user, hasKey }: AsistenteViewProps) {
  const isAdmin = user.role === 'ADMIN' || user.role === 'SUPERADMIN'
  const [phase, setPhase] = useState<Phase>('idle')
  const [text, setText] = useState('')
  const [transcript, setTranscript] = useState('')
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [qtyText, setQtyText] = useState<Record<string, string>>({})
  const [pay, setPay] = useState<PayChoice>('EFECTIVO')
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
    setPay('EFECTIVO')
    setResult(null)
    setError(null)
  }

  function loadProposal(p: Proposal, heard: string) {
    setTranscript(heard)
    setProposal(p)
    setQtyText(Object.fromEntries(p.items.map((it) => [it.key, fmtQty(it.qty)])))
    setPay(p.paidWithYape ? 'YAPE' : p.paymentMethod)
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
    setProposal((p) => (p ? { ...p, items: p.items.map((it) => (it.key === key ? { ...it, ...change } : it)) } : p))
  }

  function chooseCandidate(item: ProposalItem, product: CatalogProduct) {
    const def = product.presentations.find((pr) => pr.isDefault) ?? product.presentations[0]
    updateItem(item.key, { product, status: 'ok', candidates: [], presentationId: def?.id ?? null })
  }

  function removeItem(key: string) {
    setProposal((p) => (p ? { ...p, items: p.items.filter((it) => it.key !== key) } : p))
  }

  function qtyOf(item: ProposalItem) {
    const n = Number((qtyText[item.key] ?? '').replace(',', '.'))
    return Number.isFinite(n) && n > 0 ? n : null
  }

  async function save() {
    if (!proposal?.type) return
    setError(null)
    const ready = proposal.items.filter((it) => it.status === 'ok' && it.product)
    const items = ready.map((it) => ({
      productId: it.product!.id,
      presentationId: it.presentationId,
      qty: qtyOf(it)!,
      unitCost: proposal.type === 'ENTRADA' ? it.unitCost : null,
    }))
    setPhase('saving')
    try {
      const res = await fetch('/api/asistente/confirmar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: proposal.type,
          rawText: transcript,
          items,
          paymentMethod: pay === 'YAPE' ? 'TRANSFERENCIA' : pay,
          paidWithYape: pay === 'YAPE',
          customerName: proposal.customerName,
          supplierName: proposal.supplierName,
          reason: proposal.reason,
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
      setError('No hay conexión. No se guardó nada; intenta de nuevo.')
      setPhase('review')
    }
  }

  // ── Cálculos para la revisión ────────────────────────────────────────────
  const items = proposal?.items ?? []
  const pending = items.filter((it) => it.status === 'elegir')
  const notFound = items.filter((it) => it.status === 'no_encontrado')
  const ready = items.filter((it) => it.status === 'ok' && it.product)
  const badQty = ready.some((it) => qtyOf(it) === null)
  const total = ready.reduce((sum, it) => sum + (presentationOf(it)?.price ?? 0) * (qtyOf(it) ?? 0), 0)
  const missingReason = proposal?.type === 'SALIDA' && !proposal.reason?.trim()
  const canSave =
    phase === 'review' &&
    !!proposal?.type &&
    ready.length > 0 &&
    pending.length === 0 &&
    notFound.length === 0 &&
    !badQty &&
    !missingReason &&
    (proposal.type !== 'SALIDA' || isAdmin)

  function stockAfter(it: ProposalItem) {
    const pres = presentationOf(it)
    const base = (qtyOf(it) ?? 0) * (pres?.factor ?? 1)
    const sign = proposal?.type === 'ENTRADA' ? 1 : -1
    return it.product!.stock + sign * base
  }

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
        <h1 className={styles.title}>🎤 Asistente</h1>
        <p className={styles.help}>
          Cuéntame qué llegó, qué vendiste o qué salió. Puedes hablar o escribir. Antes de guardar te muestro todo
          para que lo confirmes.
        </p>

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
                <small>Ej.: “Me llegaron 2 paquetes de cinta aislante”</small>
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
                placeholder="Ej.: vendí 3 tubos de media y un kilo de alambre, pagó con Yape"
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
            {transcript && (
              <p className={styles.heard}>
                Entendí: <em>“{transcript}”</em>
              </p>
            )}
            {proposal.question && <p className={styles.question}>{proposal.question}</p>}

            <div>
              <div className={styles.label}>¿Qué es?</div>
              <div className={styles.types}>
                {(Object.keys(TYPE_LABEL) as AssistantType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`${styles.typeBtn} ${proposal.type === t ? styles.typeActive : ''}`}
                    onClick={() => setProposal({ ...proposal, type: t })}
                  >
                    {TYPE_LABEL[t]}
                  </button>
                ))}
              </div>
            </div>

            {items.length === 0 && <p className={styles.empty}>No encontré productos en el mensaje.</p>}

            <ul className={styles.items}>
              {items.map((it) => {
                if (it.status === 'elegir') {
                  return (
                    <li key={it.key} className={styles.item}>
                      <div className={styles.itemHead}>
                        <strong>¿Cuál es “{it.said}”?</strong>
                        <button type="button" className={styles.remove} onClick={() => removeItem(it.key)} aria-label="Quitar">
                          ✕
                        </button>
                      </div>
                      <div className={styles.choices}>
                        {it.candidates.map((c) => (
                          <button key={c.id} type="button" className={styles.choice} onClick={() => chooseCandidate(it, c)}>
                            {c.name}
                            <small>stock {fmtQty(c.stock)} {c.unit.toLowerCase()}</small>
                          </button>
                        ))}
                      </div>
                    </li>
                  )
                }
                if (it.status === 'no_encontrado' || !it.product) {
                  return (
                    <li key={it.key} className={`${styles.item} ${styles.missing}`}>
                      <div className={styles.itemHead}>
                        <strong>No encontré “{it.said}”</strong>
                        <button type="button" className={styles.remove} onClick={() => removeItem(it.key)} aria-label="Quitar">
                          ✕
                        </button>
                      </div>
                      <small>Si es un producto nuevo, agrégalo primero en Productos. Quítalo de esta lista para seguir.</small>
                    </li>
                  )
                }
                const pres = presentationOf(it)
                const q = qtyOf(it)
                const after = stockAfter(it)
                return (
                  <li key={it.key} className={styles.item}>
                    <div className={styles.itemHead}>
                      <strong>{it.product.name}</strong>
                      <button type="button" className={styles.remove} onClick={() => removeItem(it.key)} aria-label="Quitar">
                        ✕
                      </button>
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
                      {it.product.presentations.length > 1 ? (
                        <label className={styles.field}>
                          <span>Presentación</span>
                          <select
                            className={styles.input}
                            value={it.presentationId ?? ''}
                            onChange={(e) => updateItem(it.key, { presentationId: e.target.value || null })}
                          >
                            {it.product.presentations.map((pr) => (
                              <option key={pr.id ?? 'base'} value={pr.id ?? ''}>
                                {pr.name} ({fmtQty(pr.factor)} {it.product!.unit.toLowerCase()})
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <div className={styles.field}>
                          <span>Presentación</span>
                          <span className={styles.static}>{pres?.name ?? it.product.unit}</span>
                        </div>
                      )}
                    </div>
                    {q === null && <small className={styles.error}>Escribe una cantidad mayor que cero.</small>}
                    {proposal.type === 'VENTA' && pres && (
                      <small>
                        {money(pres.price)} c/u · subtotal {money(pres.price * (q ?? 0))}
                      </small>
                    )}
                    {proposal.type === 'ENTRADA' && it.unitCost !== null && <small>Costo {money(it.unitCost)} c/u</small>}
                    <small className={after < 0 ? styles.error : styles.unit}>
                      Stock: {fmtQty(it.product.stock)} → {fmtQty(after)} {it.product.unit.toLowerCase()}
                      {after < 0 ? ' (no alcanza)' : ''}
                    </small>
                  </li>
                )
              })}
            </ul>

            {proposal.type === 'VENTA' && (
              <div className={styles.row}>
                <label className={styles.field}>
                  <span>Pago</span>
                  <select className={styles.input} value={pay} onChange={(e) => setPay(e.target.value as PayChoice)}>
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
                    value={proposal.customerName ?? ''}
                    onChange={(e) => setProposal({ ...proposal, customerName: e.target.value })}
                  />
                </label>
              </div>
            )}
            {proposal.type === 'ENTRADA' && (
              <label className={styles.field}>
                <span>Proveedor (opcional)</span>
                <input
                  className={styles.input}
                  maxLength={120}
                  value={proposal.supplierName ?? ''}
                  onChange={(e) => setProposal({ ...proposal, supplierName: e.target.value })}
                />
              </label>
            )}
            {proposal.type === 'SALIDA' && (
              <>
                <label className={styles.field}>
                  <span>Motivo (por ejemplo: se rompió, uso de la casa)</span>
                  <input
                    className={styles.input}
                    maxLength={200}
                    value={proposal.reason ?? ''}
                    onChange={(e) => setProposal({ ...proposal, reason: e.target.value })}
                  />
                </label>
                {!isAdmin && <p className={styles.error}>Solo un administrador puede registrar salidas sin venta.</p>}
              </>
            )}

            {proposal.type === 'VENTA' && ready.length > 0 && (
              <p className={styles.total}>Total: {money(total)}</p>
            )}

            {!proposal.type && <p className={styles.question}>Elige arriba si es una entrada, una venta o una salida.</p>}
            {pending.length > 0 && <p className={styles.unit}>Elige el producto correcto donde pregunto “¿Cuál es…?”.</p>}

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
            <p className={styles.ok}>
              ✅ {SAVED_LABEL[result.type]} {result.number}
            </p>
            <ul className={styles.lines}>
              {result.lines.map((l, i) => (
                <li key={i}>
                  <strong>{l.name}</strong>: {l.text}
                </li>
              ))}
            </ul>
            {typeof result.total === 'number' && <p className={styles.total}>Total: {money(result.total)}</p>}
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
