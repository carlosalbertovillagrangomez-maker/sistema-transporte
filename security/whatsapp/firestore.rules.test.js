import test,{before,after} from 'node:test';
import {readFile} from 'node:fs/promises';
import {initializeTestEnvironment,assertFails,assertSucceeds} from '@firebase/rules-unit-testing';
import {doc,getDoc,setDoc} from 'firebase/firestore';
let env;
before(async()=>{
 if(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8088')throw Error('Only the local isolated emulator is allowed.');
 env=await initializeTestEnvironment({projectId:'demo-triplogix-whatsapp',firestore:{rules:await readFile(new URL('./firestore.candidate.rules',import.meta.url),'utf8'),host:'127.0.0.1',port:8088}});
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore();
  for(const [path,data] of [
   ['rutas/route-a',{clientId:'company-a'}],['rutas/route-b',{clientId:'company-b'}],['rutas/legacy-route',{client:'Legacy name only'}],
   ['clientes/company-a',{name:'Fictional company A'}],['clientes/company-b',{name:'Fictional company B'}],
   ...['conductores','administradores','integraciones','whatsappEnvios','whatsappEnviosV2','whatsappBajasV2','whatsappAutomationRunsV2'].map(c=>[c+'/fixture',{fixture:true}]),
  ])await setDoc(doc(db,path),data);
 });
});
after(async()=>{await env?.cleanup();});
const operator=(overrides={})=>env.authenticatedContext('fictional-operator',{email_verified:true,triplogixRole:'dispatcher',triplogixCompanyIds:['company-a'],...overrides}).firestore();
test('anonymous cannot read routes, company, consent or message records',async()=>{
 const db=env.unauthenticatedContext().firestore();
 for(const path of ['rutas/route-a','clientes/company-a','conductores/fixture','whatsappEnviosV2/fixture','administradores/fixture'])await assertFails(getDoc(doc(db,path)));
});
test('verified dispatcher can read only the assigned company and its routes',async()=>{
 const db=operator();
 await assertSucceeds(getDoc(doc(db,'rutas/route-a')));await assertSucceeds(getDoc(doc(db,'clientes/company-a')));
 for(const path of ['rutas/route-b','rutas/legacy-route','clientes/company-b'])await assertFails(getDoc(doc(db,path)));
});
test('unverified email, wrong role and missing company scope cannot read a route',async()=>{
 for(const claims of [{email_verified:false},{triplogixRole:'driver'},{triplogixRole:'admin'},{triplogixCompanyIds:[]},{triplogixCompanyIds:'company-a'}])await assertFails(getDoc(doc(operator(claims),'rutas/route-a')));
});
test('client cannot tamper with consent, settings, opt-outs, ledger or run markers',async()=>{
 const db=operator();
 for(const col of ['conductores','administradores','integraciones','whatsappEnvios','whatsappEnviosV2','whatsappBajasV2','whatsappAutomationRunsV2']) {
  await assertFails(getDoc(doc(db,col+'/fixture')));await assertFails(setDoc(doc(db,col+'/fixture'),{enabled:true,whatsappOptIn:true}));
 }
 for(const path of ['rutas/route-a','clientes/company-a'])await assertFails(setDoc(doc(db,path),{whatsappOptIn:true}));
});
test('unknown collections and unauthenticated writes remain denied',async()=>{
 await assertFails(setDoc(doc(operator(),'unknown/fixture'),{fixture:true}));
 await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(),'rutas/new-route'),{clientId:'company-a'}));
});
