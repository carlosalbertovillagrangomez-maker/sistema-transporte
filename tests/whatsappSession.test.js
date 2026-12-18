import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {sessionHandler} from '../server/whatsapp/session.js';
import {authenticate} from '../server/whatsapp/store.js';

const env={VERCEL_ENV:'production',WHATSAPP_LIVE_ENABLED:'false',WHATSAPP_WEBHOOK_ENABLED:'false',WHATSAPP_FIREBASE_AUTH_MODE:'wif',GCP_PROJECT_ID:'sistema-transporte-dec9d',GCP_PROJECT_NUMBER:'779301031888',GCP_SERVICE_ACCOUNT_EMAIL:'triplogix-whatsapp@sistema-transporte-dec9d.iam.gserviceaccount.com',GCP_WORKLOAD_IDENTITY_POOL_ID:'triplogix-wa-prod',GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:'vercel-production'};
const response=()=>({statusCode:0,body:null,headers:{},setHeader(key,value){this.headers[key]=value;},status(value){this.statusCode=value;return this;},json(body){this.body=body;return body;}});

test('la consulta de identidad en Preview no solicita credenciales ni cuentas',async()=>{
 const res=response();
 await sessionHandler({env:{...env,VERCEL_ENV:'preview'},authenticate:()=>assert.fail('no authentication'),createStore:()=>assert.fail('no credentials')})({headers:{authorization:'Bearer fixture'}},res);
 assert.equal(res.statusCode,503);
 assert.equal(res.headers['Cache-Control'],'no-store');
});
test('una aserción inválida no obtiene credenciales Google ni revela errores',async()=>{
 const res=response();
 await sessionHandler({env,authenticate:async()=>{throw Object.assign(Error('fixture-secret'),{status:401});},createStore:()=>assert.fail('no credentials')})({headers:{authorization:'Bearer fixture.invalid.jwt'}},res);
 assert.equal(res.statusCode,401);assert.equal(JSON.stringify(res.body).includes('fixture-secret'),false);
 const anonymous=response();await sessionHandler({env,authenticate:()=>assert.fail('no auth')})({headers:{}},anonymous);
 assert.equal(anonymous.statusCode,401);
});
test('sesión válida consulta solo Auth y devuelve el número de empresas sin habilitar envíos',async()=>{
 const res=response();let accounts=0,stores=0;
 await sessionHandler({env,createStore:async()=>{stores++;return {account:async()=>{accounts++;return {};},get:()=>assert.fail('no Firestore'),query:()=>assert.fail('no Firestore'),create:()=>assert.fail('no writes')};},authenticate:async(header,store)=>{await store.account('synthetic-user');return {sub:'synthetic-user',email:'operator@example.com',triplogixCompanyIds:['company00001','company00002','company00003','company00004','company00005','company00006','company00006']};}})({headers:{authorization:'Bearer fixture'},body:{action:'send'}},res);
 assert.equal(res.statusCode,200);assert.equal(stores,1);assert.equal(accounts,1);
 assert.deepEqual(res.body,{verified:true,role:'dispatcher',companyCount:6});
});
test('JWT firmado sigue exigiendo verificación de correo y claims actuales',async()=>{
 const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 const now=Math.floor(Date.now()/1000),kid='session-fixture-key';
 const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const prefix=encode({alg:'RS256',kid})+'.'+encode({aud:env.GCP_PROJECT_ID,iss:'https://securetoken.google.com/'+env.GCP_PROJECT_ID,sub:'synthetic-user',email_verified:true,auth_time:now,iat:now,exp:now+600,triplogixRole:'dispatcher',triplogixCompanyIds:['company00001']});
 const header='Bearer '+prefix+'.'+crypto.sign('RSA-SHA256',Buffer.from(prefix),privateKey).toString('base64url');
 const verify=(auth,store)=>authenticate(auth,store,async()=>({ok:true,json:async()=>({[kid]:publicKey.export({type:'spki',format:'pem'})})}));
 for(const [user,status] of [[{emailVerified:false,customAttributes:JSON.stringify({triplogixRole:'dispatcher',triplogixCompanyIds:['company00001']})},401],[{emailVerified:true,customAttributes:'{}'},403]]){
  const res=response();
  await sessionHandler({env,authenticate:verify,createStore:async()=>({account:async()=>user})})({headers:{authorization:header}},res);
  assert.equal(res.statusCode,status);
 }
});
