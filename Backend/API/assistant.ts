import { prisma } from '@web/lib/prisma'
import { findSiblings, findSimilar, lookupProducts, relatedIndices, wordHints } from './assistant-match'
import { hasReceiptFields, receiptFromSaid, type ReceiptFields, type ReceiptFormat } from './receipt-fields'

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
 * El texto lo interpreta primero Gemini (GEMINI_API_KEY; opcional GEMINI_MODEL).
 * Si Gemini falta, falla o está saturado, sigue Groq como antes.
 */

const GROQ_BASE = 'https://api.groq.com/openai/v1'
const DEFAULT_CHAT_MODEL = 'openai/gpt-oss-120b'
/** Otro modelo de Groq con su propio límite por minuto: se usa si el principal está al límite */
const FALLBACK_CHAT_MODEL = 'openai/gpt-oss-20b'
const TRANSCRIBE_MODEL = 'whisper-large-v3-turbo'
/** Gemini por su entrada compatible con OpenAI: mismo formato de mensajes que Groq */
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai'
const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen'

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

/** ¿Hay clave de Gemini? (el texto lo interpreta Gemini y Groq queda de respaldo) */
export function hasGeminiKey(): boolean {
  return geminiKey() !== null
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
  groqFailureFrom(res.status, detail)
}

function groqFailureFrom(status: number, detail: string): never {
  console.error('[asistente] Groq respondió', status, detail.slice(0, 300))
  if (status === 401 || status === 403) {
    throw new AssistantError('La clave de Groq no es válida. Revisa GROQ_API_KEY en Vercel.', 502, 'BAD_KEY')
  }
  if (status === 429) {
    throw new AssistantError(
      'La IA gratis está muy ocupada en este minuto. Espera un minuto y vuelve a intentar.',
      429,
      'RATE_LIMIT'
    )
  }
  if (status === 413) {
    throw new AssistantError('El audio es muy largo. Graba uno más corto.', 413, 'TOO_LARGE')
  }
  throw new AssistantError('La IA no respondió bien. Intenta de nuevo en un momento.', 502, 'GROQ_ERROR')
}

/** Groq rechazó la respuesta porque no cumplía el formato (no es culpa de la clave ni del límite) */
function isFormatRejection(status: number, detail: string) {
  return status === 400 && /json_validate_failed|jsonschema|json schema|failed_generation|validate/i.test(detail)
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
  /** Descripción o comentario del producto */
  description?: string | null
  /** Stock mínimo: por debajo, el producto "se está acabando" */
  minStock?: number
  category?: string | null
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
        description: true,
        minStock: true,
        category: true,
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
      description: p.description,
      minStock: Number(p.minStock),
      category: p.category,
    }
  })
}

function fmtNum(n: number) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000)
}

/**
 * Catálogo compacto para la IA: solo los productos que tienen que ver con la
 * conversación (el plan gratis de Groq permite pocos tokens por minuto).
 * Los números (#) son los del catálogo completo, para que sigan valiendo.
 * Lleva el stock y los precios para poder responder preguntas en la charla.
 */
export function catalogForPrompt(catalog: CatalogProduct[], indices?: number[]): string {
  const list = indices ?? catalog.map((_, i) => i)
  if (!list.length) return '(ningún producto del catálogo se parece a lo que dijo)'
  return list
    .map((i) => {
      const p = catalog[i]
      const pres = p.presentations
        .map((pr, j) => `[${j + 1}${pr.isDefault ? '*' : ''}]${pr.name}=${fmtNum(pr.factor)} S/${fmtNum(pr.price)}`)
        .join(' ')
      const cat = p.category ? ` cat=${p.category}` : ''
      return `#${i + 1} ${p.name} (${p.unit}) stock=${fmtNum(p.stock)}${cat} ${pres}`
    })
    .join('\n')
}

/** Palabras genéricas que el dictado ya escribe bien */
const COMMON_WORDS = new Set([
  'para', 'grande', 'grandes', 'chico', 'chica', 'pequeño', 'pequeña', 'pequeno', 'peque', 'media', 'medio', 'plaza',
  'plazas', 'tela', 'amarillo', 'azul', 'blanco', 'rojo', 'roja', 'negro', 'verde', 'anaranjado', 'general', 'triple',
  'ancho', 'delgado', 'universal', 'transparente', 'balde', 'agua', 'caliente', 'cortar', 'techo', 'alta', 'seguridad',
])

/**
 * Palabras distintas del catálogo para el dictado (marcas y nombres de
 * productos), primero las que más se repiten (Truper, Uyustools, calamina).
 */
function catalogVocabulary(catalog: CatalogProduct[]): string[] {
  const count = new Map<string, { word: string; n: number }>()
  for (const p of catalog) {
    for (const raw of p.name.split(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+/)) {
      if (raw.length < 4) continue
      const key = raw.toLowerCase()
      if (COMMON_WORDS.has(key)) continue
      const prev = count.get(key)
      if (prev) prev.n++
      else count.set(key, { word: raw, n: 1 })
    }
  }
  return [...count.values()].sort((a, b) => b.n - a.n).map((x) => x.word)
}

// ── Transcripción ───────────────────────────────────────────────────────────

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024

