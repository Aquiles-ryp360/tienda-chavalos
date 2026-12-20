'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import styles from './telegram.module.css'

export interface NoteRow {
  id: string
  text: string
  rawText: string | null
  status: string
  createdAt: string
  resolvedAt: string | null
  userName: string
  product: { id: string; name: string } | null
}

function when(iso: string) {
  return new Date(iso).toLocaleString('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function ObservacionesView({
  user,
  pending,
  reviewed,
}: {
  user: { fullName: string; role: string }
  pending: NoteRow[]
  reviewed: NoteRow[]
}) {
  const [open, setOpen] = useState(pending)
  const [done, setDone] = useState(reviewed)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function mark(note: NoteRow, status: 'REVISADA' | 'PENDIENTE') {
    setBusy(note.id)
    setError(null)
    try {
      const res = await fetch(`/api/asistente/observaciones/${encodeURIComponent(note.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error || 'No se pudo actualizar')
      }
      if (status === 'REVISADA') {
        setOpen((list) => list.filter((n) => n.id !== note.id))
        setDone((list) => [{ ...note, status, resolvedAt: new Date().toISOString() }, ...list])
      } else {
        setDone((list) => list.filter((n) => n.id !== note.id))
        setOpen((list) => [{ ...note, status, resolvedAt: null }, ...list])
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo actualizar')
    } finally {
      setBusy(null)
    }
  }

  function row(note: NoteRow, action: 'REVISADA' | 'PENDIENTE') {
    return (
      <li key={note.id} className={styles.note}>
        <span className={styles.noteText}>{note.text}</span>
        <small className={styles.muted}>
          {note.userName} · {when(note.createdAt)}
          {note.product ? ` · ${note.product.name}` : ''}
        </small>
        {note.rawText ? (
          <small className={styles.quote}>
            Dijo: <em>“{note.rawText}”</em>
          </small>
        ) : null}
        <Button variant="outline" size="small" disabled={busy === note.id} onClick={() => mark(note, action)} className={styles.noteBtn}>
          {action === 'REVISADA' ? 'Ya lo revisé' : 'Volver a pendientes'}
        </Button>
      </li>
    )
  }

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
        <div className={styles.head}>
          <Link href="/asistente" className={styles.back}>‹ Volver al asistente</Link>
          <h1 className={styles.title}>Observaciones del asistente</h1>
          <p className={styles.help}>
            Lo que el asistente anotó para revisar: unidades o precios poco claros, productos nuevos y cambios que pidió
            alguien sin permiso. Corrige en Productos y marca cada una como revisada.
          </p>
        </div>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}

        <div className={styles.columns}>
          <section className={`${styles.card} ${styles.column}`}>
            <h2 className={styles.cardTitle}>
              Pendientes {open.length > 0 && <span className={styles.count}>{open.length}</span>}
            </h2>
            {open.length ? (
              <ul className={styles.notes}>{open.map((n) => row(n, 'REVISADA'))}</ul>
            ) : (
              <p className={styles.empty}>No hay observaciones pendientes.</p>
            )}
          </section>

          {done.length ? (
            <section className={`${styles.card} ${styles.column}`}>
              <h2 className={styles.cardTitle}>Revisadas hace poco</h2>
              <ul className={styles.notes}>{done.map((n) => row(n, 'PENDIENTE'))}</ul>
            </section>
          ) : null}
        </div>
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
