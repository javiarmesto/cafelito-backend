// src/routes/agent.js
// ─────────────────────────────────────────────
// Herramientas REST del agente de voz (Custom API tools de VocalBridge).
//
// GET  /api/agent/stock           precio y stock reales de BC
// POST /api/agent/order-preview   { items: "WRB-1007:2" } → resumen, no escribe
// POST /api/agent/order-confirm   { preview_id, confirmed } → crea el pedido
// ─────────────────────────────────────────────

import { Router } from 'express'
import { requireAgentKey } from '../middleware/requireAgentKey.js'
import { OrderError, createOrderService } from '../services/orders.js'

export function createAgentRouter({ service = createOrderService(), limiter } = {}) {
  const router = Router()
  router.use(requireAgentKey)
  if (limiter) router.use(limiter) // tras la clave: llamadas anónimas no gastan el cupo

  const handle = fn => async (req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      res.json(await fn(req))
    } catch (err) {
      if (err instanceof OrderError) return res.status(err.status).json({ error: err.code, message: err.message })
      console.error('[agent] Error:', err.message)
      res.status(500).json({ error: 'internal', message: 'Error interno.' })
    }
  }

  router.get('/stock', handle(async () => ({ currency: 'USD', unit: 'bolsa de 250 g', items: await service.getStock() })))
  router.post('/order-preview', handle(req => service.preview(req.body?.items)))
  router.post('/order-confirm', handle(req => service.confirm(req.body?.preview_id, req.body?.confirmed)))
  return router
}
