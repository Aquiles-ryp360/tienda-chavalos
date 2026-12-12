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
  /** true = tiene precio propio guardado (no sale de precio base × factor) */
  override: boolean
  isDefault: boolean
}

export interface CatalogProduct {
  id: string
  sku: string
  name: string
  unit: string
  /** precio de venta de 1 unidad base */
  basePrice: number
  stock: number
  /** último costo registrado en Entradas, por 1 unidad base (para mostrar la ganancia) */
  lastCostBase: number | null
  presentations: CatalogPresentation[]
}

function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

async function loadLastCosts(): Promise<Map<string, number>> {
  const rows = await prisma.stockEntryItem.findMany({
    where: { unitCost: { not: null }, entry: { voidedAt: null } },
    orderBy: { createdAt: 'desc' },
    distinct: ['productId'],
    select: { productId: true, unitCost: true, factorToBase: true },
  })
  const map = new Map<string, number>()
  for (const r of rows) {
    const factor = Number(r.factorToBase) || 1
    if (r.unitCost !== null) map.set(r.productId, Number(r.unitCost) / factor)
  }
  return map
}

export async function loadCatalog(): Promise<CatalogProduct[]> {
  const [products, lastCosts] = await Promise.all([
    prisma.product.findMany({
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
    }),
    loadLastCosts(),
  ])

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
        override: pr.priceOverride !== null,
        isDefault: pr.isDefault,
      }
    })
    // Igual que createEntry/createSale: sin presentación por defecto se usa la unidad base
    if (!presentations.some((pr) => pr.isDefault)) {
      presentations.unshift({
        id: null,
        name: p.unit,
        unit: p.unit,
        factor: 1,
        price: round2(basePrice),
        override: false,
        isDefault: true,
      })
    }
    return {
      id: p.id,
      sku: p.sku,
      name: p.name,
      unit: p.unit,
      basePrice: round2(basePrice),
      stock: Number(p.stock),
      lastCostBase: lastCosts.get(p.id) ?? null,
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

const UNITS = ['UNIDAD', 'METRO', 'LITRO', 'KILO', 'CAJA', 'PAQUETE', 'ROLLO'] as const
export type AssistantUnit = (typeof UNITS)[number]
const unitOrNull = { anyOf: [{ type: 'string', enum: UNITS }, { type: 'null' }] }

const AI_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    movimientos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tipo: { type: 'string', enum: ['ENTRADA', 'VENTA', 'SALIDA'] },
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
                precioUnitario: { type: ['number', 'null'] },
                precioTotal: { type: ['number', 'null'] },
                nuevoNombre: { type: ['string', 'null'] },
                nuevaUnidad: unitOrNull,
              },
              required: [
                'dicho',
                'producto',
                'presentacion',
                'cantidad',
                'candidatos',
                'costoUnitario',
                'precioUnitario',
                'precioTotal',
                'nuevoNombre',
                'nuevaUnidad',
              ],
            },
          },
          metodoPago: {
            anyOf: [{ type: 'string', enum: ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'YAPE'] }, { type: 'null' }],
          },
          cliente: { type: ['string', 'null'] },
          proveedor: { type: ['string', 'null'] },
          motivo: { type: ['string', 'null'] },
        },
        required: ['tipo', 'items', 'metodoPago', 'cliente', 'proveedor', 'motivo'],
      },
    },
    cambiosPrecio: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dicho: { type: 'string' },
          producto: { type: 'integer' },
          presentacion: { type: ['integer', 'null'] },
          modo: { type: 'string', enum: ['FIJO', 'MONTO', 'PORCENTAJE'] },
          valor: { type: 'number' },
        },
        required: ['dicho', 'producto', 'presentacion', 'modo', 'valor'],
      },
    },
    presentacionesNuevas: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          producto: { type: 'integer' },
          nombre: { type: 'string' },
          unidad: { type: 'string', enum: UNITS },
          cuantasBase: { type: 'number' },
          precio: { type: ['number', 'null'] },
        },
        required: ['producto', 'nombre', 'unidad', 'cuantasBase', 'precio'],
      },
    },
    conteos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          producto: { type: 'integer' },
          presentacion: { type: ['integer', 'null'] },
          cantidad: { type: 'number' },
        },
        required: ['producto', 'presentacion', 'cantidad'],
      },
    },
    observaciones: { type: 'array', items: { type: 'string' } },
    pregunta: { type: ['string', 'null'] },
  },
  required: ['movimientos', 'cambiosPrecio', 'presentacionesNuevas', 'conteos', 'observaciones', 'pregunta'],
} as const

