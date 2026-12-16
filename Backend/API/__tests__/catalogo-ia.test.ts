/**
 * La IA maneja todo el catálogo: nombre, unidad con equivalencia, comentario,
 * stock mínimo, categoría, formas de venta, reactivar, observaciones e
 * informes. Y muestra lo que corrigió de palabras mal escritas.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, categoryName, parseAiResult, type AiResult, type CatalogProduct } from '../assistant'
import {
  categoryReport,
  lowStockReport,
  notesReport,
  periodRange,
  presentationEditText,
  productEditText,
  salesReport,
} from '../catalog-report'
import { buildPayload, emptyState, evaluate, loadProposal, replyFor, conversationReply } from '../chat-flow'

const product = (n: number, name: string, price: number, stock = 10, unit = 'UNIDAD', extra: Partial<CatalogProduct> = {}): CatalogProduct => ({
  id: `p${n}`,
  sku: `S${n}`,
  name,
  unit,
  basePrice: price,
  stock,
  lastCostBase: null,
  minStock: 5,
  category: null,
  presentations: [{ id: null, name: unit, unit, factor: 1, price, override: false, isDefault: true }],
  ...extra,
})

const CATALOG = [
  product(1, 'Pala truper', 45, 3),
  product(2, 'Codo de 4"', 9, 40, 'UNIDAD', { category: 'Gasfitería' }),
  product(3, 'Clavo de 3"', 8, 20, 'KILO', {
    presentations: [
      { id: null, name: 'KILO', unit: 'KILO', factor: 1, price: 8, override: false, isDefault: true },
      { id: 'pr3', name: 'CAJA', unit: 'CAJA', factor: 25, price: 190, override: false, isDefault: false },
    ],
  }),
  product(4, 'Cemento Portland 50kg', 38, 48),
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

const edit = (o: Record<string, unknown>) => ({
  dicho: '',
  producto: null,
  nombre: null,
  unidad: null,
  equivale: null,
  descripcion: null,
  stockMinimo: null,
  categoria: null,
  ...o,
})

test('cambiar nombre y categoría con palabras mal escritas: lo muestra en "Entendí"', () => {
  const p = buildProposal(
    ai({
      cambiosProducto: [
        edit({ dicho: 'pala trupe', producto: 1, nombre: 'Pala Truper mango largo' }),
        edit({ dicho: 'kodo de 4', producto: 2, categoria: 'gasfiteria' }),
      ],
      entendi: ['“pala trupe” → Pala truper', '“kodo de 4” → Codo de 4"'],
    }),
    CATALOG,
    true
  )
  assert.equal(p.productEdits?.length, 2)
  assert.equal(p.productEdits?.[0].name, 'Pala Truper mango largo')
  assert.equal(p.productEdits?.[1].category, 'Gasfiteria')
  const s = emptyState()
  loadProposal(s, p, true)
  const r = replyFor(s, true)
  assert.match(r.text, /Entendí: “pala trupe” → Pala truper/)
  assert.match(r.text, /✏️ Pala truper: nombre → Pala Truper mango largo/)
  assert.ok(evaluate(s, true).ready)
  const body = buildPayload(s)
  assert.deepEqual(body.productEdits?.[0], { productId: 'p1', name: 'Pala Truper mango largo' })
  assert.deepEqual(body.productEdits?.[1], { productId: 'p2', category: 'Gasfiteria' })
})

test('lo que no cambia no se manda (misma categoría, mismo nombre)', () => {
  const p = buildProposal(ai({ cambiosProducto: [edit({ dicho: 'codo', producto: 2, categoria: 'Gasfitería', nombre: 'Codo de 4"' })] }), CATALOG, true)
  assert.equal(p.productEdits?.length ?? 0, 0)
})

test('cambio de unidad con equivalencia y stock mínimo', () => {
  const p = buildProposal(ai({ cambiosProducto: [edit({ dicho: 'clavo de 3', producto: 3, unidad: 'UNIDAD', equivale: 40, stockMinimo: 10 })] }), CATALOG, true)
  const e = p.productEdits![0]
  assert.equal(e.unit, 'UNIDAD')
  assert.equal(e.unitFactor, 40)
  assert.match(productEditText(e), /unidad kilo → unidad \(1 kilo = 40 unidades, hay 800\)/)
  assert.match(productEditText(e), /stock mínimo 10/)
})

test('un cajero no cambia el catálogo: queda como observación', () => {
  const p = buildProposal(ai({ cambiosProducto: [edit({ dicho: 'pala', producto: 1, nombre: 'Pala grande' })], reactivar: ['arena fina'] }), CATALOG, false)
  assert.equal(p.productEdits?.length ?? 0, 0)
  assert.equal(p.reactivations?.length ?? 0, 0)
  assert.equal(p.notes.length, 2)
})

test('formas de venta: la base no se cambia; la caja sí', () => {
  const base = buildProposal(
    ai({ cambiosPresentacion: [{ dicho: 'clavo kilo', producto: 3, presentacion: 1, cuantasBase: 2, deSiempre: false, quitar: false }] }),
    CATALOG,
    true
  )
  assert.equal(base.presentationEdits?.length ?? 0, 0)
  assert.ok(base.question)
  const caja = buildProposal(
    ai({ cambiosPresentacion: [{ dicho: 'caja de clavos', producto: 3, presentacion: 2, cuantasBase: 30, deSiempre: true, quitar: false }] }),
    CATALOG,
    true
  )
  const e = caja.presentationEdits![0]
  assert.equal(presentationEditText(e), 'trae 30 kilos (antes 25), que sea la de siempre')
  const s = emptyState()
  loadProposal(s, caja, true)
  assert.deepEqual(buildPayload(s).presentationEdits, [{ presentationId: 'pr3', factor: 30, makeDefault: true, remove: false }])
})

test('reactivar y marcar observaciones: solo se guardan los ya encontrados', () => {
  const p = buildProposal(ai({ reactivar: ['arena fina'], revisarObservaciones: { numeros: [1], todas: false } }), CATALOG, true)
  assert.equal(p.reactivations?.length, 1)
  assert.deepEqual(p.noteReviewAsk, { numbers: [1], all: false })
  // Lo que resuelve la base
  p.reactivations![0].product = { id: 'p9', name: 'Arena fina', stock: 0 }
  p.noteReviews = [{ key: 'nr0', id: 'n1', text: 'Pala: unidad dudosa' }]
  const s = emptyState()
  loadProposal(s, p, true)
  const r = replyFor(s, true)
  assert.match(r.text, /♻️ Volver a activar: Arena fina/)
  assert.match(r.text, /✅ Marcar revisada: Pala: unidad dudosa/)
  const body = buildPayload(s)
  assert.deepEqual(body.reactivations, [{ productId: 'p9' }])
  assert.deepEqual(body.noteReviews, [{ id: 'n1' }])
})

test('informe: es una pregunta, no guarda nada, y va con tabla', () => {
  const p = buildProposal(ai({ intencion: 'PREGUNTA', informe: { tipo: 'POR_ACABARSE', dicho: 'qué se acaba', producto: null, periodo: null, categoria: null } }), CATALOG, true)
  assert.equal(p.reportAsk?.kind, 'POR_ACABARSE')
  assert.ok(p.keepPending)
  p.answer = 'Se está acabando:\n• Pala truper · 3 und · 5'
  p.answerRich = '**Se está acabando**\n\n| Producto | Hay | Mínimo |'
  const r = conversationReply(emptyState(), p, true)
  assert.match(r.text, /Pala truper/)
  assert.match(r.rich ?? '', /\| Producto \| Hay \| Mínimo \|/)
})

test('informes: lo que se acaba, categorías, observaciones y ventas', () => {
  const low = lowStockReport(CATALOG)
  assert.deepEqual(low.rows.map((r) => r[0]), ['Pala truper'])
  const cats = categoryReport(CATALOG, null)
  assert.deepEqual(cats.rows[0], ['Sin categoría', '3'])
  assert.equal(categoryReport(CATALOG, 'gasfiteria').rows[0][0], 'Codo de 4"')
  const notes = notesReport([{ text: 'unidad dudosa', createdAt: new Date(), product: { name: 'Pala' } }])
  assert.equal(notes.rows[0][0], '1')
  const sales = salesReport('hoy', [
    { total: 20, items: [{ name: 'Codo de 4"', qty: 2, unit: 'UNIDAD', subtotal: 18 }, { name: 'Clavo de 3"', qty: 0.25, unit: 'KILO', subtotal: 2 }] },
    { total: 9, items: [{ name: 'Codo de 4"', qty: 1, unit: 'UNIDAD', subtotal: 9 }] },
  ])
  assert.deepEqual(sales.rows[0], ['Codo de 4"', '3 unidades', '27.00'])
  assert.equal(sales.footer[0], '2 ventas · Total S/ 29.00')
})

test('periodos en hora de Lima', () => {
  const now = new Date('2026-12-14T03:00:00Z') // 13 dic, 10 p. m. en Lima
  assert.equal(periodRange('HOY', now).start.toISOString(), '2026-12-13T05:00:00.000Z')
  assert.equal(periodRange('SEMANA', now).start.toISOString(), '2026-12-07T05:00:00.000Z')
  assert.equal(periodRange('MES', now).start.toISOString(), '2026-12-01T05:00:00.000Z')
})

test('categoría: mayúscula y sin espacios de más', () => {
  assert.equal(categoryName('  gasfitería  '), 'Gasfitería')
  assert.equal(categoryName(''), '')
})
