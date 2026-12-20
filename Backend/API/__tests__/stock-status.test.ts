import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countStockFilters, matchesStockFilter, needsRestock, stockStatus } from '../stock-status'

test('stock: disponible con la unidad en plural', () => {
  assert.deepEqual(stockStatus({ stock: 49, minStock: 2, unit: 'KILO' }), {
    kind: 'ok',
    label: 'Disponible',
    short: 'Quedan 49 kilos',
  })
})

test('stock: en el mínimo se repone, y una sola unidad va en singular', () => {
  const s = stockStatus({ stock: 1, minStock: 1, unit: 'UNIDAD' })
  assert.equal(s.kind, 'low')
  assert.equal(s.label, 'Por reponer')
  assert.equal(s.short, 'Quedan 1 unidad')
})

test('stock: cero o menos es agotado, aunque el mínimo sea cero', () => {
  assert.equal(stockStatus({ stock: 0, minStock: 0, unit: 'UNIDAD' }).kind, 'out')
  assert.equal(stockStatus({ stock: -2, minStock: 1, unit: 'UNIDAD' }).short, 'Agotado')
})

test('stock: inactivo manda sobre lo demás', () => {
  assert.equal(stockStatus({ stock: 10, minStock: 5, unit: 'METRO', isActive: false }).label, 'Inactivo')
})

test('stock: decimales sin ceros de más', () => {
  assert.equal(stockStatus({ stock: 48.5, minStock: 2, unit: 'BOLSA' }).short, 'Quedan 48.5 bolsas')
  assert.equal(needsRestock(4, 4), true)
  assert.equal(needsRestock(5, 4), false)
})

test('filtros de stock: cada producto cae en un solo filtro y "todos" los cuenta a todos', () => {
  const lista = [
    { stock: 10, minStock: 2, unit: 'UNIDAD' },
    { stock: 2, minStock: 2, unit: 'UNIDAD' },
    { stock: 0, minStock: 2, unit: 'UNIDAD' },
    { stock: 5, minStock: 2, unit: 'UNIDAD', isActive: false },
  ]
  assert.deepEqual(countStockFilters(lista), { all: 4, low: 1, out: 1, inactive: 1 })
  assert.equal(lista.filter((p) => matchesStockFilter(p, 'low')).length, 1)
  assert.equal(lista.filter((p) => matchesStockFilter(p, 'all')).length, 4)
  assert.equal(matchesStockFilter(lista[3], 'out'), false)
})