interface AiItem {
  dicho: string
  producto: number | null
  presentacion: number | null
  cantidad: number
  candidatos: number[]
  costoUnitario: number | null
  precioUnitario: number | null
  precioTotal: number | null
  nuevoNombre: string | null
  nuevaUnidad: AssistantUnit | null
}

interface AiPriceChange {
  dicho: string
  producto: number
  presentacion: number | null
  modo: 'FIJO' | 'MONTO' | 'PORCENTAJE'
  valor: number
}

interface AiNewPresentation {
  producto: number
  nombre: string
  unidad: AssistantUnit
  cuantasBase: number
  precio: number | null
}

interface AiCount {
  producto: number
  presentacion: number | null
  cantidad: number
}

interface AiMovement {
  tipo: AssistantType
  items: AiItem[]
  metodoPago: 'EFECTIVO' | 'TARJETA' | 'TRANSFERENCIA' | 'YAPE' | null
  cliente: string | null
  proveedor: string | null
  motivo: string | null
}

export interface AiResult {
  movimientos: AiMovement[]
  cambiosPrecio: AiPriceChange[]
  presentacionesNuevas: AiNewPresentation[]
  conteos: AiCount[]
  observaciones: string[]
  pregunta: string | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const intOrNull = (v: unknown) => (v === null ? null : isInt(v) ? v : undefined)
const numOrNull = (v: unknown) => (v === null ? null : isNum(v) ? v : undefined)
const strOrNull = (v: unknown) => (v === null ? null : typeof v === 'string' ? v : undefined)
const unitOf = (v: unknown) => UNITS.find((u) => u === v)

/** Revisa a mano lo que devolvió la IA (aunque el formato estricto ya lo exige) */
function parseAiItem(it: unknown): AiItem | null {
  if (!isObj(it) || typeof it.dicho !== 'string' || !isNum(it.cantidad)) return null
  const producto = intOrNull(it.producto)
  const presentacion = intOrNull(it.presentacion)
  const costoUnitario = numOrNull(it.costoUnitario)
  const precioUnitario = numOrNull(it.precioUnitario)
  const precioTotal = numOrNull(it.precioTotal)
  const nuevoNombre = strOrNull(it.nuevoNombre)
  const nuevaUnidad = it.nuevaUnidad === null ? null : unitOf(it.nuevaUnidad)
  if (
    producto === undefined ||
    presentacion === undefined ||
    costoUnitario === undefined ||
    precioUnitario === undefined ||
    precioTotal === undefined ||
    nuevoNombre === undefined ||
    nuevaUnidad === undefined ||
    !Array.isArray(it.candidatos)
  ) {
    return null
  }
  return {
    dicho: it.dicho,
    producto,
    presentacion,
    cantidad: it.cantidad,
    candidatos: it.candidatos.filter(isInt),
    costoUnitario,
    precioUnitario,
    precioTotal,
    nuevoNombre,
    nuevaUnidad,
  }
}

/** Revisa a mano lo que devolvió la IA (aunque el formato estricto ya lo exige) */
function parseAiResult(raw: unknown): AiResult | null {
  if (!isObj(raw) || !Array.isArray(raw.movimientos) || raw.movimientos.length > 12) return null
  const tipos = ['ENTRADA', 'VENTA', 'SALIDA'] as const
  const pagos = ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'YAPE'] as const

  const movimientos: AiMovement[] = []
  let itemCount = 0
  for (const m of raw.movimientos) {
    if (!isObj(m) || !Array.isArray(m.items)) return null
    const tipo = tipos.find((t) => t === m.tipo)
    const metodoPago = m.metodoPago === null ? null : pagos.find((p) => p === m.metodoPago)
    const cliente = strOrNull(m.cliente)
    const proveedor = strOrNull(m.proveedor)
    const motivo = strOrNull(m.motivo)
    if (!tipo || metodoPago === undefined || cliente === undefined || proveedor === undefined || motivo === undefined) {
      return null
    }
    const items: AiItem[] = []
    for (const it of m.items) {
      const parsed = parseAiItem(it)
      if (!parsed) return null
      items.push(parsed)
    }
    itemCount += items.length
    if (itemCount > 60) return null
    if (items.length) movimientos.push({ tipo, items, metodoPago, cliente, proveedor, motivo })
  }

