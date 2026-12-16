'use client'

import { useEffect, useState } from 'react'
import styles from './offlineBanner.module.css'

type NetState = 'online' | 'offline' | 'back'

/**
 * Aviso fijo cuando el celular se queda sin internet, y uno corto cuando vuelve.
 * Solo muestra; no cambia cómo se guardan las cosas.
 */
export function OfflineBanner() {
  const [state, setState] = useState<NetState>('online')

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const goOffline = () => {
      if (timer) clearTimeout(timer)
      setState('offline')
    }
    const goOnline = () => {
      setState((prev) => (prev === 'offline' ? 'back' : 'online'))
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setState('online'), 3000)
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) setState('offline')
    window.addEventListener('offline', goOffline)
    window.addEventListener('online', goOnline)
    return () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('offline', goOffline)
      window.removeEventListener('online', goOnline)
    }
  }, [])

  if (state === 'online') return null

  const offline = state === 'offline'
  return (
    <div className={`${styles.banner} ${offline ? styles.offline : styles.back}`} role="status" aria-live="polite">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {offline ? (
          <>
            <path d="M2 2l20 20" />
            <path d="M8.5 16.5a5 5 0 0 1 7 0" />
            <path d="M5 12.9a10 10 0 0 1 5.2-2.8" />
            <path d="M19 12.9a10 10 0 0 0-2.3-1.6" />
            <path d="M2 8.8a15 15 0 0 1 4.2-2.7" />
            <path d="M22 8.8a15 15 0 0 0-11.3-3.7" />
            <path d="M12 20h.01" />
          </>
        ) : (
          <path d="M5 12l5 5L20 7" />
        )}
      </svg>
      <div className={styles.text}>
        <strong>{offline ? 'Sin conexión a internet' : 'Conexión recuperada'}</strong>
        {offline && <span>Espera a que vuelva antes de guardar.</span>}
      </div>
    </div>
  )
}
