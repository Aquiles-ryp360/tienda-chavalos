import { signOut } from 'next-auth/react'

/** Cierra las dos sesiones (usuario/contraseña y Google) y vuelve al ingreso. */
export async function logout(fallback: () => void): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
    await signOut({ callbackUrl: '/login' })
  } catch {
    fallback()
  }
}