export async function transcribeAudio(audio: Blob, filename: string, catalog: CatalogProduct[]): Promise<string> {
  const key = groqKey()
  if (audio.size === 0) throw new AssistantError('El audio llegó vacío. Vuelve a grabar.', 400, 'EMPTY_AUDIO')
  if (audio.size > MAX_AUDIO_BYTES) {
    throw new AssistantError('El audio es muy largo. Graba uno más corto.', 413, 'TOO_LARGE')
  }

  // Las palabras del catálogo (marcas incluidas) ayudan a Whisper a escribirlas bien (máx ~224 tokens)
  let hint = 'Ferretería en Puno, Perú. Palabras: '
  for (const w of catalogVocabulary(catalog)) {
    if (hint.length + w.length > 850) break
    hint += `${w}, `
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
  empaque: string | null
}

interface AiPriceChange {
  dicho: string
  /** null = la IA no supo cuál: se busca con lo que dijo y se pregunta */
  producto: number | null
  presentacion: number | null
  modo: 'FIJO' | 'MONTO' | 'PORCENTAJE'
  valor: number
}

interface AiNewPresentation {
  dicho: string
  producto: number | null
  nombre: string
  unidad: AssistantUnit
  cuantasBase: number
  precio: number | null
}

interface AiCount {
  dicho: string
  producto: number | null
  presentacion: number | null
  cantidad: number
  /** true = lo que QUEDA después de la venta o llegada del mismo mensaje ("vendí 10, quedan 14") */
  despues: boolean
}

interface AiNewProduct {
  dicho: string
  nombre: string
  unidad: AssistantUnit
  precio: number | null
  /** Cuántos hay ahora, si lo dijo */
  stock: number | null
}

interface AiDeactivate {
  dicho: string
  producto: number | null
}

/** Cambiar datos de un producto que ya existe (null = no cambia) */
interface AiProductEdit {
  dicho: string
  producto: number | null
  nombre: string | null
  unidad: AssistantUnit | null
  /** Al cambiar de unidad: cuántas unidades nuevas hay en 1 de la de antes (1 kilo = 40 unidades → 40) */
  equivale: number | null
  descripcion: string | null
  stockMinimo: number | null
  categoria: string | null
}

/** Cambiar una forma de venta que ya existe (el precio va en cambiosPrecio) */
interface AiPresentationEdit {
  dicho: string
  producto: number | null
  presentacion: number | null
  cuantasBase: number | null
  deSiempre: boolean
  quitar: boolean
}

export type ReportKind = 'MOVIMIENTOS' | 'VENTAS' | 'COSTO' | 'POR_ACABARSE' | 'OBSERVACIONES' | 'CATEGORIA'
export type ReportPeriod = 'HOY' | 'AYER' | 'SEMANA' | 'MES'

/** Consultas a la base que no son precio ni stock: historial, ventas, costos */
interface AiReport {
  tipo: ReportKind
  dicho: string
  producto: number | null
  periodo: ReportPeriod | null
  categoria: string | null
}

interface AiMovement {
  tipo: AssistantType
  items: AiItem[]
  metodoPago: 'EFECTIVO' | 'TARJETA' | 'TRANSFERENCIA' | 'YAPE' | null
  cliente: string | null
  proveedor: string | null
  motivo: string | null
  /** VENTA: pidió la boleta en PDF */
  boleta?: boolean
  institucion?: string | null
  documento?: string | null
  direccion?: string | null
  formato?: ReceiptFormat | null
}

/** Boletas ya hechas: buscarlas o ponerles datos del cliente */
export interface AiReceipts {
  accion: 'BUSCAR' | 'DATOS'
  buscar: string | null
  fecha: string | null
  numero: string | null
  ultima: boolean
  formato: ReceiptFormat | null
  cliente: string | null
  institucion: string | null
  documento: string | null
  direccion: string | null
}

export interface AiResult {
  movimientos: AiMovement[]
  cambiosPrecio: AiPriceChange[]
  presentacionesNuevas: AiNewPresentation[]
  conteos: AiCount[]
  productosNuevos: AiNewProduct[]
  desactivar: AiDeactivate[]
  cambiosProducto: AiProductEdit[]
  cambiosPresentacion: AiPresentationEdit[]
  /** Volver a activar productos quitados (se buscan por nombre entre los inactivos) */
  reactivar: string[]
  /** Observaciones pendientes que se marcan como revisadas (números de la lista) */
  revisarObservaciones: { numeros: number[]; todas: boolean } | null
  informe: AiReport | null
  /** Palabras mal escritas o mal dictadas que la IA corrigió ("trupe → truper") */
  entendi: string[]
  consultas: string[]
  observaciones: string[]
  /** Boletas ya hechas (buscar o completar datos); null si no habla de eso */
  boletas?: AiReceipts | null
  pregunta: string | null
  /** ACCION = algo que guardar; PREGUNTA o CHARLA = solo se responde */
  intencion: AiIntent
  /** Respuesta corta de la charla (preguntas, aclaraciones, saludos) */
  respuesta: string | null
  /** true = el código decidió que no se guarda nada de este mensaje (pregunta o charla) */
  soloConversa?: boolean
  /** true = se quitó un conteo porque la persona no dijo que contó */
  conteoQuitado?: boolean
  /** La IA decide si el resumen para confirmar se lee mejor como tabla (null = que decida el código) */
  tabla?: boolean | null
}

export type AiIntent = 'ACCION' | 'PREGUNTA' | 'CHARLA'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const unitOf = (v: unknown) => UNITS.find((u) => u === v)

/** Lo que no es un número entero válido cuenta como "sin identificar" */
const intOr = (v: unknown) => (isInt(v) ? v : null)
const numOr = (v: unknown) => (isNum(v) ? v : null)
const strOr = (v: unknown) => (typeof v === 'string' ? v : null)
const formatOr = (v: unknown): ReceiptFormat | null => (v === 'A4' || v === 'TICKET' ? v : null)

function parseAiReceipts(raw: unknown): AiReceipts | null {
  if (!isObj(raw)) return null
  const accion = raw.accion === 'DATOS' ? 'DATOS' : raw.accion === 'BUSCAR' ? 'BUSCAR' : null
  if (!accion) return null
  return {
    accion,
    buscar: strOr(raw.buscar),
    fecha: strOr(raw.fecha),
    numero: typeof raw.numero === 'number' ? String(raw.numero) : strOr(raw.numero),
    ultima: raw.ultima === true,
    formato: formatOr(raw.formato),
    cliente: strOr(raw.cliente),
    institucion: strOr(raw.institucion),
    documento: typeof raw.documento === 'number' ? String(raw.documento) : strOr(raw.documento),
    direccion: strOr(raw.direccion),
  }
}

/**
 * Revisa a mano un producto de un movimiento. Es tolerante: si un dato viene
 * mal o falta, queda como "sin identificar" (y luego se pregunta), en vez de
 * perder toda la respuesta por un solo dato.
 */
function parseAiItem(it: unknown): AiItem | null {
  if (!isObj(it)) return null
  const dicho = strOr(it.dicho)?.trim() || strOr(it.nuevoNombre)?.trim() || ''
  if (!dicho) return null
  const cantidad = isNum(it.cantidad) && it.cantidad > 0 ? it.cantidad : 1
  return {
    dicho,
    producto: intOr(it.producto),
    presentacion: intOr(it.presentacion),
    cantidad,
    candidatos: Array.isArray(it.candidatos) ? it.candidatos.filter(isInt) : [],
    costoUnitario: numOr(it.costoUnitario),
    precioUnitario: numOr(it.precioUnitario),
    precioTotal: numOr(it.precioTotal),
    nuevoNombre: strOr(it.nuevoNombre),
    nuevaUnidad: unitOf(it.nuevaUnidad) ?? null,
    empaque: strOr(it.empaque),
  }
}

/**
 * Revisa a mano lo que devolvió la IA. Es tolerante: guarda todo lo que sí se
 * entendió y anota lo que no, para que la pantalla lo pregunte.
 * Solo devuelve null si la respuesta no es un objeto.
 */
export function parseAiResult(raw: unknown): AiResult | null {
  if (!isObj(raw)) return null
  const tipos = ['ENTRADA', 'VENTA', 'SALIDA'] as const
  const pagos = ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'YAPE'] as const
  const arr = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : [])
  const observaciones: string[] = []

  const movimientos: AiMovement[] = []
  let itemCount = 0
  for (const m of arr(raw.movimientos, 12)) {
    if (!isObj(m)) continue
    const tipo = tipos.find((t) => t === m.tipo)
    if (!tipo) {
      observaciones.push('Una parte del mensaje no quedó clara si era entrada, venta o salida.')
      continue
    }
    const items: AiItem[] = []
    for (const it of arr(m.items, 60 - itemCount)) {
      const parsed = parseAiItem(it)
      if (parsed) items.push(parsed)
    }
    itemCount += items.length
    if (!items.length) continue
    movimientos.push({
      tipo,
      items,
      metodoPago: pagos.find((p) => p === m.metodoPago) ?? null,
      cliente: strOr(m.cliente),
      proveedor: strOr(m.proveedor),
      motivo: strOr(m.motivo),
      boleta: m.boleta === true,
      institucion: strOr(m.institucion),
      documento: typeof m.documento === 'number' ? String(m.documento) : strOr(m.documento),
      direccion: strOr(m.direccion),
      formato: formatOr(m.formato),
    })
  }

  const cambiosPrecio: AiPriceChange[] = []
  for (const c of arr(raw.cambiosPrecio, 30)) {
    if (!isObj(c) || !isNum(c.valor)) continue
    const modo = (['FIJO', 'MONTO', 'PORCENTAJE'] as const).find((x) => x === c.modo)
    if (!modo) continue
    cambiosPrecio.push({ dicho: strOr(c.dicho) ?? '', producto: intOr(c.producto), presentacion: intOr(c.presentacion), modo, valor: c.valor })
  }

  const presentacionesNuevas: AiNewPresentation[] = []
  for (const p of arr(raw.presentacionesNuevas, 20)) {
    if (!isObj(p) || typeof p.nombre !== 'string' || !isNum(p.cuantasBase)) continue
    const unidad = unitOf(p.unidad) ?? 'UNIDAD'
    presentacionesNuevas.push({
      dicho: strOr(p.dicho) ?? '',
      producto: intOr(p.producto),
      nombre: p.nombre,
      unidad,
      cuantasBase: p.cuantasBase,
      precio: numOr(p.precio),
    })
  }

  const conteos: AiCount[] = []
  for (const c of arr(raw.conteos, 30)) {
    if (!isObj(c) || !isNum(c.cantidad)) continue
    conteos.push({
      dicho: strOr(c.dicho) ?? '',
      producto: intOr(c.producto),
      presentacion: intOr(c.presentacion),
      cantidad: c.cantidad,
      despues: c.despues === true,
    })
  }

  const productosNuevos: AiNewProduct[] = []
  for (const p of arr(raw.productosNuevos, 10)) {
    if (!isObj(p) || typeof p.nombre !== 'string' || !p.nombre.trim()) continue
    const stock = numOr(p.stock)
    productosNuevos.push({
      dicho: strOr(p.dicho) ?? p.nombre,
      nombre: p.nombre,
      unidad: unitOf(p.unidad) ?? 'UNIDAD',
      precio: numOr(p.precio),
      stock: stock !== null && stock >= 0 ? stock : null,
    })
  }

  const desactivar: AiDeactivate[] = []
  for (const d of arr(raw.desactivar, 10)) {
    if (!isObj(d)) continue
    const dicho = strOr(d.dicho) ?? ''
    const producto = intOr(d.producto)
    if (producto === null && !dicho.trim()) continue
    desactivar.push({ dicho, producto })
  }

  const cambiosProducto: AiProductEdit[] = []
  for (const c of arr(raw.cambiosProducto, 10)) {
    if (!isObj(c)) continue
    const dicho = strOr(c.dicho) ?? ''
    const producto = intOr(c.producto)
    if (producto === null && !dicho.trim()) continue
    const minimo = numOr(c.stockMinimo)
    const equivale = numOr(c.equivale)
    cambiosProducto.push({
      dicho,
      producto,
      nombre: strOr(c.nombre),
      unidad: unitOf(c.unidad) ?? null,
      equivale: equivale !== null && equivale > 0 ? equivale : null,
      descripcion: strOr(c.descripcion),
      stockMinimo: minimo !== null && minimo >= 0 ? minimo : null,
      categoria: strOr(c.categoria),
    })
  }

  const cambiosPresentacion: AiPresentationEdit[] = []
  for (const c of arr(raw.cambiosPresentacion, 10)) {
    if (!isObj(c)) continue
    const cuantas = numOr(c.cuantasBase)
    cambiosPresentacion.push({
      dicho: strOr(c.dicho) ?? '',
      producto: intOr(c.producto),
      presentacion: intOr(c.presentacion),
      cuantasBase: cuantas !== null && cuantas > 0 ? cuantas : null,
      deSiempre: c.deSiempre === true,
      quitar: c.quitar === true,
    })
  }

  const reactivar = arr(raw.reactivar, 10)
    .map((r) => (isObj(r) ? strOr(r.dicho) : strOr(r)))
    .filter((r): r is string => !!r && r.trim() !== '')

  const ro = raw.revisarObservaciones
  const revisarObservaciones =
    isObj(ro) && (ro.todas === true || Array.isArray(ro.numeros))
      ? { numeros: arr(ro.numeros, 50).filter(isInt).filter((n) => n > 0), todas: ro.todas === true }
      : null

  const inf = raw.informe
  const tipoInforme = isObj(inf)
    ? (['MOVIMIENTOS', 'VENTAS', 'COSTO', 'POR_ACABARSE', 'OBSERVACIONES', 'CATEGORIA'] as const).find((x) => x === inf.tipo)
    : undefined
  const informe: AiReport | null =
    isObj(inf) && tipoInforme
      ? {
          tipo: tipoInforme,
          dicho: strOr(inf.dicho) ?? '',
          producto: intOr(inf.producto),
          periodo: (['HOY', 'AYER', 'SEMANA', 'MES'] as const).find((x) => x === inf.periodo) ?? null,
          categoria: strOr(inf.categoria),
        }
      : null

  const entendi = arr(raw.entendi, 6).filter((e): e is string => typeof e === 'string' && e.trim() !== '')
  const consultas = arr(raw.consultas, 5).filter((c): c is string => typeof c === 'string' && c.trim() !== '')
  for (const o of arr(raw.observaciones, 10)) if (typeof o === 'string') observaciones.push(o)

  return {
    movimientos,
    cambiosPrecio,
    presentacionesNuevas,
    conteos,
    productosNuevos,
    desactivar,
    cambiosProducto,
    cambiosPresentacion,
    reactivar,
    revisarObservaciones,
    informe,
    entendi,
    consultas,
    observaciones,
    boletas: parseAiReceipts(raw.boletas),
    pregunta: strOr(raw.pregunta),
    intencion: (['ACCION', 'PREGUNTA', 'CHARLA'] as const).find((x) => x === raw.intencion) ?? 'ACCION',
    respuesta: strOr(raw.respuesta)?.trim().slice(0, 700) || null,
    tabla: typeof raw.tabla === 'boolean' ? raw.tabla : null,
  }
}

