import { createHash, timingSafeEqual } from 'node:crypto';
export const CONFIG=Object.freeze({environment:'Capsula30',companyName:'Capsula US',companyId:'7991e23f-19f2-f111-84e4-7c1e5210c29f',appId:'6f2c034f-5ebe-4eae-b34c-90a0d4e87687',eventName:'SalesShipmentPosted'});
const sha=v=>createHash('sha256').update(v,'utf8').digest();
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&timingSafeEqual(sha(a),sha(b));
const guid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower=v=>typeof v==='string'?v.toLowerCase():'';
const bounded=v=>typeof v==='string'&&Boolean(v.trim())&&v.length<=100;

// Sole responsibility: normalize a notification AFTER reading the official shipment.
// Event-controlled URLs are never accessed. The caller supplies a fixed BC resolver.
export async function verifyAndNormalize(notification, config, lookupShipment){
 if(!bounded(config?.orderNumber)||!bounded(config?.customerNumber)||typeof config?.clientState!=='string'||config.clientState.length<16)return {status:'disabled'};
 if(!notification||typeof notification!=='object'||!eq(notification.clientState,config.clientState))return {status:'unauthorized'};
 if(notification.eventName!==CONFIG.eventName||lower(notification.appId)!==CONFIG.appId||lower(notification.companyId)!==CONFIG.companyId||notification.companyName!==CONFIG.companyName)return {status:'ignored'};
 const id=notification.payload?.SalesShipmentId;
 if(typeof id!=='string'||!guid.test(id)||typeof notification.timestamp!=='string'||!Number.isFinite(Date.parse(notification.timestamp)))return {status:'invalid'};
 let record;try{record=await lookupShipment(id.toLowerCase())}catch{return {status:'unknown'}}
 if(!record||typeof record.id!=='string'||record.id.toLowerCase()!==id.toLowerCase()||record.orderNumber!==config.orderNumber||record.customerNumber!==config.customerNumber)return {status:'ignored'};
 if(config.externalDocumentNumber&&record.externalDocumentNumber!==config.externalDocumentNumber)return {status:'ignored'};
 if(!bounded(record.number)||typeof record.postingDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(record.postingDate))return {status:'unknown'};
 const digest=createHash('sha256').update(`${CONFIG.companyId}:${id.toLowerCase()}`).digest('hex');
 return {status:'verified',event:{eventId:`bc-shipment-${digest}`,name:'shipment.registered',timestamp:new Date(notification.timestamp).toISOString(),data:{order_number:config.orderNumber,shipment_number:record.number,posting_date:record.postingDate,status:'SHIPMENT_POSTED',test_environment:true,source:'Business Central Capsula30 / Capsula US'},cursor:null}};
}
