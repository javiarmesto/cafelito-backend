// src/middleware/requireAgentKey.js
// ─────────────────────────────────────────────
// Clave del agente de voz (AGENT_API_KEY), en X-API-Key o
// Authorization: Bearer. Sin clave configurada, siempre cerrado.
// ─────────────────────────────────────────────

import { createHash, timingSafeEqual } from 'node:crypto'

const sha256 = value => createHash('sha256').update(value, 'utf8').digest()

export function requireAgentKey(req, res, next) {
  const expected = process.env.AGENT_API_KEY
  if (!expected) return res.status(503).json({ error: 'agent_api_disabled' })
  const given = req.get('x-api-key') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!given || !timingSafeEqual(sha256(given), sha256(expected))) {
    return res.status(401).json({ error: 'unauthorized' })
  }
  next()
}
