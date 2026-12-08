// Event-specific read-only receiver. No order or posting method is used.
import { Router } from 'express'
import { createReceiver } from '../services/bc-shipment/receiver.mjs'
import { createShipmentLookup } from '../services/bc-shipment/bc-reader.mjs'
import { createRelay } from '../services/bc-shipment/relay.mjs'
export function createBcShipmentRouter({env=process.env,receive,limiter,logger=console}={}){
 const router=Router()
 if(limiter)router.use(limiter)
 const ready=env.BC_SHIPMENT_READER_SECRET&&env.BC_SITE_SERVICE_TOKEN&&env.BC_SITE_RELAY_KEY
 const handler=receive??(ready?createReceiver({
   config:{clientState:env.BC_SHIPMENT_CLIENT_STATE,orderNumber:env.BC_DEMO_ORDER_NUMBER,customerNumber:env.BC_DEMO_CUSTOMER_NUMBER,externalDocumentNumber:env.BC_DEMO_EXTERNAL_DOC},
   lookupShipment:createShipmentLookup({clientId:'720e619d-b11b-4035-82ec-3ab7a6621ff7',clientSecret:env.BC_SHIPMENT_READER_SECRET}),
   emit:createRelay({siteToken:env.BC_SITE_SERVICE_TOKEN,relayKey:env.BC_SITE_RELAY_KEY})
 }):async()=>({statusCode:503}))
 router.all('/',async(req,res)=>{
  res.set('Cache-Control','no-store')
  if(req.method!=='POST')return res.status(405).end()
  if(!req.is('application/json'))return res.status(415).end()
  try {
   const result=await handler(req.body)
   // Only coarse operational outcomes; never log request bodies or credential values.
   if(result.statusCode===401)logger.warn('BC shipment webhook: authentication rejected', {credentialPresent: typeof req.body?.clientState === 'string' && req.body.clientState.length > 0})
   if(result.statusCode===503)logger.warn('BC shipment webhook: processing unavailable')
   return res.status(result.statusCode).end()
  }catch{logger.warn('BC shipment webhook: processing unavailable');return res.status(503).end()}
 })
 return router
}
