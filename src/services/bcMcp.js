// src/services/bcMcp.js
// ─────────────────────────────────────────────
// Cliente mínimo del MCP de ATICO (Streamable HTTP).
// Una sesión por operación: initialize → tools/call(s) → DELETE.
// ─────────────────────────────────────────────

const PROTOCOL = '2025-06-18'
const TIMEOUT_MS = 15_000

/** Extrae la respuesta JSON-RPC con ese id de un cuerpo JSON o SSE. */
export function parseRpc(body, contentType, id) {
  const messages = contentType.includes('text/event-stream')
    ? body.split(/\r?\n\r?\n/).flatMap(event => {
        const data = event.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n')
        return data ? [JSON.parse(data)] : []
      })
    : [JSON.parse(body)]
  const message = messages.find(m => m.id === id)
  if (!message) throw new Error('MCP: respuesta sin resultado')
  if (message.error) throw new Error(`MCP: ${message.error.message}`)
  return message.result
}

/**
 * Abre una sesión, ejecuta fn(callTool) y la cierra.
 * callTool devuelve { isError, text, data }.
 */
export async function withBcMcp(fn, { url = process.env.BC_MCP_URL, key = process.env.BC_MCP_KEY, fetchImpl = fetch } = {}) {
  if (!url) throw new Error('BC_MCP_URL no configurada')
  let sessionId
  let nextId = 1

  const headers = () => ({
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...(sessionId ? { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': PROTOCOL } : {}),
  })

  async function send(method, params, notification = false) {
    const id = notification ? undefined : nextId++
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id }), method, ...(params ? { params } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`MCP: HTTP ${res.status}`)
    sessionId ??= res.headers.get('mcp-session-id') ?? undefined
    const body = await res.text()
    return notification ? undefined : parseRpc(body, res.headers.get('content-type') ?? '', id)
  }

  await send('initialize', {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: 'cafelito-backend', version: '1.0.0' },
  })
  try {
    await send('notifications/initialized', undefined, true)
    return await fn(async (name, args = {}) => {
      const result = await send('tools/call', { name, arguments: args })
      return {
        isError: result.isError === true,
        text: (result.content ?? []).map(c => c.text ?? '').join('\n'),
        data: result._meta?.data,
      }
    })
  } finally {
    if (sessionId) {
      fetchImpl(url, { method: 'DELETE', headers: headers(), signal: AbortSignal.timeout(5_000) }).catch(() => {})
    }
  }
}