  const arr = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : [])

  const cambiosPrecio: AiPriceChange[] = []
  for (const c of arr(raw.cambiosPrecio, 30)) {
    if (!isObj(c) || !isInt(c.producto) || !isNum(c.valor) || typeof c.dicho !== 'string') continue
    const presentacion = intOrNull(c.presentacion)
    const modo = (['FIJO', 'MONTO', 'PORCENTAJE'] as const).find((m) => m === c.modo)
    if (presentacion === undefined || !modo) continue
    cambiosPrecio.push({ dicho: c.dicho, producto: c.producto, presentacion, modo, valor: c.valor })
  }

  const presentacionesNuevas: AiNewPresentation[] = []
  for (const p of arr(raw.presentacionesNuevas, 20)) {
    if (!isObj(p) || !isInt(p.producto) || typeof p.nombre !== 'string' || !isNum(p.cuantasBase)) continue
    const unidad = unitOf(p.unidad)
    const precio = numOrNull(p.precio)
    if (!unidad || precio === undefined) continue
    presentacionesNuevas.push({ producto: p.producto, nombre: p.nombre, unidad, cuantasBase: p.cuantasBase, precio })
  }

  const conteos: AiCount[] = []
  for (const c of arr(raw.conteos, 30)) {
    if (!isObj(c) || !isInt(c.producto) || !isNum(c.cantidad)) continue
    const presentacion = intOrNull(c.presentacion)
    if (presentacion === undefined) continue
    conteos.push({ producto: c.producto, presentacion, cantidad: c.cantidad })
  }

  const observaciones = arr(raw.observaciones, 10).filter((o): o is string => typeof o === 'string')

  const pregunta = strOrNull(raw.pregunta)
  if (pregunta === undefined) return null

  return { movimientos, cambiosPrecio, presentacionesNuevas, conteos, observaciones, pregunta }
}

