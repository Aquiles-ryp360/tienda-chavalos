/**
 * Resumen de la pantalla de Ventas: total, formas de pago, horas y lo más vendido.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hourLabel, paymentLabel, shiftDayKey, summarizeSales } from '../sales-summary'

// 15:40 y 10:05 en Lima (UTC−5)
const sales = [
  { createdAt: '2026-12-20T20:40:00Z', paymentMethod: 'TRANSFERENCIA', total: 420 },
  { createdAt: '2026-12-20T15:05:00Z', paymentMethod: 'EFECTIVO', total: 35.1 },
  { createdAt: '2026-12-20T15:30:00Z', paymentMethod: 'EFECTIVO', total: 12.2 },
]
const items = [
  { productId: 'c', productName: 'Cemento', unit: 'UNIDAD', qty: 10, subtotal: 370 },
  { productId: 'a', productName: 'Alambre', unit: 'KILO', qty: 5, subtotal: 50 },
  { productId: 'a', productName: 'Alambre', unit: 'KILO', qty: 1.5, subtotal: 15 },
]

test('suma el total y cuenta las ventas sin arrastrar decimales', () => {
  const r = summarizeSales(sales, items)
  assert.equal(r.count, 3)
  assert.equal(r.total, 467.3)
})

test('agrupa por forma de pago, la de más plata primero', () => {
  const r = summarizeSales(sales, items)
  assert.deepEqual(r.byMethod.map((m) => [m.label, m.count, m.total]), [['Transferencia', 1, 420], ['Efectivo', 2, 47.3]])
})

test('las horas van seguidas de 8 a 19 con las ventas en su hora de Lima', () => {
  const r = summarizeSales(sales, items)
  assert.equal(r.byHour[0].hour, 8)
  assert.equal(r.byHour.at(-1)?.hour, 19)
  assert.equal(r.byHour.find((h) => h.hour === 10)?.count, 2)
  assert.equal(r.byHour.find((h) => h.hour === 15)?.total, 420)
  assert.equal(r.byHour.find((h) => h.hour === 12)?.count, 0)
})

test('lo más vendido junta el mismo producto y ordena por plata', () => {
  const r = summarizeSales(sales, items)
  assert.deepEqual(r.topProducts.map((p) => [p.name, p.qty, p.total]), [['Cemento', 10, 370], ['Alambre', 6.5, 65]])
})

test('un día sin ventas no tiene horas ni productos', () => {
  const r = summarizeSales([], [])
  assert.equal(r.total, 0)
  assert.deepEqual(r.byHour, [])
  assert.deepEqual(r.topProducts, [])
})

test('etiquetas de pago, hora y días vecinos', () => {
  assert.equal(paymentLabel('EFECTIVO'), 'Efectivo')
  assert.equal(hourLabel(9), '9 a. m.')
  assert.equal(hourLabel(12), '12 p. m.')
  assert.equal(hourLabel(15), '3 p. m.')
  assert.equal(shiftDayKey('2026-12-20', -1), '2026-12-19')
  assert.equal(shiftDayKey('2027-01-01', -1), '2026-12-31')
})
