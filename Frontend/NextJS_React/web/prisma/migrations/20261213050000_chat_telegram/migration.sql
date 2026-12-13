-- Asistente por chat (Telegram; WhatsApp más adelante). Solo tablas nuevas:
-- no cambia ningún dato existente.
CREATE TABLE IF NOT EXISTS "chat_contacts" (
  "id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "displayName" TEXT,
  "userId" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3),
  CONSTRAINT "chat_contacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chat_contacts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "chat_contacts_channel_externalId_key" ON "chat_contacts"("channel", "externalId");
CREATE INDEX IF NOT EXISTS "chat_contacts_userId_idx" ON "chat_contacts"("userId");

CREATE TABLE IF NOT EXISTS "chat_drafts" (
  "contactId" TEXT NOT NULL,
  "state" JSONB NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "chat_drafts_pkey" PRIMARY KEY ("contactId"),
  CONSTRAINT "chat_drafts_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "chat_contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "chat_link_codes" (
  "code" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_link_codes_pkey" PRIMARY KEY ("code"),
  CONSTRAINT "chat_link_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "chat_link_codes_userId_idx" ON "chat_link_codes"("userId");

-- Igual que las demás tablas: la app entra por Prisma; la API pública de Supabase no.
ALTER TABLE "chat_contacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_drafts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_link_codes" ENABLE ROW LEVEL SECURITY;
