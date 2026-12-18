import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {EVENTS,buildEvents,hash,messageBody,phone,authorized,signatureValid,parseWebhook,mergeStatus,retryAllowed} from '../server/whatsapp/core.js';
import {claim,sendOne,processWebhook,routeContext,handleRouteEvent,runScheduled} from '../server/whatsapp/service.js';
import {config,authenticate} from '../server/whatsapp/store.js';
import webhook from '../api/whatsapp/webhook.js';
import {APPROVALS,SETTINGS} from '../server/whatsapp/authorization.js';
import {prepareWhatsAppApproval} from '../scripts/prepare-whatsapp-approval.mjs';
import {hasRecipientConsent,readConsent,saveConsent,withdrawConsent} from '../server/whatsapp/consent.js';
const now=Date.parse('2026-12-13T17:00:00Z');
const p={passengerName:'Prueba',phone:'6140000000',whatsappOptIn:true,pickupTime:'12:00',stopAddress:'Punto ficticio',stopIndex:0,movementType:'pickup'};
const company={id:'empresa000001',type:'Empresa',name:'Club',users:[{name:'Prueba',phone:p.phone,whatsappOptIn:true}]};
const route={id:'ruta000000001',client:'Club',clientId:company.id,status:'Pendiente',serviceCountry:'MX',serviceType:'Programado',scheduledDate:'2026-12-13',scheduledTime:'12:00',startTime:'12:00',tripDirection:'Ida',passengerSchedule:[p],startCoords:{lat:28.6,lng:-106.1}};
const driver={id:'driver0000001',name:'Chofer',phone:'6140000001',whatsappOptIn:true,vehicleModel:'Modelo',vehiclePlate:'ABC123'};
const live={...route,status:'En Ruta',actualStartTimestamp:new Date(now-60000).toISOString(),currentStopIndex:0,currentLocation:route.startCoords,liveNavigation:{stopIndex:0,updatedAt:new Date(now).toISOString(),nextStopDistanceMeters:20,nextStopDurationMinutes:1},proximityAlert:{active:true,stopIndex:0,timestamp:new Date(now).toISOString()}};
const contexts={servicio_programado:route,recordatorio_viaje:route,conductor_asignado:{...route,status:'Aceptada',driverId:driver.id,assignedAt:new Date(now).toISOString()},ruta_asignada:{...route,ofertaPara:driver.id,ofertaEstado:'Pendiente',ofertaTiempo:now},conductor_en_camino:live,conductor_en_punto:live,servicio_cancelado:{...route,status:'Cancelado',canceledAt:new Date(now).toISOString()},cambio_horario:{...route,planEditedAt:new Date(now).toISOString(),planRevisions:[{changedAt:new Date(now).toISOString(),previousScheduledDate:route.scheduledDate,previousTechnicalData:{carpool:{passengerSchedule:[{...p,pickupTime:'11:45'}]}}}]}};
const expected={servicio_programado:['Prueba','13/12/2026','12:00','Punto ficticio'],recordatorio_viaje:['Prueba','13/12/2026','12:00','Punto ficticio'],conductor_asignado:['Prueba','Chofer','Modelo','ABC123','12:00'],ruta_asignada:['Chofer','13/12/2026','12:00'],conductor_en_camino:['Prueba','11:01'],conductor_en_punto:['Prueba','Punto ficticio'],servicio_cancelado:['Prueba','13/12/2026','12:00'],cambio_horario:['Prueba','13/12/2026','12:00']};
for(const event of Object.keys(EVENTS))test('plantilla exacta '+event,()=>{const [m]=buildEvents({event,route:contexts[event],company,driver,now,confirmArrival:true});assert.ok(m);assert.deepEqual(m.parameters,expected[event]);const b=messageBody(m);assert.equal(b.template.name,EVENTS[event].template);assert.equal(b.template.language.code,'es_MX');assert.equal(b.template.components[0].parameters.length,EVENTS[event].count);});
test('consentimiento actual y de ruta, baja, número mexicano y empresa',()=>{
 assert.equal(phone('+52 1 614 000 0000'),'526140000000');
 for(const user of [{...company.users[0],whatsappOptIn:false},{...company.users[0],whatsappOptOut:true},{...company.users[0],phone:'6140000009'}])assert.equal(buildEvents({event:'servicio_programado',route,company:{...company,users:[user]},now}).length,0);
 assert.equal(buildEvents({event:'servicio_programado',route:{...route,passengerSchedule:[{...p,whatsappOptIn:false}]},company,now}).length,0);
 assert.equal(authorized({triplogixRole:'dispatcher',triplogixCompanyIds:['other']},company.id),false);
 assert.equal(authorized({triplogixRole:'EmpresaMonitor',triplogixCompanyIds:[company.id]},company.id),false);
});
test('no confunde oferta con asignación confirmada ni llegada con proximidad',()=>{
 assert.equal(buildEvents({event:'conductor_asignado',route:{...contexts.conductor_asignado,ofertaEstado:'Pendiente',ofertaPara:driver.id},company,driver,now}).length,0);
 assert.equal(buildEvents({event:'conductor_en_punto',route:live,company,now}).length,0);
 assert.equal(buildEvents({event:'conductor_en_punto',route:{...live,currentLocation:{lat:29,lng:-106.1}},company,now,confirmArrival:true}).length,0);
 assert.equal(buildEvents({event:'conductor_en_camino',route:{...live,liveNavigation:{...live.liveNavigation,updatedAt:'2020-01-01'}},company,now}).length,0);
});
test('salidas usan recogida de empresa no descarga; eventos diferentes tienen diferentes claves',()=>{
 const exit={...route,tripDirection:'Regreso',start:'Sede',passengerSchedule:[{...p,stopIndex:2,movementType:'dropoff',dropoffTime:'13:00',pickupTime:''}]};
 const [a]=buildEvents({event:'servicio_programado',route:exit,company,now});const [b]=buildEvents({event:'recordatorio_viaje',route:exit,company,now});assert.deepEqual(a.parameters,['Prueba','13/12/2026','12:00','Sede']);assert.notEqual(a.id,b.id);
});
const memoryStore=()=>{
 const db=new Map();let rev=0;const key=(c,id)=>c+'/'+id;
 return {get:async(c,id)=>db.has(key(c,id))?structuredClone(db.get(key(c,id))):null,create:async(c,id,d)=>{if(db.has(key(c,id)))return false;db.set(key(c,id),{...d,id,_updateTime:String(++rev)});return true;},cas:async(c,row,d)=>{if(db.get(key(c,row.id))?._updateTime!==row._updateTime)return false;db.set(key(c,row.id),{...d,id:row.id,_updateTime:String(++rev)});return true;},query:async(c,f,v)=>[...db].filter(([k,d])=>k.startsWith(c+'/')&&d[f]===v).map(([,d])=>structuredClone(d))};
};
const msg=()=>buildEvents({event:'servicio_programado',route,company,now})[0];
const approvalFixture={route,company,event:'servicio_programado',recipient:p.phone,approvedBy:'fixture-admin',consentReference:'fixture-proof',consentAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+3600000).toISOString(),independentlyVerified:true,legacyChecked:true};
const consentFixture={kind:'consent',role:'passenger',phone:p.phone,active:true,at:now-1000,messageId:'wamid.optin',code:'a'.repeat(32)};
async function approve(store,{recordConsent=true}={}){
 const grant=prepareWhatsAppApproval(approvalFixture,now);
 await store.create(grant.collection,grant.documentId,grant.data);
 if(recordConsent)await saveConsent(store,consentFixture,now);
 return grant;
}

