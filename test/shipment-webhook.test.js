import {describe,it,expect,vi} from 'vitest'
import express from 'express'
import {createBcShipmentRouter} from '../src/routes/bc-shipment.js'
async function testServer(fn, receive, logger={warn:()=>{}}){
 const app=express();app.use(express.json({limit:'64kb'}));app.use('/api/webhooks/bc-shipment',createBcShipmentRouter({receive,logger}));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))});
 try{await fn('http://127.0.0.1:'+server.address().port)}finally{await new Promise(resolve=>server.close(resolve))}
}
describe('BC shipment webhook',()=>{
 it('uses POST only and keeps response body empty',async()=>{const receive=vi.fn(async()=>({statusCode:204}));await testServer(async url=>{
  expect((await fetch(url+'/api/webhooks/bc-shipment')).status).toBe(405);
  const r=await fetch(url+'/api/webhooks/bc-shipment',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});expect(r.status).toBe(204);expect(await r.text()).toBe('');expect(receive).toHaveBeenCalledTimes(1)
 },receive)});
 it('returns only a status on processing failure',async()=>{await testServer(async url=>{const r=await fetch(url+'/api/webhooks/bc-shipment',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});expect(r.status).toBe(503);expect(await r.text()).toBe('')},async()=>{throw Error('private fixture')})});
 it('logs only a generic diagnostic and keeps the response empty',async()=>{const logger={warn:vi.fn()};await testServer(async url=>{const response=await fetch(url+'/api/webhooks/bc-shipment',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientState:'synthetic-placeholder'})});expect(response.status).toBe(401);expect(await response.text()).toBe('');expect(logger.warn).toHaveBeenCalledWith('BC shipment webhook: authentication rejected',{credentialPresent:true});expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('synthetic-placeholder')},async()=>({statusCode:401}),logger)});
})
