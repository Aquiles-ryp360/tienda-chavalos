import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth-session'
import { MasView } from '@/ui/pages/mas/MasView'

export const metadata = { title: 'Más — Ferretería Chavalos' }

export default async function MasPage() {
  let user
  try {
    user = await requireAuth()
  } catch {
    redirect('/login')
  }
  return <MasView user={user} />
}
