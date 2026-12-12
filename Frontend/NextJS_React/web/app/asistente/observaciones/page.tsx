import { redirect } from 'next/navigation'
import { requireAdmin } from '@/lib/auth-session'
import { ObservacionesView } from '@/ui/pages/asistente/ObservacionesView'
import * as actions from '@backend/API/assistant-actions'

export const dynamic = 'force-dynamic'

export default async function ObservacionesPage() {
  let user
  try {
    user = await requireAdmin()
  } catch {
    redirect('/asistente')
  }
  const [pending, reviewed] = await Promise.all([actions.listNotes('PENDIENTE', 200), actions.listNotes('REVISADA', 30)])
  return (
    <ObservacionesView user={{ fullName: user.fullName, role: user.role }} pending={pending} reviewed={reviewed} />
  )
}
