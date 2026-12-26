import {EVENTS,authorized,buildEvents,hash,messageBody,mergeStatus,retryAllowed,classifyMeta,phone} from './core.js';
import {hasApproval,SETTINGS} from './authorization.js';
import {hasRecipientConsent,saveConsent} from './consent.js';
const LEDGER='whatsappEnviosV2',BAJAS='whatsappBajasV2';
const err=(status,message)=>Object.assign(new Error(message),{status});
export const routeIdValid=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{10,128}$/.test(id);
export async function routeContext(store,claims,id){
 const route=await store.get('rutas',id);
 if(!route)throw err(404,'Ruta no encontrada.');
 let company;
 if(route.clientId&&routeIdValid(route.clientId))company=await store.get('clientes',route.clientId);
 else if(typeof route.client==='string'&&route.client.trim()){
  const matches=await store.query('clientes','name',route.client,2);
  if(matches.length===1)company=matches[0];
 }
 if(!company||company.type!=='Empresa'||company.name!==route.client||!authorized(claims,company.id))throw err(403,'Ruta fuera de tu empresa autorizada.');
 const driverId=route.ofertaEstado==='Pendiente'?route.ofertaPara:route.driverId;
 const driver=routeIdValid(driverId)?await store.get('conductores',driverId):null;
 return {route,company,driver};
}
export async function mutate(store,id,fn){
 for(let i=0;i<6;i++){
  const row=await store.get(LEDGER,id);if(!row)return null;
  const next=fn(row);if(!next)return row;
  if(await store.cas(LEDGER,row,next))return next;
 }
 throw err(503,'Conflicto temporal en el registro de envíos.');
}
export async function claim(store,m,companyId,uid,now){
 const initial={routeId:m.routeId,companyId,event:m.event,eventVersion:m.version,recipientType:m.role,recipientHash:hash(m.phone),recipientSuffix:m.phone.slice(-4),status:'processing',attempts:1,createdAt:new Date(now).toISOString(),requestedBy:uid};
 if(await store.create(LEDGER,m.id,initial))return true;
 // Only explicitly rejected transient requests can be retried. Uncertain network failures never auto-retry.
 for(let i=0;i<4;i++){
  const row=await store.get(LEDGER,m.id);if(!row||!retryAllowed(row,now))return false;
  if(await store.cas(LEDGER,row,{...row,status:'processing',attempts:Number(row.attempts)+1,lastAttemptAt:new Date(now).toISOString()}))return true;
 }
 return false;
}
export async function sendOne(store,c,m,companyId,uid,{now,fetcher=fetch}={}){
 if(!c.live)throw err(409,'Envíos reales desactivados.');
 const startedAt=now??Date.now();
 if(await store.get(BAJAS,hash(m.phone)))return 'optout';
 if(!await hasRecipientConsent(store,m)||!await hasApproval(store,m,companyId,startedAt))return 'unapproved';
 if(!await claim(store,m,companyId,uid,startedAt))return 'duplicate';
 // A late opt-out must be rechecked after claiming. A request already in flight cannot be recalled.
 if(await store.get(BAJAS,hash(m.phone))){await mutate(store,m.id,row=>({...row,status:'rejected',errorCode:'OPT_OUT'}));return 'optout';}
 if(!await hasRecipientConsent(store,m)||!await hasApproval(store,m,companyId,now??Date.now())){
  await mutate(store,m.id,row=>({...row,status:'rejected',errorCode:'APPROVAL_REVOKED'}));
  return 'unapproved';
 }
 let response,data;
 try{
  response=await fetcher('https://graph.facebook.com/'+c.version+'/'+c.number+'/messages',{method:'POST',headers:{Authorization:'Bearer '+c.token,'Content-Type':'application/json'},body:JSON.stringify(messageBody(m)),signal:AbortSignal.timeout(10000)});
  data=await response.json();
 }catch{
  await mutate(store,m.id,row=>row.wamid?null:{...row,status:'unknown',errorCode:'NETWORK_UNCERTAIN'});return 'unknown';
 }
 if(!response.ok){
  const code=data.error?.code??response.status;
  // No blind retries for 5xx or malformed/ambiguous responses.
  const kind=classifyMeta(response.status,code);
  const saved=await mutate(store,m.id,row=>row.wamid?null:{...row,status:kind==='unknown'?'unknown':kind==='retryable'&&row.attempts<3?'retryable':'rejected',errorCode:String(code),nextRetryAt:startedAt+Math.min(3600000,60000*2**(row.attempts-1))});
  return saved?.status||'unknown';
 }
 const wamid=data.messages?.[0]?.id;
 if(typeof wamid!=='string'||!wamid.startsWith('wamid.')){
  await mutate(store,m.id,row=>row.wamid?null:{...row,status:'unknown',errorCode:'MISSING_WAMID'});return 'unknown';
 }
 await mutate(store,m.id,row=>mergeStatus(row,{status:'accepted',wamid,at:new Date(now??Date.now()).toISOString()}));
 return 'accepted';
}
export async function processWebhook(store,events){
 for(const e of events){
  if(e.kind==='consent'){await saveConsent(store,e);continue;}
  if(e.kind==='optout'){
   const number=phone(e.phone);
   if(number)await store.create(BAJAS,hash(number),{optedOut:true,createdAt:new Date().toISOString(),source:'whatsapp'});
   continue;
  }
  let id=e.id;
  if(!id){const rows=await store.query(LEDGER,'wamid',e.wamid,2);if(rows.length===1)id=rows[0].id;}
  if(!id)continue; // Old integration messages are not mapped to this ledger.
  await mutate(store,id,row=>mergeStatus(row,e));
 }
}
export const publicRow=row=>({event:row.event,recipientType:row.recipientType,recipientSuffix:row.recipientSuffix,status:row.status==='processing'?'processing':row.status,attempts:row.attempts,createdAt:row.createdAt,acceptedAt:row.acceptedAt,sentAt:row.sentAt,deliveredAt:row.deliveredAt,readAt:row.readAt,failedAt:row.failedAt,errorCode:row.deliveryErrorCode||row.errorCode});
export async function readRouteHistory(store,claims,routeId){
 if(!routeIdValid(routeId))throw err(400,'Identificador de ruta no válido.');
 const rows=await store.query(LEDGER,'routeId',routeId,100);
 // Company scope comes from the server-owned send record, even if the legacy route has changed.
 const records=rows.filter(row=>authorized(claims,row.companyId)).map(publicRow);
 return {records,limitReached:records.length===100};
}
export async function handleRouteEvent(store,c,claims,body,opts={}){
 if(!routeIdValid(body?.routeId)||!Object.hasOwn(EVENTS,body?.event||'')||!['inspect','send'].includes(body?.action))throw err(400,'Solicitud no válida.');
 const ctx=await routeContext(store,claims,body.routeId);
 const eventNow=opts.now??Date.now();
 const rows=await store.query(LEDGER,'routeId',body.routeId,100);
 const candidates=buildEvents({...ctx,event:body.event,confirmArrival:body.confirmArrival===true,now:eventNow,requiresProtectedConsent:true});
 const eligible=[];
 for(const m of candidates){
  if(await hasRecipientConsent(store,m)&&await hasApproval(store,m,ctx.company.id,eventNow)&&!await store.get(BAJAS,hash(m.phone)))eligible.push(m);
 }
 if(body.action==='inspect')return {eligible:eligible.length,live:c.live,records:rows.filter(r=>r.companyId===ctx.company.id).map(publicRow),limitReached:rows.length===100};
 if(!c.live)throw err(409,'Envíos reales desactivados.');
 const settings=await store.get(SETTINGS,'whatsapp');
 if(settings?.enabled!==true)throw err(409,'WhatsApp permanece desactivado en configuración.');
 if(eligible.length>10)throw err(409,'Límite de destinatarios por solicitud excedido.');
 const results={accepted:0,duplicate:0,optout:0,unapproved:0,retryable:0,rejected:0,unknown:0};
 for(const m of eligible){
   // Re-read route, consent and current offer immediately before each request.
   const latest=await routeContext(store,claims,body.routeId);
   const valid=buildEvents({...latest,event:body.event,confirmArrival:body.confirmArrival===true,now:eventNow,requiresProtectedConsent:true}).find(x=>x.id===m.id&&JSON.stringify(x.parameters)===JSON.stringify(m.parameters));
   if(!valid){results.rejected++;continue;}
   const state=await sendOne(store,c,valid,latest.company.id,claims.sub,opts);
   results[state]=(results[state]||0)+1;
 }
 return {eligible:eligible.length,results};
}

