/**
 * Enlaces para conectar Telegram: el de uno mismo vence a los 15 minutos; el
 * que un administrador crea para otra persona no vence (los dos sirven una vez).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LINK_NO_EXPIRY, linkExpiresAt, linkNeverExpires } from '../chat-flow'

const NOW = Date.UTC(2026, 11, 16, 13, 0)

test('enlace para uno mismo: vence a los 15 minutos', () => {
  const at = linkExpiresAt(false, NOW)
  assert.equal(at.getTime() - NOW, 15 * 60_000)
  assert.equal(linkNeverExpires(at), false)
})

test('enlace para otra persona (por ejemplo, la mamá): no vence', () => {
  const at = linkExpiresAt(true, NOW)
  assert.equal(at.getTime(), LINK_NO_EXPIRY.getTime())
  assert.equal(linkNeverExpires(at), true)
  assert.equal(linkNeverExpires(at.toISOString()), true, 'también desde el texto que va a la pantalla')
})

test('un enlace anulado (vencido ahora) ya no cuenta como que no vence', () => {
  assert.equal(linkNeverExpires(new Date(NOW)), false)
})
