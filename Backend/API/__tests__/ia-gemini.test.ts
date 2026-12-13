/**
 * El texto lo interpreta primero Gemini (Hydrogen). Si falla, se satura o tarda,
 * responde Groq como antes, para que el asistente nunca se quede sin respuesta.
 */
import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { interpretText, type CatalogProduct } from '../assistant'

const catalog: CatalogProduct[] = [
  {
    id: 'p1',
    sku: 'S1',
    name: 'Cemento Portland 50kg',
    unit: 'BOLSA',
    basePrice: 38,
    stock: 40,
    lastCostBase: null,
    presentations: [{ id: null, name: 'BOLSA', unit: 'BOLSA', factor: 1, price: 38, override: false, isDefault: true }],
  },
]

const answer = (respuesta: string) =>
  JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ intencion: 'PREGUNTA', respuesta, movimientos: [] }) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  })

interface Seen {
  url: string
  body: { model: string; messages: Array<{ role: string }> }
}
let seen: Seen[] = []
const realFetch = globalThis.fetch
const env = { ...process.env }

function mockFetch(gemini: () => Response | Promise<Response>) {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url)
    seen.push({ url: u, body: JSON.parse(String(init?.body)) })
    if (u.includes('generativelanguage')) return gemini()
    return new Response(answer('Groq: S/ 38'), { status: 200 })
  }) as typeof fetch
}

beforeEach(() => {
  seen = []
  process.env.GROQ_API_KEY = 'groq-prueba'
  process.env.GEMINI_API_KEY = 'gemini-prueba'
  delete process.env.GEMINI_MODEL
  delete process.env.GROQ_MODEL
})
afterEach(() => {
  globalThis.fetch = realFetch
  process.env = { ...env }
})

test('responde Gemini 4 Hydrogen y Groq no se llama', async () => {
  mockFetch(() => new Response(answer('Gemini: S/ 38'), { status: 200 }))
  const r = await interpretText('precio del cemento', catalog)
  assert.match(r.respuesta ?? '', /Gemini/)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].body.model, 'gemini-4-hydrogen')
  // Gemini recibe un solo mensaje de sistema, al inicio
  assert.equal(seen[0].body.messages.filter((m) => m.role === 'system').length, 1)
  assert.equal(seen[0].body.messages[0].role, 'system')
})

test('Gemini saturado: responde Groq', async () => {
  mockFetch(() => new Response('{"error":{"message":"overloaded"}}', { status: 503 }))
  const r = await interpretText('precio del cemento', catalog)
  assert.match(r.respuesta ?? '', /Groq/)
  assert.equal(seen.length, 2)
  assert.equal(seen[1].body.model, 'openai/gpt-oss-120b')
})

test('Gemini sin conexión o muy lento: responde Groq', async () => {
  mockFetch(() => Promise.reject(new Error('The operation was aborted due to timeout')))
  const r = await interpretText('precio del cemento', catalog)
  assert.match(r.respuesta ?? '', /Groq/)
})

test('Gemini con respuesta rara: responde Groq', async () => {
  mockFetch(() => new Response(JSON.stringify({ choices: [{ message: { content: 'no es json' } }] }), { status: 200 }))
  const r = await interpretText('precio del cemento', catalog)
  assert.match(r.respuesta ?? '', /Groq/)
})

test('sin clave de Gemini: solo Groq, como antes', async () => {
  delete process.env.GEMINI_API_KEY
  mockFetch(() => new Response(answer('Gemini'), { status: 200 }))
  const r = await interpretText('precio del cemento', catalog)
  assert.match(r.respuesta ?? '', /Groq/)
  assert.equal(seen.length, 1)
  assert.ok(seen[0].url.includes('groq.com'))
})

// Tiempos: Hydrogen tiene hasta 35 s y Groq usa lo que quede del minuto
function spyTimeouts() {
  const real = AbortSignal.timeout.bind(AbortSignal)
  const asked: number[] = []
  AbortSignal.timeout = (ms: number) => {
    asked.push(ms)
    return real(ms)
  }
  return { asked, restore: () => (AbortSignal.timeout = real) }
}

test('Hydrogen tiene hasta 35 segundos para pensar', async () => {
  const spy = spyTimeouts()
  try {
    mockFetch(() => new Response(answer('Gemini: S/ 38'), { status: 200 }))
    await interpretText('precio del cemento', catalog)
    assert.deepEqual(spy.asked, [35_000])
  } finally {
    spy.restore()
  }
})

test('si Hydrogen se tardó, Groq hace un solo intento rápido y no se pasa del minuto', async () => {
  const spy = spyTimeouts()
  const realNow = Date.now
  let extra = 0
  Date.now = () => realNow() + extra
  try {
    let groqCalls = 0
    globalThis.fetch = (async (url: string | URL) => {
      if (String(url).includes('generativelanguage')) {
        extra += 35_000 // Hydrogen agotó su tiempo
        throw new Error('The operation was aborted due to timeout')
      }
      groqCalls++
      extra += 12_000 // Groq al límite: pide esperar 10 s
      return new Response('{"error":{"message":"Rate limit reached. Please try again in 10s."}}', { status: 429 })
    }) as typeof fetch
    await assert.rejects(interpretText('precio del cemento', catalog))
    assert.equal(groqCalls, 1, 'no reintenta sin tiempo')
    assert.ok(spy.asked[1] <= 17_000, `Groq con lo que queda: ${spy.asked[1]}`)
  } finally {
    Date.now = realNow
    spy.restore()
  }
})