export async function runScheduled(store,c,env,options={}){
 const now=options.now??Date.now();
 const disabled={status:'disabled',sent:0};
 if(!c.live||env.WHATSAPP_AUTOMATION_ENABLED!=='true')return disabled;
 const since=Date.parse(env.WHATSAPP_AUTOMATION_START_AT||'');
 if(!Number.isFinite(since)||since>now)return disabled;
 const ids=String(env.WHATSAPP_AUTOMATION_COMPANY_IDS||'').split(',').map(x=>x.trim()).filter(routeIdValid);
 const allowed=String(env.WHATSAPP_AUTOMATION_EVENTS||'').split(',').map(x=>x.trim()).filter(x=>Object.hasOwn(EVENTS,x)&&x!=='conductor_en_punto');
 if(!ids.length||ids.length>10||!allowed.length)return disabled;
 const settings=await store.get(SETTINGS,'whatsapp');
 if(settings?.enabled!==true||settings?.automationEnabled!==true)return disabled;
 const runId='daily_'+new Date(now).toISOString().slice(0,10);
 if(!await store.create('whatsappAutomationRunsV2',runId,{createdAt:new Date(now).toISOString(),status:'processing'}))return {status:'duplicate',sent:0};
 const claims={sub:'cron:whatsapp',triplogixRole:'dispatcher',triplogixCompanyIds:ids};
 let attempts=0,accepted=0,skipped=0;
 for(const companyId of ids){
  const routes=await store.query('rutas','clientId',companyId,100);
  for(const r of routes){
   if(Date.parse(r.createdDate||'')<since||!Number.isFinite(Date.parse(r.createdDate||'')))continue;
   const ctx=await routeContext(store,claims,r.id);
   for(const event of allowed){
    for(const m of buildEvents({...ctx,event,now,requiresProtectedConsent:true})){
     if(!await hasRecipientConsent(store,m)||!await hasApproval(store,m,companyId,now))continue;
     if(attempts>=10)return {status:'limited',accepted,skipped,attempts};
     attempts++;
     const latest=await routeContext(store,claims,r.id);
     const valid=buildEvents({...latest,event,now,requiresProtectedConsent:true}).find(x=>x.id===m.id&&JSON.stringify(x.parameters)===JSON.stringify(m.parameters));
     if(!valid){skipped++;continue;}
     const result=await sendOne(store,c,valid,companyId,claims.sub,options);
     if(result==='accepted')accepted++;else skipped++;
    }
   }
  }
 }
 return {status:'processed',accepted,skipped,attempts};
}
