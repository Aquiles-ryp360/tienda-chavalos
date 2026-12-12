import { redirect } from 'next/navigation'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { EntradasView } from '@/ui/pages/entradas/EntradasView'
import * as entriesAPI from '@backend/API/entries'

export const dynamic = 'force-dynamic'

export default async function EntradasPage() {
  let user
  try {
    user = await requireCajeroOrAdmin()
  } catch {
    redirect('/login')
  }

  const result = await entriesAPI.listEntries({ limit: 30 })

  return (
    <EntradasView
      user={{ fullName: user.fullName, role: user.role }}
      initialEntries={result.entries.map(entriesAPI.serializeEntry)}
    />
  )
}
