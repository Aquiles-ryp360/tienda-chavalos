/** Saludo de Inicio según la hora de Lima y nombre corto */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstName, greetingFor } from '../home'

// Lima está en UTC-5
const lima = (h: number) => new Date(Date.UTC(2026, 11, 16, h + 5, 0))

test('saludo según la hora de la tienda', () => {
  assert.equal(greetingFor(lima(8)), 'Buenos días')
  assert.equal(greetingFor(lima(13)), 'Buenas tardes')
  assert.equal(greetingFor(lima(20)), 'Buenas noches')
  assert.equal(greetingFor(lima(2)), 'Buenas noches')
})

test('primer nombre', () => {
  assert.equal(firstName('Vidal Ramos Huaracha'), 'Vidal')
  assert.equal(firstName('  Eva '), 'Eva')
})
