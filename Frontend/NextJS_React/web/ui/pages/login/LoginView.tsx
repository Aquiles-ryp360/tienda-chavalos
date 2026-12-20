'use client'

import { useState, FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { signIn } from 'next-auth/react'
import { Button } from '@/ui/components/Button'
import styles from './login.module.css'

export function LoginView() {
  const router       = useRouter()
  const searchParams = useSearchParams()
  const oauthError   = searchParams.get('error')

  const [username,        setUsername]        = useState('')
  const [password,        setPassword]        = useState('')
  const [error,           setError]           = useState('')
  const [loading,         setLoading]         = useState(false)
  const [googleLoading,   setGoogleLoading]   = useState(false)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })

      const data = await res.json()

      if (!res.ok) {
        setError(data.error || 'Error al iniciar sesión')
        return
      }

      router.push('/dashboard')
    } catch {
      setError('Error de conexión')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={styles.container}>
      {/* Lado oscuro con la marca (arriba en el celular, a la izquierda en la computadora) */}
      <section className={styles.brandSide}>
        <span className={styles.brandMark} aria-hidden>
          <img src="/brand/chavalos-simbolo.png" alt="" width={44} height={44} />
        </span>
        <h1 className={styles.brandTitle}>
          Ferretería <span>Chavalos</span>
        </h1>
        <p className={styles.brandText}>Panel de la tienda: ventas, productos y llegadas.</p>
      </section>

      <section className={styles.card} aria-label="Entrar">
        <h2 className={styles.cardTitle}>Entrar</h2>

        {/* Error de OAuth — Auth.js agrega ?error=ErrorCode a la URL */}
        {oauthError && (
          <div className={styles.error} role="alert">
            {oauthError === 'AccessDenied'
              ? 'Tu cuenta de Google no está autorizada. Pide acceso al dueño de la tienda.'
              : oauthError === 'Configuration'
              ? 'Error de configuración OAuth. Verifica las credenciales de Google.'
              : oauthError === 'OAuthCallback' || oauthError === 'OAuthCallbackError'
              ? 'Error al conectar con Google. Intenta de nuevo.'
              : 'Error al iniciar sesión con Google.'}
          </div>
        )}

        {/* Botón Google — navegación directa al endpoint de Auth.js */}
        <button
          type="button"
          className={styles.googleButton}
          disabled={googleLoading || loading}
          onClick={() => {
            setGoogleLoading(true)
            // signIn de next-auth/react maneja el CSRF token automáticamente.
            signIn('google', { callbackUrl: '/dashboard' })
          }}
        >
          {googleLoading ? (
            <>
              <span className={styles.spinner} aria-hidden />
              Conectando…
            </>
          ) : (
            <>
              <svg className={styles.googleIcon} viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Entrar con Google
            </>
          )}
        </button>

        {/* Usuario y contraseña: plegado, casi todos entran con Google */}
        <details className={styles.manual} open={!!error}>
          <summary className={styles.manualSummary}>Entrar con usuario y contraseña</summary>
          <form onSubmit={handleSubmit} className={styles.form}>
            {error && <div className={styles.error} role="alert">{error}</div>}

            <div className={styles.formGroup}>
              <label className={styles.label} htmlFor="login-usuario">Usuario</label>
              <input
                id="login-usuario"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className={styles.input}
                required
              />
            </div>

            <div className={styles.formGroup}>
              <label className={styles.label} htmlFor="login-clave">Contraseña</label>
              <input
                id="login-clave"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={styles.input}
                required
              />
            </div>

            <Button type="submit" variant="primary" disabled={loading} className={styles.submitButton}>
              {loading ? 'Entrando…' : 'Entrar'}
            </Button>
          </form>
        </details>

        <p className={styles.footer}>Solo pueden entrar las personas que el dueño agregó.</p>
      </section>
    </div>
  )
}
