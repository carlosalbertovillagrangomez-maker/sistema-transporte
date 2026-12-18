import crypto from 'node:crypto';
import {secureEqual} from './core.js';
import {federationConfig,federatedAccessToken} from './federation.js';
const project='sistema-transporte-dec9d';
const encode=v=>v===null?{nullValue:null}:Array.isArray(v)?{arrayValue:{values:v.map(encode)}}:typeof v==='boolean'?{booleanValue:v}:typeof v==='number'?{doubleValue:v}:typeof v==='object'?{mapValue:{fields:toFields(v)}}:{stringValue:String(v)};
const toFields=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined).map(([k,v])=>[k,encode(v)]));
const decode=v=>{if(!v)return null;if('arrayValue'in v)return(v.arrayValue.values||[]).map(decode);if('mapValue'in v)return fromFields(v.mapValue.fields);if('integerValue'in v)return Number(v.integerValue);if('doubleValue'in v)return v.doubleValue;if('booleanValue'in v)return v.booleanValue;if('timestampValue'in v)return v.timestampValue;if('stringValue'in v)return v.stringValue;return null;};
const fromFields=f=>Object.fromEntries(Object.entries(f||{}).map(([k,v])=>[k,decode(v)]));
const unpack=d=>({...fromFields(d.fields),id:d.name?.split('/').pop(),_updateTime:d.updateTime});
export function config(env=process.env){
 return {token:env.WHATSAPP_ACCESS_TOKEN,number:env.WHATSAPP_PHONE_NUMBER_ID,waba:env.WHATSAPP_BUSINESS_ACCOUNT_ID,version:env.WHATSAPP_GRAPH_API_VERSION||env.WHATSAPP_GRAPH_VERSION||'v25.0',appSecret:env.META_APP_SECRET,verifyToken:env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
  credentials:env.FIREBASE_SERVICE_ACCOUNT_JSON,firebaseWif:federationConfig(env),
  live:env.VERCEL_ENV==='production'&&env.WHATSAPP_LIVE_ENABLED==='true'&&env.WHATSAPP_CONSENT_CAPTURE_ENABLED==='true'&&env.WHATSAPP_DATA_SECURITY_VERIFIED==='true'&&env.WHATSAPP_APPROVAL_RULES_VERIFIED==='true'&&env.WHATSAPP_LEGACY_RECONCILED==='true'&&env.WHATSAPP_WEBHOOK_ENABLED==='true'&&env.WHATSAPP_WEBHOOK_VERIFIED==='true'&&Boolean(env.META_APP_SECRET&&env.WHATSAPP_WEBHOOK_VERIFY_TOKEN),
  webhook:env.VERCEL_ENV==='production'&&env.WHATSAPP_WEBHOOK_ENABLED==='true'&&env.WHATSAPP_DATA_SECURITY_VERIFIED==='true',
  receipts:env.VERCEL_ENV==='production'&&env.WHATSAPP_RECEIPTS_ENABLED==='true',
  consentCapture:env.VERCEL_ENV==='production'&&env.WHATSAPP_CONSENT_CAPTURE_ENABLED==='true'};
}
export const firebaseConfigured=c=>c.firebaseWif?c.firebaseWif.valid:Boolean(c.credentials);
export function configured(c){return Boolean(c.token&&c.number==='1479658761903037'&&c.waba==='1323577319923956'&&/^v\d+\.\d+$/.test(c.version)&&firebaseConfigured(c));}
const error=(status,message)=>Object.assign(new Error(message),{status});
export async function createStore(c,fetcher=fetch){
 let accessToken;
 if(c.firebaseWif)accessToken=await federatedAccessToken(c.firebaseWif);
 else {
 let service;try{service=JSON.parse(c.credentials);}catch{throw error(503,'Credenciales Firebase no disponibles.');}
 if(service.project_id!==project||!service.private_key||!service.client_email)throw error(503,'Credencial Firebase no corresponde al proyecto operativo.');
 const now=Math.floor(Date.now()/1000),enc=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
 const payload=enc({alg:'RS256',typ:'JWT'})+'.'+enc({iss:service.client_email,scope:'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3000});
 const signed=payload+'.'+crypto.createSign('RSA-SHA256').update(payload).sign(service.private_key,'base64url');
 const auth=await fetcher('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:signed}),signal:AbortSignal.timeout(10000)});
 const a=await auth.json().catch(()=>({}));if(!auth.ok||!a.access_token)throw error(503,'Firebase OAuth no disponible.');
 accessToken=a.access_token;
 }
 const documents='projects/'+project+'/databases/(default)/documents';
 const root='https://firestore.googleapis.com/v1/'+documents;
 async function call(url,options={}){
  const r=await fetcher(url,{...options,headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok){
   const failure=error(r.status,'Operación de almacenamiento no disponible.');
   if(data.error?.status==='FAILED_PRECONDITION')failure.preconditionFailed=true;
   throw failure;
  }
  return data;
 }
 const path=(col,id)=>root+'/'+col+'/'+encodeURIComponent(id);
 const get=async(col,id)=>{try{return unpack(await call(path(col,id)));}catch(e){if(e.status===404)return null;throw e;}};
 const create=async(col,id,data)=>{try{await call(root+'/'+col+'?documentId='+encodeURIComponent(id),{method:'POST',body:JSON.stringify({fields:toFields(data)})});return true;}catch(e){if(e.status===409)return false;throw e;}};
 const cas=async(col,row,data)=>{
  if(typeof row._updateTime!=='string'||!row._updateTime)throw error(503,'Versión del documento no disponible.');
  const {_updateTime,id,...safe}=data;
  const write={
   update:{name:documents+'/'+col+'/'+row.id,fields:toFields(safe)},
   currentDocument:{updateTime:row._updateTime},
  };
  try{
   await call(root+':commit',{method:'POST',body:JSON.stringify({writes:[write]})});
   return true;
  }catch(e){
   if([409,412].includes(e.status)||e.preconditionFailed)return false;
   throw e;
  }
 };
 const query=async(col,field,value,limit=100)=>(await call(root+':runQuery',{method:'POST',body:JSON.stringify({structuredQuery:{from:[{collectionId:col}],where:{fieldFilter:{field:{fieldPath:field},op:'EQUAL',value:encode(value)}},limit}})})).filter(x=>x.document).map(x=>unpack(x.document));
 const account=async uid=>{
  const result=await call('https://identitytoolkit.googleapis.com/v1/projects/'+project+'/accounts:lookup',{method:'POST',body:JSON.stringify({localId:[uid]})});
  return result.users?.[0]||null;
 };
 return {get,create,cas,query,account};
}
let certCache=null;
export async function authenticate(header,store,fetcher=fetch,now=Date.now()){
 const token=/^Bearer ([A-Za-z0-9_.-]+)$/.exec(header||'')?.[1];if(!token||token.length>12000)throw error(401,'Inicia sesión segura de WhatsApp.');
 try{
  const parts=token.split('.');if(parts.length!==3)throw Error();
  const head=JSON.parse(Buffer.from(parts[0],'base64url')),claims=JSON.parse(Buffer.from(parts[1],'base64url'));
  const sec=now/1000;
  if(head.alg!=='RS256'||typeof head.kid!=='string'||claims.aud!==project||claims.iss!=='https://securetoken.google.com/'+project||typeof claims.sub!=='string'||!claims.sub||claims.sub.length>128||!Number.isFinite(claims.exp)||claims.exp<=sec||!Number.isFinite(claims.iat)||claims.iat>sec+30||!Number.isFinite(claims.auth_time)||claims.auth_time>sec+30)throw Error();
  if(!certCache||certCache.until<now||!certCache.certs[head.kid]){
   const r=await fetcher('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',{signal:AbortSignal.timeout(10000)});
   if(!r.ok)throw Error();
   certCache={certs:await r.json(),until:now+300000};
  }
  const cert=certCache.certs[head.kid];
  if(!cert||!crypto.verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),cert,Buffer.from(parts[2],'base64url')))throw Error();
  const user=await store.account(claims.sub);
  if(!user||user.disabled===true||user.emailVerified!==true||!Number.isFinite(Number(user.validSince||0))||claims.auth_time<Number(user.validSince||0)||claims.email_verified!==true)throw Error();
  const current=JSON.parse(user.customAttributes||'{}');
  // Require current server-managed claims as well as the signed token.
  if(current.triplogixRole!=='dispatcher'||claims.triplogixRole!=='dispatcher'||!Array.isArray(current.triplogixCompanyIds)||!Array.isArray(claims.triplogixCompanyIds))throw error(403,'No tienes autorización de WhatsApp.');
  return {...claims,triplogixCompanyIds:claims.triplogixCompanyIds.filter(id=>current.triplogixCompanyIds.includes(id))};
 }catch(e){if(e.status===403)throw e;throw error(401,'Sesión inválida o autorización no comprobable.');}
}
export const checkCron=(header,env=process.env)=>secureEqual(header,'Bearer '+env.CRON_SECRET)&&Boolean(env.CRON_SECRET);
