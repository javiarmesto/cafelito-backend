import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import express from 'express'
import { PREVIEW_TTL_MS, createOrderService, loadOrderConfig, parseLines } from '../src/services/orders.js'
import { parseRpc, withBcMcp } from '../src/services/bcMcp.js'
import { createAgentRouter } from '../src/routes/agent.js'

const config = loadOrderConfig({ ORDERS_ENABLED: 'true', ORDER_MAX_PER_DAY: '2' })

// MCP simulado: cada create sin token devuelve vista previa; con token, crea.
function fakeBc({ price = 37, stock = 100, create } = {}) {
  const state = { price, stock, calls: [], created: 0 }
  const callTool = async (name, args) => {
    state.calls.push({ name, args })
    if (name === 'get-items') {
      const number = args.number_starts_with
      return { isError: false, text: '', data: [{ number, displayName: number, unitPrice: state.price, inventory: state.stock }] }
    }
    if (create) return create(args, state)
    if (!args.confirmation_token) return { isError: false, text: '', data: { preview: true, confirmation_token: 'tok' } }
    state.created++
    return { isError: false, text: '', data: { number: `S-ORD${state.created}`, totalAmountIncludingTax: 80 } }
  }
  state.bc = fn => fn(callTool)
  state.writes = () => state.calls.filter(c => c.name === 'create-sales-order')
  return state
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('parseLines', () => {
  it('acepta texto y lista, y suma repetidos', () => {
    expect(parseLines('wrb-1007:2, WRB-1000:1, WRB-1007:1', config)).toEqual([
      { item_number: 'WRB-1007', quantity: 3 }, { item_number: 'WRB-1000', quantity: 1 },
    ])
    expect(parseLines([{ item_number: 'WRB-1007', quantity: 2 }], config)).toEqual([{ item_number: 'WRB-1007', quantity: 2 }])
  })

  it.each([
    ['', 'invalid_items'], ['1000:1', 'item_not_allowed'], ['WRB-1007', 'invalid_quantity'], ['WRB-1007:0', 'invalid_quantity'],
    ['WRB-1007:-1', 'invalid_quantity'], ['WRB-1007:1.5', 'invalid_quantity'], ['WRB-1007:21', 'too_many_units'],
    ['WRB-1007:15,WRB-1000:6', 'too_many_units'],
  ])('rechaza %j', (input, code) => {
    expect(() => parseLines(input, config)).toThrow(expect.objectContaining({ code }))
  })
})

describe('pedidos', () => {
  it('la vista previa no llama nunca a create-sales-order', async () => {
    const bc = fakeBc()
    const p = await createOrderService({ config, bc: bc.bc }).preview('WRB-1007:2')
    expect(p).toMatchObject({ total: 74, currency: 'USD' })
    expect(bc.writes()).toHaveLength(0)
  })

  it('crea un solo pedido, para el cliente fijo, aunque se repita la confirmación', async () => {
    const bc = fakeBc()
    const s = createOrderService({ config, bc: bc.bc })
    const { preview_id } = await s.preview('WRB-1007:2')
    expect(await s.confirm({ preview_id, confirmed: true })).toMatchObject({ order_number: 'S-ORD1', total: 74, total_including_tax: 80 })
    expect(await s.confirm({ preview_id, confirmed: 'true' })).toMatchObject({ order_number: 'S-ORD1', already_created: true })
    expect(bc.created).toBe(1)
    expect(bc.writes()[1].args).toEqual({
      customer_number: '10000', external_document_number: `CAFELITO-${preview_id}`,
      lines: [{ item_number: 'WRB-1007', quantity: 2 }], confirmation_token: 'tok',
    })
  })

  it('dos confirmaciones simultáneas crean un solo pedido', async () => {
    const bc = fakeBc()
    const s = createOrderService({ config, bc: bc.bc })
    const { preview_id } = await s.preview('WRB-1007:1')
    const results = await Promise.allSettled([s.confirm({ preview_id, confirmed: true }), s.confirm({ preview_id, confirmed: true })])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(bc.created).toBe(1)
  })

  it('no escribe sin interruptor, sin confirmación o con vista previa desconocida', async () => {
    const bc = fakeBc()
    const off = createOrderService({ config: loadOrderConfig({}), bc: bc.bc })
    const { preview_id } = await off.preview('WRB-1007:1')
    await expect(off.confirm({ preview_id, confirmed: true })).rejects.toMatchObject({ code: 'orders_disabled' })
    const s = createOrderService({ config, bc: bc.bc })
    const p = await s.preview('WRB-1007:1')
    await expect(s.confirm({ preview_id: p.preview_id, confirmed: undefined })).rejects.toMatchObject({ code: 'not_confirmed' })
    await expect(s.confirm({ preview_id: 'NOPE', confirmed: true })).rejects.toMatchObject({ code: 'preview_not_found' })
    expect(bc.writes()).toHaveLength(0)
  })

  it('caduca, y detecta cambio de precio o falta de stock antes de escribir', async () => {
    const bc = fakeBc()
    let time = 1_000
    const s = createOrderService({ config, bc: bc.bc, now: () => time })
    const a = await s.preview('WRB-1007:1')
    time += PREVIEW_TTL_MS + 1
    await expect(s.confirm({ preview_id: a.preview_id, confirmed: true })).rejects.toMatchObject({ code: 'preview_expired' })
    const b = await s.preview('WRB-1007:1')
    bc.price = 40
    await expect(s.confirm({ preview_id: b.preview_id, confirmed: true })).rejects.toMatchObject({ code: 'price_changed' })
    bc.stock = 0
    await expect(s.confirm({ preview_id: b.preview_id, confirmed: true })).rejects.toMatchObject({ code: 'not_enough_stock' })
    expect(bc.writes()).toHaveLength(0)
  })

  it('sin preview_id confirma la última vista previa con los mismos cafés', async () => {
    const bc = fakeBc()
    const s = createOrderService({ config, bc: bc.bc })
    await s.preview('WRB-1007:2, WRB-1000:1')
    await expect(s.confirm({ items: 'WRB-1007:3', confirmed: true })).rejects.toMatchObject({ code: 'preview_not_found' })
    const order = await s.confirm({ items: 'WRB-1000:1, WRB-1007:2', confirmed: 'true' })
    expect(order.order_number).toBe('S-ORD1')
    expect(await s.confirm({ items: 'WRB-1007:2, WRB-1000:1', confirmed: true })).toMatchObject({ order_number: 'S-ORD1', already_created: true })
    await s.preview('WRB-1007:2, WRB-1000:1')
    expect(await s.confirm({ items: 'WRB-1007:2, WRB-1000:1', confirmed: true })).toMatchObject({ order_number: 'S-ORD2' })
    expect(bc.created).toBe(2)
  })

  it('respeta el máximo diario', async () => {
    const bc = fakeBc()
    const s = createOrderService({ config, bc: bc.bc })
    for (let i = 0; i < 2; i++) await s.confirm({ ...(await s.preview('WRB-1007:1')), confirmed: true })
    const third = await s.preview('WRB-1007:1')
    await expect(s.confirm({ preview_id: third.preview_id, confirmed: true })).rejects.toMatchObject({ code: 'daily_limit' })
    expect(bc.created).toBe(2)
  })

  it('si la escritura se corta, no la repite', async () => {
    const bc = fakeBc({
      create: async args => {
        if (args.confirmation_token) throw new Error('timeout')
        return { isError: false, text: '', data: { preview: true, confirmation_token: 'tok' } }
      },
    })
    const s = createOrderService({ config, bc: bc.bc })
    const { preview_id } = await s.preview('WRB-1007:1')
    await expect(s.confirm({ preview_id, confirmed: true })).rejects.toMatchObject({ code: 'order_unknown' })
    await expect(s.confirm({ preview_id, confirmed: true })).rejects.toMatchObject({ code: 'order_unknown' })
    await s.preview('WRB-1007:1') // ni con un resumen nuevo de lo mismo
    await expect(s.confirm({ items: 'WRB-1007:1', confirmed: true })).rejects.toMatchObject({ code: 'order_unknown' })
    expect(bc.writes()).toHaveLength(2)
  })

  it('si BC rechaza el pedido sin escribir, se puede reintentar', async () => {
    const bc = fakeBc({ create: async () => ({ isError: true, text: 'No se puede continuar. No se ha escrito nada.' }) })
    const s = createOrderService({ config, bc: bc.bc })
    const { preview_id } = await s.preview('WRB-1007:1')
    for (let i = 0; i < 3; i++) await expect(s.confirm({ preview_id, confirmed: true })).rejects.toMatchObject({ code: 'order_rejected' })
  })

  it('no duplica si el MCP escribe ya en la primera llamada', async () => {
    const bc = fakeBc({ create: async () => ({ isError: false, text: '', data: { number: 'S-ORD9' } }) })
    const s = createOrderService({ config, bc: bc.bc })
    const { preview_id } = await s.preview('WRB-1007:1')
    expect(await s.confirm({ preview_id, confirmed: true })).toMatchObject({ order_number: 'S-ORD9' })
    expect(bc.writes()).toHaveLength(1)
  })
})

describe('cliente MCP', () => {
  it('lee respuestas SSE y JSON', () => {
    const msg = JSON.stringify({ jsonrpc: '2.0', id: 2, result: { ok: 1 } })
    expect(parseRpc(`event: message\ndata: {"method":"ping"}\n\nevent: message\ndata: ${msg}\n\n`, 'text/event-stream', 2)).toEqual({ ok: 1 })
    expect(parseRpc(msg, 'application/json', 2)).toEqual({ ok: 1 })
  })

  it('abre sesión, llama con ella y la cierra', async () => {
    const seen = []
    const fetchImpl = async (_url, init) => {
      const body = init.body ? JSON.parse(init.body) : {}
      seen.push([init.method, body.method, init.headers['Mcp-Session-Id']])
      return new Response(JSON.stringify({ id: body.id, result: { content: [{ text: 'hola' }], _meta: { data: [1] } } }),
        { headers: { 'content-type': 'application/json', 'mcp-session-id': 's1' } })
    }
    const result = await withBcMcp(call => call('get-items'), { url: 'http://mcp.test', fetchImpl })
    expect(result).toEqual({ isError: false, text: 'hola', data: [1] })
    expect(seen).toEqual([
      ['POST', 'initialize', undefined], ['POST', 'notifications/initialized', 's1'], ['POST', 'tools/call', 's1'], ['DELETE', undefined, 's1'],
    ])
  })
})

describe('rutas /api/agent', () => {
  async function withServer(fn) {
    const app = express().use(express.json())
    app.use('/api/agent', createAgentRouter({ service: createOrderService({ config, bc: fakeBc().bc }) }))
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
    try {
      await fn(`http://127.0.0.1:${server.address().port}/api/agent`)
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  }

  it('cerradas sin clave configurada y con clave incorrecta', () => withServer(async url => {
    vi.stubEnv('AGENT_API_KEY', '')
    expect((await fetch(`${url}/stock`)).status).toBe(503)
    vi.stubEnv('AGENT_API_KEY', 'test-key')
    expect((await fetch(`${url}/stock`)).status).toBe(401)
    expect((await fetch(`${url}/order-confirm`, { method: 'POST', headers: { 'x-api-key': 'otra' } })).status).toBe(401)
  }))

  it('stock, vista previa y confirmación con clave', () => withServer(async url => {
    vi.stubEnv('AGENT_API_KEY', 'test-key')
    const headers = { 'x-api-key': 'test-key', 'content-type': 'application/json' }
    const post = (path, body) => fetch(`${url}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    const stock = await (await fetch(`${url}/stock`, { headers: { authorization: 'Bearer test-key' } })).json()
    expect(stock.items).toHaveLength(6)
    const { preview_id } = await (await post('order-preview', { items: 'WRB-1007:1' })).json()
    expect(await (await post('order-confirm', { preview_id, confirmed: 'true' })).json()).toMatchObject({ order_number: 'S-ORD1' })
    const bad = await post('order-preview', { items: 'XXX:1' })
    expect([bad.status, (await bad.json()).error]).toEqual([400, 'item_not_allowed'])
  }))
})
