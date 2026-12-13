/**
 * Pruebas del asistente por chat (Telegram/WhatsApp): qué pregunta, qué
 * botones muestra y qué manda a guardar. Nunca debe quedar listo para guardar
 * si falta algo, y lo elegido con un botón no se vuelve a preguntar.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, parseAiResult, type AiResult, type CatalogProduct } from '../assistant'
import {
  answerAwaiting,
  applyButton,
  buildPayload,
  emptyState,
  evaluate,
  isNo,
  isYes,
  loadProposal,
  parseNumberAnswer,
  replyFor,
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
  product(1, 'pala tramontina', 45),
  product(2, 'pala truper', 40),
  product(3, 'Calamina roja JR 1.80', 30),
  product(4, 'Calamina roja JR 3.60m', 55),
  product(5, 'Cemento Portland 50kg', 38, 20, 'BOLSA'),
  product(6, 'Clavo de cemento', 0.3, 500),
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

const item = (o: Record<string, unknown>) => ({
  producto: null,
  presentacion: null,
  candidatos: [],
  costoUnitario: null,
  precioUnitario: null,
  precioTotal: null,
  nuevoNombre: null,
  nuevaUnidad: null,
  empaque: null,
  ...o,
})

const venta = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  tipo: 'VENTA',
  items,
  metodoPago: null,
  cliente: null,
  proveedor: null,
  motivo: null,
  ...extra,
})

test('reconoce sí y no escritos de varias formas', () => {
  for (const t of ['sí', 'si', 'Sí.', 'ok', 'dale', 'guárdalo', 'Guardalo', 'listo 👍']) assert.ok(isYes(t), t)
  for (const t of ['no', 'Cancela', 'cancelar', 'olvídalo', 'nooo']) assert.ok(isNo(t), t)
  assert.ok(!isYes('si llegaron 5 palas'))
  assert.ok(!isNo('no hay cemento'))
})

test('un número suelto se entiende como respuesta', () => {
  assert.equal(parseNumberAnswer('12'), 12)
  assert.equal(parseNumberAnswer('trae 12'), 12)
  assert.equal(parseNumberAnswer('S/ 3,50'), 3.5)
  assert.equal(parseNumberAnswer('a 4 soles'), 4)
  assert.equal(parseNumberAnswer('vendí 2 palas a 40'), null)
  assert.equal(parseNumberAnswer('nada'), null)
})

test('venta clara: muestra resumen con total y botones Guardar/Cancelar', () => {
  const s = emptyState()
  loadProposal(s, buildProposal(ai({ movimientos: [venta([item({ dicho: '2 palas truper', producto: 2, cantidad: 2 })])] }), CATALOG, false), false)
  const ev = evaluate(s, false)
  assert.ok(ev.ready)
  const reply = replyFor(s, false)
  assert.match(reply.text, /pala truper/)
  assert.match(reply.text, /Total: S\/ 80\.00/)
  assert.deepEqual(reply.buttons?.[0].map((b) => b.data), ['g', 'x'])
  const payload = buildPayload(s)
  assert.equal(payload.movements?.[0].type, 'VENTA')
  assert.equal(payload.movements?.[0].items[0].productId, 'p2')
  assert.equal(payload.movements?.[0].items[0].qty, 2)
  assert.equal(payload.movements?.[0].items[0].unitPrice, null)
})

test('producto ambiguo: pregunta con botones y al elegir queda listo', () => {
  const s = emptyState()
  loadProposal(
    s,
    buildProposal(ai({ movimientos: [venta([item({ dicho: 'una calamina roja', cantidad: 1, candidatos: [3, 4] })])] }), CATALOG, false),
    false
  )
  const ev = evaluate(s, false)
  assert.ok(!ev.ready)
  const choice = ev.buttons.flat().find((b) => /^\d+\. Calamina roja JR 3\.60m/.test(b.label))
  assert.ok(choice, JSON.stringify(ev.buttons))
  assert.ok(applyButton(s, choice.data))
  assert.ok(evaluate(s, false).ready)
  assert.equal(buildPayload(s).movements?.[0].items[0].productId, 'p4')
  // Si la IA rehace la propuesta, recuerda lo elegido
  loadProposal(
    s,
    buildProposal(ai({ movimientos: [venta([item({ dicho: 'una calamina roja', cantidad: 2, candidatos: [3, 4] })])] }), CATALOG, false),
    false
  )
  assert.ok(evaluate(s, false).ready)
  assert.equal(buildPayload(s).movements?.[0].items[0].qty, 2)
})

test('empaque sin dato: pregunta cuánto trae y convierte a la unidad base', () => {
  const s = emptyState()
  loadProposal(
    s,
    buildProposal(
      ai({
        movimientos: [
          {
            tipo: 'ENTRADA',
            items: [item({ dicho: '2 cajas de clavo de cemento', producto: 6, cantidad: 2, empaque: 'caja', costoUnitario: 30 })],
            metodoPago: null,
            cliente: null,
            proveedor: null,
            motivo: null,
          },
        ],
      }),
      CATALOG,
      true
    ),
    true
  )
  const ev = evaluate(s, true)
  assert.ok(!ev.ready)
  assert.equal(ev.awaiting?.kind, 'pack')
  replyFor(s, true) // deja la pregunta pendiente en el estado
  assert.ok(answerAwaiting(s, '100'))
  assert.ok(evaluate(s, true).ready)
  const it = buildPayload(s).movements?.[0].items[0]
  assert.equal(it?.qty, 200)
  assert.equal(it?.unitCost, 0.3)
})

test('un cajero no puede registrar salidas: se avisa y se dejan fuera', () => {
  const s = emptyState()
  const warnings = loadProposal(
    s,
    buildProposal(
      ai({
        movimientos: [
          { tipo: 'SALIDA', items: [item({ dicho: 'una pala truper', producto: 2, cantidad: 1 })], metodoPago: null, cliente: null, proveedor: null, motivo: 'se rompió' },
        ],
      }),
      CATALOG,
      false
    ),
    false
  )
  assert.equal(warnings.length, 1)
  assert.ok(!evaluate(s, false).hasContent)
})

test('no deja guardar si no alcanza el stock', () => {
  const s = emptyState()
  loadProposal(s, buildProposal(ai({ movimientos: [venta([item({ dicho: '50 palas truper', producto: 2, cantidad: 50 })])] }), CATALOG, false), false)
  const ev = evaluate(s, false)
  assert.ok(!ev.ready)
  assert.match(ev.question ?? '', /No alcanza el stock/)
})

test('producto nuevo sin precio: lo pregunta y lo usa al guardar', () => {
  const s = emptyState()
  loadProposal(
    s,
    buildProposal(
      ai({
        movimientos: [
          {
            tipo: 'ENTRADA',
            items: [item({ dicho: '3 brochas de 2 pulgadas', cantidad: 3, nuevoNombre: 'Brocha 2"', nuevaUnidad: 'UNIDAD' })],
            metodoPago: null,
            cliente: null,
            proveedor: null,
            motivo: null,
          },
        ],
      }),
      CATALOG,
      false
    ),
    false
  )
  assert.ok(!evaluate(s, false).ready)
  replyFor(s, false)
  assert.equal(s.awaiting?.kind, 'price')
  assert.ok(answerAwaiting(s, '8.50'))
  assert.ok(evaluate(s, false).ready)
  const it = buildPayload(s).movements?.[0].items[0]
  assert.equal(it?.newProduct?.price, 8.5)
})

test('consulta de precios sin nada que guardar: responde sin botones', () => {
  const s = emptyState()
  loadProposal(s, buildProposal(ai({ consultas: ['pala'] }), CATALOG, false), false)
  const reply = replyFor(s, false)
  assert.equal(reply.buttons, undefined)
  assert.match(reply.text, /pala truper/)
})

test('botones viejos no rompen nada', () => {
  const s = emptyState()
  assert.equal(applyButton(s, 'c:i0_0:1'), false)
  loadProposal(s, buildProposal(ai({ movimientos: [venta([item({ dicho: '2 palas truper', producto: 2, cantidad: 2 })])] }), CATALOG, false), false)
  assert.equal(applyButton(s, 'c:i9_9:0'), false)
  assert.ok(evaluate(s, false).ready)
})
