/**
 * Datos del cliente en la boleta de venta (nombre, documento, dirección,
 * institución). Una sola validación para la pantalla Ventas, el asistente web
 * y el bot. Sin base de datos ni red, para poder probarla.
 */

export const DOC_TYPES = ['DNI', 'RUC', 'PASAPORTE', 'OTRO'] as const
export type ReceiptDocType = (typeof DOC_TYPES)[number]

export interface ReceiptFields {
  customerName?: string | null
  customerDocType?: ReceiptDocType | null
  customerDocNumber?: string | null
  customerAddress?: string | null
  institutionName?: string | null
  observations?: string | null
}

export const RECEIPT_FIELD_KEYS = [
  'customerName',
  'customerDocType',
  'customerDocNumber',
  'customerAddress',
  'institutionName',
  'observations',
] as const satisfies ReadonlyArray<keyof ReceiptFields>

export class ReceiptFieldError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReceiptFieldError'
  }
}

const TEXT_LIMITS = {
  customerName: [200, 'Nombre de cliente muy largo (máx 200 caracteres)'],
  customerAddress: [500, 'Dirección muy larga (máx 500 caracteres)'],
  institutionName: [200, 'Nombre de institución muy largo (máx 200 caracteres)'],
  observations: [1000, 'Observaciones muy largas (máx 1000 caracteres)'],
} as const

/** undefined = no vino (queda igual); null o "" = borrar */
function textValue(value: unknown, [max, message]: readonly [number, string]): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  const text = String(value).trim()
  if (text.length > max) throw new ReceiptFieldError(message)
  return text || null
}

function docTypeValue(value: unknown): ReceiptDocType | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string') throw new ReceiptFieldError('Tipo de documento inválido')
  const raw = value.trim().toUpperCase()
  const type = raw === 'CEDULA' ? 'DNI' : raw
  const found = DOC_TYPES.find((t) => t === type)
  if (!found) throw new ReceiptFieldError('Tipo de documento inválido')
  return found
}

/** Tipo por la forma del número: 8 dígitos = DNI, 11 dígitos = RUC */
export function guessDocType(docNumber: string): ReceiptDocType | null {
  if (/^\d{8}$/.test(docNumber)) return 'DNI'
  if (/^\d{11}$/.test(docNumber)) return 'RUC'
  return null
}

function checkDocNumber(type: ReceiptDocType | null, docNumber: string) {
  if (docNumber.length > 20) throw new ReceiptFieldError('Número de documento muy largo (máx 20 caracteres)')
  const digits = /^\d+$/.test(docNumber)
  if (type === 'DNI' && (!digits || docNumber.length !== 8)) {
    throw new ReceiptFieldError('DNI inválido: debe tener exactamente 8 dígitos')
  }
  if (type === 'RUC' && (!digits || docNumber.length !== 11)) {
    throw new ReceiptFieldError('RUC inválido: debe tener exactamente 11 dígitos')
  }
  if (type === 'PASAPORTE' && !/^[A-Za-z0-9]{6,12}$/.test(docNumber)) {
    throw new ReceiptFieldError('Pasaporte inválido: usa 6 a 12 caracteres alfanuméricos')
  }
}

/**
 * Valida los datos de la boleta. Lo que no viene queda undefined (no se toca).
 * Si llega un número sin tipo, el tipo sale de su forma (8 dígitos DNI, 11 RUC).
 * Lanza ReceiptFieldError con un mensaje para la persona.
 */
export function parseReceiptFields(body: Record<string, unknown>, currentDocType: ReceiptDocType | null = null): ReceiptFields {
  const fields: ReceiptFields = {
    customerName: textValue(body.customerName, TEXT_LIMITS.customerName),
    customerDocType: docTypeValue(body.customerDocType),
    customerAddress: textValue(body.customerAddress, TEXT_LIMITS.customerAddress),
    institutionName: textValue(body.institutionName, TEXT_LIMITS.institutionName),
    observations: textValue(body.observations, TEXT_LIMITS.observations),
  }
  if (body.customerDocNumber !== undefined) {
    const docNumber = body.customerDocNumber === null ? '' : String(body.customerDocNumber).trim()
    if (!docNumber) fields.customerDocNumber = null
    else {
      let type = fields.customerDocType !== undefined ? fields.customerDocType : currentDocType
      if (!type) {
        type = guessDocType(docNumber)
        if (type) fields.customerDocType = type
      }
      checkDocNumber(type, docNumber)
      fields.customerDocNumber = docNumber
    }
  }
  return compactFields(fields)
}

