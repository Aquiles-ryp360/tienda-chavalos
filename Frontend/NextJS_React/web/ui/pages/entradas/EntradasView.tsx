'use client'

import { useEffect, useRef, useState } from 'react'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import { BUSINESS_TIME_ZONE } from '@/lib/business-time'
import type { SerializedEntry } from '@backend/API/entries'
import styles from './entradas.module.css'
import { isAdminRole } from '@backend/API/roles'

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
        <h1 className={styles.title}>Llegó mercadería</h1>

        <section className={styles.card}>
          <label className={styles.label} htmlFor="buscar-producto">Buscar producto</label>
          <input
            id="buscar-producto"
            className={styles.input}
            placeholder="Ej.: cinta 2x2"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoComplete="off"
          />
          {results.length > 0 && (
            <ul className={styles.results}>
              {results.map((p) => (
                <li key={p.id}>
                  <button type="button" className={styles.resultBtn} onClick={() => addProduct(p)}>
                    <span>{p.name}</span>
                    <small>{p.sku} · stock {fmtQty(p.stock)} {p.unit.toLowerCase()}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {items.map((it) => {
            const pres = it.product.presentations ?? []
            return (
              <div key={it.key} className={styles.item}>
                <div className={styles.itemHead}>
                  <strong>{it.product.name}</strong>
                  <button type="button" className={styles.remove} onClick={() => removeItem(it.key)} aria-label="Quitar">✕</button>
                </div>
                <div className={styles.row}>
                  <input
                    className={styles.input}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    placeholder="Cantidad"
                    value={it.qty}
                    onChange={(e) => updateItem(it.key, { qty: e.target.value })}
                  />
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
                    <span className={styles.unit}>{(pres[0]?.name ?? it.product.unit).toLowerCase()}</span>
                  )}
                  <input
                    className={styles.input}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    placeholder="Costo c/u (opcional)"
                    value={it.unitCost}
                    onChange={(e) => updateItem(it.key, { unitCost: e.target.value })}
                  />
                </div>
              </div>
            )
          })}

          {items.length > 0 && (
            <>
              <div className={styles.row}>
                <input
                  className={styles.input}
                  placeholder="Proveedor (opcional)"
                  value={supplierName}
                  onChange={(e) => { setSupplierName(e.target.value); setConfirming(false) }}
                />
                <input
                  className={styles.input}
                  placeholder="Nota (opcional)"
                  value={notes}
                  onChange={(e) => { setNotes(e.target.value); setConfirming(false) }}
                />
              </div>

              {!confirming ? (
                <Button disabled={invalid} onClick={() => setConfirming(true)}>Revisar antes de guardar</Button>
              ) : (
                <div className={styles.confirm}>
                  <p>Se va a ingresar:</p>
                  <ol>
                    {items.map((it) => {
                      const base = baseQtyOf(it)
                      return (
                        <li key={it.key}>
                          {it.product.name}: {it.qty} {(presentationOf(it)?.name ?? it.product.unit).toLowerCase()}.
                          {' '}Stock pasa de {fmtQty(it.product.stock)} a {fmtQty(it.product.stock + base)}.
                        </li>
                      )
                    })}
                  </ol>
                  <div className={styles.row}>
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

        <h2 className={styles.subtitle}>Historial</h2>
        {entries.length === 0 ? (
          <p className={styles.empty}>Todavía no hay entradas registradas.</p>
        ) : (
          <ul className={styles.history}>
            {entries.map((entry) => (
              <li key={entry.id} className={`${styles.card} ${entry.status === 'ANULADA' ? styles.voided : ''}`}>
                <div className={styles.itemHead}>
                  <strong>{entry.entryNumber}</strong>
                  <small>{formatDateTime(entry.createdAt)} · {entry.user.fullName}{entry.source === 'CHAT' ? ' · chat' : ''}</small>
                </div>
                <ul className={styles.lines}>
                  {entry.items.map((item) => (
                    <li key={item.id}>
                      {item.product.name}: +{fmtQty(item.qty)} {(item.presentation?.name ?? item.unit).toLowerCase()}
                      {item.unitCost !== null ? ` · costo S/ ${item.unitCost.toFixed(2)}` : ''}
                    </li>
                  ))}
                </ul>
                {entry.supplierName && <small>Proveedor: {entry.supplierName}</small>}
                {entry.status === 'ANULADA' ? (
                  <small className={styles.error}>Anulada{entry.voidReason ? `: ${entry.voidReason}` : ''}</small>
                ) : (
                  isAdmin && (
                    <Button variant="outline" size="small" onClick={() => voidEntry(entry)}>Anular</Button>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
