// src/services/orders.js
// ─────────────────────────────────────────────
// Stock y pedidos de Cafelito contra Business Central (vía MCP de ATICO).
//
// La vista previa SOLO lee: no llama a create-sales-order. La confirmación
// es la única operación que escribe, y cada vista previa crea un pedido
// como mucho, aunque el agente repita la llamada.
//
// Estado en memoria: válido con una sola instancia del backend. Un reinicio
// descarta las vistas previas pendientes y pone a cero el contador diario.
// ─────────────────────────────────────────────

import { randomBytes } from 'node:crypto'
import { withBcMcp } from './bcMcp.js'

export const PREVIEW_TTL_MS = 10 * 60_000
const KEEP_MS = 24 * 60 * 60_000
const DEFAULT_ITEMS = 'WRB-1000,WRB-1001,WRB-1004,WRB-1006,WRB-1007,WDB-1000'

export class OrderError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

const positiveInt = (value, fallback) => {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : fallback
}

export function loadOrderConfig(env = process.env) {
  return {
    enabled: env.ORDERS_ENABLED === 'true',
    customer: env.ORDER_CUSTOMER_NO?.trim() || '10000',
    items: (env.ORDER_ITEMS?.trim() || DEFAULT_ITEMS).split(',').map(s => s.trim().toUpperCase()).filter(Boolean),
    maxUnits: positiveInt(env.ORDER_MAX_UNITS, 20),
    maxPerDay: positiveInt(env.ORDER_MAX_PER_DAY, 10),
  }
}

/** Acepta "WRB-1007:2, WRB-1000:1" o [{ item_number, quantity }]. Suma repetidos. */
export function parseLines(input, config) {
  const raw = Array.isArray(input)
    ? input.map(l => [l?.item_number, l?.quantity])
    : String(input ?? '').split(',').map(s => s.trim()).filter(Boolean).map(s => s.split(':').map(p => p.trim()))
  if (raw.length === 0) throw new OrderError(400, 'invalid_items', 'Faltan los cafés. Formato: "WRB-1007:2, WRB-1000:1".')

  const totals = new Map()
  for (const [number, qty, ...rest] of raw) {
    const item = String(number ?? '').toUpperCase()
    const quantity = /^\d+$/.test(String(qty ?? '')) ? Number(qty) : 0
    if (!config.items.includes(item)) throw new OrderError(400, 'item_not_allowed', `El café ${item || '(vacío)'} no se vende en Cafelito.`)
    if (rest.length || quantity < 1) throw new OrderError(400, 'invalid_quantity', `La cantidad de ${item} debe ser un número entero mayor que cero.`)
    totals.set(item, (totals.get(item) ?? 0) + quantity)
  }
  const units = [...totals.values()].reduce((a, b) => a + b, 0)
  if (units > config.maxUnits) throw new OrderError(400, 'too_many_units', `El máximo por pedido es de ${config.maxUnits} bolsas.`)
  return [...totals].map(([item_number, quantity]) => ({ item_number, quantity }))
}

