/**
 * Búsqueda de productos parecidos para el asistente (sin IA, sin costo).
 *
 * La IA ve todo el catálogo, pero a veces elige un producto cuando hay varios
 * que encajan con lo que se dijo (por ejemplo "calamina JR" y hay de 1.80 m y
 * de 3.60 m), o propone un producto nuevo que ya existe con otro nombre
 * ("clavo de 2 pulgadas" y en el catálogo está como `Clavo de 2"`).
 * Estas funciones normalizan el texto (tildes, plurales, pulgadas, metros,
 * kilos, comas decimales) y comparan palabra por palabra para detectarlo.
 */

export interface MatchProduct {
  id: string
  name: string
}

/** Palabras que no ayudan a distinguir productos */
const STOP = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'lo', 'un', 'una', 'uno', 'unos', 'unas', 'a', 'al', 'con', 'sin', 'y', 'e',
  'o', 'en', 'por', 'para', 'x', 'que', 'se', 'me', 'le', 'les', 'su', 'sus', 'mi', 'mis', 'nomas', 'no', 'si', 'sol',
  'sole', 'soles', 's', 'precio', 'esta', 'estaba', 'igual', 'cada', 'c', 'u', 'mas', 'menos', 'tambien', 'otro',
  'otra', 'tipo', 'marca', 'color', 'grande', 'chico', 'nuevo', 'nueva',
])

function singular(word: string) {
  if (word.length > 3 && word.endsWith('s') && !/\d/.test(word)) return word.slice(0, -1)
  return word
}

export function normalizeText(text: string): string {
  return (
    ` ${text} `
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      // 1,80 → 1.80
      .replace(/(\d),(\d)/g, '$1.$2')
      // 2" · 2 pulgadas · 2 pulg · 2'' → 2 pulgada
      .replace(/(\d)\s*(?:"|”|“|''|pulgadas?|pulg\.?|plg)/g, '$1 pulgada ')
      .replace(/(\d)\s*(?:mts?|metros?|m)(?![a-z])/g, '$1 metro ')
      .replace(/(\d)\s*(?:kgs?|kilos?|kilogramos?)(?![a-z])/g, '$1 kilo ')
      .replace(/(\d)\s*mm(?![a-z])/g, '$1 mm ')
      .replace(/(\d)\s*(?:lts?|litros?)(?![a-z])/g, '$1 litro ')
      .replace(/°/g, ' grado ')
  )
}

/** Palabras con significado, normalizadas ("Calaminas de 1,80m" → calamina, 1.8, metro) */
export function tokens(text: string): string[] {
  const out: string[] = []
  for (const raw of normalizeText(text).split(/[^a-z0-9./]+/)) {
    const t = raw.replace(/^[./]+|[./]+$/g, '')
    if (!t) continue
    if (/^\d+(\.\d+)?$/.test(t)) {
      out.push(String(parseFloat(t)))
      continue
    }
    const w = singular(t)
    if (!STOP.has(w)) out.push(w)
  }
  return out
}

/** Primera palabra que no es número: el "qué es" del producto (calamina, clavo, codo…) */
function headOf(words: string[]): string | null {
  return words.find((w) => !/^\d/.test(w)) ?? null
}

const tokenCache = new Map<string, string[]>()
function nameTokens(p: MatchProduct): string[] {
  let t = tokenCache.get(p.name)
  if (!t) {
    t = tokens(p.name)
    if (tokenCache.size > 2000) tokenCache.clear()
    tokenCache.set(p.name, t)
  }
  return t
}

/**
 * Otros productos que encajan IGUAL de bien que el elegido con lo que dijo.
 * Si dijo "calamina JR" y la IA eligió "Calamina JR 0.14, 1.80m", también
 * encajan "Calamina roja JR 1.80" y "Calamina roja JR 3.60m": hay que preguntar.
 */
export function findSiblings<T extends MatchProduct>(picked: T, said: string, catalog: T[]): T[] {
  const pickedWords = new Set(nameTokens(picked))
  const head = headOf(nameTokens(picked))
  if (!head) return []
  const matched = [...new Set(tokens(said))].filter((w) => pickedWords.has(w))
  if (!matched.includes(head)) return []
  return catalog.filter((q) => {
    if (q.id === picked.id) return false
    const words = new Set(nameTokens(q))
    return headOf(nameTokens(q)) === head && matched.every((w) => words.has(w))
  })
}

/**
 * Productos del catálogo parecidos a un nombre nuevo, del más al menos parecido.
 * Solo cuenta si comparten la palabra principal (clavo, calamina…) y además
 * otra palabra o medida, o si todas las palabras del producto aparecen.
 */
export function findSimilar<T extends MatchProduct>(name: string, said: string, catalog: T[], max = 5): T[] {
  const wanted = new Set([...tokens(name), ...tokens(said)])
  if (!wanted.size) return []
  const isNum = (w: string) => /^\d/.test(w) || w.includes('/')
  const scored: Array<{ p: T; inter: number; score: number; sameNumber: boolean }> = []
  for (const p of catalog) {
    const words = [...new Set(nameTokens(p))]
    const head = headOf(words)
    if (!head || !wanted.has(head)) continue
    const inter = words.filter((w) => wanted.has(w)).length
    const sameNumber = words.some((w) => isNum(w) && wanted.has(w))
    if (inter >= 2 || inter === words.length) scored.push({ p, inter, score: inter / words.length, sameNumber })
  }
  // Si alguno tiene la misma medida que se dijo, solo esos (no todos los clavos)
  const list = scored.some((s) => s.sameNumber) ? scored.filter((s) => s.sameNumber) : scored
  list.sort((a, b) => b.score - a.score || b.inter - a.inter)
  return list.slice(0, max).map((s) => s.p)
}

/**
 * Para consultar precios: todo lo relacionado con lo que pregunta
 * ("¿a cuánto está el clavo?" → todos los clavos). Primero los que tienen
 * más palabras en común.
 */
export function findRelated<T extends MatchProduct>(query: string, catalog: T[], max = 15): T[] {
  const wanted = [...new Set(tokens(query))]
  if (!wanted.length) return []
  const scored: Array<{ p: T; inter: number; head: boolean }> = []
  for (const p of catalog) {
    const words = new Set(nameTokens(p))
    const inter = wanted.filter((w) => words.has(w)).length
    if (!inter) continue
    scored.push({ p, inter, head: wanted.includes(headOf([...words]) ?? '') })
  }
  const best = Math.max(0, ...scored.map((s) => s.inter))
  return scored
    .filter((s) => s.head || s.inter === best)
    .sort((a, b) => Number(b.head) - Number(a.head) || b.inter - a.inter)
    .slice(0, max)
    .map((s) => s.p)
}