test('un check heredado o una aprobación administrativa no sustituyen la confirmación personal',async()=>{
 const store=memoryStore(),message=msg();
 await approve(store,{recordConsent:false});
 assert.equal(await sendOne(store,{live:true},message,company.id,'u',{now,fetcher:()=>assert.fail('no Meta request')}),'unapproved');
 await saveConsent(store,consentFixture,now);
 assert.equal(await hasRecipientConsent(store,message),true);
 assert.equal(await hasRecipientConsent(store,{...message,role:'driver'}),false);
 assert.equal(await hasRecipientConsent(store,{...message,phone:'526140000099'}),false);
});

test('solo el remitente confirmado puede vincular la casilla y se respeta el orden de las bajas',async()=>{
 const store=memoryStore();
 const details={role:'passenger',code:consentFixture.code,phoneHash:hash(phone(p.phone))};
 const envelope={object:'whatsapp_business_account',entry:[{id:'waba',changes:[{field:'messages',value:{
  metadata:{phone_number_id:'number'},messages:[{type:'text',from:phone(p.phone),id:consentFixture.messageId,timestamp:String(consentFixture.at/1000),
   text:{body:`Acepto recibir avisos operativos de TRIPLOGIX por WhatsApp como pasajero. Código: ${consentFixture.code}`}}],
 }}]}]};
 assert.deepEqual(parseWebhook(envelope,'other','number'),[]);
 await processWebhook(store,parseWebhook(envelope,'waba','number'));
 assert.deepEqual(await readConsent(store,details),{state:'active'});
 assert.deepEqual(await readConsent(store,{...details,phoneHash:hash('526140000099')}),{state:'pending'});
 assert.deepEqual(await withdrawConsent(store,details,now),{state:'inactive'});
 await saveConsent(store,{...consentFixture,at:now-500,messageId:'wamid.other',code:'b'.repeat(32)},now);
 assert.deepEqual(await readConsent(store,details),{state:'inactive'});
 assert.equal(await hasRecipientConsent(store,msg()),false);
 await saveConsent(store,{...consentFixture,at:now+1000,messageId:'wamid.later',code:'c'.repeat(32)},now+1000);
 assert.deepEqual(await withdrawConsent(store,details,now+1100),{state:'confirmation_required'});
 assert.equal(await hasRecipientConsent(store,msg()),true);
 await processWebhook(store,[{kind:'optout',phone:consentFixture.phone}]);
 assert.deepEqual(await readConsent(store,details),{state:'inactive'});
});
test('el aviso exige consentimiento documentado y autorización del mensaje exacto',async()=>{
 const store=memoryStore(),message=msg(),live={live:true};
 const fetcher=()=>assert.fail('no request to Meta');
 assert.throws(()=>prepareWhatsAppApproval({...approvalFixture,independentlyVerified:false},now));
 assert.throws(()=>prepareWhatsAppApproval({...approvalFixture,legacyChecked:false},now));
 assert.equal(await sendOne(store,live,message,company.id,'u',{now,fetcher}),'unapproved');
 const grant=await approve(store);
 for(const [changed,owner,time] of [
  [{...message,phone:'526140000002'},company.id,now],
  [{...message,parameters:['Cambio',...message.parameters.slice(1)]},company.id,now],
  [message,'different-company',now],
  [message,company.id,now+3600000],
 ])assert.equal(await sendOne(store,live,changed,owner,'u',{now:time,fetcher}),'unapproved');
 const row=await store.get(APPROVALS,grant.documentId);
 await store.cas(APPROVALS,row,{...row,status:'revoked'});
 assert.equal(await sendOne(store,live,message,company.id,'u',{now,fetcher}),'unapproved');
 assert.equal(await store.get('whatsappEnviosV2',message.id),null);
});

