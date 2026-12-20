'use client'

import { useState, useRef, FormEvent } from 'react'
import Link from 'next/link'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import styles from './panel.module.css'

interface Stats {
  totalUsuarios:   number
  usuariosActivos: number
  totalProductos:  number
  totalVentas:     number
  totalForo:       number
}

/** Estado de las piezas del sistema (solo se muestra, no se cambia nada aquí) */
export interface SystemStatus {
  bot: 'activo' | 'sin-activar' | 'sin-clave'
  botError: string | null
  ai: 'gemini-groq' | 'gemini' | 'groq' | 'sin-clave'
  pendingNotes: number
}

interface Props {
  user:   { fullName: string; role: string }
  stats:  Stats
  status: SystemStatus
}

const BOT_TEXT: Record<SystemStatus['bot'], { label: string; ok: boolean; detail: string }> = {
  'activo':      { label: 'Activo',       ok: true,  detail: 'Recibe mensajes' },
  'sin-activar': { label: 'Sin activar',  ok: false, detail: 'Actívalo una vez en la pantalla de Telegram' },
  'sin-clave':   { label: 'Sin configurar', ok: false, detail: 'Falta TELEGRAM_BOT_TOKEN en Vercel' },
}

const AI_TEXT: Record<SystemStatus['ai'], { label: string; ok: boolean; detail: string }> = {
  'gemini-groq': { label: 'Funciona',  ok: true,  detail: 'Gemini, con Groq de respaldo y para audios' },
  'gemini':      { label: 'A medias',  ok: false, detail: 'Solo Gemini: sin Groq no entiende audios' },
  'groq':        { label: 'Funciona',  ok: true,  detail: 'Solo Groq (sin Gemini)' },
  'sin-clave':   { label: 'Sin clave', ok: false, detail: 'Falta GEMINI_API_KEY o GROQ_API_KEY en Vercel' },
}

interface ImportResult {
  procesados:    number
  creados:       number
  actualizados:  number
  errores:       string[]
  ok:            boolean
}