export function createOrderService({ config = loadOrderConfig(), bc = withBcMcp, now = Date.now } = {}) {
  const previews = new Map()
  const writes = [] // instantes en que se intentó crear un pedido (últimas 24 h)

  async function readItems(callTool) {
    // Una lectura por artículo: get-items filtra por prefijo y podría traer otros.
    const results = await Promise.all(config.items.map(n => callTool('get-items', { number_starts_with: n })))
    return config.items.flatMap((number, i) => {
      const { isError, data } = results[i]
      if (isError || !Array.isArray(data)) throw new Error('get-items no devolvió datos')
      const item = data.find(d => d.number === number)
      return item && !item.blocked && item.unitPrice > 0
        ? [{ item_number: number, name: item.displayName, price: item.unitPrice, stock: item.inventory ?? 0 }]
        : []
    })
  }

  async function getStock() {
    try {
      return await bc(readItems)
    } catch (err) {
      console.error('[orders] Lectura de BC fallida:', err.message)
      throw new OrderError(502, 'bc_unavailable', 'Ahora mismo no se puede consultar Business Central.')
    }
  }

  async function quote(lines) {
    const stock = await getStock()
    const priced = lines.map(line => {
      const item = stock.find(s => s.item_number === line.item_number)
      if (!item) throw new OrderError(409, 'item_unavailable', `El café ${line.item_number} no está disponible.`)
      if (item.stock < line.quantity) throw new OrderError(409, 'not_enough_stock', `De ${item.name} solo quedan ${item.stock} bolsas.`)
      return { ...line, name: item.name, unit_price: item.price, amount: Math.round(item.price * line.quantity * 100) / 100 }
    })
    return { lines: priced, total: Math.round(priced.reduce((s, l) => s + l.amount, 0) * 100) / 100 }
  }

  function assertEnabled() {
    if (!config.enabled) throw new OrderError(403, 'orders_disabled', 'La creación de pedidos está desactivada.')
  }

  async function preview(items) {
    const { lines, total } = await quote(parseLines(items, config))
    for (const [id, p] of previews) if (now() - p.createdAt > KEEP_MS) previews.delete(id)
    const id = randomBytes(6).toString('hex').toUpperCase()
    previews.set(id, { createdAt: now(), status: 'pending', lines, total })
    return {
      preview_id: id,
      lines,
      total,
      currency: 'USD',
      expires_in_seconds: PREVIEW_TTL_MS / 1000,
      message: 'Todavía no se ha creado nada. Lee el resumen y pide un sí antes de confirmar. Total sin impuestos.',
    }
  }

  const unknownResult = () => new OrderError(502, 'order_unknown',
    'No se sabe si el pedido se ha creado. No lo repitas: una persona debe comprobarlo en Business Central.')

  // El modelo de voz no siempre conserva el preview_id. Sin él se busca la última
  // vista previa con los mismos cafés; si una anterior quedó en duda, no se crea otra.
  function findPreview(previewId, items) {
    const id = String(previewId ?? '').trim().toUpperCase()
    if (id) return [id, previews.get(id)]
    const key = lines => lines.map(l => `${l.item_number}:${l.quantity}`).sort().join()
    const wanted = key(parseLines(items, config))
    const matches = [...previews].filter(([, p]) => key(p.lines) === wanted && now() - p.createdAt <= KEEP_MS)
    return matches.find(([, p]) => p.status === 'unknown') ?? matches.at(-1) ?? []
  }

  async function confirm({ preview_id: previewId, items, confirmed } = {}) {
    assertEnabled()
    if (confirmed !== true && confirmed !== 'true') throw new OrderError(400, 'not_confirmed', 'Falta la confirmación expresa del cliente.')
    const [id, p] = findPreview(previewId, items)
    if (!p) throw new OrderError(404, 'preview_not_found', 'No hay un resumen con esos cafés. Prepara uno y pide un sí.')
    if (p.status === 'created') return { ...p.order, already_created: true }
    if (p.status === 'unknown') throw unknownResult()
    if (p.status === 'creating') throw new OrderError(409, 'in_progress', 'El pedido ya se está creando. Espera la respuesta.')
    if (now() - p.createdAt > PREVIEW_TTL_MS) throw new OrderError(410, 'preview_expired', 'La vista previa ha caducado. Pide una nueva.')
    while (writes.length && now() - writes[0] > KEEP_MS) writes.shift()
    if (writes.length >= config.maxPerDay) throw new OrderError(429, 'daily_limit', 'Se ha alcanzado el máximo de pedidos por hoy.')

    // Reservar antes del primer await: dos confirmaciones a la vez no pasan las dos.
    p.status = 'creating'
    const slot = now()
    writes.push(slot)
    const release = () => {
      p.status = 'pending'
      const i = writes.indexOf(slot)
      if (i >= 0) writes.splice(i, 1)
    }

    try {
      const current = await quote(p.lines.map(({ item_number, quantity }) => ({ item_number, quantity })))
      if (current.total !== p.total) throw new OrderError(409, 'price_changed', 'El precio ha cambiado. Pide una vista previa nueva.')
    } catch (err) {
      release()
      throw err
    }

    const args = {
      customer_number: config.customer,
      external_document_number: `CAFELITO-${id}`,
      lines: p.lines.map(({ item_number, quantity }) => ({ item_number, quantity })),
    }
    let sent = false // a partir de aquí BC ha podido escribir
    let rejected
    try {
      const data = await bc(async callTool => {
        // Si el servidor tuviera MCP_WRITE_CONFIRMATION=off, esta primera llamada ya escribe.
        sent = true
        let result = await callTool('create-sales-order', args)
        if (!result.isError && result.data?.preview === true) {
          result = await callTool('create-sales-order', { ...args, confirmation_token: result.data.confirmation_token })
        }
        if (result.isError && result.text.includes('No se ha escrito nada')) rejected = result.text
        return result.isError ? undefined : result.data
      })
      if (data?.number) {
        p.status = 'created'
        p.order = {
          order_number: data.number,
          total: p.total,
          total_including_tax: data.totalAmountIncludingTax ?? null,
          currency: 'USD',
          reference: args.external_document_number,
        }
        console.log(`[orders] Pedido ${data.number} creado (${args.external_document_number})`)
        return p.order
      }
    } catch (err) {
      console.error(`[orders] Error al crear ${args.external_document_number}:`, err.message)
    }

    if (!sent || rejected) {
      release()
      if (rejected) console.error(`[orders] BC rechazó ${args.external_document_number}`)
      throw new OrderError(502, 'order_rejected', 'Business Central no ha aceptado el pedido. No se ha creado nada.')
    }
    p.status = 'unknown'
    console.error(`[orders] RESULTADO DESCONOCIDO: comprobar ${args.external_document_number} en BC`)
    throw unknownResult()
  }

  return { getStock, preview, confirm }
}