/** Quita lo que vino undefined */
export function compactFields(fields: ReceiptFields): ReceiptFields {
  const out: ReceiptFields = {}
  for (const key of RECEIPT_FIELD_KEYS) {
    if (fields[key] !== undefined) (out as Record<string, unknown>)[key] = fields[key]
  }
  return out
}

export function hasReceiptFields(fields: ReceiptFields | null | undefined): boolean {
  return !!fields && RECEIPT_FIELD_KEYS.some((k) => fields[k] !== undefined)
}

/**
 * Lo que dijo en el chat ("DNI 45678912", "ruc 20123456789") a campos de la
 * boleta. Lo que no dijo no aparece. No valida: eso lo hace parseReceiptFields al guardar.
 */
export function receiptFromSaid(said: {
  customerName?: string | null
  institution?: string | null
  document?: string | null
  address?: string | null
}): ReceiptFields {
  const clean = (v: string | null | undefined, max: number) => {
    const t = v?.replace(/\s+/g, ' ').trim()
    return t ? t.slice(0, max) : undefined
  }
  const fields: ReceiptFields = {
    customerName: clean(said.customerName, 200),
    institutionName: clean(said.institution, 200),
    customerAddress: clean(said.address, 500),
  }
  const doc = clean(said.document, 40)
  if (doc) {
    const label = doc.toUpperCase()
    const number = label.replace(/^(DNI|RUC|PASAPORTE|CARNET|CE)\b[\s.:Nº°#-]*/, '').replace(/[\s.-]/g, '')
    const type: ReceiptDocType | null = /^RUC/.test(label)
      ? 'RUC'
      : /^DNI/.test(label)
        ? 'DNI'
        : /^PASAPORTE/.test(label)
          ? 'PASAPORTE'
          : guessDocType(number)
    if (number) {
      fields.customerDocNumber = number.slice(0, 20)
      if (type) fields.customerDocType = type
    }
  }
  return compactFields(fields)
}

/** "Juan Alejandro · I.E. San Juan Bosco · DNI 45678912" (para resúmenes cortos) */
export function receiptSummary(fields: ReceiptFields | null | undefined): string {
  if (!fields) return ''
  const doc = fields.customerDocNumber ? `${fields.customerDocType ?? 'Doc.'} ${fields.customerDocNumber}` : null
  return [fields.customerName, fields.institutionName, doc, fields.customerAddress].filter(Boolean).join(' · ')
}

/** Formato del PDF: hoja A4 o ticket angosto */
export type ReceiptFormat = 'A4' | 'TICKET'

/** Lima no cambia de hora: siempre UTC-5 */
const LIMA_OFFSET_MS = 5 * 3_600_000

/** Inicio y fin del día (en hora de Lima) que dijo */
export function limaDayRange(said: string, now = new Date()): { start: Date; end: Date } | null {
  const t = said.trim().toLowerCase()
  const today = new Date(now.getTime() - LIMA_OFFSET_MS)
  let y = today.getUTCFullYear()
  let m = today.getUTCMonth()
  let d = today.getUTCDate()
  const back = { hoy: 0, ayer: 1, anteayer: 2 }[t]
  if (back !== undefined) d -= back
  else {
    const iso = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
    const local = t.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/)
    if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])]
    else if (local) {
      ;[d, m] = [Number(local[1]), Number(local[2]) - 1]
      if (local[3]) y = Number(local[3].length === 2 ? `20${local[3]}` : local[3])
    } else return null
  }
  const start = new Date(Date.UTC(y, m, d) + LIMA_OFFSET_MS)
  if (Number.isNaN(start.getTime())) return null
  return { start, end: new Date(start.getTime() + 86_400_000 - 1) }
}

/** "123", "vta 123", "VTA-000123" → "VTA-000123"; si no parece número, null */
export function saleNumberFrom(said: string): string | null {
  const digits = said.match(/(\d{1,6})\s*$/)?.[1]
  return digits ? `VTA-${digits.padStart(6, '0')}` : null
}
