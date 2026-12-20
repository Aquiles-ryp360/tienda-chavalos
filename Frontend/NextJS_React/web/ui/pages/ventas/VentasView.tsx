'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import { SkeletonList, EmptyState } from '@/ui/components/LoadState'
import { ReceiptPreview } from '@/ui/components/ReceiptPreview'
import { EditReceiptModal } from '@/ui/components/EditReceiptModal'
import { BUSINESS_TIME_ZONE } from '@/lib/business-time'
import { generateSalePDF, receiptFileName } from '@/lib/pdf-generator'
import { formatMoneyPEN } from '@/lib/format-money'
import { hourLabel, paymentLabel, shiftDayKey, type SalesSummary } from '@backend/API/sales-summary'
import { unitName } from '@backend/API/catalog-report'
import styles from './ventas.module.css'

function formatSaleTime(value: string) {
  return new Date(value).toLocaleTimeString('es-PE', {
    timeZone: BUSINESS_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatSaleDateTime(value: string) {
  return new Date(value).toLocaleString('es-PE', {
    timeZone: BUSINESS_TIME_ZONE,
  })
}

interface Sale {
  id: string
  saleNumber: string
  createdAt: string
  customerName?: string
  customerDocType?: string | null
  customerDocNumber?: string | null
  customerAddress?: string | null
  institutionName?: string | null
  observations?: string | null
  paymentMethod: string
  total: number
  user: {
    fullName: string
  }
}

interface SaleDetail extends Sale {
  subtotal: number
  tax: number
  items: Array<{
    id: string
    soldUnit: string
    soldQty: number
    baseQty: number
    unitPrice: number
    subtotal: number
    product: {
      sku: string
      name: string
      unit: string
    }
    presentation?: {
      name: string
      factorToBase: number
    }
  }>
}

/** "Hoy, domingo 20 de diciembre" / "Sábado 19 de diciembre" para el día que se ve */
function dayTitle(day: string, today: string): string {
  const date = new Date(`${day}T12:00:00Z`)
  const text = date.toLocaleDateString('es-PE', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
  if (day === today) return `Hoy, ${text}`
  if (day === shiftDayKey(today, -1)) return `Ayer, ${text}`
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Fecha corta de una venta cuando se ven las últimas de varios días */
function formatSaleDay(value: string) {
  return new Date(value).toLocaleDateString('es-PE', { timeZone: BUSINESS_TIME_ZONE, day: 'numeric', month: 'short' })
}

/** Cliente visible: la institución si hay, si no el nombre, si no "Cliente" */
const customerOf = (sale: Sale) => sale.institutionName || sale.customerName || 'Cliente'

interface VentasViewProps {
  user: {
    fullName: string
    role: string
  }
  /** Día de hoy en la tienda (AAAA-MM-DD) */
  today: string
  /** Día que se ve al abrir; null = últimas ventas sin filtro */
  initialDay: string | null
  initialSales?: Sale[]
  initialSummary?: SalesSummary | null
  initialTotal?: number
}

export function VentasView({ user, today, initialDay, initialSales = [], initialSummary = null, initialTotal = 0 }: VentasViewProps) {
  const router = useRouter()
  const [day, setDay] = useState<string | null>(initialDay)
  const [sales, setSales] = useState<Sale[]>(initialSales)
  const [summary, setSummary] = useState<SalesSummary | null>(initialSummary)
  const [totalCount, setTotalCount] = useState(initialTotal)
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [method, setMethod] = useState<string | null>(null)
  const [selectedSale, setSelectedSale] = useState<SaleDetail | null>(null)
  const [showEditModal, setShowEditModal] = useState(false)
  const firstLoad = useRef(true)

  const docTypeLabels: Record<string, string> = {
    DNI: 'DNI',
    RUC: 'RUC',
    PASAPORTE: 'Pasaporte',
    OTRO: 'Otro',
  }

  const formatDocType = (docType?: string | null) => {
    if (!docType) return '-'
    return docTypeLabels[docType] ?? docType
  }

  /** Trae las ventas del día (con su resumen) o las últimas, con la búsqueda escrita */
  const loadSales = async (forDay: string | null, words: string) => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ limit: forDay ? '200' : '50' })
      if (forDay) {
        params.set('startDate', forDay)
        params.set('endDate', forDay)
        if (!words) params.set('summary', '1')
      }
      if (words) params.set('search', words)
      const res = await fetch(`/api/sales?${params}`, { credentials: 'include' })
      if (res.status === 401) {
        window.location.href = '/login'
        return
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setSales((data.sales || []).map((sale: Sale) => ({ ...sale, total: Number(sale.total ?? 0) })))
      setTotalCount(Number(data.total ?? 0))
      if (!words) setSummary(data.summary ?? null)
    } catch (error) {
      console.error('Error cargando ventas:', error)
    } finally {
      setLoading(false)
    }
  }

  // Cambiar de día o buscar: se vuelve a pedir (la búsqueda espera a que termines de escribir)
  useEffect(() => {
    if (firstLoad.current) {
      firstLoad.current = false
      return
    }
    const timer = setTimeout(() => loadSales(day, search.trim()), search ? 300 : 0)
    return () => clearTimeout(timer)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, search])

  const pickDay = (next: string | null) => {
    setDay(next)
    setMethod(null)
    // La dirección refleja el día, así "atrás" y recargar muestran lo mismo
    router.replace(next === today ? '/ventas' : `/ventas?date=${next ?? 'todas'}`, { scroll: false })
  }

  const visibleSales = useMemo(
    () => (method ? sales.filter((s) => s.paymentMethod === method) : sales),
    [sales, method]
  )
  const methods = useMemo(() => [...new Set(sales.map((s) => s.paymentMethod))], [sales])
  const maxHour = Math.max(1, ...(summary?.byHour.map((h) => h.total) ?? [0]))
  const yesterday = shiftDayKey(today, -1)

  const handleViewDetail = async (saleId: string) => {
    try {
      const res = await fetch(`/api/sales/${saleId}`, {
        credentials: 'include',
      })
      if (res.status === 401) {
        window.location.href = '/login'
        return
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`)
      }
      const data = await res.json()
      // Normalizar todos los campos numéricos
      const normalized = {
        ...data,
        total: Number(data.total ?? 0),
        subtotal: Number(data.subtotal ?? 0),
        tax: Number(data.tax ?? 0),
        items: (data.items || []).map((item: SaleDetail['items'][number]) => ({
          ...item,
          soldQty: Number(item.soldQty ?? 0),
          baseQty: Number(item.baseQty ?? 0),
          unitPrice: Number(item.unitPrice ?? 0),
          subtotal: Number(item.subtotal ?? 0),
          presentation: item.presentation ? {
            ...item.presentation,
            factorToBase: Number(item.presentation.factorToBase ?? 0),
          } : undefined,
        })),
      }
      setSelectedSale(normalized)
      setShowEditModal(false)
    } catch (error) {
      console.error('Error cargando detalle:', error)
    }
  }

  const handleDownloadPDF = () => {
    if (!selectedSale) return

    // Usa los datos más recientes para que entren las ediciones
    const saleData = {
      ...selectedSale,
      createdAt: new Date(selectedSale.createdAt),
      items: selectedSale.items.map(item => ({
        ...item,
        product: item.product,
      }))
    }

    const pdf = generateSalePDF(saleData)
    pdf.save(receiptFileName(saleData.saleNumber))
  }

  const handleSaveReceipt = (updatedSale: Partial<SaleDetail>) => {
    setSelectedSale((prev) => (prev ? { ...prev, ...updatedSale } as SaleDetail : prev))
    setShowEditModal(false)
    loadSales(day, search.trim())
  }

  const chip = (active: boolean) => `${styles.chip} ${active ? styles.chipActive : ''}`

  return (
    <>
      <Header user={user} />

      <main className={styles.container}>
        {/* Banda oscura: el día, el total y cómo se vendió */}
        <section className={styles.band}>
          <div className={styles.bandTop}>
            <div>
              <span className={styles.kicker}>Ventas y boletas</span>
              <h1 className={styles.title}>{day ? dayTitle(day, today) : 'Últimas ventas'}</h1>
            </div>
            <div className={styles.dayChips} role="group" aria-label="Qué día ver">
              <button type="button" className={chip(day === today)} onClick={() => pickDay(today)}>Hoy</button>
              <button type="button" className={chip(day === yesterday)} onClick={() => pickDay(yesterday)}>Ayer</button>
              <button type="button" className={chip(day === null)} onClick={() => pickDay(null)}>Últimas</button>
              <label className={styles.datePick}>
                <span className={styles.visuallyHidden}>Elegir día</span>
                <input
                  type="date"
                  max={today}
                  value={day ?? ''}
                  onChange={(e) => e.target.value && pickDay(e.target.value)}
                />
              </label>
            </div>
          </div>

          {day && summary && (
            <div className={styles.summary}>
              <div className={styles.summaryTotal}>
                <span className={styles.kicker}>{day === today ? 'Vendido hoy' : 'Vendido ese día'}</span>
                <span className={styles.bigAmount}>{formatMoneyPEN(summary.total)}</span>
                <span className={styles.summaryMeta}>
                  {summary.count === 1 ? '1 venta' : `${summary.count} ventas`}
                </span>
                {summary.total > 0 && (
                  <>
                    <div className={styles.splitBar} aria-hidden>
                      {summary.byMethod.map((m, i) => (
                        <span key={m.method} className={styles[`split${i % 3}`]} style={{ width: `${(m.total / summary.total) * 100}%` }} />
                      ))}
                    </div>
                    <span className={styles.splitLegend}>
                      {summary.byMethod.map((m, i) => (
                        <span key={m.method}><i className={styles[`split${i % 3}`]} aria-hidden /> {m.label} <b>{formatMoneyPEN(m.total)}</b></span>
                      ))}
                    </span>
                  </>
                )}
              </div>

              {summary.byHour.length > 0 && (
                <div className={styles.summaryHours}>
                  <span className={styles.kicker}>Ventas por hora</span>
                  <div className={styles.bars}>
                    {summary.byHour.map((h) => (
                      <div key={h.hour} className={styles.barCol} title={`${hourLabel(h.hour)}: ${formatMoneyPEN(h.total)} en ${h.count} ${h.count === 1 ? 'venta' : 'ventas'}`}>
                        <span className={styles.bar} style={{ height: `${Math.max(2, (h.total / maxHour) * 100)}%` }} />
                        <span className={styles.barLabel}>{h.hour % 12 === 0 ? 12 : h.hour % 12}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {summary.topProducts.length > 0 && (
                <div className={styles.summaryTop}>
                  <span className={styles.kicker}>Lo más vendido</span>
                  <ol className={styles.topList}>
                    {summary.topProducts.map((p) => (
                      <li key={p.productId}>
                        <span>{p.name} <small>· {p.qty} {unitName(p.unit, p.qty)}</small></span>
                        <b>{formatMoneyPEN(p.total)}</b>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          )}
        </section>

        <div className={styles.content}>
          {/* Filtros: forma de pago y búsqueda */}
          <div className={styles.toolbar}>
            {methods.length > 1 && (
              <div className={styles.methodChips} role="group" aria-label="Forma de pago">
                <button type="button" className={chip(method === null)} onClick={() => setMethod(null)}>Todas</button>
                {methods.map((m) => (
                  <button key={m} type="button" className={chip(method === m)} onClick={() => setMethod(m)}>{paymentLabel(m)}</button>
                ))}
              </div>
            )}
            <label className={styles.searchBox}>
              <span className={styles.visuallyHidden}>Buscar venta</span>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cliente, institución o número"
                autoComplete="off"
              />
            </label>
          </div>

          {loading ? (
            <SkeletonList label="Cargando ventas" />
          ) : visibleSales.length === 0 ? (
            <EmptyState
              title={search ? 'No encontré ventas con eso' : day === today ? 'Hoy todavía no hay ventas' : 'No hay ventas ese día'}
              text={day ? 'Puedes ver las últimas ventas de todos los días.' : 'Las ventas que cobres en Vender aparecerán aquí.'}
            >
              {day && <Button variant="outline" onClick={() => pickDay(null)}>Ver las últimas ventas</Button>}
            </EmptyState>
          ) : (
            <>
              {/* Celular: lista */}
              <ul className={styles.saleList}>
                {visibleSales.map((sale) => (
                  <li key={sale.id}>
                    <button type="button" className={styles.saleRow} onClick={() => handleViewDetail(sale.id)}>
                      <span className={styles.saleMain}>
                        <span className={styles.saleCustomer}>{customerOf(sale)}</span>
                        <span className={styles.saleMeta}>
                          {day ? '' : `${formatSaleDay(sale.createdAt)} · `}{formatSaleTime(sale.createdAt)} · {paymentLabel(sale.paymentMethod)} · {sale.saleNumber}
                        </span>
                      </span>
                      <span className={styles.saleAmount}>{formatMoneyPEN(sale.total)}</span>
                      <span className={styles.chevron} aria-hidden>›</span>
                    </button>
                  </li>
                ))}
              </ul>

              {/* Computadora: tabla */}
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th scope="col">Número</th>
                      <th scope="col">{day ? 'Hora' : 'Fecha'}</th>
                      <th scope="col">Cliente</th>
                      <th scope="col">Pago</th>
                      <th scope="col">Vendió</th>
                      <th scope="col" className={styles.num}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSales.map((sale) => (
                      <tr key={sale.id} onClick={() => handleViewDetail(sale.id)} className={selectedSale?.id === sale.id ? styles.rowActive : ''}>
                        <td className={styles.muted}>
                          <button type="button" className={styles.rowLink} onClick={(e) => { e.stopPropagation(); handleViewDetail(sale.id) }}>
                            {sale.saleNumber}
                          </button>
                        </td>
                        <td className={styles.muted}>{day ? formatSaleTime(sale.createdAt) : `${formatSaleDay(sale.createdAt)} · ${formatSaleTime(sale.createdAt)}`}</td>
                        <th scope="row" className={styles.customerCell}>{customerOf(sale)}</th>
                        <td>{paymentLabel(sale.paymentMethod)}</td>
                        <td className={styles.muted}>{sale.user.fullName}</td>
                        <td className={`${styles.num} ${styles.amountCell}`}>{formatMoneyPEN(sale.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalCount > sales.length && (
                <p className={styles.moreNote}>Se muestran {sales.length} de {totalCount} ventas. Busca por cliente o número para encontrar las demás.</p>
              )}
            </>
          )}
        </div>

        {/* Detalle de la venta: hoja desde abajo en el celular, panel a la derecha en la computadora */}
        {selectedSale && (
          <div className={styles.modal} onClick={() => setSelectedSale(null)}>
            <div
              className={styles.modalContent}
              role="dialog"
              aria-modal="true"
              aria-labelledby="detalle-venta"
              onClick={(e) => e.stopPropagation()}
            >
              <div className={styles.modalHeader}>
                <div>
                  <span className={styles.modalKicker}>{selectedSale.saleNumber} · {formatSaleDateTime(selectedSale.createdAt)} · {selectedSale.user.fullName}</span>
                  <h2 id="detalle-venta" className={styles.modalTitle}>{customerOf(selectedSale)}</h2>
                  <span className={styles.modalSub}>
                    {paymentLabel(selectedSale.paymentMethod)}
                    {selectedSale.customerDocNumber ? ` · ${formatDocType(selectedSale.customerDocType)} ${selectedSale.customerDocNumber}` : ''}
                  </span>
                </div>
                <button type="button" className={styles.closeBtn} onClick={() => setSelectedSale(null)} aria-label="Cerrar">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              </div>

              <div className={styles.modalBody}>
                <ul className={styles.itemList}>
                  {selectedSale.items.map((item) => (
                    <li key={item.id}>
                      <span>
                        <b>{item.product.name}</b>
                        <small>{Number(item.soldQty.toFixed(3))} {item.presentation?.name ?? unitName(item.soldUnit, item.soldQty)} × {formatMoneyPEN(item.unitPrice)}</small>
                      </span>
                      <span className={styles.itemAmount}>{formatMoneyPEN(item.subtotal)}</span>
                    </li>
                  ))}
                </ul>

                <div className={styles.totals}>
                  {selectedSale.tax > 0 && (
                    <>
                      <div><span>Subtotal</span><span>{formatMoneyPEN(selectedSale.subtotal)}</span></div>
                      <div><span>IGV</span><span>{formatMoneyPEN(selectedSale.tax)}</span></div>
                    </>
                  )}
                  <div className={styles.grandTotal}><span>Total</span><span>{formatMoneyPEN(selectedSale.total)}</span></div>
                </div>

                {(selectedSale.customerAddress || selectedSale.observations) && (
                  <dl className={styles.extra}>
                    {selectedSale.customerAddress && (<><dt>Dirección</dt><dd>{selectedSale.customerAddress}</dd></>)}
                    {selectedSale.observations && (<><dt>Observaciones</dt><dd>{selectedSale.observations}</dd></>)}
                  </dl>
                )}

                <details className={styles.preview}>
                  <summary>Ver cómo sale la boleta</summary>
                  <ReceiptPreview sale={{ ...selectedSale }} />
                </details>
              </div>

              <div className={styles.modalActions}>
                <Button variant="primary" onClick={handleDownloadPDF}>Descargar boleta</Button>
                <Button variant="outline" onClick={() => setShowEditModal(true)}>Editar datos</Button>
              </div>
            </div>
          </div>
        )}

        {showEditModal && selectedSale && (
          <EditReceiptModal
            saleId={selectedSale.id}
            initialData={{
              customerName: selectedSale.customerName,
              customerDocType: selectedSale.customerDocType,
              customerDocNumber: selectedSale.customerDocNumber,
              customerAddress: selectedSale.customerAddress,
              institutionName: selectedSale.institutionName,
              observations: selectedSale.observations,
            }}
            onSave={handleSaveReceipt}
            onClose={() => setShowEditModal(false)}
          />
        )}
      </main>

      <BottomNav userRole={user.role} />
    </>
  )
}
