# Herramientas REST del agente de voz

VocalBridge no consigue usar el MCP desde que su modelo de fondo es Claude 5.5: pasa la consulta a Gemini, que no recibe las herramientas MCP. Las *Custom API tools* sí llegan a Gemini (comprobado el 07/12/2026), así que el agente habla con este backend y el backend usa el MCP de ATICO.

| Endpoint | Escribe en BC | Uso |
|---|---|---|
| `GET /api/agent/stock` | No | Precio y stock reales de los cafés de la tienda |
| `POST /api/agent/order-preview` | No | `{ "items": "WRB-1007:2, WRB-1000:1" }` → resumen, total y `preview_id` |
| `POST /api/agent/order-confirm` | **Sí** | `{ "items": "WRB-1007:2", "confirmed": "true" }` → número de pedido. Busca la última vista previa con esos mismos cafés; también acepta `preview_id` |

## Protecciones

- Clave obligatoria (`AGENT_API_KEY`) en `X-API-Key` o `Authorization: Bearer`. Sin clave configurada responden 503.
- `ORDERS_ENABLED` debe ser exactamente `true` para crear pedidos.
- Cliente fijo (`ORDER_CUSTOMER_NO`, Cafe Aurora). El agente no puede elegir otro ni fijar precios.
- Solo los cafés de `ORDER_ITEMS`, máximo `ORDER_MAX_UNITS` bolsas por pedido y `ORDER_MAX_PER_DAY` pedidos cada 24 h.
- La vista previa caduca a los 10 minutos y crea un pedido como mucho, aunque se repita la confirmación.
- Si la respuesta de BC se pierde, devuelve `order_unknown` y no reintenta. Busca en BC la referencia externa `CAFELITO-<preview_id>`.

Límites conocidos: el estado está en memoria, así que hace falta **una sola instancia** y un reinicio pone a cero el contador diario. El «sí» del cliente lo interpreta el agente; el backend no puede oírlo. El límite de crédito no bloquea el pedido.

## Configuración

1. Genera la clave y guárdala en tu gestor de contraseñas:

   ```powershell
   node -p "require('crypto').randomBytes(32).toString('hex')"
   ```

2. Railway, servicio del backend: `AGENT_API_KEY`, `BC_MCP_URL=https://patient-intuition-production.up.railway.app/mcp` y `ORDERS_ENABLED=false`.
3. VocalBridge, Custom API tools. En las tres: autenticación **Bearer token**, la misma clave.

| Nombre | Método y ruta | Parámetros | Descripción |
|---|---|---|---|
| `cafelito_stock` | GET `/api/agent/stock` | — | Precio en US$ y stock reales de los cafés. Solo lectura. |
| `cafelito_order_preview` | POST `/api/agent/order-preview` | `items` (texto) | Prepara el resumen de un pedido sin crearlo. `items` con formato `WRB-1007:2, WRB-1000:1`. |
| `cafelito_order_confirm` | POST `/api/agent/order-confirm` | `items`, `confirmed` (texto) | Crea el pedido real. Solo tras un sí expreso del cliente al resumen. |

4. Prueba en el entorno «Pruebas» con `ORDERS_ENABLED=false`: stock, resumen y «los pedidos están desactivados».
5. Cambia `ORDERS_ENABLED` a `true` y haz un pedido de una bolsa.

## Bloque para el prompt

Sustituye la sección «Herramientas Business Central (MCP)» y las reglas 1 a 5. Las reglas 6 (voz) y 7 (pantalla) se quedan.

```text
## Herramientas de la tienda

Solo tienes estas tres. No existen get-items, get-customers ni
create-sales-order: no intentes usarlas.
  cafelito_stock          precio y stock reales
  cafelito_order_preview  prepara el resumen, no crea nada
  cafelito_order_confirm  crea el pedido real

Reglas:

1. CATÁLOGO — para precio o stock usa siempre cafelito_stock; nunca
   inventes datos. Códigos: WRB-1000 Colombia · WRB-1001 Brasil ·
   WRB-1006 Etiopía · WRB-1004 Kenia · WDB-1000 Colombia Decaf ·
   WRB-1007 Hawaii. Si no hay stock, ofrece una alternativa.

2. PEDIDOS — cuando recibas checkout_cart o te pidan café de viva voz:
   (a) los pedidos van siempre a nombre de Cafe Aurora. Dilo; si piden
       otro cliente, explica que desde aquí no se puede;
   (b) llama a cafelito_order_preview con todos los cafés juntos, por
       ejemplo items = "WRB-1007:2, WRB-1000:1";
   (c) lee cantidades y total, di que es sin impuestos y pide un sí;
   (d) solo con un sí claro a ese resumen, llama a cafelito_order_confirm
       con los mismos items del resumen y confirmed = "true", sin
       preparar otro resumen. Al pedirlo, di los cafés, las cantidades y
       que el cliente ya ha dicho que sí. Si cambia algo, prepara un
       resumen nuevo y pide otro sí;
   (e) lee despacio el order_number que devuelva y envía order_created
       con { order_number, total }. Nunca inventes un número de pedido.

3. ERRORES — si devuelve order_unknown, no lo repitas ni prepares otro
   pedido: di que una persona lo va a comprobar. En los demás casos,
   explica el mensaje recibido con naturalidad.

4. No puedes consultar, cambiar ni anular pedidos. Dilo si te lo piden.
```

## Superficie para agentes personales (solo lectura)

`GET /api/merchant/stock` requiere `Authorization: Bearer <MERCHANT_READ_KEY>`, independiente de `AGENT_API_KEY`. Si falta la configuración, devuelve 503. No expone vista previa ni confirmación ni acepta métodos de escritura. Reutiliza la lectura de stock de BC y mantiene `ORDERS_ENABLED` intacto. Moneda publicada por el backend: USD; base fiscal no verificada (UNKNOWN). No es una cotización vinculante.
