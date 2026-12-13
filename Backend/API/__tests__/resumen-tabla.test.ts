/**
 * El resumen antes de Guardar (ventas, llegadas, salidas) va como tabla en
 * Telegram cuando la IA lo elige o hay varios productos; con uno solo, en línea.
 * La boleta del bot sale siempre en A4, salvo que pidan ticket.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, parseAiResult, type AiResult, type CatalogProduct } from '../assistant'
import { emptyState, loadProposal, replyFor, richToHtml, summaryText } from '../chat-flow'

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

const CATALOG = [product(1, 'Cemento Portland 50kg', 38, 48, 'BOLSA'), product(2, 'Cinta 2x2', 1.4, 120), product(3, 'Pala truper', 35, 13)]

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
const item = (producto: number, cantidad: number, extra: Record<string, unknown> = {}) => ({
  dicho: CATALOG[producto - 1].name,
  producto,
  presentacion: null,
  cantidad,
  candidatos: [],
  ...extra,
})
const move = (tipo: string, items: unknown[], extra: Record<string, unknown> = {}) => ({ tipo, items, metodoPago: null, ...extra })

function reply(raw: Record<string, unknown>, text = '') {
  const s = emptyState()
  loadProposal(s, buildProposal(ai(raw), CATALOG, true, text), true)
  return { s, r: replyFor(s, true) }
}

test('venta con 2 productos: tabla con cantidad, precio, total y lo que queda', () => {
  const { s, r } = reply({ movimientos: [move('VENTA', [item(1, 4), item(2, 10)])] })
  assert.ok(r.rich, 'manda la versión con tabla')
  assert.match(r.rich!, /\| Producto \| Cant\. \| S\/ c\/u \| S\/ total \| Quedan \|/)
  assert.match(r.rich!, /\| Cemento Portland 50kg \| 4 bolsa \| 38\.00 \| 152\.00 \| 44 \|/)
  assert.match(r.rich!, /\*\*Total: S\/ 166\.00\*\*/)
  // El texto de siempre no cambia (para la web y por si Telegram no dibuja la tabla)
  assert.match(r.text, /• 4 bolsa de Cemento Portland 50kg × S\/ 38\.00 = S\/ 152\.00 \(quedan 44\)/)
  assert.equal(summaryText(s, s.proposal!).includes('|'), false)
  assert.deepEqual(r.buttons?.[0].map((b) => b.data), ['g', 'x'])
})

test('llegada de mercadería con 2 productos: tabla con costo y cuánto habrá', () => {
  const { r } = reply({
    movimientos: [move('ENTRADA', [item(1, 20, { costoUnitario: 31 }), item(3, 5)], { proveedor: 'Yura' })],
  })
  assert.match(r.rich!, /\*\*📥 Llegó mercadería de Yura\*\*/)
  assert.match(r.rich!, /\| Producto \| Cant\. \| Costo S\/ \| Habrá \|/)
  assert.match(r.rich!, /\| Cemento Portland 50kg \| 20 bolsa \| 31\.00 \| 68 \|/)
  assert.match(r.rich!, /\| Pala truper \| 5 und \|  \| 18 \|/)
})

test('un solo producto va en línea, salvo que la IA pida tabla', () => {
  assert.equal(reply({ movimientos: [move('VENTA', [item(3, 1)])] }).r.rich, undefined)
  assert.ok(reply({ movimientos: [move('VENTA', [item(3, 1)])], tabla: true }).r.rich)
  assert.equal(reply({ movimientos: [move('VENTA', [item(1, 2), item(3, 1)])], tabla: false }).r.rich, undefined)
})

test('lo que falta elegir queda debajo de la tabla, con su pregunta', () => {
  const { r } = reply({
    movimientos: [move('VENTA', [item(1, 2), item(3, 1), { dicho: 'calamina', producto: null, presentacion: null, cantidad: 2, candidatos: [1, 3] }])],
  })
  assert.match(r.rich!, /\| Pala truper \|/)
  assert.match(r.rich!, /• 2 de “calamina” \(falta elegir cuál\)/)
})

test('si Telegram no dibuja la tabla, va en letra de ancho fijo que cabe en el celular', () => {
  const { r } = reply({ movimientos: [move('VENTA', [item(1, 4), item(2, 10)])] })
  const html = richToHtml(r.rich!)
  const pre = html.match(/<pre>([\s\S]*?)<\/pre>/)![1]
  for (const line of pre.split('\n')) assert.ok(line.length <= 36, `línea muy larga: "${line}"`)
  assert.match(pre, /Cant\./)
  assert.match(pre, /152\.00/)
  assert.match(html, /<b>Total: S\/ 166\.00<\/b>/)
})

test('la boleta del bot va en A4; ticket solo si lo pide con esa palabra', () => {
  const sale = (formato: string | null) => [move('VENTA', [item(1, 3)], { boleta: true, cliente: 'Juan', formato })]
  const fmt = (formato: string | null, text: string) =>
    buildProposal(ai({ movimientos: sale(formato) }), CATALOG, true, text).movements[0].receiptFormat
  assert.equal(fmt('TICKET', 'boleta a nombre de Juan, 3 cementos'), 'A4')
  assert.equal(fmt(null, 'boleta a nombre de Juan'), 'A4')
  assert.equal(fmt('TICKET', 'hazme la boleta en ticket'), 'TICKET')
})

test('al preguntar cuál es, las opciones parecidas van en tabla numerada como los botones', () => {
  const { r } = reply({
    movimientos: [move('VENTA', [{ dicho: 'cemento', producto: null, presentacion: null, cantidad: 4, candidatos: [1, 3] }])],
  })
  assert.ok(r.rich, 'manda la versión con tabla')
  assert.match(r.rich!, /\| Producto \| Precio S\/ \| Hay \|/)
  assert.match(r.rich!, /\| 1\. Cemento Portland 50kg \| 38\.00 \/ bolsa \| 48 bolsa \|/)
  assert.match(r.rich!, /\| 2\. Pala truper \| 35\.00 \/ und \| 13 und \|/)
  assert.ok(r.rich!.indexOf('¿Cuál es') < r.rich!.indexOf('| Producto'), 'la tabla va debajo de la pregunta')
  assert.equal(r.buttons?.[0]?.[0]?.label, '1. Cemento Portland 50kg · S/ 38.00')
  assert.doesNotMatch(r.text, /\| Producto/, 'el texto simple no cambia: ya tiene los botones')
  for (const line of richToHtml(r.rich!).replace(/<\/?[a-z]+>/g, '').split('\n')) assert.ok(line.length <= 36 || !/\s{2}/.test(line), line)
})

test('con una sola opción no hay tabla', () => {
  const { r } = reply({
    movimientos: [move('VENTA', [{ dicho: 'pala', producto: null, presentacion: null, cantidad: 1, candidatos: [3] }])],
  })
  assert.doesNotMatch(r.rich ?? '', /\| Producto/)
})
