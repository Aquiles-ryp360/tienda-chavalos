/**
 * Respuestas a consultas de precio: tabla con lo que pidió y, aparte,
 * otros productos relacionados. Las acciones quedan como antes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, parseAiResult, type AiResult, type CatalogProduct } from '../assistant'
import { lookupProducts } from '../assistant-match'
import { conversationReply, emptyState, loadProposal, lookupRich, prependReply, replyFor, richToHtml } from '../chat-flow'

const product = (n: number, name: string, price: number, stock: number, unit = 'UNIDAD', pack?: number): CatalogProduct => ({
  id: `p${n}`,
  sku: `S${n}`,
  name,
  unit,
  basePrice: price,
  stock,
  lastCostBase: null,
  presentations: [
    { id: null, name: unit, unit, factor: 1, price, override: false, isDefault: true },
    ...(pack ? [{ id: `pk${n}`, name: 'PAQUETE', unit: 'PAQUETE', factor: pack, price: price * pack, override: false, isDefault: false }] : []),
  ],
})

const CATALOG = [
  product(1, 'Cemento Portland 50kg', 38, 48.5),
  product(2, 'Cemento Rumi y Yura', 37, 2),
  product(3, 'Clavo de Cemento', 16, 7, 'CAJA'),
  product(4, 'pala truper', 34.97, 13),
  product(5, 'Cinta 2x1', 1.2, 80, 'UNIDAD', 10),
]

const empty = {
  intencion: 'PREGUNTA',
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
const names = (ps: CatalogProduct[]) => ps.map((p) => p.name)

test('"bolsas de cemento": los cementos van en la tabla y el clavo de cemento aparte', () => {
  const r = lookupProducts('bolsas de cemento', CATALOG)
  assert.deepEqual(names(r.main).sort(), ['Cemento Portland 50kg', 'Cemento Rumi y Yura'])
  assert.deepEqual(names(r.related), ['Clavo de Cemento'])
})

test('"clavo": el clavo de cemento es lo que pidió', () => {
  assert.deepEqual(names(lookupProducts('clavo', CATALOG).main), ['Clavo de Cemento'])
})

test('la consulta sale como tabla, sin repetir los precios en texto', () => {
  const p = buildProposal(
    ai({ consultas: ['bolsas de cemento'], respuesta: 'La bolsa de cemento Portland cuesta S/ 38.' }),
    CATALOG,
    true,
    'precio de las bolsas de cemento'
  )
  assert.equal(p.answer, null)
  const reply = prependReply(conversationReply(emptyState(), p, true), '🎤 Entendí: “Precio de las bolsas de cemento.”', '🎤 **Entendí:** “Precio de las bolsas de cemento.”')
  assert.ok(reply.rich)
  assert.match(reply.rich!, /^🎤 \*\*Entendí:\*\*/)
  assert.match(reply.rich!, /\| Producto \| Precio S\/ \| Hay \|/)
  assert.match(reply.rich!, /\| Cemento Portland 50kg \| 38\.00 \/ und \| 48\.5 und \|/)
  assert.match(reply.rich!, /\*\*También tenemos:\*\*\n• Clavo de Cemento: S\/ 16\.00 \/ caja \(hay 7\)/)
  // texto normal (para el historial y otros canales) sigue igual de simple
  assert.ok(!reply.text.includes('|'))
})

test('presentaciones como sub-fila (paquete de cintas)', () => {
  const p = buildProposal(ai({ consultas: ['cinta 2x1'] }), CATALOG, true)
  const rich = lookupRich(p)
  assert.match(rich, /\| ↳ paquete de 10 \| 12\.00 \/ paq \| 8 paq \|/)
})

test('la tabla de respaldo entra en una pantalla de celular angosta', () => {
  const p = buildProposal(ai({ consultas: ['bolsas de cemento'] }), CATALOG, true)
  const html = richToHtml(lookupRich(p))
  const pre = html.match(/<pre>([\s\S]*)<\/pre>/)![1]
  for (const line of pre.split('\n')) assert.ok(line.length <= 32, `línea larga: "${line}" (${line.length})`)
})

test('un nombre con * o < no rompe el formato', () => {
  const odd = [product(9, 'Tubo <PVC> *oferta*', 5, 3)]
  const p = buildProposal(ai({ consultas: ['tubo'] }), odd, true)
  const html = richToHtml(lookupRich(p))
  assert.match(html, /Tubo &lt;PVC&gt;/)
  assert.ok(!/<b>oferta<\/b>/.test(html))
})

test('las acciones quedan como antes: sin tabla', () => {
  const s = emptyState()
  const venta = ai({ intencion: 'ACCION', movimientos: [{ tipo: 'VENTA', items: [{ dicho: 'pala truper', producto: 4, cantidad: 1 }] }] })
  loadProposal(s, buildProposal(venta, CATALOG, true), true)
  const reply = replyFor(s, true)
  assert.equal(reply.rich, undefined)
})

test('fuera de tema: responde la línea, sin tabla', () => {
  const r = buildProposal(
    ai({ intencion: 'CHARLA', respuesta: 'Solo puedo ayudarte con la tienda: precios, stock, ventas y lo que llega.' }),
    CATALOG,
    true
  )
  const reply = conversationReply(emptyState(), r, true)
  assert.equal(reply.text, 'Solo puedo ayudarte con la tienda: precios, stock, ventas y lo que llega.')
  assert.equal(reply.rich, undefined)
})
