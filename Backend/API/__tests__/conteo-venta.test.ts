/**
 * Conteo y venta en el mismo mensaje, el aviso "No alcanza" con sus botones,
 * lo que quedó sin guardar al cancelar y el plural de las unidades.
 * Incluye la conversación de Telegram del 16/12/2026 tal cual.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, parseAiResult, type AiResult, type CatalogProduct } from '../assistant'
import {
  answerAwaiting,
  applyButton,
  buildPayload,
  dropProposal,
  emptyState,
  evaluate,
  historyForAi,
  loadProposal,
  rememberDropped,
  replyFor,
  type ChatState,
} from '../chat-flow'
import { unitName } from '../catalog-report'

const product = (n: number, name: string, price: number, stock: number, unit = 'UNIDAD'): CatalogProduct => ({
  id: `p${n}`,
  sku: `S${n}`,
  name,
  unit,
  basePrice: price,
  stock,
  lastCostBase: null,
  presentations: [{ id: null, name: unit, unit, factor: 1, price, override: false, isDefault: true }],
})

// Como en la tienda esa mañana: el sistema decía 7 tablas
const CATALOG = [product(1, 'Tabla 1x0.20', 12, 7), product(2, 'Cinta 2x2', 1.4, 120)]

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
const ai = (raw: Record<string, unknown>): AiResult => {
  const r = parseAiResult({ ...empty, ...raw })
  assert.ok(r)
  return r
}
const sale = (cantidad: number, producto = 1) => ({
  tipo: 'VENTA',
  metodoPago: null,
  items: [{ dicho: 'tablas', producto, presentacion: null, cantidad, candidatos: [] }],
})
const count = (cantidad: number, despues = false, producto = 1) => ({ dicho: 'tablas', producto, presentacion: null, cantidad, despues })

function load(raw: Record<string, unknown>, isAdmin = true, s: ChatState = emptyState()) {
  loadProposal(s, buildProposal(ai(raw), CATALOG, isAdmin, ''), isAdmin)
  return s
}

test('conversación del 16/12: "Vendí 10 tablas" y "tengo 24": cuenta 24 primero y quedan 14', () => {
  const s = load({ movimientos: [sale(10)], conteos: [count(24)] })
  const ev = evaluate(s, true)
  assert.equal(ev.ready, true, 'ya no dice que no alcanza con los 7 de antes')
  const text = replyFor(s, true).text
  assert.match(text, /10 unidades de Tabla 1x0\.20 .*\(quedan 14\)/)
  assert.match(text, /Conteo de Tabla 1x0\.20: había 24 unidades antes de lo de arriba \(el sistema decía 7\)/)
  assert.doesNotMatch(text, /No alcanza/)
  const payload = buildPayload(s)
  assert.deepEqual(payload.counts, [{ productId: 'p1', presentationId: null, qty: 24 }])
  assert.equal(payload.movements?.[0]?.forceStock, false)
})

test('"vendí 10, quedan 14": el conteo es de después y se guarda como 24 antes de la venta', () => {
  const s = load({ movimientos: [sale(10)], conteos: [count(14, true)] })
  assert.equal(evaluate(s, true).ready, true)
  const text = replyFor(s, true).text
  assert.match(text, /\(quedan 14\)/)
  assert.match(text, /quedan 14 unidades después de lo de arriba, o sea había 24 \(el sistema decía 7\)/)
  assert.deepEqual(buildPayload(s).counts, [{ productId: 'p1', presentationId: null, qty: 24 }])
})

test('un conteo solo, sin venta del mismo producto, se muestra como antes', () => {
  const s = load({ conteos: [count(30, false, 2)] })
  assert.match(replyFor(s, true).text, /Conteo de Cinta 2x2: hay 30 unidades \(el sistema decía 120\)/)
})

test('"No alcanza": el administrador ve Contar el stock, Vender igual y Cancelar', () => {
  const s = load({ movimientos: [sale(10)] })
  const r = replyFor(s, true)
  assert.match(r.text, /No alcanza el stock de Tabla 1x0\.20: hay 7 unidades\./)
  const labels = (r.buttons ?? []).flat().map((b) => b.label)
  assert.ok(labels.includes('🔢 Contar el stock'))
  assert.ok(labels.includes('Vender igual'))
  assert.ok(labels.some((l) => /Cancelar/.test(l)))
})

test('"No alcanza" para un cajero: sin botones de stock, le dice que pida a un administrador', () => {
  const s = load({ movimientos: [sale(10)] }, false)
  const r = replyFor(s, false)
  assert.match(r.text, /pídele a un administrador que cuente el stock/)
  const labels = (r.buttons ?? []).flat().map((b) => b.label)
  assert.ok(!labels.includes('Vender igual'))
  assert.ok(!labels.includes('🔢 Contar el stock'))
})

test('Contar el stock: pregunta cuántos hay, se responde con el número y queda lista la venta', () => {
  const s = load({ movimientos: [sale(10)] })
  const contar = (replyFor(s, true).buttons ?? []).flat().find((b) => b.label === '🔢 Contar el stock')!
  assert.ok(applyButton(s, contar.data))
  const ask = replyFor(s, true)
  assert.match(ask.text, /¿Cuántos hay de Tabla 1x0\.20 ahora, antes de esta venta\?/)
  assert.ok(answerAwaiting(s, '24'))
  assert.equal(evaluate(s, true).ready, true)
  assert.match(replyFor(s, true).text, /\(quedan 14\)/)
  assert.deepEqual(buildPayload(s).counts, [{ productId: 'p1', presentationId: null, qty: 24 }])
})

test('Vender igual: la venta queda lista y se manda para guardar aunque no alcance', () => {
  const s = load({ movimientos: [sale(10)] })
  const vender = (replyFor(s, true).buttons ?? []).flat().find((b) => b.label === 'Vender igual')!
  assert.ok(applyButton(s, vender.data))
  assert.equal(evaluate(s, true).ready, true)
  assert.match(replyFor(s, true).text, /se vende aunque el stock no alcance/)
  assert.equal(buildPayload(s).movements?.[0]?.forceStock, true)
})

test('Vender igual no sirve en una llegada ni con botones inventados', () => {
  const s = load({ movimientos: [sale(10)] })
  assert.equal(applyButton(s, 'v:no-existe'), false)
  assert.equal(applyButton(s, 'h:no-existe'), false)
})

test('al cancelar se recuerda lo que quedó sin guardar y la IA lo ve para "ahora sí haz la venta"', () => {
  const now = Date.now()
  const s = load({ movimientos: [sale(10)], conteos: [count(24)] })
  rememberDropped(s, true, now)
  dropProposal(s)
  assert.equal(s.proposal, null)
  const h = historyForAi(s, now + 5 * 60_000)
  const last = h[h.length - 1]
  assert.equal(last.role, 'assistant')
  assert.match(last.content, /quedó sin guardar/)
  assert.match(last.content, /10 unidades de Tabla 1x0\.20/)
  // A los 15 minutos ya no se recuerda
  assert.ok(!historyForAi(s, now + 16 * 60_000).some((t) => /quedó sin guardar/.test(t.content)))
  assert.equal(s.dropped, undefined)
})

test('cancelar sin nada pendiente no recuerda nada', () => {
  const s = emptyState()
  rememberDropped(s, true)
  assert.equal(s.dropped, undefined)
})

test('plural de unidades en una sola función', () => {
  assert.equal(unitName('UNIDAD', 10), 'unidades')
  assert.equal(unitName('UNIDAD', 1), 'unidad')
  assert.equal(unitName('BOLSA', 4), 'bolsas')
  assert.equal(unitName('KILO', 2.5), 'kilos')
  assert.equal(unitName('Galón', 3), 'galones')
  assert.equal(unitName('Caja x 12', 2), 'cajas x 12')
  assert.equal(unitName('Rollo', 0), 'rollos')
})
