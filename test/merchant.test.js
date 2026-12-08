import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import express from 'express'
import { createMerchantRouter } from '../src/routes/merchant.js'
import { createAgentRouter } from '../src/routes/agent.js'

async function withServer(fn, env = { MERCHANT_READ_KEY: 'test-read-only-secret' }) {
  const getStock = vi.fn(async () => [{ item_number: 'WRB-1000', name: 'Colombia', price: 9, stock: 12 }])
  const app = express()
  app.use(express.json())
  app.use('/api/merchant', createMerchantRouter({ getStock, env }))
  app.use('/api/agent', createAgentRouter({ service: { getStock, confirm: vi.fn(), preview: vi.fn() } }))
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  try { await fn(`http://127.0.0.1:${server.address().port}`, getStock) } finally { await new Promise(resolve => server.close(resolve)) }
}
beforeEach(() => vi.stubEnv('AGENT_API_KEY', 'test-voice-key'))
afterEach(() => vi.unstubAllEnvs())
const bearer = { Authorization: 'Bearer test-read-only-secret' }
describe('merchant read-only access', () => {
  it('returns catalogue data only for a valid read-only token', async () => withServer(async (url, read) => {
    const response=await fetch(url+'/api/merchant/stock',{headers:bearer}); expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({currency:'USD',unit:'bolsa de 250 g',tax_basis:'UNKNOWN',items:[{item_number:'WRB-1000',stock:12}]}); expect(read).toHaveBeenCalledTimes(1)
    expect(response.headers.get('cache-control')).toBe('no-store')
  }))
  it('fails closed without key', async () => withServer(async (url, read) => { expect((await fetch(url+'/api/merchant/stock',{headers:bearer})).status).toBe(503); expect(read).not.toHaveBeenCalled() }, {}))
  it('rejects missing and incorrect token without querying BC', async () => withServer(async (url, read) => {
    for(const headers of [{},{Authorization:'Bearer invalid'},{Authorization:'Bearer test-voice-key'}]) expect((await fetch(url+'/api/merchant/stock',{headers})).status).toBe(401)
    expect(read).not.toHaveBeenCalled()
  }))
  it('rejects order writes and other routes', async () => withServer(async (url, read) => {
    for(const path of ['/api/merchant/stock','/api/merchant/order-confirm','/api/agent/order-confirm']) expect((await fetch(url+path,{method:'POST',headers:bearer})).ok).toBe(false)
    expect((await fetch(url+'/api/agent/stock',{headers:bearer})).status).toBe(401)
    expect(read).not.toHaveBeenCalled()
  }))
})