const SYSTEM_PROMPT = `Eres el asistente de inventario de la Ferretería Chavalos (Limbani, Puno, Perú). Conversas por chat con quien atiende la tienda. Te escriben o dictan por voz: puede haber errores de dictado, plurales, diminutivos y forma de hablar peruana ("una docena" = 12, "media docena" = 6, "un ciento" = 100, "medio kilo" = 0.5). En el catálogo, 2" = 2 pulgadas.

PRIMERO decide "intencion" del mensaje NUEVO:
- ACCION: cuenta algo que pasó o pide un cambio (llegó mercadería, vendió, salió algo, contó lo que hay, cambiar un precio, agregar o quitar un producto), o responde o corrige lo que está pendiente.
- PREGUNTA: pregunta o aclara algo (precios, cuánto hay, qué quisiste decir, "¿son unidades o paquetes?", "me refiero a…"). Una pregunta o aclaración NUNCA es un movimiento ni un conteo.
- CHARLA: saluda, agradece o comenta sin pedir nada.
Puede cambiar de tema cuando quiera: responde a lo que dice AHORA y no mezcles productos de antes que no nombró.

PALABRAS MAL ESCRITAS O MAL DICTADAS: usa tu criterio. Compara con los productos del catálogo de abajo (los relacionados, sus medidas y marcas), las PISTAS DEL BUSCADOR y lo que se habló antes ("kable mellizo" = Cable mellizo, "trupe" = truper, "kodo" = codo, "pbc" = PVC). Si corriges algo, ponlo en "entendi" como “lo que dijo” → lo que entendiste, para que la persona lo vea antes de guardar. Un producto nuevo va con su "nombre" bien escrito (ortografía corregida, medida como 2", marca con mayúscula), nunca con el error.

"respuesta": en PREGUNTA o CHARLA, contesta corto y cálido (1 a 3 frases) usando SOLO datos del catálogo de abajo: stock = cuántas unidades base hay; cada presentación dice cuántas unidades base trae y su precio. Ejemplo: stock=80 y paquete=10 → "Hay 80 unidades, o sea 8 paquetes de 10." Si el dato no está, dilo sin inventar. En ACCION, null. Si pones "consultas", la app muestra una tabla con precio y stock: en "respuesta" NO repitas precios ni cantidades (null o una frase corta sin números).
FUERA DE TEMA: si pide algo que no es de la tienda (inventario, precios, ventas, entradas, productos), intencion CHARLA, "consultas" vacía y "respuesta": "Solo puedo ayudarte con la tienda: precios, stock, ventas y lo que llega." No listes productos.

MOVIMIENTOS (solo en ACCION). Tipos: ENTRADA (llegó, trajeron, ingresó, descargando), VENTA (vendí, se llevaron, me compraron), SALIDA (se rompió, se perdió, se venció, se usó en casa, se regaló). Un mensaje puede traer varios, en el orden en que los dijo: una ENTRADA por proveedor, una VENTA por cliente o forma de pago, una SALIDA por motivo. Ej.: "estoy descargando 2 paquetes de cinta y me compraron un codo" = una ENTRADA y una VENTA.

Reglas:
1. Usa el número # del producto. Cada producto lleva su unidad base entre paréntesis y sus presentaciones [n]nombre=unidades base. "presentacion" = n de la que dijo (si no lo dice, la marcada con *). "cantidad" = cuántas de esa presentación (si no dice, 1). Las presentaciones comparten el stock.
2. NO ADIVINES el producto: si encaja con dos o más, "producto" null, "candidatos" con sus números (máximo 6) y en "pregunta" la diferencia ("¿La calamina JR es de 1.80 m o de 3.60 m?").
3. Antes de decir que un producto es nuevo, busca el mismo dicho de otra forma (plural, 2 pulgadas = 2", marca mal dictada como "trooper" = "truper"; mira las PISTAS DEL BUSCADOR). Solo si no hay nada parecido, en VENTA o ENTRADA: "producto" null, "candidatos" vacío, "nuevoNombre" corto con su medida y "nuevaUnidad" = la unidad base más pequeña. Si no, ambos null.
4. "empaque": si dijo un empaque que el producto no tiene ("una caja de clavos" y el clavo se vende por kilo), elige el producto, presentación *, "cantidad" = cuántos empaques, "empaque" = la palabra, y pregunta cuánto trae cada uno. Si existe como presentación, null.
5. ENTRADA: "costoUnitario" = lo que costó cada unidad de lo que dijo (si dio el total de varias, divídelo); si no lo dice, null. VENTA: "precioUnitario" (cada una) o "precioTotal" (todo junto) solo si dijo a cuánto vendió; si no, ambos null.
6. "conteos": SOLO si afirma cuánto HAY en total porque lo contó ("conté 30 cintas", "quedan 2 rollos"). Contar no es entrada ni venta. Preguntar o aclarar cantidades NO es un conteo. Si en el mismo mensaje (o en lo pendiente) hay una venta o llegada del mismo producto: "despues" false si dice cuánto había ("vendí 10, tengo 24" = había 24 antes de vender) y true solo si dice lo que queda después ("vendí 10, quedan 14").
7. "consultas": si pregunta precios o qué hay ("¿a cuánto está el clavo?"), las palabras de lo que busca ("clavo").
7b. "informe" (intencion PREGUNTA): MOVIMIENTOS ("¿qué movimientos tuvo el cemento?", con "producto"), VENTAS ("¿cuánto vendimos hoy?", "periodo" HOY, AYER, SEMANA o MES), COSTO ("¿a cuánto compramos el alambre?", con "producto"), POR_ACABARSE ("¿qué se está acabando?"), OBSERVACIONES ("¿qué observaciones hay?"), CATEGORIA ("¿qué hay en gasfitería?", con "categoria"). Si no, null.
8. "observaciones" (solo en ACCION): frases cortas sobre unidades, precios o cantidades dudosas. Si todo está claro, vacío.
9. VENTA: "metodoPago" EFECTIVO, TARJETA, TRANSFERENCIA o YAPE (Yape o Plin = YAPE) y "cliente" si los dice. ENTRADA: "proveedor" si lo nombra. SALIDA: "motivo" corto. Si no, null.
10. BOLETA de una venta nueva ("hazme una boleta a nombre de Juan para la I.E. San Juan Bosco, lleva 3 bolsas de cemento"): es una VENTA con "boleta" true, "cliente" = nombre de la persona, "institucion" = colegio, municipalidad o empresa si la dice, "documento" = DNI o RUC si lo dice ("DNI 45678912"), "direccion" si la dice, "formato" TICKET solo si pide ticket (si no, null).
11. "pregunta": si falta algo importante para guardar (cuál producto, cuánto trae un empaque, el precio de venta de un producto nuevo), pregúntalo en español sencillo. Si todo está claro, null.

BOLETAS YA HECHAS (no son ventas nuevas, "movimientos" vacío):
- Buscar o volver a mandar ("busca la boleta de Juan", "boletas de ayer", "mándame la boleta 123", "la última boleta"): intencion PREGUNTA y "boletas" con "accion" BUSCAR, "buscar" = nombre del cliente o institución, "fecha" (hoy, ayer, anteayer o AAAA-MM-DD), "numero" si lo dice, "ultima" true si pide la última.
- Ponerle datos a una venta ya hecha ("ponle a la última venta la I.E. San Juan Bosco", "a la boleta 123 ponle DNI 45678912"): intencion ACCION y "boletas" con "accion" DATOS, "numero" o "ultima" true, y solo los datos que dijo ("cliente", "institucion", "documento", "direccion").
Si no habla de boletas ya hechas, "boletas" null.

LO PENDIENTE: si tu último mensaje empieza con "Así está la propuesta", hay algo sin guardar. Si el mensaje nuevo responde o corrige eso, o agrega algo más, devuelve TODO lo pendiente actualizado y respeta lo que ya eligió. Si solo pregunta o charla, deja todas las listas vacías: lo pendiente se conserva solo.`

