'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import styles from './asistente.module.css'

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
      <li key={note.id} className={styles.item}>
        <div className={styles.itemHead}>
          <span>{note.text}</span>
        </div>
        <small className={styles.unit}>
          {note.userName} · {when(note.createdAt)}
          {note.product ? ` · ${note.product.name}` : ''}
        </small>
        {note.rawText ? (
          <small className={styles.unit}>
            Dijo: <em>“{note.rawText}”</em>
          </small>
        ) : null}
        <Button variant="outline" disabled={busy === note.id} onClick={() => mark(note, action)}>
          {action === 'REVISADA' ? '✓ Ya lo revisé' : 'Volver a pendientes'}
        </Button>
      </li>
    )
  }

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
      <h1 className={styles.title}>Observaciones del asistente</h1>
      <p className={styles.help}>
        Lo que el asistente anotó para revisar: unidades o precios poco claros, productos nuevos y cambios que pidió
        alguien sin permiso. Corrige en Productos y marca cada una como revisada.
      </p>
      <Link href="/asistente" className={styles.notesLink}>
        ← Volver al asistente
      </Link>
      {error ? <p className={styles.error}>{error}</p> : null}

      <section className={styles.card}>
        <p className={styles.label}>Pendientes ({open.length})</p>
        {open.length ? (
          <ul className={styles.items}>{open.map((n) => row(n, 'REVISADA'))}</ul>
        ) : (
          <p className={styles.empty}>No hay observaciones pendientes.</p>
        )}
      </section>

      {done.length ? (
        <section className={styles.card}>
          <p className={styles.label}>Revisadas hace poco</p>
          <ul className={styles.items}>{done.map((n) => row(n, 'PENDIENTE'))}</ul>
        </section>
      ) : null}
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
