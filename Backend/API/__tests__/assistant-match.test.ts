/**
 * Pruebas de la búsqueda de productos (asistente y buscadores).
 * Correr: cd Frontend/NextJS_React/web && npm test
 *
 * El catálogo de prueba es una copia de los nombres reales de la tienda.
 * Los casos cubren errores comunes al escribir o dictar, no productos sueltos:
 * plurales, tildes, mayúsculas, medidas escritas de otra forma, letras que
 * suenan igual (v/b, c/s/z, ll/y, h muda, oo/u) y palabras mal escritas.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  editDistance,
  findRelated,
  findSimilar,
  phoneticKey,
  searchCatalog,
  singular,
  tokens,
  wordHints,
  wordSimilarity,
} from '../assistant-match'

const NAMES = `Alambre galvanizado | Alambre N° 14 | Alambron fierro N°6 delgado | Alambron fierro N°8 | Aldrin | Alfombra Minera 50cm x 1m | Alfombra Minera 50cm x 2m | Alicate Presion Eurotools | Alicate Universal 8" | Barrera corrugado 1.50m | Batea madera grande | Batea para Oro Chico | Batea para Oro grande | Bisagra 3" Cromada | Cable extensión Uyustools 5m | Cable Indeco N°12 | Cable Indeco N°14 | Cable mellizo Buena Max N°14 | Calamina JR 0.14, 1.80m | Calamina roja JR 1.80 | Calamina roja JR 3.60m | Calamina transparente amarillo, azul, blanco 1.80m | Calamina transparente amarillo, blanco 3.60m | Canaleta 3m | Canaleta Para Cable 1" | Canaletas para Cable 1/2" | Candado de Alta Seguridad 50mm | Carretilla Infantas Mineras | Cemento Portland 50kg | Cemento Rumi y Yura | Cerveza Pilsen | Cerveza Trigo | Chapa Forte N°240 | Cinta 2x1 | Cinta 2x2 | Cinta 3x1 | Cinta 3x2 | Clavo de 1.5" | Clavo de 1" | Clavo de 2.5" | Clavo de 2" | Clavo de 3" | Clavo de 4" | Clavo de 5" | Clavo de Cemento | Clavos calamina con jebe | Codo de 4" | Codo PVC 1/2" 90° | Colchon Cebra 12" Amarillo 2 Plazas con Tela | Colchon Cebra 12" Azul 2 Plazas con Tela | Colchon Cebra 5", 2 Plazas | Colchon Cebra 5", Plaza y Media | Colchon Cebra 6.5", 2 Plazas sin tela | Colchon Cebra 6.5", Plaza y Media sin Tela | Colchon Cebra 7.5", 2 Plazas con Tela | Colchon Cebra 7.5", Plaza y Media con Tela | Colchon Cebra 9" Amarillo 2 Plazas con Tela | Colchon Cebra 9" Azul 2 Plazas con Tela | Combo Truper 2 Lb | Combo Uyustools 1000g | Combo Uyustools 1500g | Diablillo | Fierro 3/8 | Fierro de 1/2 | Flexo 5m | Flexo Asaki 10m | Ganchos canaleta | Guantes anaranjado | Hacha Truper 3,1/2 lb | IMPRIMANTE BALDE GRANDE | IMPRIMANTE BALDE PEQUEÑO | Inflador peque. Truper | Inflador peque. Uyustool | Llave de paso 1/2 | Machete Bellota | Machete Gavilan | Machete Total | Machete Tramontina | Manguera transparente | Mochila Fumigadora | Ocre rojo N°120 | pala tramontina | pala truper | PASTA MURAL BALDE GRANDE | Pasta mural pequeño | Pega rata | Perno de 1¨ | Pintura maestro | Piquillo pequeño | Piso falso general | Plastica azul, amarillo triple ancho | Plastica cristal cuadruple | Plastica triple ancho cristal | Silicona vidrio | Soquete para Techo Concreto | Suncho 15m Caucho | Tabla 1x0.20 | Tachuela 3/4 | Termomagnetico STRONGER Alpha | Termomagnetico STRONGER New Era | Tijera para cortar Lata Anaranjado | Tijera Uyustools 10" | Triplay | Tubo de agua 1/2 | Tubo de agua caliente 1/2 HIDRO | Tubo de luz 1/2 | Tubo PVC 2" plastisur | Tubo PVC 3" plastisur | Tubo PVC 4" plastisur | Union universal rojo 1/2" | Veneno para rata | Yeso 25kg`

const CATALOG = NAMES.split(' | ').map((name, i) => ({ id: `p${i + 1}`, name, sku: `SKU-${i + 1}` }))

const names = (query: string, max = 20) => searchCatalog(query, CATALOG, { max }).map((r) => r.product.name)
const first = (query: string) => names(query)[0]

// ── Lo que se busca → lo que tiene que salir primero ─────────────────────────
const FIRST: Array<[string, string]> = [
  // plural / singular
  ['palas truper', 'pala truper'],
  ['machetes bellota', 'Machete Bellota'],
  ['canaletas de 3 metros', 'Canaleta 3m'],
  // dictado: letras que suenan igual o palabras mal escritas
  ['pala trooper', 'pala truper'],
  ['5 palas trooper', 'pala truper'],
  ['pala tuper', 'pala truper'],
  ['combo trooper', 'Combo Truper 2 Lb'],
  ['hacha truper', 'Hacha Truper 3,1/2 lb'],
  ['cervesa pilsen', 'Cerveza Pilsen'],
  ['serveza de trigo', 'Cerveza Trigo'],
  ['visagra de 3 pulgadas', 'Bisagra 3" Cromada'],
  ['yave de paso', 'Llave de paso 1/2'],
  ['cemento portlan', 'Cemento Portland 50kg'],
  ['cemento portland de 50 kilos', 'Cemento Portland 50kg'],
  ['siliconna', 'Silicona vidrio'],
  ['termomagnético alfa', 'Termomagnetico STRONGER Alpha'],
  ['mochila fumijadora', 'Mochila Fumigadora'],
  ['manguera transparete', 'Manguera transparente'],
  ['diablito', 'Diablillo'],
  ['triplai', 'Triplay'],
  ['hieso', 'Yeso 25kg'],
  // medidas escritas de otra forma
  ['clavo de 2 pulgadas', 'Clavo de 2"'],
  ['clavos 2"', 'Clavo de 2"'],
  ['clavo dos y medio', 'Clavo de 2.5"'],
  ['tubo pvc de 3 pulgadas', 'Tubo PVC 3" plastisur'],
  ['fierro de 3/8', 'Fierro 3/8'],
  ['alambre numero 14', 'Alambre N° 14'],
  ['perno de 1 pulgada', 'Perno de 1¨'],
  ['tijera uyustools 10 pulgadas', 'Tijera Uyustools 10"'],
  // mayúsculas, tildes y código
  ['imprimante balde pequeno', 'IMPRIMANTE BALDE PEQUEÑO'],
  ['CABLE EXTENSION', 'Cable extensión Uyustools 5m'],
  ['SKU-17', 'Cable Indeco N°14'],
]

for (const [query, expected] of FIRST) {
  test(`"${query}" → ${expected}`, () => {
    assert.equal(first(query), expected, `salió: ${names(query, 5).join(' · ')}`)
  })
}

// ── Lo que se busca → todos estos tienen que salir ──────────────────────────
const ALL: Array<[string, string[]]> = [
  ['palas', ['pala tramontina', 'pala truper']],
  ['pala', ['pala tramontina', 'pala truper']],
  ['machetes', ['Machete Bellota', 'Machete Gavilan', 'Machete Total', 'Machete Tramontina']],
  ['calamina roja', ['Calamina roja JR 1.80', 'Calamina roja JR 3.60m']],
  ['calamna roja', ['Calamina roja JR 1.80', 'Calamina roja JR 3.60m']],
  ['cable 14', ['Cable Indeco N°14', 'Cable mellizo Buena Max N°14']],
  ['colchon zebra 9 pulgadas', ['Colchon Cebra 9" Amarillo 2 Plazas con Tela', 'Colchon Cebra 9" Azul 2 Plazas con Tela']],
  ['batea de oro', ['Batea para Oro Chico', 'Batea para Oro grande']],
  ['termomagneticos', ['Termomagnetico STRONGER Alpha', 'Termomagnetico STRONGER New Era']],
  ['cla', ['Clavo de 2"', 'Clavo de Cemento']], // mientras se escribe
]

for (const [query, expected] of ALL) {
  test(`"${query}" encuentra ${expected.length}`, () => {
    const found = names(query)
    for (const e of expected) assert.ok(found.includes(e), `falta ${e}; salió: ${found.slice(0, 8).join(' · ')}`)
  })
}

// ── Lo que NO tiene que salir ───────────────────────────────────────────────
test('"cable 14" no trae el cable 12', () => assert.ok(!names('cable 14').includes('Cable Indeco N°12')))
test('"clavo de 7 pulgadas" no trae otra medida', () => assert.deepEqual(names('clavo de 7 pulgadas').filter((n) => n.startsWith('Clavo de')), []))
test('"pala" no trae palabras que solo se parecen', () => assert.deepEqual(names('pala'), ['pala tramontina', 'pala truper']))
test('"arroz" no encuentra nada', () => assert.deepEqual(names('arroz'), []))
test('"calamina roja" no trae la transparente', () =>
  assert.ok(!names('calamina roja').some((n) => n.includes('transparente'))))

// ── Para el asistente ───────────────────────────────────────────────────────
test('findSimilar ofrece el que ya existe antes de crear uno nuevo', () => {
  assert.equal(findSimilar('Pala Trooper', '5 palas trooper', CATALOG)[0]?.name, 'pala truper')
  assert.equal(findSimilar('Clavo 2 pulgadas', 'clavos de 2 pulgadas', CATALOG)[0]?.name, 'Clavo de 2"')
})
test('findRelated para consultar precios', () => {
  const r = findRelated('¿A cuánto está el clavo?', CATALOG).map((p) => p.name)
  assert.ok(r.includes('Clavo de 2"') && r.includes('Clavo de Cemento'), r.join(' · '))
  assert.ok(!r.some((n) => n.startsWith('Cable')), r.join(' · '))
})
test('wordHints avisa a la IA de palabras parecidas', () => {
  const h = wordHints('justo llegó 5 palas trooper y 3 calamnas rojas', CATALOG)
  assert.ok(h.some((x) => x.said === 'trooper' && x.word === 'truper'), JSON.stringify(h))
  assert.ok(h.some((x) => x.said === 'calamna' && x.word === 'calamina'), JSON.stringify(h))
  assert.ok(!h.some((x) => x.said === 'llego' || x.said === 'justo'), JSON.stringify(h))
})

// ── Piezas sueltas ──────────────────────────────────────────────────────────
test('singular', () => {
  const cases: Array<[string, string]> = [
    ['palas', 'pala'], ['rieles', 'riel'], ['luces', 'luz'], ['llaves', 'llave'],
    ['colores', 'color'], ['tubos', 'tubo'], ['tapones', 'tapon'], ['gas', 'gas'], ['20s', '20s'],
  ]
  for (const [a, b] of cases) assert.equal(singular(a), b, a)
})
test('clave de sonido', () => {
  assert.equal(phoneticKey('trooper'), phoneticKey('truper'))
  assert.equal(phoneticKey('cerveza'), phoneticKey('serbesa'))
  assert.equal(phoneticKey('llave'), phoneticKey('yabe'))
  assert.equal(phoneticKey('hacha'), phoneticKey('acha'))
  assert.equal(phoneticKey('kerosene'), phoneticKey('querosene'))
})
test('medidas distintas nunca se parecen', () => {
  assert.equal(wordSimilarity('2', '3'), 0)
  assert.equal(wordSimilarity('1/2', '3/4'), 0)
})
test('distancia de edición', () => {
  assert.equal(editDistance('calamna', 'calamina'), 1)
  assert.equal(editDistance('pla', 'pal'), 1)
})
test('normaliza pulgadas, metros y kilos', () => {
  assert.deepEqual(tokens('Clavos de 2"'), tokens('clavo 2 pulgadas'))
  assert.deepEqual(tokens('Calamina 1,80m'), tokens('calamina 1.8 metros'))
  assert.deepEqual(tokens('Cemento 50kg'), tokens('cemento 50 kilos'))
})
test('la cantidad al inicio no se confunde con la medida', () => {
  assert.equal(first('1 kilo de clavo de 2 pulgadas'), 'Clavo de 2"')
  assert.equal(first('3 calaminas rojas de 3.60'), 'Calamina roja JR 3.60m')
  assert.equal(first('dos pulgadas clavo'), 'Clavo de 2"')
})
test('medidas dichas con palabras', () => {
  assert.equal(first('tubo de agua de media pulgada'), 'Tubo de agua 1/2')
  assert.equal(first('fierro de tres octavos'), 'Fierro 3/8')
  assert.equal(first('tachuela tres cuartos'), 'Tachuela 3/4')
  assert.deepEqual(tokens('un clavo'), ['clavo'])
})