test('la configuración pública antigua no habilita envíos',async()=>{
 const store=memoryStore();
 await store.create('rutas',route.id,route);
 await store.create('clientes',company.id,company);
 await store.create('integraciones','whatsapp',{enabled:true});
 await approve(store);
 const claims={sub:'u',triplogixRole:'dispatcher',triplogixCompanyIds:[company.id]};
 const request={routeId:route.id,event:'servicio_programado',action:'send'};
 const options={now,fetcher:async()=>new Response(JSON.stringify({messages:[{id:'wamid.fixture'}]}))};
 await assert.rejects(handleRouteEvent(store,{live:true},claims,request,options),{status:409});
 await store.create(SETTINGS,'whatsapp',{enabled:true});
 assert.equal((await handleRouteEvent(store,{live:true},claims,request,options)).results.accepted,1);
});
test('claim atómico y deduplicación ante varios operadores',async()=>{const s=memoryStore(),m=msg();const results=await Promise.all([claim(s,m,company.id,'a',now),claim(s,m,company.id,'b',now)]);assert.equal(results.filter(Boolean).length,1);});
test('aceptación no es envío, webhook fuera de orden y duplicado no degradan',async()=>{const s=memoryStore(),m=msg(),c={live:true,version:'v27.0',number:'123',token:'test'};await approve(s);let calls=0;const fetcher=async()=>{calls++;return new Response(JSON.stringify({messages:[{id:'wamid.test'}]}),{status:200});};assert.equal(await sendOne(s,c,m,company.id,'a',{now,fetcher}),'accepted');assert.equal(await sendOne(s,c,m,company.id,'a',{now,fetcher}),'duplicate');assert.equal(calls,1);const at=new Date(now).toISOString();await processWebhook(s,[{kind:'status',id:m.id,wamid:'wamid.test',status:'read',at},{kind:'status',id:m.id,wamid:'wamid.test',status:'sent',at},{kind:'status',id:m.id,wamid:'wamid.test',status:'read',at}]);assert.equal((await s.get('whatsappEnviosV2',m.id)).status,'read');});
test('timeout incierto no reenvía y reintento 429 es acotado',async()=>{const s=memoryStore(),m=msg(),c={live:true,version:'v27.0',number:'123',token:'test'};await approve(s);assert.equal(await sendOne(s,c,m,company.id,'a',{now,fetcher:async()=>{throw Error('timeout');}}),'unknown');assert.equal(await sendOne(s,c,m,company.id,'a',{now,fetcher:async()=>{throw Error('should not call');}}),'duplicate');const s2=memoryStore(),fetcher=async()=>new Response(JSON.stringify({error:{code:130429}}),{status:429});await approve(s2);assert.equal(await sendOne(s2,c,m,company.id,'a',{now,fetcher}),'retryable');assert.equal(await sendOne(s2,c,m,company.id,'a',{now,fetcher}),'duplicate');assert.equal(await sendOne(s2,c,m,company.id,'a',{now:now+60001,fetcher}),'retryable');assert.equal(await sendOne(s2,c,m,company.id,'a',{now:now+180002,fetcher}),'rejected');});
test('firma exige bytes exactos y cuenta/número correctos',()=>{const raw=Buffer.from('{"a":1}'),secret='test-secret',sig='sha256='+crypto.createHmac('sha256',secret).update(raw).digest('hex');assert.equal(signatureValid(raw,sig,secret),true);assert.equal(signatureValid(Buffer.from('{"a": 1}'),sig,secret),false);assert.equal(signatureValid(raw,sig,''),false);const b={object:'whatsapp_business_account',entry:[{id:'w',changes:[{field:'messages',value:{metadata:{phone_number_id:'p'},statuses:[{id:'wamid.test',status:'sent',timestamp:'1797181200'}]}}]}]};assert.equal(parseWebhook(b,'w','p').length,1);assert.equal(parseWebhook(b,'other','p').length,0);});
test('baja firmada persiste y bloquea solicitud posterior',async()=>{const s=memoryStore(),m=msg();await processWebhook(s,[{kind:'optout',phone:m.phone}]);assert.equal(await sendOne(s,{live:true},m,company.id,'a',{now,fetcher:async()=>{throw Error('no call');}}),'optout');});
test('autorización de empresa real y bloqueo Preview',async()=>{const s=memoryStore();await s.create('rutas',route.id,route);await s.create('clientes',company.id,company);await approve(s);await assert.rejects(routeContext(s,{triplogixRole:'dispatcher',triplogixCompanyIds:['another']},route.id),/fuera/);const claims={sub:'u',triplogixRole:'dispatcher',triplogixCompanyIds:[company.id]};const r=await handleRouteEvent(s,{live:false},claims,{routeId:route.id,event:'servicio_programado',action:'inspect'},{now});assert.equal(r.eligible,1);await assert.rejects(handleRouteEvent(s,{live:false},claims,{routeId:route.id,event:'servicio_programado',action:'send'},{now}),/desactivados/);assert.equal(config({VERCEL_ENV:'preview',WHATSAPP_LIVE_ENABLED:'true',WHATSAPP_DATA_SECURITY_VERIFIED:'true',WHATSAPP_LEGACY_RECONCILED:'true'}).live,false);});

