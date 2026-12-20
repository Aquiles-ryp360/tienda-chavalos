/**
 * Permisos por rol en Acceso: los dueños (ADMIN) manejan cajeros y nunca la
 * cuenta del superadmin; nadie se deja fuera a sí mismo.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  accessChangeError, accessCreateError, accessRowControls, assignableRoles, isAdminRole, isSuperRole, roleHint,
} from '../roles'

const SUPER = { id: 's', role: 'SUPERADMIN' }
const MAMA = { id: 'm', role: 'ADMIN' }
const PAPA = { id: 'p', role: 'ADMIN' }
const CAJERO = { id: 'c', role: 'CAJERO' }

test('quién es administrador y quién superadmin', () => {
  assert.equal(isAdminRole('SUPERADMIN'), true)
  assert.equal(isAdminRole('ADMIN'), true)
  assert.equal(isAdminRole('CAJERO'), false)
  assert.equal(isSuperRole('ADMIN'), false)
  assert.equal(isSuperRole('SUPERADMIN'), true)
})

test('un dueño no puede tocar la cuenta del superadmin', () => {
  assert.ok(accessChangeError(MAMA, SUPER, { role: 'CAJERO' }))
  assert.ok(accessChangeError(MAMA, SUPER, { isActive: false }))
  assert.ok(accessChangeError(MAMA, SUPER, { googleEmail: null }))
  assert.ok(accessChangeError(MAMA, SUPER, { googleEmail: 'otro@gmail.com' }))
})

test('un dueño maneja cajeros, pero no a otro dueño ni da el rol de admin', () => {
  assert.equal(accessChangeError(MAMA, CAJERO, { isActive: false }), null)
  assert.equal(accessChangeError(MAMA, CAJERO, { googleEmail: null }), null)
  assert.equal(accessChangeError(MAMA, CAJERO, { fullName: 'Juan' }), null)
  assert.ok(accessChangeError(MAMA, CAJERO, { role: 'ADMIN' }))
  assert.ok(accessChangeError(MAMA, PAPA, { isActive: false }))
  assert.equal(accessCreateError('ADMIN', 'CAJERO'), null)
  assert.ok(accessCreateError('ADMIN', 'ADMIN'))
})

test('el superadmin sube a los dueños a admin y maneja a todos', () => {
  assert.equal(accessChangeError(SUPER, CAJERO, { role: 'ADMIN' }), null)
  assert.equal(accessChangeError(SUPER, MAMA, { role: 'CAJERO' }), null)
  assert.equal(accessChangeError(SUPER, MAMA, { isActive: false }), null)
  assert.equal(accessCreateError('SUPERADMIN', 'ADMIN'), null)
  assert.ok(accessCreateError('SUPERADMIN', 'SUPERADMIN'))
})

test('nadie se deja fuera a sí mismo; solo cambia su nombre', () => {
  for (const me of [SUPER, MAMA]) {
    assert.ok(accessChangeError(me, me, { isActive: false }))
    assert.ok(accessChangeError(me, me, { googleEmail: null }))
    assert.ok(accessChangeError(me, me, { role: 'CAJERO' }))
    assert.equal(accessChangeError(me, me, { fullName: 'Nuevo nombre' }), null)
  }
})

test('un cajero no maneja accesos', () => {
  assert.ok(accessChangeError(CAJERO, { id: 'x', role: 'CAJERO' }, { isActive: false }))
  assert.ok(accessCreateError('CAJERO', 'CAJERO'))
  assert.deepEqual(assignableRoles('CAJERO'), [])
})

test('controles visibles en cada fila de Acceso', () => {
  assert.deepEqual(accessRowControls(MAMA, SUPER), { manage: false, role: false })
  assert.deepEqual(accessRowControls(MAMA, CAJERO), { manage: true, role: false })
  assert.deepEqual(accessRowControls(SUPER, MAMA), { manage: true, role: true })
  assert.deepEqual(accessRowControls(SUPER, SUPER), { manage: false, role: false })
})

test('nombre del rol para mostrar', async () => {
  const { roleLabel } = await import('../roles')
  assert.equal(roleLabel('ADMIN'), 'Administrador')
  assert.equal(roleLabel('CAJERO'), 'Cajero')
})

test('cada rol tiene su línea de qué puede hacer', () => {
  assert.match(roleHint('CAJERO'), /Vende/)
  assert.match(roleHint('ADMIN'), /precios/)
  assert.equal(roleHint('OTRO'), '')
})