const EXTRA_PROMPT = `CAMBIOS AL CATÁLOGO (solo si lo pide; si no sabes de qué producto habla, "producto" null y lo que dijo en "dicho"):
- "cambiosPrecio": cambiar el precio de VENTA guardado ("súbele", "auméntale 2 soles", "ahora cuesta 25", "bájale 10%"). "modo": FIJO (precio nuevo exacto), MONTO (sumar o restar soles; negativo para bajar) o PORCENTAJE (negativo para bajar). "presentacion" = la que cambia de precio, o null para la marcada con *. El precio de compra NO va aquí (va en costoUnitario). Si no queda claro si es precio de compra o de venta, no lo pongas y pregunta.
- "presentacionesNuevas": venderlo en otra forma que no tiene ("también véndelo por caja de 25 kilos a 180"): "cuantasBase" = cuántas unidades base trae, "precio" o null.
- "productosNuevos": registrar un producto sin que haya llegado ni se haya vendido ("agrega foco LED de 9 watts a 8 soles"). Revisa la regla 3 antes. "precio" de venta o null. "stock" = cuántos hay ahora si lo dice ("hay 26", "tengo 10") o null. El stock de un producto nuevo va SIEMPRE en su "stock", nunca en "conteos".
- "desactivar": quitar un producto del catálogo ("ya no vendemos arena fina, quítala").
- "reactivar": volver a vender un producto que se quitó ("vuelve a activar la arena fina"): lo que dijo.
- "cambiosProducto": cambiar datos de un producto que existe; pon SOLO lo que cambia y lo demás null. "nombre" nuevo (bien escrito), "unidad" base nueva y "equivale" = cuántas de la unidad nueva hay en 1 de la antigua (de kilo a unidad, 1 kilo = 40 clavos → 40; si solo corrige el nombre de la unidad, 1), "descripcion" o comentario, "stockMinimo" (desde cuánto avisar que se acaba), "categoria" ("ponlo en gasfitería" → "Gasfitería").
- "cambiosPresentacion": cambiar una forma de venta que ya tiene: "presentacion" = n, "cuantasBase" nuevo, "deSiempre" true si será la que se usa por defecto, "quitar" true para quitarla. Su precio va en "cambiosPrecio".
- "revisarObservaciones": marcar observaciones como revisadas, con los "numeros" de la lista que se le mostró o "todas" true.`

const UNIT_LIST = UNITS.join(', ')

const FORMAT_PROMPT = `Responde SOLO con un objeto JSON con estas claves (listas vacías si no aplica). "dicho" es SOLO el nombre del producto tal como lo dijo ("pala trupe"), nunca la frase entera. Si el nombre se parece a uno del catálogo y el precio que menciona es su precio actual, ese es el producto.
{"intencion":"ACCION|PREGUNTA|CHARLA","respuesta":texto|null,
"movimientos":[{"tipo":"ENTRADA|VENTA|SALIDA","items":[{"dicho":texto,"producto":#|null,"presentacion":n|null,"cantidad":número,"candidatos":[#],"costoUnitario":número|null,"precioUnitario":número|null,"precioTotal":número|null,"nuevoNombre":texto|null,"nuevaUnidad":unidad|null,"empaque":texto|null}],"metodoPago":"EFECTIVO|TARJETA|TRANSFERENCIA|YAPE"|null,"cliente":texto|null,"proveedor":texto|null,"motivo":texto|null,"boleta":bool,"institucion":texto|null,"documento":texto|null,"direccion":texto|null,"formato":"A4|TICKET"|null}],
"conteos":[{"dicho":texto,"producto":#|null,"presentacion":n|null,"cantidad":número,"despues":bool}],
"cambiosPrecio":[{"dicho":texto,"producto":#|null,"presentacion":n|null,"modo":"FIJO|MONTO|PORCENTAJE","valor":número}],
"presentacionesNuevas":[{"dicho":texto,"producto":#|null,"nombre":texto,"unidad":unidad,"cuantasBase":número,"precio":número|null}],
"productosNuevos":[{"dicho":texto,"nombre":texto,"unidad":unidad,"precio":número|null,"stock":número|null}],
"desactivar":[{"dicho":texto,"producto":#|null}],
"reactivar":[texto],
"cambiosProducto":[{"dicho":texto,"producto":#|null,"nombre":texto|null,"unidad":unidad|null,"equivale":número|null,"descripcion":texto|null,"stockMinimo":número|null,"categoria":texto|null}],
"cambiosPresentacion":[{"dicho":texto,"producto":#|null,"presentacion":n|null,"cuantasBase":número|null,"deSiempre":bool,"quitar":bool}],
"revisarObservaciones":{"numeros":[n],"todas":bool}|null,
"informe":{"tipo":"MOVIMIENTOS|VENTAS|COSTO|POR_ACABARSE|OBSERVACIONES|CATEGORIA","dicho":texto,"producto":#|null,"periodo":"HOY|AYER|SEMANA|MES"|null,"categoria":texto|null}|null,
"entendi":[texto],
"boletas":{"accion":"BUSCAR|DATOS","buscar":texto|null,"fecha":texto|null,"numero":texto|null,"ultima":bool,"formato":"A4|TICKET"|null,"cliente":texto|null,"institucion":texto|null,"documento":texto|null,"direccion":texto|null}|null,
"consultas":[texto],"observaciones":[texto],"pregunta":texto|null,"tabla":bool}
"producto" y "candidatos" van como números enteros (sin #). Unidades: ${UNIT_LIST}.
"tabla": true si lo que hay que confirmar se lee mejor como tabla (casi siempre que una venta, llegada o salida tiene 2 o más productos); false si es una sola cosa sencilla.`

/** Palabras que piden cambios al catálogo: solo entonces se manda esa parte de las reglas */
const CATALOG_CHANGE_WORDS =
  /precio|cuesta|cuestan|sub[ea]|baj[ae]|aument|rebaj|descuent|%|por ?ciento|presentaci|vend[ae]l[oa]s? (por|en)|agreg|registr|nuevo producto|producto nuevo|quit|borr|elimin|ya no (vend|hay|trae)|desactiv|activ|nombre|llam|renombr|unidad|descripci|coment|m[ií]nimo|categor|forma de venta|de siempre|por defecto|observaci|revisad/i

/** Cuando un conteo se quitó porque la persona no dijo que contó */
const COUNT_DROPPED_TEXT =
  'No cambié el stock. Si quieres corregirlo, dime cuánto contaste, por ejemplo “conté 80 cintas 2x1”.'

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

/**
 * Pistas para la IA: palabras del mensaje que no están igual en el catálogo
 * pero suenan o se escriben parecido a una que sí está (el dictado escribe
 * "trooper" y el catálogo dice "truper"). Sirven para cualquier producto.
 */
export function hintsForPrompt(text: string, catalog: CatalogProduct[]): string | null {
  const hints = wordHints(text, catalog)
  if (!hints.length) return null
  const lines = hints.map((h) => `- "${h.said}" se parece a "${h.word}" (productos ${h.products.map((n) => `#${n}`).join(', ')})`)
  return `PISTAS DEL BUSCADOR (no las escribió la persona; el dictado o la escritura pueden cambiar letras):\n${lines.join('\n')}\nSi encaja con lo que dijo, usa ese producto del catálogo en vez de crear uno nuevo. Si dudas, pon esos números en "candidatos" y pregunta.`
}

function parseContent(content: unknown): AiResult | null {
  if (typeof content !== 'string') return null
  try {
    return parseAiResult(JSON.parse(content))
  } catch {
    // A veces viene con texto alrededor: tomar el primer objeto JSON
    const start = content.indexOf('{')
    const end = content.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      return parseAiResult(JSON.parse(content.slice(start, end + 1)))
    } catch {
      return null
    }
  }
}

// ── Qué se le manda a la IA ─────────────────────────────────────────────────

/** Cuántos productos parecidos se le mandan a la IA (en vez del catálogo entero) */
const MAX_PROMPT_PRODUCTS = 30
/** Cuántos mensajes de la charla anterior se le mandan */
const MAX_TALK_TURNS = 6

const PENDING_RE = /^Así está la propuesta/

const plain = (t: string) =>
  t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

export interface PromptContext {
  /** índices (desde 0) de los productos que se mandan */
  indices: number[]
  /** conversación que se manda (sin la charla anterior si cambió de tema) */
  history: ChatTurn[]
  /** true = habla de otros productos que antes: se suelta la charla anterior */
  newTopic: boolean
  /** true = se mandan también las reglas de cambios al catálogo */
  catalogRules: boolean
}

function trimTurn(t: ChatTurn): ChatTurn {
  const max = PENDING_RE.test(t.content) ? 2500 : t.role === 'user' ? 600 : 900
  return { role: t.role, content: t.content.slice(0, max) }
}

/**
 * Arma lo que ve la IA: los productos parecidos a lo que dice ahora (buscados
 * en el catálogo de la base), los de lo pendiente, y los de la charla
 * anterior solo si sigue en el mismo tema. Si de golpe habla de otros
 * productos ("¿y cuántas palas tenemos?"), se suelta la charla anterior para
 * no mezclar; lo pendiente de guardar se conserva.
 */
