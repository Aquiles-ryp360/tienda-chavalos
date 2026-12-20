'use client'

import { useEffect, useRef, useState } from 'react'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import { BUSINESS_TIME_ZONE } from '@/lib/business-time'
import type { SerializedEntry } from '@backend/API/entries'
import styles from './entradas.module.css'
import { isAdminRole } from '@backend/API/roles'
import { unitName } from '@backend/API/catalog-report'

interface Presentation {
  id: string
  name: string
  unit: string
  factorToBase: number
  isDefault: boolean
}

interface ProductOption {
  id: string
  sku: string
  name: string
  unit: string
  stock: number
  presentations?: Presentation[]
}

interface DraftItem {
  key: string
  product: ProductOption
  presentationId: string
  qty: string
  unitCost: string
}

interface EntradasViewProps {
  user: { fullName: string; role: string }
  initialEntries: SerializedEntry[]
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString('es-PE', {
    timeZone: BUSINESS_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function fmtQty(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

export function EntradasView({ user, initialEntries }: EntradasViewProps) {
  const isAdmin = isAdminRole(user.role)
  const [entries, setEntries] = useState<SerializedEntry[]>(initialEntries)
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<ProductOption[]>([])
  const [items, setItems] = useState<DraftItem[]>([])
  const [supplierName, setSupplierName] = useState('')
  const [notes, setNotes] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null)
  const searchSeq = useRef(0)

  useEffect(() => {
    const term = search.trim()
    if (term.length < 2) {
      setResults([])
      return
    }
    const seq = ++searchSeq.current
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/products?search=${encodeURIComponent(term)}&isActive=true&includePresentations=1&limit=10`
        )
        if (!res.ok) return
        const data = await res.json()
        if (seq === searchSeq.current) setResults(data.products ?? [])
      } catch {
        /* sin conexión: no mostrar resultados */
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [search])

  const addProduct = (product: ProductOption) => {
    const def = product.presentations?.find((p) => p.isDefault) ?? product.presentations?.[0]
    setItems((prev) => [
      ...prev,
      {
        key: `${product.id}-${Date.now()}`,
        product,
        presentationId: def?.id ?? 'virtual-default',
        qty: '',
        unitCost: '',
      },
    ])
    setSearch('')
    setResults([])
    setConfirming(false)
  }

  const updateItem = (key: string, patch: Partial<DraftItem>) => {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)))
    setConfirming(false)
  }

  const removeItem = (key: string) => {
    setItems((prev) => prev.filter((it) => it.key !== key))
    setConfirming(false)
  }

  const presentationOf = (it: DraftItem) =>
    it.product.presentations?.find((p) => p.id === it.presentationId)

  const baseQtyOf = (it: DraftItem) => {
    const qty = Number(it.qty)
    const factor = presentationOf(it)?.factorToBase ?? 1
    return Number.isFinite(qty) ? qty * factor : 0
  }

  const invalid = items.length === 0 || items.some((it) => !(Number(it.qty) > 0))

  const save = async () => {
    setSaving(true)
    setMessage(null)
    try {
      const res = await fetch('/api/entradas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierName: supplierName.trim() || undefined,
          notes: notes.trim() || undefined,
          items: items.map((it) => ({
            productId: it.product.id,
            presentationId: it.presentationId !== 'virtual-default' ? it.presentationId : undefined,
            qty: Number(it.qty),
            unitCost: it.unitCost.trim() ? Number(it.unitCost) : undefined,
          })),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'No se pudo guardar')
      setEntries((prev) => [data, ...prev])
      setItems([])
      setSupplierName('')
      setNotes('')
      setConfirming(false)
      setMessage({ type: 'ok', text: `Guardado: ${data.entryNumber}` })
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : 'No se pudo guardar' })
    } finally {
      setSaving(false)
    }
  }

  const voidEntry = async (entry: SerializedEntry) => {
    const reason = window.prompt(`¿Anular ${entry.entryNumber}? Se restará del stock lo que sumó.\nMotivo (opcional):`)
    if (reason === null) return
    try {
      const res = await fetch(`/api/entradas/${entry.id}/anular`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'No se pudo anular')
      setEntries((prev) => prev.map((e) => (e.id === data.id ? data : e)))
      setMessage({ type: 'ok', text: `${entry.entryNumber} anulada` })
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : 'No se pudo anular' })
    }
  }

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
        {/* Banda oscura con el título y el buscador */}
        <div className={styles.band}>
          <h1 className={styles.title}>Llegó mercadería</h1>
          <div className={styles.searchWrap}>
            <label className={styles.visuallyHidden} htmlFor="buscar-producto">Buscar producto</label>
            <svg className={styles.searchIcon} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              id="buscar-producto"
              className={styles.search}
              placeholder="¿Qué llegó? Ej.: cemento"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoComplete="off"
            />
            {results.length > 0 && (
              <ul className={styles.results}>
                {results.map((p) => (
                  <li key={p.id}>
                    <button type="button" className={styles.resultBtn} onClick={() => addProduct(p)}>
                      <span className={styles.resultName}>{p.name}</span>
                      <small>{p.sku} · hay {fmtQty(p.stock)} {unitName(p.unit, p.stock)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className={styles.layout}>
          <section className={styles.draft} aria-label="Esta llegada">
            {items.length === 0 ? (
              <p className={styles.empty}>Busca arriba lo que llegó y agrégalo aquí.</p>
            ) : (
              <span className={styles.sectionLabel}>
                {items.length === 1 ? '1 producto en esta llegada' : `${items.length} productos en esta llegada`}
              </span>
            )}

            {items.map((it) => {
              const pres = it.product.presentations ?? []
              const after = it.product.stock + baseQtyOf(it)
              return (
                <div key={it.key} className={styles.item}>
                  <div className={styles.itemHead}>
                    <span className={styles.itemText}>
                      <strong>{it.product.name}</strong>
                      <small>
                        Hay {fmtQty(it.product.stock)} {unitName(it.product.unit, it.product.stock)}
                        {Number(it.qty) > 0 && (
                          <> → quedarán <b className={styles.after}>{fmtQty(after)} {unitName(it.product.unit, after)}</b></>
                        )}
                      </small>
                    </span>
                    <button type="button" className={styles.remove} onClick={() => removeItem(it.key)} aria-label={`Quitar ${it.product.name}`}>
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                        <path d="M6 6l12 12M18 6 6 18" />
                      </svg>
                    </button>
                  </div>
                  <div className={styles.fields}>
                    <label className={styles.field}>
                      <span>Cantidad</span>
                      <input
                        className={`${styles.input} ${styles.qty}`}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        placeholder="0"
                        value={it.qty}
                        onChange={(e) => updateItem(it.key, { qty: e.target.value })}
                      />
                    </label>
                    <label className={styles.field}>
                      <span>En</span>
                      {pres.length > 1 ? (
                        <select
                          className={styles.input}
                          value={it.presentationId}
                          onChange={(e) => updateItem(it.key, { presentationId: e.target.value })}
                        >
                          {pres.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      ) : (
                        <span className={styles.unit}>{pres[0]?.name ?? unitName(it.product.unit)}</span>
                      )}
                    </label>
                    <label className={styles.field}>
                      <span>Costo c/u (opcional)</span>
                      <input
                        className={styles.input}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        placeholder="S/"
                        value={it.unitCost}
                        onChange={(e) => updateItem(it.key, { unitCost: e.target.value })}
                      />
                    </label>
                  </div>
                </div>
              )
            })}

            {items.length > 0 && (
              <>
                <div className={styles.fields}>
                  <label className={styles.field}>
                    <span>Proveedor (opcional)</span>
                    <input
                      className={styles.input}
                      placeholder="Ej.: Distribuidora Juliaca"
                      value={supplierName}
                      onChange={(e) => { setSupplierName(e.target.value); setConfirming(false) }}
                    />
                  </label>
                  <label className={styles.field}>
                    <span>Nota (opcional)</span>
                    <input
                      className={styles.input}
                      value={notes}
                      onChange={(e) => { setNotes(e.target.value); setConfirming(false) }}
                    />
                  </label>
                </div>
                {!confirming ? (
                  <div className={styles.actionBar}>
                    <Button disabled={invalid} onClick={() => setConfirming(true)} className={styles.bigButton}>
                      Revisar y guardar
                    </Button>
                  </div>
                ) : (
                  <div className={styles.confirm}>
                    <p className={styles.confirmTitle}>Se va a sumar al stock:</p>
                    <ol>
                      {items.map((it) => {
                        const base = baseQtyOf(it)
                        return (
                          <li key={it.key}>
                            <b>{it.product.name}</b>: {it.qty} {presentationOf(it)?.name ?? unitName(it.product.unit, Number(it.qty))}.
                            {' '}Pasa de {fmtQty(it.product.stock)} a {fmtQty(it.product.stock + base)}.
                          </li>
                        )
                      })}
                    </ol>
                    <div className={styles.confirmButtons}>
                      <Button variant="success" disabled={saving} onClick={save}>{saving ? 'Guardando…' : 'Sí, guardar'}</Button>
                      <Button variant="outline" disabled={saving} onClick={() => setConfirming(false)}>Corregir</Button>
                    </div>
                  </div>
                )}
              </>
            )}
            {message && (
              <p className={message.type === 'ok' ? styles.ok : styles.error} role="status">{message.text}</p>
            )}
          </section>

          <section className={styles.historySection} aria-label="Historial">
            <h2 className={styles.subtitle}>Llegadas anteriores</h2>
            {entries.length === 0 ? (
              <p className={styles.empty}>Todavía no hay llegadas registradas.</p>
            ) : (
              <ul className={styles.history}>
                {entries.map((entry) => (
                  <li key={entry.id} className={`${styles.entry} ${entry.status === 'ANULADA' ? styles.voided : ''}`}>
                    <div className={styles.entryHead}>
                      <strong>{entry.entryNumber}</strong>
                      <small>{formatDateTime(entry.createdAt)} · {entry.user.fullName}{entry.source === 'CHAT' ? ' · chat' : ''}</small>
                    </div>
                    <ul className={styles.lines}>
                      {entry.items.map((item) => (
                        <li key={item.id}>
                          <span>{item.product.name}</span>
                          <b>+{fmtQty(item.qty)} {item.presentation?.name ?? unitName(item.unit, item.qty)}</b>
                          {item.unitCost !== null && <small>costo S/ {item.unitCost.toFixed(2)}</small>}
                        </li>
                      ))}
                    </ul>
                    {entry.supplierName && <small className={styles.muted}>Proveedor: {entry.supplierName}</small>}
                    {entry.status === 'ANULADA' ? (
                      <small className={styles.error}>Anulada{entry.voidReason ? `: ${entry.voidReason}` : ''}</small>
                    ) : (
                      isAdmin && (
                        <Button variant="outline" size="small" onClick={() => voidEntry(entry)} className={styles.voidBtn}>Anular</Button>
                      )
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