const SYSTEM_PROMPT = `Eres el asistente de inventario de la Ferretería Chavalos, en Limbani, Puno, Perú.
La dueña te dicta o escribe lo que pasó en la tienda. Un solo mensaje puede traer VARIOS movimientos mezclados, de estos tipos:
- ENTRADA: mercadería que llegó a la tienda (compras, "me llegó", "trajeron", "ingresó", "estoy descargando").
- VENTA: algo que vendió ("vendí", "se llevaron", "me compraron").
- SALIDA: algo que salió SIN venderse (se rompió, se perdió, se venció, se usó en casa, se regaló).
Además, en el mismo mensaje (o solo eso) puede pedir cambiar precios, agregar una forma de venta (presentación), decir cuánto hay contado o crear un producto nuevo.

Separa el mensaje en "movimientos" con detalle: cada movimiento es UNA entrada, UNA venta o UNA salida, con sus propios items.
- Todo lo que llegó junto del mismo proveedor (o sin proveedor) va en una sola ENTRADA; si nombra proveedores distintos, una ENTRADA por proveedor.
- Lo vendido a una misma persona o en la misma compra va en una sola VENTA; si son ventas a clientes distintos o pagadas de forma distinta ("a Juan en efectivo y a María por Yape"), una VENTA por cada una. Si no distingue, todo lo vendido va en una sola VENTA.
- Las salidas con el mismo motivo van juntas; con motivos distintos, una SALIDA por motivo.
- Si el mismo producto llegó y también se vendió, va como item en la ENTRADA y como item en la VENTA.
- Pon los movimientos en el orden en que los dijo. Si no hay ningún movimiento de mercadería, "movimientos" queda vacío.
Ejemplo: "estoy descargando 2 paquetes de cinta aislante y me compraron un codo" = una ENTRADA (cinta, 2 paquetes) y una VENTA (codo, 1).

Lee TODO el mensaje y entiéndelo con sentido común: puede venir de un dictado por voz con errores, palabras mal escritas, plurales, diminutivos y forma de hablar peruana ("una docena" = 12, "media docena" = 6, "un ciento" = 100, "medio kilo" = 0.5, "un sol" = 1). En la tienda las medidas son aproximadas y a criterio.

Reglas:
1. Usa productos del catálogo. Por cada producto de cada movimiento devuelve un item con "producto" = su número (#) y "dicho" = las palabras que dijo para ese producto.
2. Cada producto lleva su unidad base entre paréntesis y sus presentaciones como [n]nombre=cuántas unidades base trae. "presentacion" es el número n de la que mencionó (paquete, caja, rollo, unidad, kilo, par...). Si no lo dice, usa la marcada con *. Las presentaciones comparten el mismo stock.
3. "cantidad" es cuántas de ESA presentación (si dijo "2 paquetes", cantidad 2 con la presentación paquete). Si no dijo cantidad, pon 1.
4. Si dudas entre dos o más productos parecidos, NO adivines: pon "producto" null y en "candidatos" los números de los posibles (máximo 4), y explica en "pregunta" qué necesitas saber. Ejemplo: dice "vendí un codo" y en el catálogo hay varios codos (de distinta medida o material) sin que diga cuál: "producto" null y "candidatos" con esos codos. Solo elige uno si lo que dijo (medida, material, precio) encaja con uno solo.
5. Si algo no está en el catálogo: si dice claramente que es nuevo o lo está registrando por primera vez, o si es una VENTA o ENTRADA de algo que no existe, pon "producto" null, "candidatos" vacío, "nuevoNombre" = nombre corto y claro con su medida (ej. "Clavo de cemento 2 pulgadas") y "nuevaUnidad" = la unidad base más pequeña con que se vende (UNIDAD, METRO, LITRO, KILO...). Si no, deja "nuevoNombre" y "nuevaUnidad" en null.
6. "costoUnitario" es solo para ENTRADA: cuánto le costó CADA unidad de la presentación ("compré a 20" = 20). Si dice el costo total de varias, divídelo entre la cantidad. Si no lo dice, null.
7. Precio de venta en una VENTA: si dice a cuánto vendió, "precioUnitario" es el precio de CADA unidad de la presentación, o "precioTotal" si dijo el precio de todo junto ("4 clavos a 2 soles" = precioTotal 2; "3 cintas a 12 cada una" = precioUnitario 12). Pon solo uno de los dos; si no dice precio, ambos null. Para ENTRADA o SALIDA ambos null.
8. "cambiosPrecio": solo cuando pide cambiar el precio de VENTA guardado ("súbele", "auméntale 2 soles", "ahora cuesta 25", "bájale 10%"). "modo": FIJO (nuevo precio exacto), MONTO (sumar o restar soles; negativo para bajar) o PORCENTAJE (negativo para bajar). "presentacion" = la presentación cuyo precio cambia, o null para la marcada con *. El precio de compra NO es un cambio de precio: va en costoUnitario. Si no queda claro si habla del precio de compra o de venta, no lo pongas y pregunta.
9. "presentacionesNuevas": solo si pide vender un producto existente en otra forma que no está en su lista ("también véndelo por caja de 25 kilos a 180"). "cuantasBase" = cuántas unidades base trae; "precio" = precio de esa presentación o null.
10. "conteos": cuando dice cuánto HAY en total en la tienda ("conté 30 cintas", "quedan 2 rollos"). "cantidad" en la presentación indicada (null = la marcada con *). Contar no es una entrada ni una venta.
11. "observaciones": anota en frases cortas lo que no quede claro para revisarlo después: unidades o precios raros ("vendió 4 clavos de cemento a 2 soles, revisar si se venden por unidad"), un producto nuevo con medida dudosa, o una cantidad aproximada. Si todo está claro, lista vacía.
12. En cada movimiento, "metodoPago" solo para VENTA: EFECTIVO, TARJETA, TRANSFERENCIA o YAPE (Yape o Plin = YAPE). Si no lo dice, null.
13. En cada movimiento, "cliente" (VENTA) y "proveedor" (ENTRADA) solo si los nombra; si no, null. "motivo" (SALIDA) en pocas palabras; si no lo dice, null. En los otros tipos, null.
14. Si no hay movimiento de mercadería, "movimientos" vacío (puede haber cambios de precio, conteos o presentaciones nuevas). Si no entiendes nada, en "pregunta" una frase corta y amable.
15. "pregunta" va en español sencillo y cálido, en una sola frase; si todo está claro, null.`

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
    max_completion_tokens: 3000,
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
  status: 'ok' | 'elegir' | 'no_encontrado' | 'nuevo'
  product: CatalogProduct | null
  presentationId: string | null
  qty: number
  unitCost: number | null
  /** VENTA: precio que dijo por cada unidad de la presentación (null = el de la base) */
  unitPrice: number | null
  candidates: CatalogProduct[]
  /** Producto que no existe y se creará al confirmar */
  newProduct: { name: string; unit: AssistantUnit } | null
}

