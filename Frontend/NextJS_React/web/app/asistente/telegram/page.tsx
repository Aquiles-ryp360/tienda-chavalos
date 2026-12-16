import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { requireCajeroOrAdmin } from '@/lib/auth-session'
import { getBot, getWebhookInfo, telegramToken } from '@/lib/telegram'
import { TelegramView } from '@/ui/pages/asistente/TelegramView'
import { listContacts, listPendingLinks } from '@backend/API/chat-assistant'
import { isAdminRole, isSuperRole } from '@backend/API/roles'

export const dynamic = 'force-dynamic'

export default async function TelegramPage() {
  let user
  try {
    user = await requireCajeroOrAdmin()
  } catch {
    redirect('/login')
  }
  const isAdmin = isAdminRole(user.role)
  const isSuper = isSuperRole(user.role)
  const [bot, webhook, contacts, users, pending] = await Promise.all([
    getBot(),
    isSuper ? getWebhookInfo() : Promise.resolve(null),
    listContacts(isAdmin ? undefined : user.id).catch(() => []),
    isAdmin
      ? prisma.user.findMany({
          where: { isActive: true },
          select: { id: true, fullName: true, role: true },
          orderBy: { fullName: 'asc' },
        })
      : Promise.resolve([]),
    isAdmin ? listPendingLinks('TELEGRAM').catch(() => []) : Promise.resolve([]),
  ])
  return (
    <TelegramView
      user={{ id: user.id, fullName: user.fullName, role: user.role }}
      hasToken={Boolean(telegramToken())}
      bot={bot}
      webhookActive={Boolean(webhook?.url)}
      webhookError={webhook?.lastError ?? null}
      contacts={contacts}
      users={users.map((u) => ({ id: u.id, fullName: u.fullName, role: u.role }))}
      pending={pending}
    />
  )
}