export function promptContext(text: string, catalog: CatalogProduct[], history: ChatTurn[] = []): PromptContext {
  const recent = history.slice(-(MAX_TALK_TURNS + 1))
  const pending = recent.filter((t) => t.role === 'assistant' && PENDING_RE.test(t.content)).slice(-1)
  const talk = recent.filter((t) => !(t.role === 'assistant' && PENDING_RE.test(t.content))).slice(-MAX_TALK_TURNS)

  const now = relatedIndices(text, catalog, MAX_PROMPT_PRODUCTS)
  const before = talk.length ? relatedIndices(talk.map((t) => t.content).join('\n'), catalog, MAX_PROMPT_PRODUCTS) : []
  const newTopic = now.length > 0 && before.length > 0 && !now.some((i) => before.includes(i))
  const pendingIdx = pending.length ? relatedIndices(pending[0].content, catalog, 20) : []
  const hintIdx = wordHints(text, catalog).flatMap((h) => h.products.map((n) => n - 1))

  const indices: number[] = []
  const add = (list: number[], limit: number) => {
    for (const i of list) {
      if (indices.length >= limit) break
      if (!indices.includes(i)) indices.push(i)
    }
  }
  add(now, MAX_PROMPT_PRODUCTS)
  add(hintIdx, MAX_PROMPT_PRODUCTS + 5)
  add(pendingIdx, MAX_PROMPT_PRODUCTS + 20)
  if (!newTopic) add(before, MAX_PROMPT_PRODUCTS + 30)
  indices.sort((a, b) => a - b)

  const kept = newTopic ? [] : talk
  return {
    indices,
    history: [...kept, ...pending].map(trimTurn),
    newTopic,
    catalogRules: pending.length > 0 || CATALOG_CHANGE_WORDS.test(text),
  }
}

// ── Una pregunta nunca guarda nada ──────────────────────────────────────────

/** Verbos de algo que se guarda (venta, entrada, salida, precio, catálogo) */
const WRITE_WORDS =
  /(vend|llego|llegaron|traj|ingres|compre|compraron|compro|descarg|rompi|perdi|vencio|regal|subele|sube |bajale|aument|rebaj|cambia|agreg|registr|quita|borra|elimin|desactiv|activa|anota|guarda|pago con|pagaron|hazme|ponle|llev|renombr|marca)/
/** Verbos de quien acaba de contar */
const COUNT_STATEMENT = /(conte|contamos|contado|conteo)/
/** Palabras de quien contó lo que hay */
const COUNT_WORDS = /(conte|contamos|contado|conteo|quedan|queda |quedo|tengo|tenemos|hay )/
/** Mensajes que son pregunta o aclaración */
const QUESTION_START =
  /^\s*(que|cuant|cual|como|a como|a cuanto|donde|hay|tienes|tenemos|tiene|es |son |me refiero|o sea|osea|y |entonces|o |pero )/

export function looksLikeQuestion(text: string): boolean {
  const t = plain(text)
  return t.includes('?') || QUESTION_START.test(t)
}

function hasWrites(ai: AiResult) {
  return (
    ai.movimientos.length +
      ai.cambiosPrecio.length +
      ai.presentacionesNuevas.length +
      ai.conteos.length +
      ai.productosNuevos.length +
      ai.desactivar.length +
      ai.cambiosProducto.length +
      ai.cambiosPresentacion.length +
      ai.reactivar.length +
      (ai.revisarObservaciones ? 1 : 0) +
      (ai.boletas?.accion === 'DATOS' ? 1 : 0) >
    0
  )
}

/**
 * Lo que la IA no puede hacer aunque se equivoque:
 * - Si el mensaje es una pregunta, una aclaración o charla, no se guarda
 *   nada (y lo pendiente queda como estaba).
 * - Un conteo cambia el stock: solo vale si la persona dijo que contó.
 */
export function guardWrites(ai: AiResult, text: string, hasPending: boolean): AiResult {
  const t = ` ${plain(text)} `
  // Con algo pendiente, "es la roja" responde a mi pregunta: solo cuenta como pregunta si lleva "?"
  const question = hasPending ? t.includes('?') : looksLikeQuestion(text)
  const asks = question && !WRITE_WORDS.test(t) && !COUNT_STATEMENT.test(t)
  if (ai.intencion !== 'ACCION' || asks) {
    return {
      ...ai,
      intencion: ai.intencion === 'ACCION' ? 'PREGUNTA' : ai.intencion,
      movimientos: [],
      cambiosPrecio: [],
      presentacionesNuevas: [],
      conteos: [],
      productosNuevos: [],
      desactivar: [],
      cambiosProducto: [],
      cambiosPresentacion: [],
      reactivar: [],
      revisarObservaciones: null,
      entendi: [],
      observaciones: [],
      // Buscar boletas es una pregunta; ponerles datos no
      boletas: ai.boletas?.accion === 'BUSCAR' ? ai.boletas : null,
      pregunta: null,
      soloConversa: true,
      conteoQuitado: ai.conteos.length > 0,
    }
  }
  if (!hasPending && ai.conteos.length && !COUNT_WORDS.test(t)) {
    const rest = { ...ai, conteos: [], conteoQuitado: true }
    // Si solo era un conteo, queda como respuesta y no se guarda nada
    return hasWrites(rest) ? rest : { ...rest, soloConversa: true, observaciones: [], pregunta: null }
  }
  return ai
}

// ── Llamada a Groq con reintento ────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** "Please try again in 5.46s" / "in 1m2.5s" / "in 450ms" → segundos */
export function retryAfterSeconds(raw: string): number | null {
  const m = raw.match(/try again in (?:(\d+)m)?([\d.]+)(ms|s)/i)
  if (!m) return null
  const base = parseFloat(m[2])
  const secs = m[3].toLowerCase() === 'ms' ? base / 1000 : base
  return (m[1] ? parseInt(m[1], 10) * 60 : 0) + secs
}

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }
type ChatProvider = 'gemini' | 'groq'
interface ChatAnswer {
  status: number
  ok: boolean
  raw: string
  model: string
  provider: ChatProvider
}

function geminiKey(): string | null {
  return process.env.GEMINI_API_KEY?.trim() || null
}

/**
 * Una llamada de chat a Gemini o a Groq (ambos aceptan el formato de OpenAI).
 * Gemini pide un solo mensaje de sistema al inicio: se juntan ahí.
 */
async function chatCompletion(
  provider: ChatProvider,
  model: string,
  messages: ChatMessage[],
  timeoutMs: number
): Promise<ChatAnswer> {
  const key = provider === 'gemini' ? geminiKey() : groqKey()
  const base = provider === 'gemini' ? GEMINI_BASE : GROQ_BASE
  const msgs =
    provider === 'gemini'
      ? [
          { role: 'system', content: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n') },
          ...messages.filter((m) => m.role !== 'system'),
        ]
      : messages
  const body = {
    model,
    messages: msgs,
    response_format: { type: 'json_object' },
    // Con estos valores se probó cada modelo con las frases de la tienda
    ...(provider === 'gemini'
      ? { reasoning_effort: 'low', max_tokens: 2500 }
      : { reasoning_effort: 'medium', max_completion_tokens: 2500 }),
  }
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const raw = await res.text().catch(() => '')
    return { status: res.status, ok: res.ok, raw, model, provider }
  } catch (error) {
    // Tiempo agotado o sin red: se trata como una respuesta fallida
    if (provider === 'groq') throw error
    return { status: 0, ok: false, raw: String(error).slice(0, 200), model, provider }
  }
}