export interface ProposalPriceChange {
  key: string
  said: string
  product: CatalogProduct
  /** null = precio base del producto; si no, la presentación que tendrá precio propio */
  presentationId: string | null
  targetName: string
  /** cuántas unidades base trae lo que cambia de precio (para la ganancia) */
  targetFactor: number
  oldPrice: number
  newPrice: number
}

export interface ProposalNewPresentation {
  key: string
  product: CatalogProduct
  name: string
  unit: AssistantUnit
  factor: number
  price: number | null
}

export interface ProposalCount {
  key: string
  product: CatalogProduct
  presentationId: string | null
  qty: number
}

export interface ProposalNote {
  key: string
  text: string
  productId: string | null
}

/** Una entrada, una venta o una salida dentro del mensaje */
export interface ProposalMovement {
  key: string
  type: AssistantType
  items: ProposalItem[]
  paymentMethod: AssistantPayment
  paidWithYape: boolean
  customerName: string | null
  supplierName: string | null
  reason: string | null
}

export interface Proposal {
  movements: ProposalMovement[]
  priceChanges: ProposalPriceChange[]
  newPresentations: ProposalNewPresentation[]
  counts: ProposalCount[]
  notes: ProposalNote[]
  question: string | null
}

function defaultPresentation(product: CatalogProduct): CatalogPresentation {
  return product.presentations.find((p) => p.isDefault) ?? product.presentations[0]
}

function clean(value: string | null, max: number): string | null {
  const v = value?.trim()
  return v ? v.slice(0, max) : null
}

function presentationAt(product: CatalogProduct, n: number | null): CatalogPresentation {
  return n !== null && n >= 1 && n <= product.presentations.length
    ? product.presentations[n - 1]
    : defaultPresentation(product)
}

/**
 * Qué precio cambia: el precio base si es la unidad base (factor 1 sin precio propio);
 * si no, la presentación pasa a tener precio propio.
 */
export function priceTarget(product: CatalogProduct, pres: CatalogPresentation) {
  if (pres.id === null || (pres.factor === 1 && !pres.override)) {
    return { presentationId: null, name: product.unit, factor: 1, oldPrice: product.basePrice }
  }
  return { presentationId: pres.id, name: pres.name, factor: pres.factor, oldPrice: pres.price }
}

function money(n: number) {
  return `S/ ${n.toFixed(2)}`
}

/**
 * Arma lo que se mostrará para confirmar. Precios y stock salen de la base.
 * Si la persona no es administradora, los cambios que solo hace un
 * administrador (precio guardado, presentación nueva, conteo) se convierten en
 * observaciones para revisarlas después.
 */
