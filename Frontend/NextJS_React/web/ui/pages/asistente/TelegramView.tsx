'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { Button } from '@/ui/components/Button'
import styles from './telegram.module.css'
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

  const PLANE = (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 4 3 11l6 2 2 6 3-4 5 4z" />
    </svg>
  )

  return (
    <>
      <Header user={user} />
      <main className={styles.container}>
        <div className={styles.head}>
          <Link href="/asistente" className={styles.back}>‹ Volver al asistente</Link>
          <h1 className={styles.title}>Asistente por Telegram</h1>
          <p className={styles.help}>
            Escribe o manda un audio al bot de la tienda con lo que llegó, lo que vendiste o un precio. El bot te muestra
            lo que va a guardar y solo lo guarda cuando le dices “sí”.
          </p>
        </div>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {info ? <p className={styles.info} role="status">{info}</p> : null}

        {/* Estado del bot: banda oscura */}
        {!hasToken ? (
          <section className={styles.botBand}>
            <span className={styles.botIcon}>{PLANE}</span>
            <div className={styles.botText}>
              <span className={styles.botName}>Falta configurar el bot</span>
              <span className={styles.botSub}>
                {isSuper
                  ? 'Crea el bot con @BotFather en Telegram y agrega su clave en Vercel como TELEGRAM_BOT_TOKEN. Después vuelve a publicar y entra aquí.'
                  : 'El administrador todavía no configuró el bot.'}
              </span>
            </div>
          </section>
        ) : !bot ? (
          <section className={styles.botBand}>
            <span className={styles.botIcon}>{PLANE}</span>
            <div className={styles.botText}>
              <span className={styles.botName}>Telegram no reconoce la clave del bot</span>
              <span className={styles.botSub}>Revisa TELEGRAM_BOT_TOKEN en Vercel.</span>
            </div>
          </section>
        ) : (
          <section className={styles.botBand}>
            <span className={styles.botIcon}>{PLANE}</span>
            <div className={styles.botText}>
              <span className={styles.botName}>@{bot.username}</span>
              <span className={styles.botSub}>
                {webhookActive ? 'Recibe mensajes' : 'Todavía no recibe mensajes: actívalo una vez'}
                {` · ${contacts.length === 1 ? '1 chat conectado' : `${contacts.length} chats conectados`}`}
                {webhookError ? `. Último error de Telegram: ${webhookError}` : ''}
              </span>
            </div>
            <span className={`${styles.status} ${webhookActive ? styles.statusOn : styles.statusOff}`}>
              <i aria-hidden /> {webhookActive ? 'Activo' : 'Sin activar'}
            </span>
            {isSuper ? (
              <button type="button" className={webhookActive ? styles.bandBtn : styles.bandBtnMain} disabled={busy} onClick={activate}>
                {webhookActive ? 'Volver a activar' : 'Activar bot'}
              </button>
            ) : null}
          </section>
        )}

        <div className={styles.columns}>
          {hasToken && bot ? (
            <div className={styles.column}>
              <section className={styles.card}>
                <h2 className={styles.cardTitle}>{isAdmin ? 'Conectar a alguien' : 'Conectar mi Telegram'}</h2>
                <p className={styles.muted}>Creas un enlace, se abre en Telegram y al tocar “Iniciar” queda conectado. Sirve una sola vez.</p>
                {isAdmin ? (
                  <label className={styles.field}>
                    <span>Para quién</span>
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
                  <div className={styles.linkBox}>
                    <span>
                      Enlace para <b>{link.userName}</b> (sirve una sola vez
                      {link.expiresAt ? ` y vence a las ${when(link.expiresAt)}` : ' y no vence'}):
                    </span>
                    <code className={styles.linkUrl}>{link.url}</code>
                    {forSelf ? (
                      <a href={link.url} target="_blank" rel="noopener noreferrer" className={styles.openLink}>
                        Abrir Telegram y tocar “Iniciar” ›
                      </a>
                    ) : (
                      <small className={styles.muted}>
                        Mándaselo y que lo abra en su celular con Telegram instalado, luego toque “Iniciar”.
                      </small>
                    )}
                    <Button variant="outline" onClick={copy}>
                      {copied ? 'Copiado' : 'Copiar enlace'}
                    </Button>
                  </div>
                ) : null}
              </section>

              {isAdmin && pending.length ? (
                <section className={styles.card}>
                  <h2 className={styles.cardTitle}>Enlaces sin usar</h2>
                  <ul className={styles.rows}>
                    {pending.map((p) => (
                      <li key={p.code} className={styles.row}>
                        <span className={styles.rowText}>
                          <b>{p.userName}</b>
                          <small>
                            Creado {when(p.createdAt)} · {p.expiresAt ? `vence a las ${when(p.expiresAt)}` : 'no vence, sirve una sola vez'}
                          </small>
                        </span>
                        <button type="button" className={styles.dangerBtn} disabled={busy} onClick={() => revoke(p)}>
                          Anular
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          ) : null}

          <section className={`${styles.card} ${styles.column}`}>
            <h2 className={styles.cardTitle}>{isAdmin ? 'Chats conectados' : 'Mi chat conectado'}</h2>
            {contacts.length ? (
              <ul className={styles.rows}>
                {contacts.map((c) => (
                  <li key={c.id} className={styles.row}>
                    <span className={styles.rowText}>
                      <b>{c.userName}</b>
                      <small>
                        Telegram{c.displayName ? ` de ${c.displayName}` : ''} · conectado {when(c.createdAt)} · último
                        mensaje {when(c.lastSeenAt)}
                      </small>
                    </span>
                    <button type="button" className={styles.dangerBtn} disabled={busy} onClick={() => disconnect(c)}>
                      Desconectar
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.empty}>Todavía no hay chats conectados.</p>
            )}
          </section>
        </div>
      </main>
      <BottomNav userRole={user.role} />
    </>
  )
}