export function PanelView({ user, stats, status }: Props) {
  const [csvFile,       setCsvFile]       = useState<File | null>(null)
  const [importing,     setImporting]     = useState(false)
  const [importResult,  setImportResult]  = useState<ImportResult | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const handleImport = async (e: FormEvent) => {
    e.preventDefault()
    if (!csvFile) return
    setImporting(true)
    setImportResult(null)

    const form = new FormData()
    form.append('archivo', csvFile)

    try {
      const res = await fetch('/api/superadmin/importar-productos', { method: 'POST', body: form })
      const data: ImportResult = await res.json()
      setImportResult(data)
      if (data.ok) { setCsvFile(null); if (fileRef.current) fileRef.current.value = '' }
    } catch {
      setImportResult({ procesados: 0, creados: 0, actualizados: 0, errores: ['Error de red'], ok: false })
    } finally {
      setImporting(false)
    }
  }

  const bot = BOT_TEXT[status.bot]
  const ai = AI_TEXT[status.ai]
  const statusRows: Array<{ name: string; state: string; ok: boolean; detail: string; href?: string }> = [
    {
      name: 'Bot de Telegram',
      state: bot.label,
      ok: bot.ok,
      detail: status.botError ? `${bot.detail}. Último error: ${status.botError}` : bot.detail,
      href: '/asistente/telegram',
    },
    { name: 'Asistente con IA', state: ai.label, ok: ai.ok, detail: ai.detail, href: '/asistente' },
    { name: 'Base de datos', state: 'Funciona', ok: true, detail: 'Respondió al abrir esta página' },
    {
      name: 'Observaciones del asistente',
      state: status.pendingNotes === 0 ? 'Al día' : `${status.pendingNotes} pendientes`,
      ok: status.pendingNotes === 0,
      detail: status.pendingNotes === 0 ? 'Nada pendiente' : 'Para revisar en Observaciones',
      href: '/asistente/observaciones',
    },
  ]

  return (
    <>
      <Header user={user} />
      <main className={styles.main}>
        <div className={styles.head}>
          <div>
            <h1 className={styles.title}>Panel técnico</h1>
            <p className={styles.subtitle}>Solo lo ves tú, como superadministrador</p>
          </div>
          <span className={styles.badge}>Superadministrador</span>
        </div>

        <section className={styles.statsGrid} aria-label="Números">
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Personas con acceso</span>
            <span className={styles.statVal}>{stats.totalUsuarios}</span>
            <span className={styles.statHint}>{stats.usuariosActivos} activas</span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Productos activos</span>
            <span className={styles.statVal}>{stats.totalProductos}</span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Ventas</span>
            <span className={styles.statVal}>{stats.totalVentas}</span>
            <span className={styles.statHint}>desde el inicio</span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Comentarios en la tienda</span>
            <span className={styles.statVal}>{stats.totalForo}</span>
          </div>
        </section>

        <div className={styles.toolsGrid}>
          {/* Importar productos */}
          <section className={styles.toolCard}>
            <h2 className={styles.toolTitle}>Importar productos desde un CSV</h2>
            <p className={styles.toolDesc}>
              Si el código ya existe, el producto se actualiza; si no, se crea.
            </p>
            <form onSubmit={handleImport} className={styles.importForm}>
              <label className={`${styles.dropzone} ${csvFile ? styles.dropzoneFull : ''}`}>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv"
                  className={styles.fileInput}
                  onChange={e => { setCsvFile(e.target.files?.[0] ?? null); setImportResult(null) }}
                />
                <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />
                </svg>
                <span className={styles.dropTitle}>{csvFile ? csvFile.name : 'Elegir archivo CSV'}</span>
                <span className={styles.dropHint}>Columnas: sku, nombre, precio, stock, stock_minimo, unidad, descripcion</span>
                <span className={styles.dropHint}>Unidades: UNIDAD · METRO · LITRO · KILO · CAJA · PAQUETE · ROLLO</span>
              </label>
              <button type="submit" className={styles.btnImport} disabled={!csvFile || importing}>
                {importing ? 'Importando…' : 'Importar productos'}
              </button>
            </form>

            {importResult && (
              <div className={`${styles.importResult} ${importResult.ok ? styles.resultOk : styles.resultWarn}`} role="status">
                <p>
                  <strong>{importResult.procesados}</strong> leídos · <strong>{importResult.creados}</strong> creados ·{' '}
                  <strong>{importResult.actualizados}</strong> actualizados
                </p>
                {importResult.errores.length > 0 && (
                  <ul className={styles.errorList}>
                    {importResult.errores.map((e, i) => <li key={i}>{e}</li>)}
                  </ul>
                )}
              </div>
            )}
          </section>

          {/* Estado del sistema */}
          <section className={styles.toolCard}>
            <h2 className={styles.toolTitle}>Estado del sistema</h2>
            <ul className={styles.statusList}>
              {statusRows.map((r) => {
                const inner = (
                  <>
                    <span className={styles.statusText}>
                      <b>{r.name}</b>
                      <small>{r.detail}</small>
                    </span>
                    <span className={`${styles.pill} ${r.ok ? styles.pillOk : styles.pillWarn}`}>
                      <i aria-hidden /> {r.state}
                    </span>
                  </>
                )
                return (
                  <li key={r.name}>
                    {r.href ? <Link href={r.href} className={styles.statusRow}>{inner}</Link> : <div className={styles.statusRow}>{inner}</div>}
                  </li>
                )
              })}
            </ul>
            <p className={styles.toolDesc}>Solo muestra cómo está cada parte; no cambia nada.</p>
          </section>

          {/* Atajos */}
          <section className={styles.toolCard}>
            <h2 className={styles.toolTitle}>Atajos</h2>
            <div className={styles.toolLinks}>
              <Link href="/dashboard/acceso" className={styles.btnSecondary}>Personas con acceso</Link>
              <Link href="/asistente/observaciones" className={styles.btnSecondary}>Observaciones del asistente</Link>
              <Link href="/asistente/telegram" className={styles.btnSecondary}>Bot de Telegram</Link>
              <Link href="/tienda" target="_blank" className={styles.btnSecondary}>Ver la tienda pública ›</Link>
            </div>
          </section>
        </div>
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
