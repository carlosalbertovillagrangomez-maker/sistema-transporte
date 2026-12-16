import {config,configured,createStore} from '../../server/whatsapp/store.js';
import {secureEqual,signatureValid,parseWebhook} from '../../server/whatsapp/core.js';
import {processWebhook} from '../../server/whatsapp/service.js';
// Web-standard handler: arrayBuffer() supplies the exact bytes signed by Meta.
export default {async fetch(request){
 const c=config(),u=new URL(request.url);
 if(request.method==='GET'){
  if(u.searchParams.get('hub.mode')==='subscribe'&&secureEqual(u.searchParams.get('hub.verify_token'),c.verifyToken)&&c.verifyToken){
   const challenge=u.searchParams.get('hub.challenge')||'';
   if(/^\d{1,64}$/.test(challenge))return new Response(challenge,{status:200,headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}});
  }
  return new Response('Forbidden',{status:403,headers:{'Cache-Control':'no-store'}});
 }
 if(request.method!=='POST')return new Response('Method not allowed',{status:405});
 if(!c.appSecret)return new Response('Unavailable',{status:503});
 const len=Number(request.headers.get('content-length')||0);if(len>1024*1024)return new Response('Too large',{status:413});
 const raw=Buffer.from(await request.arrayBuffer());if(raw.length>1024*1024)return new Response('Too large',{status:413});
 if(!signatureValid(raw,request.headers.get('x-hub-signature-256'),c.appSecret))return new Response('Forbidden',{status:403});
 if(!c.webhook||!configured(c))return new Response('Unavailable',{status:503});
 try{
  const body=JSON.parse(raw.toString('utf8'));
  const events=parseWebhook(body,c.waba,c.number);
  if(events.length)await processWebhook(await createStore(c),events);
  return new Response('OK',{status:200});
 }catch{return new Response('Retry',{status:503});}
}};