export function buildProposal(ai: AiResult, catalog: CatalogProduct[], canManage: boolean): Proposal {
  const byNumber = (n: number | null) => (n !== null && n >= 1 && n <= catalog.length ? catalog[n - 1] : null)
  const notes: ProposalNote[] = []
  const addNote = (text: string, productId: string | null) => {
    const t = text.trim().slice(0, 300)
    if (t) notes.push({ key: `n${notes.length}`, text: t, productId })
  }

  const buildItem = (it: AiItem, tipo: AssistantType, key: string): ProposalItem => {
    const product = byNumber(it.producto)
    const qty = Number.isFinite(it.cantidad) && it.cantidad > 0 ? Math.round(it.cantidad * 1000) / 1000 : 1
    const unitCost = it.costoUnitario !== null && it.costoUnitario >= 0 ? round2(it.costoUnitario) : null
    let unitPrice: number | null = null
    if (tipo === 'VENTA') {
      if (it.precioUnitario !== null && it.precioUnitario > 0) unitPrice = round2(it.precioUnitario)
      else if (it.precioTotal !== null && it.precioTotal > 0) unitPrice = round2(it.precioTotal / qty)
    }
    const base = {
      key,
      said: it.dicho.slice(0, 120),
      qty,
      unitCost,
      unitPrice,
    }

    if (product) {
      const pres = presentationAt(product, it.presentacion)
      // Si dijo el mismo precio que ya tiene, no es un precio distinto
      if (unitPrice !== null && Math.abs(unitPrice - pres.price) < 0.005) base.unitPrice = null
      return { ...base, status: 'ok', product, presentationId: pres.id, candidates: [], newProduct: null }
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

    const newName = clean(it.nuevoNombre, 80)
    if (!candidates.length && newName && tipo !== 'SALIDA') {
      return {
        ...base,
        status: 'nuevo',
        product: null,
        presentationId: null,
        candidates: [],
        newProduct: { name: newName, unit: it.nuevaUnidad ?? 'UNIDAD' },
      }
    }

    return {
      ...base,
      status: candidates.length ? 'elegir' : 'no_encontrado',
      product: null,
      presentationId: null,
      candidates,
      newProduct: null,
    }
  }

  const movements: ProposalMovement[] = ai.movimientos.map((m, mi) => {
    const paidWithYape = m.tipo === 'VENTA' && m.metodoPago === 'YAPE'
    const paymentMethod: AssistantPayment =
      m.metodoPago === 'TARJETA' || m.metodoPago === 'TRANSFERENCIA'
        ? m.metodoPago
        : paidWithYape
          ? 'TRANSFERENCIA'
          : 'EFECTIVO'
    return {
      key: `m${mi}`,
      type: m.tipo,
      items: m.items.map((it, ii) => buildItem(it, m.tipo, `i${mi}_${ii}`)),
      paymentMethod,
      paidWithYape,
      customerName: m.tipo === 'VENTA' ? clean(m.cliente, 100) : null,
      supplierName: m.tipo === 'ENTRADA' ? clean(m.proveedor, 120) : null,
      reason: m.tipo === 'SALIDA' ? clean(m.motivo, 200) : null,
    }
  })

  const priceChanges: ProposalPriceChange[] = []
  ai.cambiosPrecio.forEach((c, index) => {
    const product = byNumber(c.producto)
    if (!product) return
    const target = priceTarget(product, presentationAt(product, c.presentacion))
    const raw =
      c.modo === 'FIJO'
        ? c.valor
        : c.modo === 'MONTO'
          ? target.oldPrice + c.valor
          : target.oldPrice * (1 + c.valor / 100)
    const newPrice = round2(raw)
    if (!(newPrice > 0) || Math.abs(newPrice - target.oldPrice) < 0.005) return
    if (!canManage) {
      addNote(
        `Pidió cambiar el precio de ${product.name} (${target.name.toLowerCase()}) de ${money(target.oldPrice)} a ${money(newPrice)}: "${c.dicho.slice(0, 120)}"`,
        product.id
      )
      return
    }
    priceChanges.push({
      key: `p${index}`,
      said: c.dicho.slice(0, 120),
      product,
      presentationId: target.presentationId,
      targetName: target.name,
      targetFactor: target.factor,
      oldPrice: target.oldPrice,
      newPrice,
    })
  })

  const newPresentations: ProposalNewPresentation[] = []
  ai.presentacionesNuevas.forEach((p, index) => {
    const product = byNumber(p.producto)
    const name = p.nombre.trim().toUpperCase().slice(0, 40)
    if (!product || !name || !(p.cuantasBase > 0)) return
    if (product.presentations.some((pr) => pr.name.toUpperCase() === name)) return
    const price = p.precio !== null && p.precio > 0 ? round2(p.precio) : null
    if (!canManage) {
      addNote(
        `Pidió vender ${product.name} también por ${name.toLowerCase()} de ${fmtNum(p.cuantasBase)} ${product.unit.toLowerCase()}${price !== null ? ` a ${money(price)}` : ''}`,
        product.id
      )
      return
    }
    newPresentations.push({
      key: `r${index}`,
      product,
      name,
      unit: p.unidad,
      factor: Math.round(p.cuantasBase * 1000) / 1000,
      price,
    })
  })

  const counts: ProposalCount[] = []
  ai.conteos.forEach((c, index) => {
    const product = byNumber(c.producto)
    if (!product || !(c.cantidad >= 0)) return
    const pres = presentationAt(product, c.presentacion)
    if (!canManage) {
      addNote(
        `Contó ${fmtNum(c.cantidad)} ${pres.name.toLowerCase()} de ${product.name} (el sistema dice ${fmtNum(product.stock)} ${product.unit.toLowerCase()})`,
        product.id
      )
      return
    }
    counts.push({ key: `c${index}`, product, presentationId: pres.id, qty: Math.round(c.cantidad * 1000) / 1000 })
  })

  for (const o of ai.observaciones) addNote(o, null)

  return {
    movements,
    priceChanges,
    newPresentations,
    counts,
    notes,
    question: clean(ai.pregunta, 300),
  }
}
