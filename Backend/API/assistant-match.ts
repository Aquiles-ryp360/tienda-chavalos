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

/**
 * Plural → singular en español: palas → pala, rieles → riel, luces → luz,
 * llaves → llave, colores → color. No toca números ni palabras cortas.
 */
export function singular(word: string) {
  if (word.length <= 3 || /\d/.test(word) || !word.endsWith('s') || word.endsWith('ss')) return word
  if (word.endsWith('ces') && word.length > 4) return word.slice(0, -3) + 'z'
  // consonante + "es": rieles, colores, tubulares, tapones, redes
  if (/[aeiou][lrndj]es$/.test(word) && word.length > 4) return word.slice(0, -2)
  return word.slice(0, -1)
}

const NUMBER_WORDS: Record<string, string> = {
  uno: '1', una: '1', un: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8',
  nueve: '9', diez: '10', once: '11', doce: '12', quince: '15', veinte: '20', veinticinco: '25', cincuenta: '50',
}
const NUM_WORD = Object.keys(NUMBER_WORDS).join('|')
const UNIT_WORD = 'pulgadas?|metros?|kilos?|litros?|libras?|milimetros?|centimetros?'
const num = (w: string) => NUMBER_WORDS[w] ?? w

/**
 * Medidas dichas con palabras (al dictar): "dos y medio" → 2.5,
 * "tres pulgadas" → 3 pulgadas, "media pulgada" → 1/2 pulgada, "tres octavos" → 3/8.
 * Solo cuando va con una medida, para no cambiar "un clavo" por "1 clavo".
 */
function spokenMeasures(t: string): string {
  return t
    .replace(new RegExp(`\\b(${NUM_WORD}|\\d+)\\s+y\\s+medio\\b`, 'g'), (_, n) => `${num(n)}.5`)
    .replace(new RegExp(`\\b(${NUM_WORD}|\\d+)\\s+(?:${UNIT_WORD})\\s+y\\s+media\\b`, 'g'), (m, n) => m.replace(/^\S+/, `${num(n)}.5`).replace(/\s+y\s+media$/, ''))
    .replace(/\bmedia\s+(pulgada|pulg)/g, '1/2 $1')
    .replace(/\b(un|tres)\s+cuartos?\b/g, (_, n) => (n === 'un' ? '1/4' : '3/4'))
    .replace(/\b(tres|cinco|siete)\s+octavos\b/g, (_, n) => `${num(n)}/8`)
    .replace(new RegExp(`\\b(${NUM_WORD})\\s+(${UNIT_WORD})\\b`, 'g'), (_, n, u) => `${num(n)} ${u}`)
}

