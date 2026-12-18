import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyWhatsAppWif} from '../scripts/verify-whatsapp-wif.mjs';

const env={WHATSAPP_WIF_BUILD_CHECK:'true',VERCEL_ENV:'production',WHATSAPP_FIREBASE_AUTH_MODE:'wif',GCP_PROJECT_ID:'sistema-transporte-dec9d',GCP_PROJECT_NUMBER:'779301031888',GCP_SERVICE_ACCOUNT_EMAIL:'triplogix-whatsapp@sistema-transporte-dec9d.iam.gserviceaccount.com',GCP_WORKLOAD_IDENTITY_POOL_ID:'triplogix-wa-prod',GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:'vercel-production'};
test('la comprobación no obtiene credenciales fuera de producción ni con pool incorrecto',async()=>{
 const dependencies={token:()=>assert.fail('no token'),fetch:()=>assert.fail('no network')};
 assert.deepEqual(await verifyWhatsAppWif({},dependencies),{status:'skipped'});
 for(const change of [{VERCEL_ENV:'preview'},{GCP_WORKLOAD_IDENTITY_POOL_ID:'triplogix-wa-proda'}])assert.deepEqual(await verifyWhatsAppWif({...env,...change},dependencies),{status:'failed',stage:'configuration'});
});
test('la comprobación usa solo consultas aisladas y no devuelve datos ni credenciales',async()=>{
 const requests=[];
 const result=await verifyWhatsAppWif(env,{token:async()=> 'fixture-secret',fetch:async(url,options)=>{
  requests.push({url,...options,body:JSON.parse(options.body)});
  return {ok:true,json:async()=>url.includes('firestore.googleapis.com')?[{readTime:'fixture'}]:{}};
 }});
 assert.deepEqual(result,{status:'passed',tokenExchange:true,firestoreRead:true,firebaseAuthRead:true});
 assert.equal(requests.length,2);
 assert.deepEqual(requests[0].body,{structuredQuery:{from:[{collectionId:'_triplogix_whatsapp_connectivity'}],limit:1}});
 assert.match(requests[1].body.localId[0],/^triplogix_connectivity_[0-9a-f-]+$/);
 for(const request of requests){assert.match(request.url,/^https:\/\/(firestore|identitytoolkit)\.googleapis\.com\/v1\/projects\/sistema-transporte-dec9d\//);assert.equal(request.method,'POST');}
 assert.equal(JSON.stringify(result).includes('fixture'),false);
});
test('errores de Google bloquean la comprobación sin revelar detalles',async()=>{
 const result=await verifyWhatsAppWif(env,{token:async()=>{throw Error('fixture-secret');}});
 assert.deepEqual(result,{status:'failed',stage:'token_exchange'});
 const failedRead=await verifyWhatsAppWif(env,{token:async()=> 'fixture-secret',fetch:async()=>({ok:false,json:async()=>{throw Error('must not read upstream error');}})});
 assert.deepEqual(failedRead,{status:'failed',stage:'firestore'});
});
