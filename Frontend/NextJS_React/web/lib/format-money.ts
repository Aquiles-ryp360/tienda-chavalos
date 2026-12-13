import type { DecimalJsLike } from '@prisma/client/runtime/library'

interface DecimalToNumberLike {
  toNumber(): number
}

export type NumericLike =
  | number
  | string
  | DecimalJsLike
  | DecimalToNumberLike
  | null
  | undefined

function hasToNumber(value: NumericLike): value is DecimalToNumberLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'toNumber' in value &&
    typeof value.toNumber === 'function'
  )
}

function isDecimalJsLike(value: NumericLike): value is DecimalJsLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'd' in value &&
    'e' in value &&
    's' in value &&
    'toFixed' in value &&
    typeof value.toFixed === 'function'
  )
}

/**
 * Formatea un valor numérico como moneda Peruana (Soles)
 * @param value - Número, string o Decimal a formatear
 * @returns String formateado como "S/ 0.00"
 */
export function formatMoneyPEN(value: NumericLike): string {
  try {
    const numValue = decimalToNumber(value)

    if (isNaN(numValue)) {
      return 'S/ 0.00'
    }

    return new Intl.NumberFormat('es-PE', {
      style: 'currency',
      currency: 'PEN',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(numValue)
  } catch (error) {
    console.error('Error formateando moneda:', error)
    return 'S/ 0.00'
  }
}

/**
 * Convierte un Decimal de Prisma a número para uso en cálculos
 */
export function decimalToNumber(value: NumericLike): number {
  if (value === null || value === undefined) return 0
  if (typeof value === 'number') return value
  if (typeof value === 'string') return parseFloat(value)
  if (hasToNumber(value)) {
    return value.toNumber()
  }
  if (isDecimalJsLike(value)) {
    return Number(value.toFixed())
  }
  return 0
}

/**
 * Redondea un número a N decimales
 */
export function roundToDecimals(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals)
  return Math.round(value * factor) / factor
}

const UNITS = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE']
const TENS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA']
const HUNDREDS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS']

/** 0–999 en letras */
function hundredsInWords(n: number): string {
  if (n === 100) return 'CIEN'
  const h = Math.floor(n / 100)
  const rest = n % 100
  const parts = [HUNDREDS[h]]
  if (rest < 30) parts.push(UNITS[rest])
  else parts.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? ` Y ${UNITS[rest % 10]}` : ''))
  return parts.filter(Boolean).join(' ')
}

/** Entero en letras, hasta 999 999 999 */
function integerInWords(n: number): string {
  if (n === 0) return 'CERO'
  const millions = Math.floor(n / 1_000_000)
  const thousands = Math.floor((n % 1_000_000) / 1000)
  const rest = n % 1000
  const parts: string[] = []
  if (millions) parts.push(millions === 1 ? 'UN MILLÓN' : `${hundredsInWords(millions).replace(/UNO$/, 'UN')} MILLONES`)
  if (thousands) parts.push(thousands === 1 ? 'MIL' : `${hundredsInWords(thousands).replace(/UNO$/, 'UN')} MIL`)
  if (rest) parts.push(hundredsInWords(rest))
  return parts.join(' ')
}

/**
 * Monto en letras, como en las boletas: 180.5 → "CIENTO OCHENTA CON 50/100 SOLES"
 */
export function amountInWordsPEN(value: NumericLike): string {
  const n = Math.max(0, roundToDecimals(decimalToNumber(value) || 0, 2))
  const whole = Math.floor(n)
  const cents = Math.round((n - whole) * 100)
  return `${integerInWords(whole)} CON ${String(cents).padStart(2, '0')}/100 SOLES`
}