export function normalizeText(text: string): string {
  return (
    spokenMeasures(
      ` ${text} `
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
    )
      // 1,80 → 1.80
      .replace(/(\d),(\d)/g, '$1.$2')
      // N°14 · nº 14 · n° 6 → 14 (el número basta: "cable 14")
      .replace(/(^|[^a-z])n\s*[°º]\s*(?=\d)/g, '$1 ')
      // 1¨ (comillas mal escritas) → pulgada
      .replace(/(\d)\s*¨/g, '$1"')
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
  // Palabras del nombre elegido que la persona dijo, igual o parecidas ("trupe" → truper)
  const saidWords = [...new Set(tokens(said))]
  const matched = [...pickedWords].filter((w) => saidWords.some((x) => x === w || wordSimilarity(x, w) >= 0.75))
  if (!matched.includes(head)) return []
  return catalog.filter((q) => {
    if (q.id === picked.id) return false
    const words = new Set(nameTokens(q))
    return headOf(nameTokens(q)) === head && matched.every((w) => words.has(w))
  })
}

/**
 * Productos del catálogo parecidos a un nombre nuevo, del más al menos parecido
 * (búsqueda aproximada: plurales, tildes, medidas y palabras mal escritas).
 */
export function findSimilar<T extends MatchProduct>(name: string, said: string, catalog: T[], max = 5): T[] {
  const best = new Map<string, { p: T; score: number }>()
  for (const q of new Set([said, name])) {
    const wanted = tokens(q)
    for (const r of searchCatalog(q, catalog, { max: 10, minScore: 0.5 })) {
      // Parecido de verdad: comparten una palabra del nombre (codo, clavo), no solo una medida (2")
      if (!sharesNameWord(wanted, nameTokens(r.product))) continue
      const prev = best.get(r.product.id)
      if (!prev || r.score > prev.score) best.set(r.product.id, { p: r.product, score: r.score })
    }
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.p)
}

/**
 * Para consultar precios: todo lo relacionado con lo que pregunta
 * ("¿a cuánto está el clavo?" → todos los clavos), del más al menos parecido.
 */
export function findRelated<T extends MatchProduct>(query: string, catalog: T[], max = 15): T[] {
  return searchCatalog(query, catalog, { max, minScore: 0.45 }).map((r) => r.product)
}

// ── Búsqueda aproximada (para el asistente y para los buscadores) ─────────────

/**
 * Clave de sonido en español: dos palabras que suenan igual o casi igual dan la
 * misma clave, aunque se escriban distinto. trooper → trupr, tuper → tupr,
 * portlan → portlan, llave → yabe, cerrojo → serojo, kerosene → kerosene.
 */
export function phoneticKey(word: string): string {
  let w = word.toLowerCase()
  if (/^\d/.test(w)) return w
  w = w
    .replace(/ph/g, 'f')
    .replace(/sh/g, 'ch')
    .replace(/ch/g, 'X') // ch suena distinto de c
    .replace(/qu([ei])/g, 'k$1')
    .replace(/q/g, 'k')
    .replace(/c([ei])/g, 's$1')
    .replace(/c/g, 'k')
    .replace(/z/g, 's')
    .replace(/x(?=[aeiou])/g, 'ks')
    .replace(/ll/g, 'y')
    .replace(/v/g, 'b')
    .replace(/w/g, 'u')
    .replace(/h/g, '') // h muda
    .replace(/g([ei])/g, 'j$1')
    .replace(/gu([ei])/g, 'g$1')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i')
    .replace(/y(?![aeiou])/g, 'i') // "y" al final o antes de consonante suena "i"
    .replace(/(.)\1+/g, '$1') // letras dobles
    .replace(/X/g, 'ch')
  return w
}

/** Distancia de edición (letras que hay que cambiar, quitar, poner o voltear) */
export function editDistance(a: string, b: string, max = 3): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, k) => k)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
      cur[j] = v
      rowMin = Math.min(rowMin, v)
    }
    if (rowMin > max) return max + 1
    prev2 = prev
    prev = cur
  }
  return prev[b.length]
}

const isNumberWord = (w: string) => /^\d/.test(w) || w.includes('/')

/** Palabras de medida: dicen el tamaño, no qué es el producto */
const MEASURE_WORDS = new Set(['pulgada', 'metro', 'kilo', 'mm', 'litro', 'grado', 'cm'])
const isNameWord = (w: string) => !isNumberWord(w) && !MEASURE_WORDS.has(w)

/**
 * ¿Tienen en común al menos una palabra del nombre (igual o casi igual)?
 * "codo de 2 pulgadas" y "Clavo de 2"" solo comparten la medida: no son parecidos.
 */
export function sharesNameWord(wanted: string[], nameWords: string[]): boolean {
  const q = wanted.filter(isNameWord)
  if (!q.length) return true
  return nameWords.filter(isNameWord).some((w) => q.some((x) => x === w || wordSimilarity(x, w) >= 0.75))
}

/**
 * Qué tanto se parecen dos palabras ya normalizadas (0 a 1).
 * Los números y medidas tienen que ser iguales: 2 pulgadas no es 3 pulgadas.
 */
