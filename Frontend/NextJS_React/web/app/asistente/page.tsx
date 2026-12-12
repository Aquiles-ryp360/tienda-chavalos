import { redirect } from 'next/navigation'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { AsistenteView } from '@/ui/pages/asistente/AsistenteView'
import { hasGroqKey } from '@backend/API/assistant'

export const dynamic = 'force-dynamic'

export default async function AsistentePage() {
  let user
  try {
    user = await requireCajeroOrAdmin()
  } catch {
    redirect('/login')
  }

  return <AsistenteView user={{ fullName: user.fullName, role: user.role }} hasKey={hasGroqKey()} />
}
