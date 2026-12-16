# CLAUDE.md: Ferretería Chavalos

App de inventario y ventas de la tienda familiar. Todo en español: código comentado, mensajes y textos para la persona.

## Regla principal: funciones reutilizables

- Antes de escribir una función nueva, busca si ya existe una que haga lo mismo o algo parecido (`grep` en `Backend/API` y `Frontend/NextJS_React/web/lib`).
- Si existe, adáptala (un parámetro opcional, una opción más) en vez de crear otra casi igual. No dupliques lógica para problemas parecidos.
- Una sola fuente para cada cosa: textos repetidos, validaciones, cálculos de precio y stock, permisos. Si dos pantallas o canales (web, Telegram, WhatsApp) hacen lo mismo, deben llamar a la misma función.
- Separa la lógica pura (sin base de datos ni red) de la que toca la base, para poder probarla.
- Buenas prácticas: funciones cortas con nombres claros, tipos de TypeScript estrictos, sin código muerto, y una prueba para cada lógica nueva.

## Dónde está cada cosa

- `Frontend/NextJS_React/web`: app Next.js (pantallas en `ui/pages`, rutas de API en `app/api`, utilidades en `lib`).
- `Backend/API`: lógica compartida que usan la web y los bots (se importa como `@backend/API/...`).
  - `sales.ts`, `entries.ts`, `stock-outflows.ts`, `products.ts`: ventas, entradas, salidas y catálogo.
  - `receipt-fields.ts` (puro) y `receipts.ts` (con base): datos del cliente, búsqueda y PDF de las boletas de venta.
  - `assistant.ts`, `assistant-match.ts`: la IA (Groq) y la propuesta de lo que se guardará.
  - `assistant-save.ts`: el único guardado de lo que propone el asistente (web y chats).
  - `chat-flow.ts` (puro) y `chat-assistant.ts` (con base): la conversación por chat, sin depender del canal.
  - `roles.ts` (puro): permisos por rol (`isAdminRole`, `isSuperRole`) y quién puede cambiar qué cuenta en Acceso. Úsalo en vez de comparar `role === 'ADMIN'`.
  - `__tests__`: pruebas con `node:test`.
- `Frontend/NextJS_React/web/lib/pdf-generator.ts`: el PDF de la boleta (A4 y ticket). `lib/business-info.ts`: datos de la tienda, título y aviso de la boleta.
- `Frontend/NextJS_React/web/lib/telegram.ts` y `app/api/telegram`: el bot de Telegram (solo traduce mensajes a `chat-assistant`).
- `Base_de_datos/Prisma/schema.prisma`: el esquema (Supabase/PostgreSQL).

## Comprobar antes de un PR

Desde `Frontend/NextJS_React/web`:

```bash
npm test            # pruebas de Backend/API/__tests__
npx tsc --noEmit    # tipos
npm run lint
```

## Cuidados

- Nada se guarda sin confirmación de la persona (botón Guardar o "sí").
- No cambiar la base, Vercel ni la rama `master` sin que el dueño apruebe el plan. Respaldo antes de tocar datos.
- La boleta de venta es un documento interno: no es comprobante electrónico de SUNAT y lo dice en el PDF.