export function wordSimilarity(a: string, b: string): number {
  if (a === b) return 1
  if (isNumberWord(a) || isNumberWord(b)) return 0
  const shortRaw = Math.min(a.length, b.length)
  // Palabra a medio escribir o cortada: "cla" / "clavo", "portlan" / "portland"
  if (shortRaw >= 3 && (b.startsWith(a) || a.startsWith(b))) return 0.8
  if (shortRaw < 3) return 0
  const ka = phoneticKey(a)
  const kb = phoneticKey(b)
  if (ka === kb) return 0.9
  const shorter = Math.min(ka.length, kb.length)
  if (shorter >= 4 && (ka.startsWith(kb) || kb.startsWith(ka))) return 0.8
  const allowed = shorter <= 3 ? 0 : shorter <= 5 ? 1 : 2
  const d = editDistance(ka, kb, allowed)
  if (d <= allowed) return d === 1 ? 0.75 : 0.65
  return 0
}

export interface ScoredProduct<T> {
  product: T
  /** 0 a 1: qué tanto encaja con lo buscado */
  score: number
  /** true si cada palabra buscada está tal cual (ya normalizada) en el nombre */
  exact: boolean
  /** Palabras buscadas que no estaban igual en el nombre, con la palabra que se parece */
  fixes: Array<{ said: string; name: string }>
}

/**
 * Qué tanto encaja un nombre con lo buscado, palabra por palabra.
 * Cuenta las palabras buscadas que aparecen (igual o parecidas) en el nombre y
 * las palabras del nombre que se dijeron. Si se dijo una medida y el producto
 * tiene otra, no encaja.
 */
export function scoreWords(wanted: string[], nameWords: string[]) {
  const none = { score: 0, exact: false, fixes: [] as Array<{ said: string; name: string }> }
  if (!wanted.length || !nameWords.length) return none
  const fixes: Array<{ said: string; name: string }> = []
  let wantedHits = 0
  let textHits = 0
  let exact = true
  for (const w of wanted) {
    let best = 0
    let bestWord = ''
    for (const n of nameWords) {
      const sim = wordSimilarity(w, n)
      if (sim > best) {
        best = sim
        bestWord = n
      }
    }
    if (best < 1) exact = false
    if (best > 0 && !isNumberWord(w)) textHits++
    if (best > 0 && best < 1) fixes.push({ said: w, name: bestWord })
    wantedHits += best
  }
  if (!textHits) return none
  // Dijo una medida y el producto tiene otra medida distinta: no es este
  const wantedNums = wanted.filter(isNumberWord)
  const nameNums = nameWords.filter(isNumberWord)
  if (wantedNums.length && nameNums.length && !wantedNums.some((n) => nameNums.includes(n))) return none
  let nameHits = 0
  for (const n of nameWords) {
    let best = 0
    for (const w of wanted) best = Math.max(best, wordSimilarity(w, n))
    nameHits += best
  }
  const score = 0.6 * (wantedHits / wanted.length) + 0.4 * (nameHits / nameWords.length)
  return { score: Math.round(score * 1000) / 1000, exact, fixes }
}

/**
 * Palabras para buscar. Un número al inicio seguido de una palabra que no es
 * medida es la cantidad ("5 palas", "1 kilo de clavo de 2 pulgadas"), no la
 * medida del producto, así que no se busca.
 */
function searchWords(query: string): string[] {
  const words = tokens(query).filter((w) => !NOT_PRODUCT_WORDS.has(w))
  if (words.length > 1 && isNumberWord(words[0]) && !['pulgada', 'mm', 'grado'].includes(words[1])) words.shift()
  return [...new Set(words)]
}

/**
 * Busca en el catálogo lo que se escribió o dictó, aunque esté en plural, sin
 * tildes, en mayúsculas, con otra forma de escribir la medida o mal escrito
 * ("palas", "trooper" por "tuper", "calamna", "portlan"). Del más al menos
 * parecido. Sirve para cualquier producto: no hay listas de casos especiales.
 * Si algún producto tiene todas las palabras tal cual, solo se muestran esos.
 */
