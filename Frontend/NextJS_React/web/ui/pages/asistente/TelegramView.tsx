'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import styles from './asistente.module.css'
import { isAdminRole, isSuperRole } from '@backend/API/roles'

interface ContactRow {
  id: string
  channel: string
  displayName: string | null
  userId: string
  userName: string
  createdAt: string
  lastSeenAt: string | null
}

interface PendingLink {
  code: string
  userName: string
  createdAt: string
  /** null = no vence */
  expiresAt: string | null
}

interface Props {
  user: { id: string; fullName: string; role: string }
  hasToken: boolean
  bot: { username: string; firstName: string } | null
  webhookActive: boolean
  webhookError: string | null
  contacts: ContactRow[]
  users: { id: string; fullName: string; role: string }[]
  pending: PendingLink[]
}

function when(iso: string | null) {
  if (!iso) return 'nunca'
  return new Date(iso).toLocaleString('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function TelegramView({ user, hasToken, bot, webhookActive, webhookError, contacts, users, pending }: Props) {
  const router = useRouter()
  const isAdmin = isAdminRole(user.role)
  const isSuper = isSuperRole(user.role)
  const [target, setTarget] = useState(user.id)
  const [link, setLink] = useState<{ url: string; userName: string; expiresAt: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  async function activate() {
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      const res = await fetch('/api/telegram/activar', { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as { error?: string; bot?: { username: string } }
      if (!res.ok) throw new Error(data.error || 'No se pudo activar')
      setInfo(`Bot @${data.bot?.username} activado: ya recibe mensajes.`)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo activar')
    } finally {
      setBusy(false)
    }
  }

  async function makeLink() {
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const res = await fetch('/api/telegram/vincular', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: target }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        url?: string
        userName?: string
        expiresAt?: string | null
      }
      if (!res.ok || !data.url) throw new Error(data.error || 'No se pudo crear el enlace')
      setLink({ url: data.url, userName: data.userName ?? '', expiresAt: data.expiresAt ?? null })
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear el enlace')
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link.url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  async function revoke(p: PendingLink) {
    if (!confirm(`¿Anular el enlace para ${p.userName}? Si ya se lo mandaste, ya no le va a servir.`)) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/telegram/vincular', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: p.code }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error || 'No se pudo anular')
      }
      if (link?.url.endsWith(`=${p.code}`)) setLink(null)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo anular')
    } finally {
      setBusy(false)
    }
  }

  async function disconnect(c: ContactRow) {
    if (!confirm(`¿Desconectar el Telegram de ${c.userName}? Ya no podrá usar el asistente desde ese chat.`)) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/telegram/contactos/${encodeURIComponent(c.id)}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error || 'No se pudo desconectar')
      }
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo desconectar')
    } finally {
      setBusy(false)
    }
  }

  const forSelf = target === user.id

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
        <h1 className={styles.title}>Asistente por Telegram</h1>
        <p className={styles.help}>
          Escribe o manda un audio al bot de la tienda con lo que llegó, lo que vendiste o un precio. El bot te muestra
          lo que va a guardar y solo lo guarda cuando le dices “sí”.
        </p>
        <Link href="/asistente" className={styles.notesLink}>
          ← Volver al asistente
        </Link>
        {error ? <p className={styles.error}>{error}</p> : null}
        {info ? <p className={styles.help}>✅ {info}</p> : null}

        {!hasToken ? (
          <section className={styles.card}>
            <p className={styles.label}>Falta configurar el bot</p>
            <p className={styles.empty}>
              {isSuper
                ? 'Crea el bot con @BotFather en Telegram y agrega su clave en Vercel como TELEGRAM_BOT_TOKEN. Después vuelve a publicar y entra aquí.'
                : 'El administrador todavía no configuró el bot.'}
            </p>
          </section>
        ) : !bot ? (
          <section className={styles.card}>
            <p className={styles.label}>Telegram no reconoce la clave del bot</p>
            <p className={styles.empty}>Revisa TELEGRAM_BOT_TOKEN en Vercel.</p>
          </section>
        ) : (
          <>
            {isSuper ? (
              <section className={styles.card}>
                <p className={styles.label}>Bot @{bot.username}</p>
                <p className={styles.empty}>
                  {webhookActive ? '✅ Recibiendo mensajes.' : 'Todavía no recibe mensajes: actívalo una vez.'}
                  {webhookError ? ` Último error de Telegram: ${webhookError}` : ''}
                </p>
                <Button variant={webhookActive ? 'outline' : 'primary'} disabled={busy} onClick={activate}>
                  {webhookActive ? 'Volver a activar' : 'Activar bot'}
                </Button>
              </section>
            ) : null}

            <section className={styles.card}>
              <p className={styles.label}>Conectar un Telegram</p>
              {isAdmin ? (
                <label className={styles.unit}>
                  ¿Para quién?{' '}
                  <select
                    value={target}
                    onChange={(e) => {
                      setTarget(e.target.value)
                      setLink(null)
                    }}
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName}
                        {u.id === user.id ? ' (yo)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <Button disabled={busy} onClick={makeLink}>
                {forSelf ? 'Conectar mi Telegram' : 'Crear enlace para esa persona'}
              </Button>
              {link ? (
                <div className={styles.item}>
                  <span>
                    Enlace para {link.userName} (sirve una sola vez
                    {link.expiresAt ? ` y vence a las ${when(link.expiresAt)}` : ' y no vence'}):
                  </span>
                  <small className={styles.unit} style={{ wordBreak: 'break-all' }}>
                    {link.url}
                  </small>
                  {forSelf ? (
                    <a href={link.url} target="_blank" rel="noopener noreferrer" className={styles.notesLink}>
                      Abrir Telegram y tocar “Iniciar” →
                    </a>
                  ) : (
                    <small className={styles.unit}>
                      Mándaselo y que lo abra en su celular con Telegram instalado, luego toque “Iniciar”.
                    </small>
                  )}
                  <Button variant="outline" onClick={copy}>
                    {copied ? '✓ Copiado' : 'Copiar enlace'}
                  </Button>
                </div>
              ) : null}
            </section>
          </>
        )}

        {isAdmin && pending.length ? (
          <section className={styles.card}>
            <p className={styles.label}>Enlaces sin usar</p>
            <ul className={styles.items}>
              {pending.map((p) => (
                <li key={p.code} className={styles.item}>
                  <div className={styles.itemHead}>
                    <span>{p.userName}</span>
                  </div>
                  <small className={styles.unit}>
                    Creado {when(p.createdAt)} · {p.expiresAt ? `vence a las ${when(p.expiresAt)}` : 'no vence, sirve una sola vez'}
                  </small>
                  <Button variant="outline" disabled={busy} onClick={() => revoke(p)}>
                    Anular
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className={styles.card}>
          <p className={styles.label}>{isAdmin ? 'Chats conectados' : 'Mi chat conectado'}</p>
          {contacts.length ? (
            <ul className={styles.items}>
              {contacts.map((c) => (
                <li key={c.id} className={styles.item}>
                  <div className={styles.itemHead}>
                    <span>{c.userName}</span>
                  </div>
                  <small className={styles.unit}>
                    Telegram{c.displayName ? ` de ${c.displayName}` : ''} · conectado {when(c.createdAt)} · último
                    mensaje {when(c.lastSeenAt)}
                  </small>
                  <Button variant="outline" disabled={busy} onClick={() => disconnect(c)}>
                    Desconectar
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>Todavía no hay chats conectados.</p>
          )}
        </section>
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
