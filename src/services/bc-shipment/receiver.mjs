import { verifyAndNormalize } from './bridge.mjs';
// Adapt to the host's POST handler; never print payload, credential or identifiers.
export function createReceiver({config,lookupShipment,emit}={}){
 return async function receive(body){
  if(typeof lookupShipment!=='function'||typeof emit!=='function')return {statusCode:503};
  const result=await verifyAndNormalize(body,config,lookupShipment);
  switch(result.status){
   case 'unauthorized':return {statusCode:401};
   case 'invalid':return {statusCode:400};
   case 'ignored':return {statusCode:204};
   case 'verified':
    try{await emit(result.event);return {statusCode:204}}catch{return {statusCode:503}}
   default:return {statusCode:503};
  }
 };
}