export function searchCatalog<T extends MatchProduct & { sku?: string | null }>(
  query: string,
  catalog: T[],
  opts: { max?: number; minScore?: number } = {}
): ScoredProduct<T>[] {
  const { max = 20, minScore = 0.45 } = opts
  const wanted = searchWords(query)
  const rawQuery = query.trim().toLowerCase()
  const plainQuery = normalizeText(query).trim()
  if (!rawQuery) return []
  const out: ScoredProduct<T>[] = []
  for (const p of catalog) {
    // El código (SKU) o el texto escrito tal cual dentro del nombre siempre cuentan
    if (
      (rawQuery.length >= 2 && p.sku && p.sku.toLowerCase().includes(rawQuery)) ||
      (plainQuery.length >= 2 && normalizeText(p.name).includes(plainQuery))
    ) {
      out.push({ product: p, score: 1, exact: true, fixes: [] })
      continue
    }
    const r = scoreWords(wanted, nameTokens(p))
    if (r.score >= minScore) out.push({ product: p, ...r })
  }
  const list = out.some((r) => r.exact) ? out.filter((r) => r.exact) : out
  list.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
  return list.slice(0, max)
}

/** Palabras comunes al dictar que no son nombres de productos */
const NOT_PRODUCT_WORDS = new Set([
  'llego', 'llegaron', 'llegó', 'vendi', 'vendio', 'vendimo', 'compre', 'compro', 'trajeron', 'trajo', 'quiero',
  'cuanto', 'cuesta', 'cuestan', 'ahora', 'hoy', 'ayer', 'manana', 'pague', 'pago', 'efectivo', 'yape', 'tarjeta',
  'transferencia', 'sube', 'subele', 'baja', 'bajale', 'aumenta', 'aumentale', 'agrega', 'agregale', 'quita', 'quitale',
  'borra', 'elimina', 'hay', 'tengo', 'tenemo', 'conte', 'contamo', 'justo', 'recien', 'senor', 'senora', 'cliente',
  'proveedor', 'porque', 'pero', 'entonce', 'bueno', 'ya', 'total', 'todo', 'toda', 'cosa', 'necesito',
])

/**
 * Pistas para la IA: palabras del mensaje que no están escritas igual en el
 * catálogo pero suenan o se escriben parecido a una que sí está
 * ("trooper" → "tuper", "calamna" → "calamina"). Así la IA elige el producto
 * que ya existe en vez de inventar uno.
 */
export function wordHints<T extends MatchProduct>(text: string, catalog: T[], max = 12) {
  const vocab = new Map<string, Set<number>>()
  catalog.forEach((p, i) => {
    for (const w of nameTokens(p)) {
      if (isNumberWord(w) || w.length < 3) continue
      if (!vocab.has(w)) vocab.set(w, new Set())
      vocab.get(w)!.add(i + 1)
    }
  })
  const hints: Array<{ said: string; word: string; products: number[] }> = []
  for (const w of new Set(tokens(text))) {
    if (isNumberWord(w) || w.length < 4 || vocab.has(w) || NOT_PRODUCT_WORDS.has(w)) continue
    let best = 0
    let bestWord = ''
    for (const v of vocab.keys()) {
      const sim = wordSimilarity(w, v)
      if (sim > best) {
        best = sim
        bestWord = v
      }
    }
    if (best >= 0.65) hints.push({ said: w, word: bestWord, products: [...vocab.get(bestWord)!].slice(0, 8) })
    if (hints.length >= max) break
  }
  return hints
}

/**
 * Palabras de empaque, unidades y preguntas: no dicen de qué producto se
 * habla ("80 paquetes" no es el producto "Soquete"), así que no sirven para
 * elegir qué productos mandarle a la IA ni para saber si cambió el tema.
 */
