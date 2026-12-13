/**
 * Cambio de precio dictado: "Modifique el precio de la pala trupe, 34.97 creo que
 * se movieron los decimales y en sí está 35." Debe ir directo a la pala truper.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, parseAiResult, pickByCurrentPrice, type AiResult, type CatalogProduct } from '../assistant'
import { findSiblings } from '../assistant-match'
import { emptyState, loadProposal, replyFor } from '../chat-flow'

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
  product(1, 'pala truper', 34.97),
  product(2, 'pala tramontina', 33),
  product(3, 'Canaleta 3m', 35),
  product(4, 'Cemento Portland 50kg', 38),
]
const TRUPER = CATALOG[0]
const TRAMONTINA = CATALOG[1]
const DICHO = 'Modifique el precio de la pala trupe, 34.97 creo que se movieron los decimales y en sí está 35.'

const empty = {
  intencion: 'ACCION',
  respuesta: null,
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
function ai(raw: Record<string, unknown>): AiResult {
  const r = parseAiResult({ ...empty, ...raw })
  assert.ok(r)
  return r
}
const precio = (dicho: string, producto: number | null, valor: number) =>
  ai({ cambiosPrecio: [{ dicho, producto, presentacion: null, modo: 'FIJO', valor }] })

test('"trupe" cuenta como truper: la pala tramontina no es un parecido', () => {
  assert.deepEqual(findSiblings(TRUPER, 'pala trupe', CATALOG), [])
  assert.deepEqual(findSiblings(TRUPER, 'la pala', CATALOG), [TRAMONTINA])
})

test('el precio actual dicho elige al único que lo tiene; el precio nuevo no cuenta', () => {
  assert.equal(pickByCurrentPrice([TRUPER, TRAMONTINA], DICHO, [35]), TRUPER)
  assert.equal(pickByCurrentPrice([TRUPER, TRAMONTINA], 'ponle 33 a la pala', [33]), null)
  assert.equal(pickByCurrentPrice([TRUPER, TRAMONTINA], 'la pala 34,97', []), TRUPER)
})

test('caso real: la IA puso la frase entera y no eligió producto → va directo a la pala truper', () => {
  const p = buildProposal(precio(DICHO, null, 35), CATALOG, true, DICHO)
  assert.equal(p.priceChanges.length, 1)
  assert.equal(p.priceChanges[0].product?.id, TRUPER.id)
  assert.equal(p.priceChanges[0].oldPrice, 34.97)
  assert.equal(p.priceChanges[0].newPrice, 35)
})

test('la IA eligió truper pero solo dijo "pala": el precio 34.97 lo confirma sin preguntar', () => {
  const p = buildProposal(precio('pala', 1, 35), CATALOG, true, 'la pala de 34.97 ponle 35')
  assert.equal(p.priceChanges[0].product?.id, TRUPER.id)
})

test('si solo dice "pala" sin precio actual, pregunta cuál', () => {
  const p = buildProposal(precio('pala', 1, 36), CATALOG, true, 'a la pala ponle 36')
  assert.equal(p.priceChanges[0].product, null)
  assert.deepEqual(
    p.priceChanges[0].candidates.map((c) => c.id),
    [TRUPER.id, TRAMONTINA.id]
  )
})

test('el mensaje sale corto y al grano', () => {
  const s = emptyState()
  loadProposal(s, buildProposal(precio('pala trupe', null, 35), CATALOG, true, DICHO), true)
  const reply = replyFor(s, true)
  assert.equal(reply.text, '💲 pala truper: S/ 34.97 → S/ 35.00\n\n¿Lo guardo?')
  assert.equal(reply.buttons?.[0]?.[0]?.data, 'g')
})

test('cuando sí pregunta, los botones muestran el precio actual de cada uno', () => {
  const s = emptyState()
  loadProposal(s, buildProposal(precio('pala', 1, 36), CATALOG, true, 'a la pala ponle 36'), true)
  const reply = replyFor(s, true)
  assert.match(reply.text, /¿A cuál le cambio el precio\?$/)
  assert.equal(reply.buttons?.[0]?.[0]?.label, '1. pala truper · S/ 34.97', 'con el mismo número que su fila en la tabla')
})
