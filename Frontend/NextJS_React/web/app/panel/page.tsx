import { redirect } from 'next/navigation'
import { requireSuperAdmin } from '@/lib/auth-session'
import { prisma } from '@/lib/prisma'
import { getWebhookInfo, telegramToken } from '@/lib/telegram'
import { PanelView, type SystemStatus } from '@/ui/pages/panel/PanelView'
import { hasGeminiKey, hasGroqKey } from '@backend/API/assistant'
import { countPendingNotes } from '@backend/API/assistant-actions'

export const metadata = { title: 'Panel técnico — Ferretería Chavalos' }

export default async function PanelPage() {
  let user
  try {
    user = await requireSuperAdmin()
  } catch {
    redirect('/login')
  }

  // Números del sistema y estado de las piezas (solo se leen, no se cambia nada)
  const [totalUsuarios, usuariosActivos, totalProductos, totalVentas, totalForo, webhook, pendingNotes] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { isActive: true } }),
    prisma.product.count({ where: { isActive: true } }),
    prisma.sale.count(),
    prisma.forumPost.count({ where: { isHidden: false } }),
    getWebhookInfo(),
    countPendingNotes(),
  ])

  const status: SystemStatus = {
    bot: !telegramToken() ? 'sin-clave' : webhook?.url ? 'activo' : 'sin-activar',
    botError: webhook?.lastError ?? null,
    ai: hasGeminiKey() ? (hasGroqKey() ? 'gemini-groq' : 'gemini') : hasGroqKey() ? 'groq' : 'sin-clave',
    pendingNotes,
  }

  return (
    <PanelView
      user={user}
      stats={{ totalUsuarios, usuariosActivos, totalProductos, totalVentas, totalForo }}
      status={status}
    />
  )
}