const NOT_TOPIC_WORDS = new Set([
  'paquete', 'unidad', 'caja', 'bolsa', 'rollo', 'kilo', 'metro', 'litro', 'docena', 'ciento', 'par', 'juego', 'galon',
  'saco', 'bulto', 'pieza', 'mitad', 'cuanta', 'cuanto', 'cual', 'cuale', 'donde', 'como', 'queda', 'quedan', 'tiene',
  'tienen', 'tiene', 'tienes', 'tenemo', 'esta', 'estan', 'son', 'era', 'eran', 'refiero', 'sea', 'osea', 'entonce',
  'gracia', 'hola', 'buena', 'bueno', 'dia', 'tarde', 'noche', 'stock', 'quedo', 'sale', 'salen', 'vale', 'valen',
])

/**
 * Productos del catálogo que tienen que ver con un texto (índices desde 0),
 * del más al menos relacionado: comparten una palabra o una parecida
 * (plural, mal escrita o mal dictada). Así a la IA se le manda solo lo que
 * hace falta (unos 30 productos) en vez del catálogo entero.
 */
export function relatedIndices<T extends MatchProduct & { sku?: string | null }>(
  text: string,
  catalog: T[],
  max = 30
): number[] {
  const words = [...new Set(tokens(text))].filter(
    (w) => !NOT_PRODUCT_WORDS.has(w) && !NOT_TOPIC_WORDS.has(w) && (isNumberWord(w) || w.length >= 3)
  )
  const content = words.filter((w) => !isNumberWord(w))
  if (!content.length) return []
  const lower = text.toLowerCase()
  const scored: Array<{ i: number; score: number }> = []
  catalog.forEach((p, i) => {
    const name = nameTokens(p)
    let score = 0
    let hit = false
    for (const w of content) {
      let best = 0
      for (const v of name) {
        const sim = wordSimilarity(w, v)
        if (sim > best) best = sim
        if (best === 1) break
      }
      if (best >= 0.65) {
        score += best
        hit = true
      }
    }
    if (p.sku && p.sku.length >= 3 && lower.includes(p.sku.toLowerCase())) {
      score += 2
      hit = true
    }
    if (!hit) return
    // Las medidas que coinciden ayudan a ordenar (clavo de 2" antes que el de 3")
    for (const w of words) if (isNumberWord(w) && name.includes(w)) score += 0.5
    scored.push({ i, score })
  })
  scored.sort((a, b) => b.score - a.score || a.i - b.i)
  return scored.slice(0, max).map((x) => x.i)
}

/**
 * Para una consulta de precios: lo que pidió (el "qué es" del producto coincide:
 * "cemento" → Cemento Portland, Cemento Rumi) y aparte otros relacionados
 * (Clavo de Cemento). Palabras de empaque como "bolsa" o "caja" no cuentan.
 */
export function lookupProducts<T extends MatchProduct & { sku?: string | null }>(
  query: string,
  catalog: T[],
  maxMain = 8,
  maxRelated = 4
): { main: T[]; related: T[] } {
  const words = [...new Set(tokens(query))].filter((w) => !NOT_PRODUCT_WORDS.has(w) && !NOT_TOPIC_WORDS.has(w))
  const cleaned = words.length ? words.join(' ') : query
  const found = searchCatalog(cleaned, catalog, { max: 15, minScore: 0.45 })
  if (!found.length) return { main: [], related: [] }
  const content = words.filter((w) => !isNumberWord(w))
  const top = found[0].score
  const isMain = (r: (typeof found)[number]) => {
    const head = headOf(nameTokens(r.product))
    const headHit = !content.length || (head !== null && content.some((w) => w === head || wordSimilarity(w, head) >= 0.75))
    return headHit && r.score >= top * 0.75
  }
  let main = found.filter(isMain)
  if (!main.length) main = found.filter((r) => r.score >= top - 1e-9)
  const ids = new Set(main.map((r) => r.product.id))
  return {
    main: main.slice(0, maxMain).map((r) => r.product),
    related: found
      .filter((r) => !ids.has(r.product.id))
      .slice(0, maxRelated)
      .map((r) => r.product),
  }
}
