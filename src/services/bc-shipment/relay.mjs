const SITE='https://cafelito-agent-service-sevilla-20261208.iamironman.chatgpt.site/relay/bc-shipment';
export function createRelay({siteToken,relayKey,fetchImpl=fetch}){
 return async event=>{
  if(!siteToken||!relayKey||event?.name!=='shipment.registered')throw Error('Relay not configured');
  const r=await fetchImpl(SITE,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+siteToken,'X-Cafelito-Relay-Key':relayKey},body:JSON.stringify(event)});
  if(!r.ok||!(await r.json()).acknowledged)throw Error('Relay not acknowledged');
 }
}
