import test from 'node:test';
import assert from 'node:assert/strict';
import {federationConfig,federatedAccessToken} from '../server/whatsapp/federation.js';
import {config,configured,firebaseConfigured,createStore} from '../server/whatsapp/store.js';
import sync from '../api/whatsapp/sync.js';

const env={WHATSAPP_FIREBASE_AUTH_MODE:'wif',GCP_PROJECT_ID:'sistema-transporte-dec9d',GCP_PROJECT_NUMBER:'779301031888',GCP_SERVICE_ACCOUNT_EMAIL:'triplogix-whatsapp@sistema-transporte-dec9d.iam.gserviceaccount.com',GCP_WORKLOAD_IDENTITY_POOL_ID:'triplogix-vercel',GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:'vercel-production'};
test('WIF rechaza proyecto, cuenta o proveedor ajeno sin recurrir a una clave',async()=>{
 assert.equal(federationConfig({}),null);
 assert.equal(federationConfig(env).valid,true);
 for(const changed of [{GCP_PROJECT_ID:'staging'},{GCP_PROJECT_NUMBER:'123'},{GCP_SERVICE_ACCOUNT_EMAIL:'other@other.iam.gserviceaccount.com'},{GCP_WORKLOAD_IDENTITY_POOL_ID:'../../other'},{GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:''}]) {
  const settings=federationConfig({...env,...changed});
  assert.equal(settings.valid,false);
  await assert.rejects(federatedAccessToken(settings,{createClient:()=>{throw Error('must not call');}}),/Federación Firebase no disponible/);
 }
 const c=config({...env,GCP_PROJECT_ID:'wrong',FIREBASE_SERVICE_ACCOUNT_JSON:'legacy-key-present'});
 assert.equal(firebaseConfigured(c),false);
 await assert.rejects(createStore(c,()=>{throw Error('must not call');}),/Federación Firebase no disponible/);
});
test('WIF obtiene la aserción dentro de la solicitud y limita ámbitos y vigencia',async()=>{
 let options,assertions=0;
 const result=await federatedAccessToken(federationConfig(env),{
  getSubjectToken:async options=>{assertions++;assert.equal(options.audience,'https://iam.googleapis.com/projects/779301031888/locations/global/workloadIdentityPools/triplogix-vercel/providers/vercel-production');return 'fixture-assertion';},
  createClient:config=>{options=config;return {getAccessToken:async()=>{assert.equal(await config.subject_token_supplier.getSubjectToken(),'fixture-assertion');return {token:'fixture-access-token'};}};},
 });
 assert.equal(result,'fixture-access-token');assert.equal(assertions,1);
 assert.equal(options.audience,'//iam.googleapis.com/projects/779301031888/locations/global/workloadIdentityPools/triplogix-vercel/providers/vercel-production');
 assert.equal(options.service_account_impersonation.token_lifetime_seconds,900);
 assert.deepEqual(options.scopes,['https://www.googleapis.com/auth/datastore','https://www.googleapis.com/auth/identitytoolkit']);
 assert.equal('private_key' in options,false);
});
test('WIF no devuelve errores del proveedor ni habilita Preview',async()=>{
 await assert.rejects(federatedAccessToken(federationConfig(env),{createClient:()=>({getAccessToken:async()=>{throw Error('secret-fixture-do-not-expose');}})}),e=>e.status===503&&!e.message.includes('secret-fixture'));
 const c=config({...env,VERCEL_ENV:'preview',WHATSAPP_ACCESS_TOKEN:'fixture',WHATSAPP_PHONE_NUMBER_ID:'1479658761903037',WHATSAPP_BUSINESS_ACCOUNT_ID:'1323577319923956',WHATSAPP_GRAPH_API_VERSION:'v27.0',WHATSAPP_LIVE_ENABLED:'true',WHATSAPP_DATA_SECURITY_VERIFIED:'true',WHATSAPP_LEGACY_RECONCILED:'true',WHATSAPP_WEBHOOK_ENABLED:'true',WHATSAPP_WEBHOOK_VERIFIED:'true',META_APP_SECRET:'fixture',WHATSAPP_WEBHOOK_VERIFY_TOKEN:'fixture'});
 assert.equal(configured(c),true);assert.equal(c.live,false);assert.equal(c.webhook,false);
});
test('endpoint Preview rechaza la operación antes de leer Firebase o enviar a Meta',async()=>{
 const old=process.env.VERCEL_ENV;process.env.VERCEL_ENV='preview';
 let status,body;
 const res={setHeader(){},status(n){status=n;return this;},json(x){body=x;return x;}};
 try {await sync({method:'POST',headers:{authorization:'Bearer invalid'},body:{action:'send'}},res);assert.equal(status,409);assert.match(body.error,/Sin envíos ni acceso/);}
 finally {if(old===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=old;}
});
