/**
 * Pruebas de la memoria corta y el modo charla del asistente:
 * - a la IA se le mandan solo los productos que tienen que ver (no el catálogo entero),
 * - si cambia de tema de golpe se suelta la charla anterior,
 * - una pregunta o aclaración nunca guarda nada (ni un conteo),
 * - lo pendiente de guardar se conserva mientras se charla,
 * - la charla se olvida a los 15 minutos.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildProposal,
  catalogForPrompt,
  guardWrites,
  parseAiResult,
  promptContext,
  retryAfterSeconds,
  type AiResult,
  type CatalogProduct,
  type ChatTurn,
} from '../assistant'
import { relatedIndices } from '../assistant-match'
import {
  conversationReply,
  emptyState,
  evaluate,
  historyForAi,
  loadProposal,
  rememberReply,
  rememberUserText,
  TALK_MINUTES,
} from '../chat-flow'

const product = (n: number, name: string, price: number, stock = 10, unit = 'UNIDAD', pack?: number): CatalogProduct => ({
  id: `p${n}`,
  sku: `S${n}`,
  name,
  unit,
  basePrice: price,
  stock,
  lastCostBase: null,
  presentations: [
    { id: null, name: unit, unit, factor: 1, price, override: false, isDefault: true },
    ...(pack ? [{ id: `pk${n}`, name: 'Paquete', unit: 'PAQUETE', factor: pack, price: price * pack, override: false, isDefault: false }] : []),
  ],
})

const CATALOG = [
  product(1, 'Cinta 2x1', 1.2, 80, 'UNIDAD', 10),
  product(2, 'Cinta aislante 3M', 3, 15),
  product(3, 'pala truper', 40, 6),
  product(4, 'pala tramontina', 45, 2),
  product(5, 'Soquete para Techo Concreto', 3.98, 40),
  product(6, 'Cemento Portland 50kg', 38, 20, 'BOLSA'),
  product(7, 'Clavo de cemento', 0.3, 500),
  // Relleno: el catálogo real tiene más de 100 productos
  ...Array.from({ length: 60 }, (_, i) => product(100 + i, `Tubo PVC ${i + 1} pulgadas`, 10 + i, 5)),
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

const names = (idx: number[]) => idx.map((i) => CATALOG[i].name)

const CINTA_TALK: ChatTurn[] = [
  { role: 'user', content: '¿Cuál es el precio de las cintas 2x1?' },
  { role: 'assistant', content: '🔎 cintas 2x1:\n• Cinta 2x1: S/ 1.20 por unidad (paquete S/ 12.00) · hay 80 unidades (8 paquete de 10)' },
]

const conteoCinta = { dicho: 'cinta 2x1', producto: 1, presentacion: 2, cantidad: 80 }

test('a la IA se le mandan solo los productos parecidos, no el catálogo entero', () => {
  const idx = relatedIndices('¿a cómo están las cintas de 2x1?', CATALOG)
  assert.ok(idx.length < 10, `mandó ${idx.length}`)
  assert.equal(CATALOG[idx[0]].name, 'Cinta 2x1')
  // "80 paquetes" no es el producto "Soquete"
  assert.deepEqual(relatedIndices('80 paquetes', CATALOG), [])
})

test('el catálogo para la IA conserva los números del catálogo completo y trae stock y precio', () => {
  const txt = catalogForPrompt(CATALOG, [2])
  assert.match(txt, /^#3 pala truper \(UNIDAD\) stock=6 /)
  assert.match(txt, /S\/40/)
})

test('pregunta de seguimiento sin nombrar producto: sigue el mismo tema', () => {
  const ctx = promptContext('¿son 80 unidades o 80 paquetes?', CATALOG, CINTA_TALK)
  assert.equal(ctx.newTopic, false)
  assert.equal(ctx.history.length, 2)
  assert.ok(names(ctx.indices).includes('Cinta 2x1'))
})

test('aclaración que nombra el mismo producto: sigue el mismo tema', () => {
  const ctx = promptContext('o sea me refiero a 80 unidades de paquetes de cinta 2x1 o 80 unidades', CATALOG, CINTA_TALK)
  assert.equal(ctx.newTopic, false)
  assert.equal(ctx.history.length, 2)
})

test('cambio de tema de golpe (de cintas a palas): suelta la charla anterior y no manda las cintas', () => {
  const ctx = promptContext('¿y cuántas palas tenemos?', CATALOG, CINTA_TALK)
  assert.equal(ctx.newTopic, true)
  assert.equal(ctx.history.length, 0)
  const sent = names(ctx.indices)
  assert.ok(sent.includes('pala truper') && sent.includes('pala tramontina'))
  assert.ok(!sent.includes('Cinta 2x1'))
})

test('cambio de tema con algo pendiente: se suelta la charla pero lo pendiente se conserva', () => {
  const pending: ChatTurn = { role: 'assistant', content: 'Así está la propuesta ahora…\n💰 Venta: Cemento Portland 50kg × 2' }
  const ctx = promptContext('¿cuántas palas tenemos?', CATALOG, [...CINTA_TALK, pending])
  assert.equal(ctx.newTopic, true)
  assert.deepEqual(ctx.history, [pending])
  assert.ok(names(ctx.indices).includes('Cemento Portland 50kg'))
})

test('una aclaración nunca se vuelve conteo aunque la IA lo proponga (el caso de la captura)', () => {
  const r = guardWrites(
    ai({ intencion: 'ACCION', conteos: [conteoCinta] }),
    'O sea, me refiero a 80 unidades de paquetes de cinta 2x1 o 80 unidades.',
    false
  )
  assert.equal(r.soloConversa, true)
  assert.equal(r.conteos.length, 0)
  const p = buildProposal(r, CATALOG, true)
  assert.equal(p.keepPending, true)
  assert.equal(p.counts.length, 0)
  assert.ok(p.answer, 'explica que no cambió el stock')
})

test('si la IA marca PREGUNTA no se guarda nada aunque traiga movimientos', () => {
  const r = guardWrites(
    ai({
      intencion: 'PREGUNTA',
      respuesta: 'Hay 80 unidades, o sea 8 paquetes de 10.',
      movimientos: [{ tipo: 'VENTA', items: [{ dicho: 'cinta', producto: 1, cantidad: 80 }] }],
    }),
    'unidades o paquetes',
    false
  )
  assert.equal(r.movimientos.length, 0)
  const p = buildProposal(r, CATALOG, true)
  assert.equal(p.answer, 'Hay 80 unidades, o sea 8 paquetes de 10.')
})

test('un conteo sin decir que contó no cambia el stock', () => {
  const r = guardWrites(ai({ intencion: 'ACCION', conteos: [conteoCinta] }), '80 paquetes de cinta 2x1', false)
  assert.equal(r.conteos.length, 0)
  assert.equal(r.soloConversa, true)
})

test('un conteo dicho de verdad sí se propone', () => {
  const r = guardWrites(ai({ intencion: 'ACCION', conteos: [conteoCinta] }), 'conté 80 paquetes de cinta 2x1', false)
  assert.equal(r.conteos.length, 1)
  assert.ok(!r.soloConversa)
})

test('venta con pregunta en el mismo mensaje: la venta se propone', () => {
  const r = guardWrites(
    ai({ intencion: 'ACCION', movimientos: [{ tipo: 'VENTA', items: [{ dicho: 'palas truper', producto: 3, cantidad: 2 }] }] }),
    'vendí 2 palas truper, ¿cuánto queda?',
    false
  )
  assert.equal(r.movimientos.length, 1)
})

test('con algo pendiente, "es la de 1.80" responde a mi pregunta y no se toma como charla', () => {
  const r = guardWrites(
    ai({ intencion: 'ACCION', movimientos: [{ tipo: 'VENTA', items: [{ dicho: 'pala truper', producto: 3, cantidad: 1 }] }] }),
    'es la truper',
    true
  )
  assert.ok(!r.soloConversa)
  assert.equal(r.movimientos.length, 1)
})

test('charla con algo pendiente: responde y lo pendiente queda igual con sus botones', () => {
  const s = emptyState()
  const venta = ai({ movimientos: [{ tipo: 'VENTA', items: [{ dicho: 'pala truper', producto: 3, cantidad: 1 }] }] })
  loadProposal(s, buildProposal(venta, CATALOG, true), true)
  const before = JSON.stringify(s.proposal)

  const pregunta = guardWrites(ai({ intencion: 'PREGUNTA', respuesta: 'Hay 2 palas tramontina.' }), '¿y cuántas tramontina hay?', true)
  const reply = conversationReply(s, buildProposal(pregunta, CATALOG, true), true)
  assert.equal(JSON.stringify(s.proposal), before)
  assert.match(reply.text, /^Hay 2 palas tramontina\./)
  assert.match(reply.text, /Sigue pendiente de guardar/)
  assert.equal(reply.buttons?.[0]?.[0]?.data, 'g')
  assert.ok(evaluate(s, true).ready)
})

test('charla sin nada pendiente: solo responde, sin botones', () => {
  const s = emptyState()
  const r = guardWrites(ai({ intencion: 'CHARLA', respuesta: '¡De nada! Aquí estoy.' }), 'gracias', false)
  const reply = conversationReply(s, buildProposal(r, CATALOG, true), true)
  assert.equal(reply.text, '¡De nada! Aquí estoy.')
  assert.equal(reply.buttons, undefined)
})

test('la charla se recuerda unos mensajes y se olvida a los 15 minutos', () => {
  const s = emptyState()
  const t0 = 1_000_000
  for (let i = 0; i < 5; i++) {
    rememberUserText(s, `pregunta ${i}`, t0)
    rememberReply(s, `respuesta ${i}`, t0)
  }
  assert.equal(historyForAi(s, t0 + 60_000).length, 6)
  assert.equal(historyForAi(s, t0 + (TALK_MINUTES + 1) * 60_000).length, 0)
})

test('lee cuánto pide esperar Groq', () => {
  assert.equal(retryAfterSeconds('Please try again in 5.46s. Need more tokens?'), 5.46)
  assert.equal(retryAfterSeconds('try again in 450ms'), 0.45)
  assert.equal(retryAfterSeconds('try again in 1m2.5s'), 62.5)
  assert.equal(retryAfterSeconds('otro error'), null)
})
