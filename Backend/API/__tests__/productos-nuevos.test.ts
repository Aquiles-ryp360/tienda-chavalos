/**
 * Crear productos desde el chat: precio y stock en una sola pregunta, el
 * conteo que dice "hay 26" va al producto nuevo, parecidos solo por nombre,
 * y lo que no está en el catálogo se puede crear o dejar fuera avisando.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, parseAiResult, type AiResult, type CatalogProduct } from '../assistant'
import { findSimilar } from '../assistant-match'
import {
  answerAwaiting,
  applyButton,
  buildPayload,
  emptyState,
  evaluate,
  loadProposal,
  nameFromSaid,
  parseNewInfo,
  replyFor,
  savedText,
} from '../chat-flow'

const product = (n: number, name: string, price: number, stock = 10, unit = 'UNIDAD'): CatalogProduct => ({
  id: `p${n}`,
  sku: `S${n}`,
  name,
  unit,
  basePrice: price,
  stock,
  lastCostBase: null,
  presentations: [{ id: null, name: unit, unit, factor: 1, price, override: false, isDefault: true }],
})

const CATALOG = [
  product(1, 'Clavo de 2"', 0.1, 500),
  product(2, 'Tubo PVC 2" plastisur', 12),
  product(3, 'Colchon Cebra 5", 2 Plazas', 300),
  product(4, 'Codo de 4"', 9),
  product(5, 'Alambre galvanizado', 15, 20, 'KILO'),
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

function ai(raw: Record<string, unknown>): AiResult {
  const r = parseAiResult({ ...empty, ...raw })
  assert.ok(r)
  return r
}

const load = (raw: Record<string, unknown>) => {
  const s = emptyState()
  loadProposal(s, buildProposal(ai(raw), CATALOG, false), false)
  return s
}

const codo = (o: Record<string, unknown> = {}) => ({
  dicho: 'codo de 2 pulgadas',
  nombre: 'Codo de 2"',
  unidad: 'UNIDAD',
  precio: 6,
  stock: null,
  ...o,
})

test('parecidos: comparan el nombre, no la medida', () => {

  const names = findSimilar('Codo de 2"', 'codo de 2 pulgadas', CATALOG).map((p) => p.name)
  assert.ok(!names.includes('Clavo de 2"'))
  assert.ok(!names.some((n) => n.startsWith('Colchon')))
  assert.ok(!names.some((n) => n.startsWith('Tubo')))
  assert.deepEqual(findSimilar('Alambre de púas', 'alambre de púas', CATALOG).map((p) => p.name), ['Alambre galvanizado'])
})

test('producto nuevo con precio y stock: listo para guardar con una sola confirmación', () => {
  const s = load({ productosNuevos: [codo({ stock: 26 })] })
  const ev = evaluate(s, false)
  assert.ok(ev.ready)
  const reply = replyFor(s, false)
  assert.match(reply.text, /🆕 Producto nuevo: Codo de 2" \(unidad, S\/ 6\.00, hay 26\)/)
  assert.equal(reply.text.match(/🆕/g)?.length, 1)
  assert.doesNotMatch(reply.text, /parecid/i)
  assert.match(reply.text, /¿Lo guardo\?$/)
  assert.deepEqual(buildPayload(s).newProducts, [{ name: 'Codo de 2"', unit: 'UNIDAD', price: 6, stock: 26 }])
})

test('"hay 26" que la IA puso como conteo va al stock del producto nuevo', () => {
  const s = load({
    productosNuevos: [codo()],
    conteos: [{ producto: null, cantidad: 26, dicho: 'codo de 2 pulgadas' }],
  })
  assert.ok(evaluate(s, false).ready)
  const reply = replyFor(s, false)
  assert.doesNotMatch(reply.text, /Qué producto contaste/)
  assert.equal(buildPayload(s).newProducts?.[0].stock, 26)
  assert.equal(buildPayload(s).counts?.length, 0)
})

test('si falta precio y stock, los pregunta juntos una sola vez', () => {
  const s = load({ productosNuevos: [codo({ precio: null })] })
  const ev = evaluate(s, false)
  assert.ok(!ev.ready)
  assert.match(ev.question!, /a cuánto se vende .* y cuántos hay/)
  assert.deepEqual(ev.awaiting, { kind: 'newinfo', key: 'np0' })
  assert.ok(ev.buttons.flat().some((b) => b.data === 't:np0'))
  replyFor(s, false)
  assert.ok(answerAwaiting(s, '6 soles, hay 26'))
  const after = evaluate(s, false)
  assert.ok(after.ready)
  assert.deepEqual(buildPayload(s).newProducts, [{ name: 'Codo de 2"', unit: 'UNIDAD', price: 6, stock: 26 }])
})

test('si solo falta el stock, pregunta solo eso y "Todavía no hay" pone 0', () => {
  const s = load({ productosNuevos: [codo()] })
  const ev = evaluate(s, false)
  assert.match(ev.question!, /¿Cuántos hay ahora de Codo de 2"\?/)
  assert.ok(applyButton(s, 't:np0'))
  assert.ok(evaluate(s, false).ready)
  assert.equal(buildPayload(s).newProducts?.[0].stock, 0)
})

test('respuesta a medias: guarda lo que dijo y pregunta lo que falta', () => {
  const s = load({ productosNuevos: [codo({ precio: null })] })
  replyFor(s, false)
  assert.ok(answerAwaiting(s, 'a 6 soles'))
  const ev = evaluate(s, false)
  assert.match(ev.question!, /¿Cuántos hay ahora/)
  replyFor(s, false)
  assert.ok(answerAwaiting(s, '26'))
  assert.ok(evaluate(s, false).ready)
})

test('lee precio y stock en respuestas cortas', () => {
  const both = { price: true, stock: true }
  assert.deepEqual(parseNewInfo('6 soles, hay 26', both), { price: 6, stock: 26 })
  assert.deepEqual(parseNewInfo('S/ 6 y 26 unidades', both), { price: 6, stock: 26 })
  assert.deepEqual(parseNewInfo('a 6, tengo 26', both), { price: 6, stock: 26 })
  assert.deepEqual(parseNewInfo('6 y 26', both), { price: 6, stock: 26 })
  assert.deepEqual(parseNewInfo('a 2.50 y todavía no hay', both), { price: 2.5, stock: 0 })
  assert.deepEqual(parseNewInfo('26', { price: false, stock: true }), { stock: 26 })
  assert.deepEqual(parseNewInfo('6', { price: true, stock: false }), { price: 6 })
  assert.deepEqual(parseNewInfo('no sé', both), {})
})

test('producto que no existe en una venta: se puede crear con un botón', () => {
  const s = load({
    movimientos: [
      {
        tipo: 'VENTA',
        items: [
          { dicho: 'codos de 2', producto: null, cantidad: 2, candidatos: [] },
          { dicho: 'un kilo de alambre', producto: 5, cantidad: 1, candidatos: [] },
        ],
        metodoPago: null,
        cliente: null,
        proveedor: null,
        motivo: null,
      },
    ],
  })
  const ev = evaluate(s, false)
  const data = ev.buttons.flat().map((b) => b.data)
  const key = data.find((d) => d.startsWith('n:'))!
  assert.ok(key, 'falta el botón Crear producto')
  assert.ok(data.some((d) => d.startsWith('s:')))
  assert.ok(applyButton(s, key))
  const next = evaluate(s, false)
  assert.match(next.question!, /¿A cuánto se vende Codo de 2/)
  replyFor(s, false)
  assert.ok(answerAwaiting(s, '6'))
  assert.ok(evaluate(s, false).ready)
  const items = buildPayload(s).movements?.[0].items ?? []
  assert.equal(items.length, 2)
  assert.deepEqual((items[0] as { newProduct?: unknown }).newProduct, { name: 'Codo de 2', unit: 'UNIDAD', price: 6 })
})

test('"Seguir sin eso" avisa lo que queda fuera, antes y al guardar', () => {
  const s = load({
    movimientos: [
      {
        tipo: 'VENTA',
        items: [
          { dicho: 'codos de 2', producto: null, cantidad: 2, candidatos: [] },
          { dicho: 'un kilo de alambre', producto: 5, cantidad: 1, candidatos: [] },
        ],
        metodoPago: null,
        cliente: null,
        proveedor: null,
        motivo: null,
      },
    ],
  })
  const skip = evaluate(s, false).buttons.flat().find((b) => b.data.startsWith('s:'))!
  assert.ok(applyButton(s, skip.data))
  assert.ok(evaluate(s, false).ready)
  assert.match(replyFor(s, false).text, /➖ Queda fuera: “codos de 2”/)
  const text = savedText({ movements: [{ type: 'VENTA', number: 'VTA-1', total: 15 }], skipped: s.proposal!.skipped })
  assert.match(text, /➖ No se guardó: “codos de 2”/)
})

test('nombre del producto desde lo que dijo', () => {
  assert.equal(nameFromSaid('codos de 2'), 'Codo de 2')
  assert.equal(nameFromSaid('focos led'), 'Foco led')
  assert.equal(nameFromSaid('cemento'), 'Cemento')
})
