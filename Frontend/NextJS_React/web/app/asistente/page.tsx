import { redirect } from 'next/navigation'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { AsistenteView } from '@/ui/pages/asistente/AsistenteView'
import { hasGroqKey } from '@backend/API/assistant'
import { countPendingNotes } from '@backend/API/assistant-actions'

export const dynamic = 'force-dynamic'

export default async function AsistentePage() {
  let user
  try {
    user = await requireCajeroOrAdmin()
  } catch {
    redirect('/login')
  }

  const isAdmin = user.role === 'ADMIN' || user.role === 'SUPERADMIN'
  const pendingNotes = isAdmin ? await countPendingNotes().catch(() => 0) : 0

  return (
    <AsistenteView
      user={{ fullName: user.fullName, role: user.role }}
      hasKey={hasGroqKey()}
      pendingNotes={pendingNotes}
    />
  )
}
