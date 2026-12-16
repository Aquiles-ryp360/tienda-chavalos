'use client'

import Link from 'next/link'
import { useEffect } from 'react'
import { Button } from '@/ui/components/Button'
import { ErrorState } from '@/ui/components/LoadState'

/** Cuando una pantalla falla al cargar: aviso claro y botón para reintentar. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[pantalla] error al cargar', error)
  }, [error])

  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  return (
    <main style={{ maxWidth: 560, margin: '0 auto', padding: '48px 16px 96px' }}>
      <ErrorState
        title={offline ? 'Sin conexión a internet' : 'No se pudo cargar'}
        text={offline ? 'Revisa el internet y vuelve a intentar.' : 'Vuelve a intentar. Si sigue pasando, abre otra pantalla y regresa.'}
      >
        <Button variant="primary" onClick={() => reset()}>Reintentar</Button>
        <Link href="/dashboard" style={{ alignSelf: 'center', fontWeight: 700, color: 'var(--primary-hover)' }}>Ir al inicio</Link>
      </ErrorState>
    </main>
  )
}