test('JWT firmado, claims actuales, expiración y revocación',async()=>{
 const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 const {privateKey:other}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 const sec=Math.floor(now/1000),project='sistema-transporte-dec9d';
 const payload={sub:'user-test',aud:project,iss:'https://securetoken.google.com/'+project,exp:sec+600,iat:sec-30,auth_time:sec-30,email_verified:true,triplogixRole:'dispatcher',triplogixCompanyIds:[company.id]};
 const sign=(claims,key=privateKey)=>{const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');const input=enc({alg:'RS256',kid:'unit-key'})+'.'+enc(claims);return 'Bearer '+input+'.'+crypto.sign('RSA-SHA256',Buffer.from(input),key).toString('base64url');};
 const fetcher=async()=>new Response(JSON.stringify({'unit-key':publicKey.export({format:'pem',type:'spki'})}),{status:200});
 let revoked=false,disabled=false,emailVerified=true,currentRole='dispatcher',currentCompanies=[company.id];
 const s={account:async()=>({disabled,emailVerified,validSince:String(revoked?sec:sec-1000),customAttributes:JSON.stringify({triplogixRole:currentRole,triplogixCompanyIds:currentCompanies})})};
 assert.equal((await authenticate(sign(payload),s,fetcher,now)).sub,'user-test');
 // Operator authorization is based on a verified identity and current role/scope,
 // without a fixed list of email addresses or an email-domain shortcut.
 for(const [sub,email] of [['operator-a','operator-a@example.invalid'],['operator-b','operator-b@different.example.invalid']]) {
  const accepted=await authenticate(sign({...payload,sub,email}),s,fetcher,now);
  assert.equal(accepted.sub,sub);assert.equal(accepted.email,email);
 }
 await assert.rejects(authenticate(sign(payload,other),s,fetcher,now),/Sesión inválida/);
 await assert.rejects(authenticate(sign({...payload,exp:sec-1}),s,fetcher,now),/Sesión inválida/);
 await assert.rejects(authenticate(sign({...payload,aud:'other-project'}),s,fetcher,now),/Sesión inválida/);
 revoked=true;await assert.rejects(authenticate(sign(payload),s,fetcher,now),/Sesión inválida/);revoked=false;
 disabled=true;await assert.rejects(authenticate(sign(payload),s,fetcher,now),/Sesión inválida/);disabled=false;
 emailVerified=false;await assert.rejects(authenticate(sign(payload),s,fetcher,now),/Sesión inválida/);emailVerified=true;
 currentRole='EmpresaMonitor';await assert.rejects(authenticate(sign(payload),s,fetcher,now),/No tienes autorización/);currentRole='dispatcher';
 currentCompanies=['otro'];assert.deepEqual((await authenticate(sign(payload),s,fetcher,now)).triplogixCompanyIds,[]);
});
test('webhook HTTP challenge, bytes firmados y bloqueo de escrituras Preview',async()=>{
 const keys=['WHATSAPP_WEBHOOK_VERIFY_TOKEN','META_APP_SECRET','VERCEL_ENV','WHATSAPP_WEBHOOK_ENABLED'];
 const backup=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 try{
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN='fixture-only';process.env.META_APP_SECRET='fixture-app-secret';process.env.VERCEL_ENV='preview';process.env.WHATSAPP_WEBHOOK_ENABLED='true';
  const url='https://example.invalid/api/whatsapp/webhook';
  let r=await webhook.fetch(new Request(url+'?hub.mode=subscribe&hub.verify_token=fixture-only&hub.challenge=123456'));
  assert.equal(r.status,200);assert.equal(await r.text(),'123456');
  r=await webhook.fetch(new Request(url+'?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123456'));assert.equal(r.status,403);
  const raw='{"object":"whatsapp_business_account","entry":[]}';
  const sig='sha256='+crypto.createHmac('sha256','fixture-app-secret').update(raw).digest('hex');
  r=await webhook.fetch(new Request(url,{method:'POST',headers:{'x-hub-signature-256':sig},body:raw+' '}));assert.equal(r.status,403);
  r=await webhook.fetch(new Request(url,{method:'POST',headers:{'x-hub-signature-256':sig},body:raw}));assert.equal(r.status,503);
 }finally{for(const k of keys){if(backup[k]===undefined)delete process.env[k];else process.env[k]=backup[k];}}
});
test('la muestra firmada de Meta se confirma en producción sin habilitar eventos operativos',async()=>{
 const keys=['META_APP_SECRET','VERCEL_ENV','WHATSAPP_PHONE_NUMBER_ID','WHATSAPP_WEBHOOK_ENABLED'];
 const backup=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 try{
  Object.assign(process.env,{META_APP_SECRET:'fixture-app-secret',VERCEL_ENV:'production',WHATSAPP_PHONE_NUMBER_ID:'678987678',WHATSAPP_WEBHOOK_ENABLED:'false'});
  const change={field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:'123456123'}}};
  const post=async(changes,signed=true)=>{
   const body=JSON.stringify({object:'whatsapp_business_account',entry:[{id:'0',changes}]});
   const signature='sha256='+crypto.createHmac('sha256','fixture-app-secret').update(body).digest('hex');
   return webhook.fetch(new Request('https://example.invalid/api/whatsapp/webhook',{method:'POST',headers:signed?{'x-hub-signature-256':signature}:{},body}));
  };
  assert.equal((await post([change],false)).status,403);
  assert.equal((await post([change,change])).status,503);
  assert.equal((await post([{...change,value:{...change.value,metadata:{phone_number_id:'678987678'}}}])).status,503);
  const sample=await post([change]);
  assert.equal(sample.status,200);assert.equal(await sample.text(),'Test acknowledged');
  process.env.VERCEL_ENV='preview';
  assert.equal((await post([change])).status,503);
 }finally{for(const k of keys){if(backup[k]===undefined)delete process.env[k];else process.env[k]=backup[k];}}
});
test('recibir eventos de la cuenta comercial no habilita los envíos',async()=>{
 const settings={VERCEL_ENV:'production',WHATSAPP_ACCESS_TOKEN:'fixture-token',WHATSAPP_PHONE_NUMBER_ID:'1479658761903037',
  WHATSAPP_BUSINESS_ACCOUNT_ID:'1323577319923956',WHATSAPP_GRAPH_API_VERSION:'v27.0',FIREBASE_SERVICE_ACCOUNT_JSON:'fixture-only',
  META_APP_SECRET:'fixture-app-secret',WHATSAPP_RECEIPTS_ENABLED:'true',WHATSAPP_WEBHOOK_ENABLED:'false',WHATSAPP_LIVE_ENABLED:'true'};
 const backup=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
 try{
  Object.assign(process.env,settings);
  const actual=config(process.env);
  assert.equal(actual.receipts,true);
  assert.equal(actual.live,false);
  const body=JSON.stringify({object:'whatsapp_business_account',entry:[{id:settings.WHATSAPP_BUSINESS_ACCOUNT_ID,
   changes:[{field:'messages',value:{metadata:{phone_number_id:settings.WHATSAPP_PHONE_NUMBER_ID},statuses:[]}}]}]});
  const signature='sha256='+crypto.createHmac('sha256',settings.META_APP_SECRET).update(body).digest('hex');
  const post=headers=>webhook.fetch(new Request('https://example.invalid/api/whatsapp/webhook',{method:'POST',headers,body}));
  assert.equal((await post({})).status,403);
  assert.equal((await post({'x-hub-signature-256':signature})).status,200);
  process.env.VERCEL_ENV='preview';
  assert.equal((await post({'x-hub-signature-256':signature})).status,503);
 }finally{
  for(const [key,value] of Object.entries(backup)){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 }
});
test('5xx ambiguo no reintenta y automatización está cerrada',async()=>{
 const s=memoryStore(),m=msg(),c={live:true,version:'v27.0',number:'123',token:'test'};
 await approve(s);
 assert.equal(await sendOne(s,c,m,company.id,'a',{now,fetcher:async()=>new Response(JSON.stringify({error:{code:131000}}),{status:500})}),'unknown');
 assert.equal(await sendOne(s,c,m,company.id,'a',{now,fetcher:async()=>{throw Error('must not resend');}}),'duplicate');
 assert.deepEqual(await runScheduled(s,{live:false},{WHATSAPP_AUTOMATION_ENABLED:'true'},{now}),{status:'disabled',sent:0});
 assert.deepEqual(await runScheduled(s,{live:true},{},{now}),{status:'disabled',sent:0});
});
