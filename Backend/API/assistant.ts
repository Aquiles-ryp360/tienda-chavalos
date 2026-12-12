import { prisma } from '@web/lib/prisma'

/**
 * Asistente por voz o texto (etapa 3).
 *
 * 1. Si llega audio, Groq (Whisper) lo pasa a texto.
 * 2. La IA de Groq lee TODO el texto junto con el catálogo real de la base y
 *    devuelve qué productos, presentaciones y cantidades entendió.
 * 3. Aquí se arma la propuesta con precios y stock tomados SIEMPRE de la base.
 *    La IA nunca pone precios.
 * 4. Nada se guarda hasta que la persona confirma (eso lo hace /confirmar,
 *    que vuelve a validar todo con createEntry, createSale o createStockOutflow).
 *
 * La clave va en la variable de entorno GROQ_API_KEY. Opcional: GROQ_MODEL.
 */

const GROQ_BASE = 'https://api.groq.com/openai/v1'
const DEFAULT_CHAT_MODEL = 'openai/gpt-oss-120b'
const TRANSCRIBE_MODEL = 'whisper-large-v3-turbo'

export type AssistantType = 'ENTRADA' | 'VENTA' | 'SALIDA'
export type AssistantPayment = 'EFECTIVO' | 'TARJETA' | 'TRANSFERENCIA'

export class AssistantError extends Error {
  status: number
  code: string
  constructor(message: string, status = 500, code = 'ASSISTANT_ERROR') {
    super(message)
    this.status = status
    this.code = code
  }
}

export function hasGroqKey(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim())
}

function groqKey(): string {
  const key = process.env.GROQ_API_KEY?.trim()
  if (!key) {
    throw new AssistantError(
      'Falta la clave de Groq. Agrégala en Vercel como GROQ_API_KEY y vuelve a publicar.',
      503,
      'NO_KEY'
    )
  }
  return key
}

async function groqFailure(res: Response): Promise<never> {
  let detail = ''
  try {
    detail = (await res.text()).slice(0, 300)
  } catch {
    // ignorar
  }
  console.error('[asistente] Groq respondió', res.status, detail)
  if (res.status === 401 || res.status === 403) {
    throw new AssistantError('La clave de Groq no es válida. Revisa GROQ_API_KEY en Vercel.', 502, 'BAD_KEY')
  }
  if (res.status === 429) {
    throw new AssistantError(
      'La IA gratis llegó a su límite por ahora. Espera un minuto y vuelve a intentar.',
      429,
      'RATE_LIMIT'
    )
  }
  if (res.status === 413) {
    throw new AssistantError('El audio es muy largo. Graba uno más corto.', 413, 'TOO_LARGE')
  }
  throw new AssistantError('La IA no respondió bien. Intenta de nuevo en un momento.', 502, 'GROQ_ERROR')
}

// ── Catálogo ────────────────────────────────────────────────────────────────

export interface CatalogPresentation {
  /** null = unidad base del producto (cuando no tiene presentación por defecto) */
  id: string | null
  name: string
  unit: string
  factor: number
  price: number
  isDefault: boolean
}

export interface CatalogProduct {
  id: string
  sku: string
  name: string
  unit: string
  stock: number
  presentations: CatalogPresentation[]
}

function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export async function loadCatalog(): Promise<CatalogProduct[]> {
  const products = await prisma.product.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      sku: true,
      name: true,
      unit: true,
      price: true,
      stock: true,
      presentations: {
        where: { isActive: true },
        orderBy: [{ isDefault: 'desc' }, { factorToBase: 'asc' }],
        select: { id: true, name: true, unit: true, factorToBase: true, priceOverride: true, isDefault: true },
      },
    },
  })

  return products.map((p) => {
    const basePrice = Number(p.price)
    const presentations: CatalogPresentation[] = p.presentations.map((pr) => {
      const factor = Number(pr.factorToBase)
      return {
        id: pr.id,
        name: pr.name,
        unit: pr.unit,
        factor,
        price: round2(pr.priceOverride !== null ? Number(pr.priceOverride) : basePrice * factor),
        isDefault: pr.isDefault,
      }
    })
    // Igual que createEntry/createSale: sin presentación por defecto se usa la unidad base
    if (!presentations.some((pr) => pr.isDefault)) {
      presentations.unshift({ id: null, name: p.unit, unit: p.unit, factor: 1, price: round2(basePrice), isDefault: true })
    }
    return {
      id: p.id,
      sku: p.sku,
      name: p.name,
      unit: p.unit,
      stock: Number(p.stock),
      presentations,
    }
  })
}

