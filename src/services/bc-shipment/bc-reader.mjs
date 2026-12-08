const TENANT='efbe2e2d-0fe4-4bbc-9e68-9c68eb85bddc';
const ROOT='https://api.businesscentral.dynamics.com/v2.0/'+TENANT+'/Capsula30/api/v2.0/companies(7991e23f-19f2-f111-84e4-7c1e5210c29f)';
const GUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function createShipmentLookup({clientId,clientSecret,fetchImpl=fetch}){
 return async id=>{
  if(!GUID.test(id)||typeof id!=='string')throw Error('Invalid shipment ID');
  if(!clientId||!clientSecret)throw Error('BC reader not configured');
  const auth=await fetchImpl('https://login.microsoftonline.com/'+TENANT+'/oauth2/v2.0/token',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(7000),
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,scope:'https://api.businesscentral.dynamics.com/.default',grant_type:'client_credentials'})
  });
  if(!auth.ok)throw Error('BC authentication unavailable');
  const token=(await auth.json()).access_token;
  if(typeof token!=='string'||!token)throw Error('BC token unavailable');
  const url=new URL(ROOT+'/salesShipments('+id.toLowerCase()+')');
  url.searchParams.set('$select','id,number,orderNumber,customerNumber,externalDocumentNumber,postingDate');
  const r=await fetchImpl(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+token,Accept:'application/json'}});
  if(!r.ok)throw Error('BC shipment unavailable');
  return r.json();
 }
}
