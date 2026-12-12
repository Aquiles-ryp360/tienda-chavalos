/**
 * Pruebas de cómo el asistente arma lo que muestra para confirmar cuando la IA
 * no identifica un producto o devuelve datos fuera de formato.
 * Nunca debe fallar todo el mensaje por un solo dato: se pregunta.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, hintsForPrompt, parseAiResult, type CatalogProduct } from '../assistant'

const product = (n: number, name: string, price: number): CatalogProduct => ({
  id: `p${n}`,
  sku: `S${n}`,
  name,
  unit: 'UNIDAD',
  basePrice: price,
  stock: 10,
  lastCostBase: null,
  presentations: [{ id: null, name: 'UNIDAD', unit: 'UNIDAD', factor: 1, price, override: false, isDefault: true }],
})

const CATALOG = [
  product(1, 'pala tramontina', 45),
  product(2, 'pala truper', 40),
  product(3, 'Calamina roja JR 1.80', 30),
  product(4, 'Calamina roja JR 3.60m', 55),
  product(5, 'Cemento Portland 50kg', 38),
]

const empty = {
  movimientos: [],
  cambiosPrecio: [],
  presentacionesNuevas: [],
  conteos: [],
  productosNuevos: [],
  desactivar: [],
  consultas: [],
  observaciones: [],
  pregunta: null,
}

test('un cambio de precio sin producto no rompe la respuesta y ofrece parecidos', () => {
  const ai = parseAiResult({
    ...empty,
    cambiosPrecio: [{ dicho: 'la pala trooper', producto: null, presentacion: null, modo: 'MONTO', valor: 3 }],
  })
  assert.ok(ai)
  const p = buildProposal(ai, CATALOG, true)
  assert.equal(p.priceChanges.length, 1)
  assert.equal(p.priceChanges[0].product, null)
  assert.equal(p.priceChanges[0].candidates[0]?.name, 'pala truper')
})

test('datos fuera de formato se toleran: se guarda lo que sí se entendió', () => {
  const ai = parseAiResult({
    movimientos: [
      {
        tipo: 'ENTRADA',
        items: [
          { dicho: '5 palas trooper', producto: 'no sé', cantidad: 5 }, // producto mal y faltan campos
          { dicho: 'cemento', producto: 5, presentacion: null, cantidad: 2, candidatos: [] },
          { cantidad: 3 }, // sin "dicho": se descarta solo este
        ],
      },
      { tipo: 'OTRA COSA', items: [] },
    ],
    conteos: [{ producto: null, cantidad: 12, dicho: 'calaminas rojas' }],
    pregunta: 7, // no es texto
  })
  assert.ok(ai)
  assert.equal(ai.movimientos.length, 1)
  assert.equal(ai.movimientos[0].items.length, 2)
  assert.equal(ai.movimientos[0].items[0].producto, null)
  assert.equal(ai.pregunta, null)
  const p = buildProposal(ai, CATALOG, true)
  // La pala sin identificar se ofrece con su parecido en vez de crear una nueva
  assert.equal(p.movements[0].items[0].status, 'elegir')
  assert.equal(p.movements[0].items[0].candidates[0]?.name, 'pala truper')
  assert.equal(p.movements[0].items[1].status, 'ok')
  // El conteo sin producto se pregunta ofreciendo las calaminas
  assert.ok(p.question?.includes('Calamina roja JR 1.80'), p.question ?? '')
})

test('quitar un producto sin identificar pregunta cuál, no quita nada', () => {
  const ai = parseAiResult({ ...empty, desactivar: [{ dicho: 'el cemento portlan', producto: null }] })
  assert.ok(ai)
  const p = buildProposal(ai, CATALOG, true)
  assert.equal(p.deactivations.length, 0)
  assert.ok(p.question?.includes('Cemento Portland 50kg'), p.question ?? '')
})

test('la respuesta que no es un objeto sí se rechaza', () => {
  assert.equal(parseAiResult(null), null)
  assert.equal(parseAiResult('hola'), null)
})

test('pistas para la IA con palabras parecidas del catálogo', () => {
  const h = hintsForPrompt('justo llegó 5 palas trooper', CATALOG) ?? ''
  assert.ok(h.includes('"trooper" se parece a "truper"'), h)
  assert.ok(h.includes('#2'), h)
  assert.equal(hintsForPrompt('llegó 5 palas truper', CATALOG), null)
})