function fmtNum(n: number) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000)
}

/**
 * Catálogo compacto para la IA (hay más de 100 productos y el plan gratis de
 * Groq permite pocos tokens por minuto): números cortos en lugar de ids largos.
 */
function catalogForPrompt(catalog: CatalogProduct[]): string {
  return catalog
    .map((p, i) => {
      const pres = p.presentations
        .map((pr, j) => `[${j + 1}${pr.isDefault ? '*' : ''}]${pr.name}=${fmtNum(pr.factor)}`)
        .join(' ')
      return `#${i + 1} ${p.name} (${p.unit}) ${pres}`
    })
    .join('\n')
}

// ── Transcripción ───────────────────────────────────────────────────────────

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024

export async function transcribeAudio(audio: Blob, filename: string, catalog: CatalogProduct[]): Promise<string> {
  const key = groqKey()
  if (audio.size === 0) throw new AssistantError('El audio llegó vacío. Vuelve a grabar.', 400, 'EMPTY_AUDIO')
  if (audio.size > MAX_AUDIO_BYTES) {
    throw new AssistantError('El audio es muy largo. Graba uno más corto.', 413, 'TOO_LARGE')
  }

  // Los nombres de productos ayudan a Whisper a escribirlos bien (máx ~224 tokens)
  let hint = 'Ferretería en Puno, Perú. Productos: '
  for (const p of catalog) {
    if (hint.length + p.name.length > 700) break
    hint += `${p.name}, `
  }

  const form = new FormData()
  form.append('file', audio, filename)
  form.append('model', TRANSCRIBE_MODEL)
  form.append('language', 'es')
  form.append('response_format', 'json')
  form.append('temperature', '0')
  form.append('prompt', hint.replace(/, $/, '.'))

  const res = await fetch(`${GROQ_BASE}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(45_000),
  })
  if (!res.ok) await groqFailure(res)
  const data = (await res.json()) as { text?: unknown }
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  if (!text) throw new AssistantError('No se escuchó nada en el audio. Vuelve a intentar más cerca.', 422, 'NO_SPEECH')
  return text
}

// ── Interpretación con IA ───────────────────────────────────────────────────

const AI_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tipo: { type: 'string', enum: ['ENTRADA', 'VENTA', 'SALIDA', 'NINGUNO'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dicho: { type: 'string' },
          producto: { type: ['integer', 'null'] },
          presentacion: { type: ['integer', 'null'] },
          cantidad: { type: 'number' },
          candidatos: { type: 'array', items: { type: 'integer' } },
          costoUnitario: { type: ['number', 'null'] },
        },
        required: ['dicho', 'producto', 'presentacion', 'cantidad', 'candidatos', 'costoUnitario'],
      },
    },
    metodoPago: {
      anyOf: [{ type: 'string', enum: ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'YAPE'] }, { type: 'null' }],
    },
    cliente: { type: ['string', 'null'] },
    proveedor: { type: ['string', 'null'] },
    motivo: { type: ['string', 'null'] },
    pregunta: { type: ['string', 'null'] },
  },
  required: ['tipo', 'items', 'metodoPago', 'cliente', 'proveedor', 'motivo', 'pregunta'],
} as const

interface AiItem {
  dicho: string
  producto: number | null
  presentacion: number | null
  cantidad: number
  candidatos: number[]
  costoUnitario: number | null
}

interface AiResult {
  tipo: 'ENTRADA' | 'VENTA' | 'SALIDA' | 'NINGUNO'
  items: AiItem[]
  metodoPago: 'EFECTIVO' | 'TARJETA' | 'TRANSFERENCIA' | 'YAPE' | null
  cliente: string | null
  proveedor: string | null
  motivo: string | null
  pregunta: string | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const intOrNull = (v: unknown) => (v === null ? null : typeof v === 'number' && Number.isInteger(v) ? v : undefined)
const numOrNull = (v: unknown) => (v === null ? null : typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const strOrNull = (v: unknown) => (v === null ? null : typeof v === 'string' ? v : undefined)

/** Revisa a mano lo que devolvió la IA (aunque el formato estricto ya lo exige) */
function parseAiResult(raw: unknown): AiResult | null {
  if (!isObj(raw) || !Array.isArray(raw.items) || raw.items.length > 60) return null
  const tipos = ['ENTRADA', 'VENTA', 'SALIDA', 'NINGUNO'] as const
  const pagos = ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'YAPE'] as const
  const tipo = tipos.find((t) => t === raw.tipo)
  if (!tipo) return null
  const metodoPago = raw.metodoPago === null ? null : pagos.find((p) => p === raw.metodoPago)
  if (metodoPago === undefined) return null

  const items: AiItem[] = []
  for (const it of raw.items) {
    if (!isObj(it) || typeof it.dicho !== 'string' || typeof it.cantidad !== 'number') return null
    const producto = intOrNull(it.producto)
    const presentacion = intOrNull(it.presentacion)
    const costoUnitario = numOrNull(it.costoUnitario)
    if (producto === undefined || presentacion === undefined || costoUnitario === undefined) return null
    if (!Array.isArray(it.candidatos)) return null
    const candidatos = it.candidatos.filter((c): c is number => typeof c === 'number' && Number.isInteger(c))
    items.push({ dicho: it.dicho, producto, presentacion, cantidad: it.cantidad, candidatos, costoUnitario })
  }

  const cliente = strOrNull(raw.cliente)
  const proveedor = strOrNull(raw.proveedor)
  const motivo = strOrNull(raw.motivo)
  const pregunta = strOrNull(raw.pregunta)
  if (cliente === undefined || proveedor === undefined || motivo === undefined || pregunta === undefined) return null

  return { tipo, items, metodoPago, cliente, proveedor, motivo, pregunta }
}


const SYSTEM_PROMPT = `Eres el asistente de inventario de la Ferretería Chavalos, en Puno, Perú.
La dueña te dicta o escribe una de estas tres cosas:
- ENTRADA: mercadería que llegó a la tienda (compras, "me llegó", "trajeron", "ingresó").
- VENTA: algo que vendió ("vendí", "se llevaron", "me compraron").
- SALIDA: algo que salió SIN venderse (se rompió, se perdió, se venció, se usó en casa, se regaló).

Lee TODO el mensaje y entiéndelo con sentido común: puede venir de un dictado por voz con errores, palabras mal escritas, plurales, diminutivos y forma de hablar peruana ("una docena" = 12, "media docena" = 6, "un ciento" = 100, "medio kilo" = 0.5).

Reglas:
1. Usa SOLO productos del catálogo. Por cada producto mencionado devuelve un item con "producto" = su número (#) y "dicho" = las palabras que dijo para ese producto.
2. Cada producto lleva su unidad base entre paréntesis y sus presentaciones como [n]nombre=cuántas unidades base trae. "presentacion" es el número n de la que mencionó (paquete, caja, rollo, unidad, kilo...). Si no lo dice, usa la marcada con *.
3. "cantidad" es cuántas de ESA presentación (si dijo "2 paquetes", cantidad 2 con la presentación paquete). Si no dijo cantidad, pon 1.
4. Si dudas entre dos o más productos parecidos, pon "producto" null y en "candidatos" los números de los posibles (máximo 4), y explica en "pregunta" qué necesitas saber.
5. Si algo no se parece a ningún producto del catálogo, pon "producto" null y "candidatos" vacío.
6. Nunca inventes precios de venta. "costoUnitario" es solo para ENTRADA cuando dice cuánto le costó cada unidad de la presentación; si no lo dice, null.
7. "metodoPago" solo para VENTA: EFECTIVO, TARJETA, TRANSFERENCIA o YAPE (Yape o Plin = YAPE). Si no lo dice, null.
8. "cliente" (VENTA) y "proveedor" (ENTRADA) solo si los nombra; si no, null. "motivo" (SALIDA) en pocas palabras; si no lo dice, null.
9. Si el mensaje no es ninguna de las tres cosas, tipo NINGUNO, items vacío y en "pregunta" una frase corta y amable.
10. "pregunta" va en español sencillo y cálido, en una sola frase; si todo está claro, null.`

export async function interpretText(text: string, catalog: CatalogProduct[]): Promise<AiResult> {
  const key = groqKey()
  const model = process.env.GROQ_MODEL?.trim() || DEFAULT_CHAT_MODEL

  const body = {
    model,
    messages: [
      { role: 'system', content: `${SYSTEM_PROMPT}\n\nCATÁLOGO:\n${catalogForPrompt(catalog)}` },
      { role: 'user', content: text },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'movimiento_inventario', strict: true, schema: AI_SCHEMA },
    },
    reasoning_effort: 'low',
    max_completion_tokens: 2500,
  }

  const res = await fetch(`${GROQ_BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  })
  if (!res.ok) await groqFailure(res)

  const data = (await res.json()) as { choices?: Array<{ message?: { content?: unknown } }> }
  const content = data.choices?.[0]?.message?.content
  let parsed: unknown
  try {
    parsed = typeof content === 'string' ? JSON.parse(content) : null
  } catch {
    parsed = null
  }
  const result = parseAiResult(parsed)
  if (!result) {
    console.error('[asistente] Respuesta de IA con formato inesperado')
    throw new AssistantError('No pude entender bien. Intenta decirlo de otra forma.', 502, 'BAD_AI_OUTPUT')
  }
  return result
}

// ── Propuesta para confirmar ───────────────────────────────────────────────

export interface ProposalItem {
  key: string
  said: string
  status: 'ok' | 'elegir' | 'no_encontrado'
  product: CatalogProduct | null
  presentationId: string | null
  qty: number
  unitCost: number | null
  candidates: CatalogProduct[]
}

export interface Proposal {
  type: AssistantType | null
  items: ProposalItem[]
  paymentMethod: AssistantPayment
  paidWithYape: boolean
  customerName: string | null
  supplierName: string | null
  reason: string | null
  question: string | null
}

function defaultPresentationId(product: CatalogProduct): string | null {
  return (product.presentations.find((p) => p.isDefault) ?? product.presentations[0])?.id ?? null
}

function clean(value: string | null, max: number): string | null {
  const v = value?.trim()
  return v ? v.slice(0, max) : null
}

export function buildProposal(ai: AiResult, catalog: CatalogProduct[]): Proposal {
  const byNumber = (n: number | null) => (n !== null && n >= 1 && n <= catalog.length ? catalog[n - 1] : null)

  const items: ProposalItem[] = ai.items.map((it, index) => {
    const product = byNumber(it.producto)
    const qty = Number.isFinite(it.cantidad) && it.cantidad > 0 ? Math.round(it.cantidad * 1000) / 1000 : 1
    const unitCost = it.costoUnitario !== null && it.costoUnitario >= 0 ? round2(it.costoUnitario) : null

    if (product) {
      const pres =
        it.presentacion !== null && it.presentacion >= 1 && it.presentacion <= product.presentations.length
          ? product.presentations[it.presentacion - 1]
          : null
      return {
        key: `i${index}`,
        said: it.dicho.slice(0, 120),
        status: 'ok',
        product,
        presentationId: pres ? pres.id : defaultPresentationId(product),
        qty,
        unitCost,
        candidates: [],
      }
    }

    const seen = new Set<string>()
    const candidates = it.candidatos
      .map(byNumber)
      .filter((p): p is CatalogProduct => {
        if (!p || seen.has(p.id)) return false
        seen.add(p.id)
        return true
      })
      .slice(0, 4)

    return {
      key: `i${index}`,
      said: it.dicho.slice(0, 120),
      status: candidates.length ? 'elegir' : 'no_encontrado',
      product: null,
      presentationId: null,
      qty,
      unitCost,
      candidates,
    }
  })

  const paidWithYape = ai.metodoPago === 'YAPE'
  const paymentMethod: AssistantPayment =
    ai.metodoPago === 'TARJETA' || ai.metodoPago === 'TRANSFERENCIA'
      ? ai.metodoPago
      : paidWithYape
        ? 'TRANSFERENCIA'
        : 'EFECTIVO'

  return {
    type: ai.tipo === 'NINGUNO' ? null : ai.tipo,
    items,
    paymentMethod,
    paidWithYape,
    customerName: clean(ai.cliente, 100),
    supplierName: clean(ai.proveedor, 120),
    reason: clean(ai.motivo, 200),
    question: clean(ai.pregunta, 300),
  }
}
