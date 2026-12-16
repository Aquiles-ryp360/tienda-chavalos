/**
 * Boletas de venta por chat: crear una con la venta, buscar las ya hechas y
 * ponerles datos del cliente. Todo pasa por la misma validación de la pantalla Ventas.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProposal, guardWrites, parseAiResult, type AiResult, type CatalogProduct } from '../assistant'
import {
  buildPayload,
  emptyState,
  evaluate,
  loadProposal,
  parseReceiptButton,
  receiptButtonData,
  receiptListReply,
  receiptsToSend,
  replyFor,
} from '../chat-flow'
import {
  limaDayRange,
  parseReceiptFields,
  ReceiptFieldError,
  receiptFromSaid,
  saleNumberFrom,
} from '../receipt-fields'

const product = (n: number, name: string, price: number, stock: number): CatalogProduct => ({
  id: `p${n}`,
  sku: `S${n}`,
  name,
  unit: 'UNIDAD',
  basePrice: price,
  stock,
  lastCostBase: null,
  presentations: [{ id: null, name: 'UNIDAD', unit: 'UNIDAD', factor: 1, price, override: false, isDefault: true }],
})

const CATALOG = [product(1, 'Cemento Portland 50kg', 38, 48.5), product(2, 'pala truper', 34.97, 13)]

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

const CEMENT_SALE = {
  movimientos: [
    {
      tipo: 'VENTA',
      items: [{ dicho: 'bolsas de cemento', producto: 1, presentacion: null, cantidad: 3, candidatos: [] }],
      metodoPago: null,
      cliente: 'Juan Alejandro',
      boleta: true,
      institucion: 'I.E. Primaria San Juan Bosco',
      documento: null,
      direccion: null,
      formato: null,
    },
  ],
}

test('datos de la boleta: el DNI sale de los 8 dígitos y se valida igual que en Ventas', () => {
  assert.deepEqual(parseReceiptFields({ customerDocNumber: '45678912' }), { customerDocType: 'DNI', customerDocNumber: '45678912' })
  assert.deepEqual(parseReceiptFields({ customerDocType: 'cedula' }), { customerDocType: 'DNI' })
  assert.throws(() => parseReceiptFields({ customerDocType: 'DNI', customerDocNumber: '123' }), ReceiptFieldError)
  assert.throws(() => parseReceiptFields({ customerDocNumber: '123' }, 'RUC'), /RUC inválido/)
  assert.deepEqual(parseReceiptFields({ institutionName: '' }), { institutionName: null })
})

test('lo que dijo en el chat: "DNI 45678912", "ruc 20123456789" o solo el número', () => {
  assert.deepEqual(receiptFromSaid({ document: 'DNI 45678912' }), { customerDocType: 'DNI', customerDocNumber: '45678912' })
  assert.deepEqual(receiptFromSaid({ document: 'ruc 20123456789' }), { customerDocType: 'RUC', customerDocNumber: '20123456789' })
  assert.deepEqual(receiptFromSaid({ document: '45 678 912', institution: '  I.E. San Juan  ' }), {
    customerDocType: 'DNI',
    customerDocNumber: '45678912',
    institutionName: 'I.E. San Juan',
  })
})

test('"boleta a nombre de Juan Alejandro para la I.E. San Juan Bosco, 3 bolsas de cemento"', () => {
  const p = buildProposal(ai(CEMENT_SALE), CATALOG, false, 'boleta a nombre de Juan Alejandro')
  const sale = p.movements[0]
  assert.equal(sale.wantsReceipt, true)
  assert.equal(sale.receiptFormat, 'A4')
  assert.deepEqual(sale.receipt, { institutionName: 'I.E. Primaria San Juan Bosco' })

  const s = emptyState()
  loadProposal(s, p, false)
  const reply = replyFor(s, false)
  assert.match(reply.text, /3 unidades de Cemento Portland 50kg × S\/ 38\.00 = S\/ 114\.00/)
  assert.match(reply.text, /🧾 Boleta: Juan Alejandro · I\.E\. Primaria San Juan Bosco/)
  assert.ok(evaluate(s, false).ready, 'se guarda con el mismo botón Guardar')

  const payload = buildPayload(s)
  assert.equal(payload.movements?.[0].customerName, 'Juan Alejandro')
  assert.deepEqual(payload.movements?.[0].receipt, { institutionName: 'I.E. Primaria San Juan Bosco' })

  // Al guardar, se manda el PDF de esa venta
  const toSend = receiptsToSend(s.proposal!, { movements: [{ type: 'VENTA', id: 'sale1' }] })
  assert.deepEqual(toSend, [{ saleId: 'sale1', format: 'A4' }])
})

test('una venta normal no manda boleta', () => {
  const raw = structuredClone(CEMENT_SALE)
  Object.assign(raw.movimientos[0], { boleta: false, institucion: null, cliente: null })
  const p = buildProposal(ai(raw), CATALOG, false)
  assert.equal(p.movements[0].wantsReceipt, false)
  assert.deepEqual(receiptsToSend(p, { movements: [{ type: 'VENTA', id: 'x' }] }), [])
})

test('"busca las boletas de Juan": no guarda nada y no toca lo pendiente', () => {
  const raw = ai({ intencion: 'PREGUNTA', boletas: { accion: 'BUSCAR', buscar: 'Juan', fecha: 'ayer', numero: null, ultima: false, formato: null } })
  const p = buildProposal(guardWrites(raw, 'busca las boletas de Juan de ayer', false), CATALOG, true)
  assert.equal(p.keepPending, true)
  assert.deepEqual(p.receiptSearch, { text: 'Juan', date: 'ayer', number: null, last: false, format: 'A4' })
  assert.equal(p.receiptEdits?.length, 0)
})

test('una pregunta nunca cambia datos de una boleta, pero sí puede buscarla', () => {
  const raw = ai({
    intencion: 'ACCION',
    boletas: { accion: 'DATOS', buscar: null, fecha: null, numero: '12', ultima: false, institucion: 'I.E. San Juan' },
  })
  assert.equal(guardWrites(raw, '¿qué institución tiene la boleta 12?', false).boletas, null)
})

test('"ponle a la última venta la I.E. San Juan Bosco": pide Guardar y manda la boleta corregida', () => {
  const p = buildProposal(
    ai({ boletas: { accion: 'DATOS', ultima: true, institucion: 'I.E. San Juan Bosco', documento: '20123456789' } }),
    CATALOG,
    false
  )
  assert.equal(p.keepPending, false)
  const edit = p.receiptEdits![0]
  assert.deepEqual(edit.target, { number: null, last: true })
  assert.deepEqual(edit.fields, { institutionName: 'I.E. San Juan Bosco', customerDocNumber: '20123456789', customerDocType: 'RUC' })

  // La venta la busca quien tiene la base; aquí se simula
  edit.sale = { id: 'sale9', saleNumber: 'VTA-000009', total: 76, customerName: 'Juan' }
  const s = emptyState()
  loadProposal(s, p, false)
  const reply = replyFor(s, false)
  assert.match(reply.text, /🧾 Boleta VTA-000009 \(S\/ 76\.00\): poner I\.E\. San Juan Bosco · RUC 20123456789/)
  assert.ok(evaluate(s, false).ready)
  assert.deepEqual(buildPayload(s).receiptEdits, [{ saleId: 'sale9', fields: edit.fields }])
  assert.deepEqual(receiptsToSend(s.proposal!, { receipts: [{ id: 'sale9' }] }), [{ saleId: 'sale9', format: 'A4' }])
})

test('lista de boletas encontradas con un botón para el PDF de cada una', () => {
  const reply = receiptListReply(
    [
      { id: 'ckabc12345', saleNumber: 'VTA-000012', createdAt: '2026-12-12T20:00:00Z', customerName: 'Juan Alejandro', institutionName: 'I.E. San Juan Bosco', total: 114 },
      { id: 'ckdef67890', saleNumber: 'VTA-000010', createdAt: '2026-12-12T15:00:00Z', customerName: null, total: '38.00' },
    ],
    'TICKET'
  )
  assert.match(reply.text, /VTA-000012 · 12\/12 · Juan Alejandro · I\.E\. San Juan Bosco · S\/ 114\.00/)
  assert.match(reply.text, /VTA-000010 · 12\/12 · sin nombre · S\/ 38\.00/)
  assert.equal(reply.buttons?.length, 2)
  const data = reply.buttons![0][0].data
  assert.ok(Buffer.byteLength(data) <= 64)
  assert.deepEqual(parseReceiptButton(data), { saleId: 'ckabc12345', format: 'TICKET' })
  assert.equal(parseReceiptButton(receiptButtonData('ckabc12345', 'A4'))?.format, 'A4')
  assert.equal(parseReceiptButton('c:i0_0:1'), null)
  assert.match(receiptListReply([], 'A4').text, /No encontré boletas/)
})

test('fechas en hora de Lima y números de venta', () => {
  const now = new Date('2026-12-13T03:00:00Z') // 12/12 a las 10 p. m. en Lima
  assert.deepEqual(limaDayRange('hoy', now), {
    start: new Date('2026-12-12T05:00:00Z'),
    end: new Date('2026-12-13T04:59:59.999Z'),
  })
  assert.equal(limaDayRange('ayer', now)?.start.toISOString(), '2026-12-11T05:00:00.000Z')
  assert.equal(limaDayRange('2026-12-01', now)?.start.toISOString(), '2026-12-01T05:00:00.000Z')
  assert.equal(limaDayRange('5/12', now)?.start.toISOString(), '2026-12-05T05:00:00.000Z')
  assert.equal(limaDayRange('el lunes', now), null)
  assert.equal(saleNumberFrom('123'), 'VTA-000123')
  assert.equal(saleNumberFrom('VTA-000045'), 'VTA-000045')
  assert.equal(saleNumberFrom('juan'), null)
})