/** Saca el texto de la respuesta y deja en los registros cuánto gastó */
function completionContent(r: ChatAnswer, extra: Record<string, unknown>): unknown {
  try {
    const data = JSON.parse(r.raw) as {
      choices?: Array<{ message?: { content?: unknown } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    console.info('[asistente] tokens', {
      modelo: r.model,
      entrada: data.usage?.prompt_tokens ?? null,
      salida: data.usage?.completion_tokens ?? null,
      ...extra,
    })
    return data.choices?.[0]?.message?.content
  } catch {
    return null
  }
}

/** Tiempo total para la IA: Vercel corta la función al minuto y antes hay que leer la base */
const AI_BUDGET_MS = 52_000
/** Hydrogen piensa más: hasta 35 s, y lo que sobra queda para Groq */
const GEMINI_TIMEOUT_MS = 35_000
/** Debajo de esto no vale la pena otro intento con Groq */
const MIN_GROQ_MS = 6_000

export async function interpretText(text: string, catalog: CatalogProduct[], history: ChatTurn[] = []): Promise<AiResult> {
  const deadline = Date.now() + AI_BUDGET_MS
  const left = () => deadline - Date.now()
  const ctx = promptContext(text, catalog, history)
  const hints = hintsForPrompt(text, catalog)
  const system = [
    SYSTEM_PROMPT,
    ctx.catalogRules ? EXTRA_PROMPT : '',
    FORMAT_PROMPT,
    `CATÁLOGO (solo los productos que tienen que ver con la conversación):\n${catalogForPrompt(catalog, ctx.indices)}`,
  ]
    .filter(Boolean)
    .join('\n\n')
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    ...ctx.history.map((t) => ({ role: t.role, content: t.content })),
    ...(hints ? [{ role: 'system' as const, content: hints }] : []),
    { role: 'user', content: text },
  ]
  const hadPending = ctx.history.some((t) => PENDING_RE.test(t.content))
  const logExtra = { productos: ctx.indices.length, temaNuevo: ctx.newTopic }
  const finish = (r: ChatAnswer) => {
    const result = parseContent(completionContent(r, logExtra))
    if (!result) return null
    logChoices(result, catalog)
    return guardWrites(result, text, hadPending)
  }

  // 1. Gemini: entiende mejor. Si falta su clave, falla o se satura, sigue Groq.
  if (geminiKey()) {
    const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL
    const g = await chatCompletion('gemini', model, messages, GEMINI_TIMEOUT_MS)
    const result = g.ok ? finish(g) : null
    if (result) return result
    console.warn('[asistente] Gemini no sirvió; sigo con Groq', g.status, g.ok ? 'formato inesperado' : g.raw.slice(0, 200))
  }

  // 2. Groq, con reintento ante el límite por minuto, sin pasarse del tiempo total.
  // Si Hydrogen ya gastó casi todo, queda un solo intento rápido.
  const model = process.env.GROQ_MODEL?.trim() || DEFAULT_CHAT_MODEL
  const call = (m: string, timeoutMs = 30_000) => chatCompletion('groq', m, messages, Math.max(2_000, Math.min(timeoutMs, left())))
  const canRetry = (extraWaitMs = 0) => left() - extraWaitMs >= MIN_GROQ_MS

  let r = await call(model)
  // Límite por minuto: esperar lo que pide Groq (si es poco) y probar una vez más
  if (r.status === 429) {
    const wait = retryAfterSeconds(r.raw)
    if (wait !== null && wait <= 12 && canRetry(wait * 1000 + 500)) {
      console.warn(`[asistente] Groq al límite; reintento en ${wait.toFixed(1)} s`)
      await sleep(Math.ceil((wait + 0.5) * 1000))
      r = await call(model, 20_000)
    }
  }
  // Sigue al límite: el modelo de respaldo tiene su propio límite
  if (r.status === 429 && model !== FALLBACK_CHAT_MODEL && canRetry()) {
    console.warn('[asistente] Groq sigue al límite; uso el modelo de respaldo', FALLBACK_CHAT_MODEL)
    r = await call(FALLBACK_CHAT_MODEL, 20_000)
  }
  // Formato rechazado: se usa lo que la IA sí generó, o se reintenta una vez
  if (!r.ok && isFormatRejection(r.status, r.raw)) {
    console.warn('[asistente] Groq rechazó el formato; se recupera lo generado o se reintenta')
    try {
      const err = JSON.parse(r.raw) as { error?: { failed_generation?: unknown } }
      const recovered = parseContent(err.error?.failed_generation)
      if (recovered) return guardWrites(recovered, text, hadPending)
    } catch {
      // seguir con el reintento
    }
    if (canRetry()) r = await call(r.model, 20_000)
  }
  if (!r.ok) groqFailureFrom(r.status, r.raw)

  const result = finish(r)
  if (!result) {
    console.error('[asistente] Respuesta de IA con formato inesperado')
    throw new AssistantError('No pude entender bien. Intenta decirlo de otra forma.', 502, 'BAD_AI_OUTPUT')
  }
  return result
}

/** Deja en los registros qué producto eligió la IA para cada cosa (para revisar fallos) */
function logChoices(ai: AiResult, catalog: CatalogProduct[]) {
  const name = (n: number | null) => (n !== null && n >= 1 && n <= catalog.length ? catalog[n - 1].name : null)
  const pick = (dicho: string, n: number | null) => `${dicho.slice(0, 40)} → ${name(n) ?? '(no sabe)'}`
  const eligio = [
    ...ai.movimientos.flatMap((m) => m.items.map((it) => `${m.tipo}: ${pick(it.dicho, it.producto)}`)),
    ...ai.cambiosPrecio.map((c) => `PRECIO ${c.modo} ${c.valor}: ${pick(c.dicho, c.producto)}`),
    ...ai.conteos.map((c) => `CONTEO ${c.cantidad}: ${pick(c.dicho, c.producto)}`),
    ...ai.desactivar.map((d) => `QUITAR: ${pick(d.dicho, d.producto)}`),
  ]
  console.info('[asistente] eligió', { intencion: ai.intencion, eligio })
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
  /** Pregunta que se muestra cuando hay que elegir ("¿Cuál calamina…?") */
  ask: string | null
  /** Empaque que dijo y el producto no tiene ("caja"): hay que decir cuánto trae */
  packageSaid: string | null
}

export interface ProposalPriceChange {
  key: string
  said: string
  /** null = falta elegir a cuál de "candidates" (se calcula al elegir) */
  product: CatalogProduct | null
  candidates: CatalogProduct[]
  /** Si el producto es el mismo de una línea por elegir, se resuelve junto con ella */
  linkedItemKey: string | null
  mode: 'FIJO' | 'MONTO' | 'PORCENTAJE'
  value: number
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
  /** true = lo que queda después de lo de este mensaje; si no, lo que había antes */
  after?: boolean
}

export interface ProposalNewProduct {
  key: string
  said: string
  name: string
  unit: AssistantUnit
  price: number | null
  /** Cuántos hay ahora (null = falta preguntarlo) */
  stock: number | null
  /** Productos parecidos que ya existen (se avisa en el resumen) */
  similar: CatalogProduct[]
}

export interface ProposalDeactivation {
  key: string
  said: string
  product: CatalogProduct
}

/** Datos que cambian de un producto (null = queda igual) */
export interface ProposalProductEdit {
  key: string
  said: string
  product: CatalogProduct
  name: string | null
  unit: AssistantUnit | null
  /** Unidades nuevas en 1 de la antigua: el stock se multiplica y el precio se divide */
  unitFactor: number
  /** "" = borrar la descripción */
  description: string | null
  minStock: number | null
  /** "" = quitar la categoría */
  category: string | null
}

export interface ProposalPresentationEdit {
  key: string
  said: string
  product: CatalogProduct
  presentation: CatalogPresentation & { id: string }
  factor: number | null
  makeDefault: boolean
  remove: boolean
}

/** Volver a activar un producto quitado (lo busca quien tiene acceso a la base) */
export interface ProposalReactivation {
  key: string
  said: string
  product: { id: string; name: string; stock: number } | null
}

/** Observación pendiente que se marca como revisada */
export interface ProposalNoteReview {
  key: string
  id: string
  text: string
}

/** Informe pedido a la base (historial, ventas, costo, por acabarse…) */
export interface ProposalReportAsk {
  kind: ReportKind
  said: string
  product: CatalogProduct | null
  period: ReportPeriod
  category: string | null
}

/** Respuesta a "¿a cuánto está…?": no guarda nada */
export interface ProposalLookup {
  query: string
  /** Lo que preguntó */
  products: CatalogProduct[]
  /** Otros relacionados, para mostrar aparte y corto */
  related: CatalogProduct[]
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
  /** VENTA: datos de la boleta (documento, dirección, institución) */
  receipt?: ReceiptFields | null
  /** VENTA: mandar la boleta en PDF al guardar */
  wantsReceipt?: boolean
  receiptFormat?: ReceiptFormat
}

/** Buscar boletas ya hechas: no guarda nada */
export interface ProposalReceiptSearch {
  text: string | null
  date: string | null
  number: string | null
  last: boolean
  format: ReceiptFormat
}

/** Ponerle datos del cliente a una venta ya hecha (nunca cambia los productos) */
export interface ProposalReceiptEdit {
  key: string
  target: { number: string | null; last: boolean }
  fields: ReceiptFields
  format: ReceiptFormat
  /** La venta encontrada en la base (la busca quien tiene acceso a la base) */
  sale: { id: string; saleNumber: string; total: number; customerName: string | null } | null
}

export interface Proposal {
  movements: ProposalMovement[]
  priceChanges: ProposalPriceChange[]
  newPresentations: ProposalNewPresentation[]
  counts: ProposalCount[]
  newProducts: ProposalNewProduct[]
  deactivations: ProposalDeactivation[]
  /** Opcionales: los borradores guardados antes de la etapa 5 no los tienen */
  productEdits?: ProposalProductEdit[]
  presentationEdits?: ProposalPresentationEdit[]
  reactivations?: ProposalReactivation[]
  noteReviews?: ProposalNoteReview[]
  /** Qué observaciones marcar (se resuelve con la base a noteReviews) */
  noteReviewAsk?: { numbers: number[]; all: boolean } | null
  reportAsk?: ProposalReportAsk | null
  /** La respuesta del informe con tabla (formato con tablas del chat) */
  answerRich?: string | null
  /** Palabras corregidas por la IA, para mostrarlas antes de guardar */
  understood?: string[]
  lookups: ProposalLookup[]
  notes: ProposalNote[]
  receiptSearch?: ProposalReceiptSearch | null
  receiptEdits?: ProposalReceiptEdit[]
  question: string | null
  /** Respuesta de la charla (preguntas, aclaraciones, saludos) */
  answer?: string | null
  /** true = este mensaje no cambia lo pendiente (solo se responde) */
  keepPending?: boolean
  /** Mostrar ventas, llegadas y salidas como tabla (lo decide la IA; null = según cuántos productos) */
  table?: boolean | null
  /** Lo que la persona decidió dejar fuera ("Seguir sin eso"), para avisarlo al guardar */
  skipped?: string[]
}

/** "gasfiteria" → "Gasfiteria": la categoría con mayúscula inicial ("" = sin categoría) */
export function categoryName(raw: string) {
  const t = raw.trim().replace(/\s+/g, ' ').slice(0, 40)
  return t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : ''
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
/**
 * Precio como pista para elegir entre parecidos: si la persona dijo un número
 * que es el precio actual de uno solo de ellos ("la pala trupe, 34.97"), es ese.
 * Se ignora el precio nuevo (si dijo "ponle 35", el 35 no ayuda a elegir).
 */
export function pickByCurrentPrice<T extends CatalogProduct>(candidates: T[], text: string, ignore: number[] = []): T | null {
  const said = new Set(
    (normalizeNumbers(text).match(/\d+(?:\.\d+)?/g) ?? [])
      .map(Number)
      .filter((n) => n > 0 && !ignore.some((x) => Math.abs(x - n) < 0.005))
      .map((n) => n.toFixed(2))
  )
  if (!said.size) return null
  const hits = candidates.filter((c) => c.presentations.some((pr) => said.has(round2(pr.price).toFixed(2))) || said.has(round2(c.basePrice).toFixed(2)))
  return hits.length === 1 ? hits[0] : null
}

function normalizeNumbers(text: string) {
  return text.replace(/(\d),(\d)/g, '$1.$2')
}

export function buildProposal(ai: AiResult, catalog: CatalogProduct[], canManage: boolean, text = ''): Proposal {
  const byNumber = (n: number | null) => (n !== null && n >= 1 && n <= catalog.length ? catalog[n - 1] : null)
  const notes: ProposalNote[] = []
  const addNote = (text: string, productId: string | null) => {
    const t = text.trim().slice(0, 300)
    if (t) notes.push({ key: `n${notes.length}`, text: t, productId })
  }

  /** Productos que la IA eligió pero que hay que confirmar (para el cambio de precio del mismo producto) */
  const ambiguous = new Map<string, { key: string; candidates: CatalogProduct[] }>()
  /** Lo que dijo y la pantalla tiene que preguntar aunque la IA no lo haya preguntado */
  const serverAsks: string[] = []
  /** Preguntas para lo que la IA no identificó (conteos, presentaciones, quitar): se contestan en el chat */
  const extraAsks: string[] = []
  const quote = (t: string) => `“${t.trim().slice(0, 60)}”`
  const listNames = (ps: CatalogProduct[]) =>
    ps.length === 1 ? ps[0].name : `${ps.slice(0, -1).map((p) => p.name).join(', ')} o ${ps[ps.length - 1].name}`
  /** Pregunta por un producto que la IA no supo, ofreciendo los parecidos */
  const askWhich = (what: string, said: string) => {
    const options = said.trim() ? findSimilar(said, said, catalog, 4) : []
    extraAsks.push(
      options.length
        ? `¿${what} ${quote(said)}? Puede ser: ${listNames(options)}.`
        : `¿${what}${said.trim() ? ` ${quote(said)}` : ''}? No lo encontré en el catálogo; dime su nombre como está en la lista.`
    )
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

    const extra = { ask: null as string | null, packageSaid: clean(it.empaque, 30) }
    const newName = clean(it.nuevoNombre, 80)
    const newProduct = newName ? { name: newName, unit: it.nuevaUnidad ?? ('UNIDAD' as AssistantUnit) } : null

    if (product) {
      const pres = presentationAt(product, it.presentacion)
      // Si dijo el mismo precio que ya tiene, no es un precio distinto
      if (unitPrice !== null && Math.abs(unitPrice - pres.price) < 0.005) base.unitPrice = null
      // ¿Hay otros productos que encajan igual de bien con lo que dijo? Entonces preguntar.
      let siblings = findSiblings(product, it.dicho, catalog)
      if (siblings.length && tipo === 'VENTA' && unitPrice !== null) {
        // El precio que dijo puede decir cuál es
        const all = [product, ...siblings]
        const byPrice = all.filter((p) => p.presentations.some((pr) => Math.abs(pr.price - unitPrice!) < 0.005))
        if (byPrice.length === 1 && byPrice[0].id === product.id) siblings = []
      }
      if (siblings.length) {
        const candidates = [product, ...siblings].slice(0, 6)
        ambiguous.set(product.id, { key, candidates })
        serverAsks.push(it.dicho)
        return {
          ...base,
          ...extra,
          status: 'elegir',
          product: null,
          presentationId: null,
          candidates,
          newProduct: null,
          ask: `¿Cuál es “${base.said}”? Hay ${candidates.length} que encajan.`,
        }
      }
      return { ...base, ...extra, status: 'ok', product, presentationId: pres.id, candidates: [], newProduct: null }
    }

    const seen = new Set<string>()
    let candidates = it.candidatos
      .map(byNumber)
      .filter((p): p is CatalogProduct => {
        if (!p || seen.has(p.id)) return false
        seen.add(p.id)
        return true
      })
      .slice(0, 6)

    // Antes de crear un producto nuevo, buscar si ya hay uno igual o parecido
    if (!candidates.length) {
      candidates = findSimilar(newName ?? it.dicho, it.dicho, catalog)
      if (candidates.length) serverAsks.push(it.dicho)
    }

    if (candidates.length) {
      return {
        ...base,
        ...extra,
        status: 'elegir',
        product: null,
        presentationId: null,
        candidates,
        newProduct: tipo !== 'SALIDA' ? newProduct : null,
        ask: newName ? `¿Ya existe “${newName}”? Encontré parecidos.` : `¿Cuál es “${base.said}”?`,
      }
    }

    if (newProduct && tipo !== 'SALIDA') {
      return { ...base, ...extra, status: 'nuevo', product: null, presentationId: null, candidates: [], newProduct }
    }

    return {
      ...base,
      ...extra,
      status: 'no_encontrado',
      product: null,
      presentationId: null,
      candidates: [],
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
      ...(m.tipo === 'VENTA' ? saleReceipt(m, text) : {}),
    }
  })

  const priceChanges: ProposalPriceChange[] = []
  /** Parecidos a lo dicho; si la IA puso una frase larga, se buscan sus palabras de producto */
  const similarTo = (said: string) => {
    if (!said.trim()) return []
    const found = findSimilar(said, said, catalog, 6)
    return found.length ? found : relatedIndices(said, catalog, 6).map((i) => catalog[i])
  }
  ai.cambiosPrecio.forEach((c, index) => {
    const said = c.dicho.slice(0, 120)
    const ignore = c.modo === 'FIJO' ? [c.valor] : []
    let aiProduct = byNumber(c.producto)
    let byPrice = false
    if (!aiProduct && said.trim()) {
      // La IA no supo cuál: si el precio que dijo es el de uno solo de los parecidos, es ese
      const guess = pickByCurrentPrice(similarTo(said), `${said} ${text}`, ignore)
      if (guess) [aiProduct, byPrice] = [guess, true]
    }
    if (aiProduct && !byPrice && !ambiguous.has(aiProduct.id)) {
      const siblings = findSiblings(aiProduct, c.dicho, catalog)
      if (siblings.length) {
        const guess = pickByCurrentPrice([aiProduct, ...siblings], `${said} ${text}`, ignore)
        if (guess) [aiProduct, byPrice] = [guess, true]
      }
    }
    if (!aiProduct) {
      // La IA no supo cuál: buscar parecidos y que la persona elija
      const candidates = similarTo(said)
      if (!candidates.length) {
        askWhich('A qué producto le cambio el precio', said)
        return
      }
      if (!canManage) {
        addNote(`Pidió cambiar un precio: "${said}" (puede ser ${listNames(candidates.slice(0, 3))})`, null)
        return
      }
      priceChanges.push({
        key: `p${index}`,
        said,
        product: null,
        candidates,
        linkedItemKey: null,
        mode: c.modo,
        value: c.valor,
        presentationId: null,
        targetName: '',
        targetFactor: 1,
        oldPrice: 0,
        newPrice: 0,
      })
      return
    }
    // Si el producto está por elegir (o hay varios parecidos), el precio se calcula al elegir
    const linked = ambiguous.get(aiProduct.id)
    const siblings = linked || byPrice ? [] : findSiblings(aiProduct, c.dicho, catalog)
    const candidates = linked ? linked.candidates : siblings.length ? [aiProduct, ...siblings].slice(0, 6) : []
    if (candidates.length) {
      if (!canManage) {
        addNote(`Pidió cambiar el precio de ${aiProduct.name} o uno parecido: "${said}"`, null)
        return
      }
      priceChanges.push({
        key: `p${index}`,
        said,
        product: null,
        candidates,
        linkedItemKey: linked?.key ?? null,
        mode: c.modo,
        value: c.valor,
        presentationId: null,
        targetName: '',
        targetFactor: 1,
        oldPrice: 0,
        newPrice: 0,
      })
      return
    }
    const product = aiProduct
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
        `Pidió cambiar el precio de ${product.name} (${target.name.toLowerCase()}) de ${money(target.oldPrice)} a ${money(newPrice)}: "${said}"`,
        product.id
      )
      return
    }
    priceChanges.push({
      key: `p${index}`,
      said,
      product,
      candidates: [],
      linkedItemKey: null,
      mode: c.modo,
      value: c.valor,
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
    if (!name || !(p.cuantasBase > 0)) return
    if (!product) {
      askWhich(`A qué producto le agrego la forma de venta ${name.toLowerCase()}`, p.dicho)
      return
    }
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

  const newProducts: ProposalNewProduct[] = []
  ai.productosNuevos.forEach((p, index) => {
    const name = clean(p.nombre, 80)
    if (!name) return
    newProducts.push({
      key: `np${index}`,
      said: p.dicho.slice(0, 120),
      name,
      unit: p.unidad,
      price: p.precio !== null && p.precio > 0 ? round2(p.precio) : null,
      stock: p.stock !== null ? Math.round(p.stock * 1000) / 1000 : null,
      similar: findSimilar(name, p.dicho, catalog),
    })
  })

  const counts: ProposalCount[] = []
  ai.conteos.forEach((c, index) => {
    const product = byNumber(c.producto)
    if (!(c.cantidad >= 0)) return
    if (!product) {
      // "agrega codo de 2 a 6 soles, hay 26": el conteo es el stock del producto nuevo
      const asNew = findSimilar(c.dicho, c.dicho, newProducts.map((n) => ({ id: n.key, name: n.name })), 1)[0]
      const np = asNew && newProducts.find((n) => n.key === asNew.id)
      if (np) {
        if (np.stock === null) np.stock = Math.round(c.cantidad * 1000) / 1000
        return
      }
      askWhich(`Qué producto contaste (${fmtNum(c.cantidad)})`, c.dicho)
      return
    }
    const pres = presentationAt(product, c.presentacion)
    if (!canManage) {
      addNote(
        `Contó ${fmtNum(c.cantidad)} ${pres.name.toLowerCase()} de ${product.name} (el sistema dice ${fmtNum(product.stock)} ${product.unit.toLowerCase()})`,
        product.id
      )
      return
    }
    counts.push({ key: `c${index}`, product, presentationId: pres.id, qty: Math.round(c.cantidad * 1000) / 1000, after: c.despues })
  })

  const deactivations: ProposalDeactivation[] = []
  const seenOff = new Set<string>()
  ai.desactivar.forEach((d, index) => {
    const product = byNumber(d.producto)
    if (!product) {
      askWhich('Qué producto quito del catálogo', d.dicho)
      return
    }
    if (seenOff.has(product.id)) return
    seenOff.add(product.id)
    if (!canManage) {
      addNote(`Pidió quitar del catálogo ${product.name}: "${d.dicho.slice(0, 120)}"`, product.id)
      return
    }
    deactivations.push({ key: `d${index}`, said: d.dicho.slice(0, 120), product })
  })

  const productEdits: ProposalProductEdit[] = []
  ai.cambiosProducto.forEach((c, index) => {
    const product = byNumber(c.producto)
    if (!product) {
      askWhich('A qué producto le cambio los datos', c.dicho)
      return
    }
    const name = clean(c.nombre, 80)
    const unit = c.unidad && c.unidad !== product.unit ? c.unidad : null
    const description = c.descripcion === null ? null : c.descripcion.trim().slice(0, 300)
    const category = c.categoria === null ? null : categoryName(c.categoria)
    const edit: ProposalProductEdit = {
      key: `e${index}`,
      said: c.dicho.slice(0, 120),
      product,
      name: name && name.toLowerCase() !== product.name.toLowerCase() ? name : null,
      unit,
      unitFactor: unit ? (c.equivale ?? 1) : 1,
      description: description !== null && description !== (product.description ?? '') ? description : null,
      minStock: c.stockMinimo !== null && c.stockMinimo !== product.minStock ? Math.round(c.stockMinimo * 1000) / 1000 : null,
      category: category !== null && category !== (product.category ?? '') ? category : null,
    }
    if (edit.name === null && edit.unit === null && edit.description === null && edit.minStock === null && edit.category === null) return
    if (!canManage) {
      addNote(`Pidió cambiar datos de ${product.name}: "${c.dicho.slice(0, 120)}"`, product.id)
      return
    }
    productEdits.push(edit)
  })

  const presentationEdits: ProposalPresentationEdit[] = []
  ai.cambiosPresentacion.forEach((c, index) => {
    const product = byNumber(c.producto)
    if (!product) {
      askWhich('De qué producto cambio la forma de venta', c.dicho)
      return
    }
    const pres = presentationAt(product, c.presentacion)
    if (pres.id === null) {
      extraAsks.push(`${product.name} se vende por ${pres.name.toLowerCase()} (su unidad base): esa no se puede quitar ni cambiar lo que trae.`)
      return
    }
    const factor = c.cuantasBase !== null && Math.abs(c.cuantasBase - pres.factor) > 1e-9 ? Math.round(c.cuantasBase * 1000) / 1000 : null
    const makeDefault = c.deSiempre && !pres.isDefault && !c.quitar
    if (factor === null && !makeDefault && !c.quitar) return
    if (!canManage) {
      addNote(`Pidió cambiar la forma de venta ${pres.name} de ${product.name}: "${c.dicho.slice(0, 120)}"`, product.id)
      return
    }
    presentationEdits.push({
      key: `pe${index}`,
      said: c.dicho.slice(0, 120),
      product,
      presentation: { ...pres, id: pres.id },
      factor: c.quitar ? null : factor,
      makeDefault,
      remove: c.quitar,
    })
  })

  const reactivations: ProposalReactivation[] = []
  ai.reactivar.forEach((said, index) => {
    if (!canManage) {
      addNote(`Pidió volver a activar "${said.slice(0, 120)}"`, null)
      return
    }
    reactivations.push({ key: `ra${index}`, said: said.slice(0, 120), product: null })
  })

  if (ai.revisarObservaciones && !canManage) extraAsks.push('Las observaciones las marca como revisadas un administrador.')
  const noteReviewAsk =
    ai.revisarObservaciones && canManage && (ai.revisarObservaciones.todas || ai.revisarObservaciones.numeros.length)
      ? { numbers: ai.revisarObservaciones.numeros, all: ai.revisarObservaciones.todas }
      : null

  const inf = ai.informe
  const reportAsk: ProposalReportAsk | null = inf
    ? {
        kind: inf.tipo,
        said: inf.dicho.slice(0, 80),
        product: byNumber(inf.producto),
        period: inf.periodo ?? 'HOY',
        category: inf.categoria ? categoryName(inf.categoria) : null,
      }
    : null

  const lookups: ProposalLookup[] = ai.consultas
    .map((q) => {
      const found = lookupProducts(q, catalog)
      return { query: q.trim().slice(0, 60), products: found.main, related: found.related }
    })
    .filter((l) => l.query)

  for (const o of ai.observaciones) addNote(o, null)

  const b = ai.boletas
  const receiptSearch: ProposalReceiptSearch | null =
    b?.accion === 'BUSCAR'
      ? {
          text: clean(b.buscar ?? b.cliente ?? b.institucion, 80),
          date: clean(b.fecha, 20),
          number: clean(b.numero, 20),
          last: b.ultima,
          format: receiptFormatFor(b.formato, text),
        }
      : null
  const editFields =
    b?.accion === 'DATOS'
      ? receiptFromSaid({ customerName: b.cliente, institution: b.institucion, document: b.documento, address: b.direccion })
      : {}
  const receiptEdits: ProposalReceiptEdit[] = hasReceiptFields(editFields)
    ? [
        {
          key: 'b0',
          target: { number: clean(b!.numero, 20), last: b!.ultima || !clean(b!.numero, 20) },
          fields: editFields,
          format: receiptFormatFor(b!.formato, text),
          sale: null,
        },
      ]
    : []
  const writes =
    movements.length +
    priceChanges.length +
    newPresentations.length +
    counts.length +
    newProducts.length +
    deactivations.length +
    receiptEdits.length +
    productEdits.length +
    presentationEdits.length +
    reactivations.length +
    (noteReviewAsk ? 1 : 0)

  let question = clean(ai.pregunta, 400)
  if (!question && serverAsks.length) {
    question =
      serverAsks.length === 1
        ? `Antes de guardar, dime cuál es “${serverAsks[0].slice(0, 60)}”: hay varios parecidos.`
        : 'Antes de guardar, dime cuáles son: hay productos con varios parecidos.'
  }
  if (extraAsks.length) question = [question, ...extraAsks.slice(0, 3)].filter(Boolean).join(' ').slice(0, 700)

  return {
    movements,
    priceChanges,
    newPresentations,
    counts,
    newProducts,
    deactivations,
    productEdits,
    presentationEdits,
    reactivations,
    noteReviewAsk,
    reportAsk,
    understood: ai.soloConversa ? [] : ai.entendi.map((e) => e.trim().slice(0, 80)).slice(0, 4),
    lookups,
    notes,
    receiptSearch,
    receiptEdits,
    question: ai.soloConversa ? null : question,
    // La tabla ya muestra precios y stock: no repetirlos en texto
    answer: (lookups.some((l) => l.products.length) && ai.respuesta && /S\/|\d/.test(ai.respuesta) ? null : ai.respuesta) ?? (ai.conteoQuitado ? COUNT_DROPPED_TEXT : null),
    keepPending: Boolean(ai.soloConversa) || ((receiptSearch !== null || reportAsk !== null) && writes === 0),
    table: ai.tabla ?? null,
  }
}

/** La boleta va siempre en A4, salvo que la persona pida ticket con esa palabra */
function receiptFormatFor(format: ReceiptFormat | null | undefined, said: string): ReceiptFormat {
  return format === 'TICKET' && /ticket/i.test(said) ? 'TICKET' : 'A4'
}

/** Datos de la boleta que dijo para una venta nueva */
function saleReceipt(m: AiMovement, said: string): Pick<ProposalMovement, 'receipt' | 'wantsReceipt' | 'receiptFormat'> {
  const receipt = receiptFromSaid({ institution: m.institucion, document: m.documento, address: m.direccion })
  const has = hasReceiptFields(receipt)
  return {
    receipt: has ? receipt : null,
    wantsReceipt: Boolean(m.boleta || has || m.formato),
    receiptFormat: receiptFormatFor(m.formato, said),
  }
}
