/**
 * Menú nuevo: 5 botones para todos y la pantalla Más agrupada por rol,
 * sin que los dueños ni los cajeros vean la parte técnica.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isNavActive, mainNav, moreSections, MORE_HREF } from '../navigation'

const hrefs = (role: string) => moreSections(role).flatMap((s) => s.items.map((i) => i.href))
const titles = (role: string) => moreSections(role).map((s) => s.title)

test('la barra de abajo tiene 5 botones', () => {
  assert.deepEqual(mainNav().map((i) => i.label), ['Inicio', 'Vender', 'Productos', 'Asistente', 'Más'])
})

test('el cajero ve solo La tienda en Más', () => {
  assert.deepEqual(titles('CAJERO'), ['La tienda'])
  assert.ok(!hrefs('CAJERO').includes('/dashboard/acceso'))
  assert.ok(!hrefs('CAJERO').includes('/panel'))
})

test('los dueños ven La tienda y Dueños, pero no Sistema', () => {
  assert.deepEqual(titles('ADMIN'), ['La tienda', 'Dueños'])
  assert.ok(hrefs('ADMIN').includes('/dashboard/acceso'))
  assert.ok(!hrefs('ADMIN').includes('/panel'))
})

test('el superadmin ve también Sistema', () => {
  assert.deepEqual(titles('SUPERADMIN'), ['La tienda', 'Dueños', 'Sistema'])
  assert.ok(hrefs('SUPERADMIN').includes('/panel'))
})

test('qué botón se marca según la página', () => {
  const [inicio, vender, , asistente, mas] = mainNav()
  assert.equal(isNavActive(inicio, '/dashboard', 'ADMIN'), true)
  assert.equal(isNavActive(inicio, '/dashboard/acceso', 'ADMIN'), false)
  assert.equal(isNavActive(mas, '/dashboard/acceso', 'ADMIN'), true)
  assert.equal(isNavActive(vender, '/caja', 'CAJERO'), true)
  assert.equal(isNavActive(asistente, '/asistente', 'CAJERO'), true)
  assert.equal(isNavActive(asistente, '/asistente/telegram', 'CAJERO'), false)
  assert.equal(isNavActive(mas, '/asistente/telegram', 'CAJERO'), true)
  assert.equal(isNavActive(mas, MORE_HREF, 'CAJERO'), true)
  assert.equal(isNavActive(mas, '/ventas', 'CAJERO'), true)
})
