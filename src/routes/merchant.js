// Merchant catalog surface for personal agents. No order APIs or agent-write key.
import { Router } from 'express'
import { createHash, timingSafeEqual } from 'node:crypto'
import { createOrderService, loadOrderConfig, OrderError } from '../services/orders.js'

const digest = value => createHash('sha256').update(value, 'utf8').digest()

export function createMerchantRouter({ env = process.env, getStock, limiter } = {}) {
  const router = Router()
  // Explicitly disable the order service's writes, independently of ORDERS_ENABLED.
  const readStock = getStock ?? createOrderService({ config: { ...loadOrderConfig(env), enabled: false } }).getStock
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET') return res.status(405).json({ error: 'read_only' })
    const expected = env.MERCHANT_READ_KEY
    if (!expected) return res.status(503).json({ error: 'merchant_read_disabled' })
    const given = /^Bearer\s+([^\s]+)$/i.exec(req.get('authorization') || '')?.[1]
    if (!given || !timingSafeEqual(digest(given), digest(expected))) return res.status(401).json({ error: 'unauthorized' })
    next()
  })
  if (limiter) router.use(limiter)
  router.get('/stock', async (_req, res) => {
    try {
      const items = await readStock()
      // Existing Cafelito stock API reports USD. Tax basis is not verified.
      res.json({ currency: 'USD', unit: 'bolsa de 250 g', tax_basis: 'UNKNOWN', items })
    } catch (error) {
      if (error instanceof OrderError) return res.status(error.status).json({ error: error.code })
      return res.status(502).json({ error: 'bc_unavailable' })
    }
  })
  return router
}
