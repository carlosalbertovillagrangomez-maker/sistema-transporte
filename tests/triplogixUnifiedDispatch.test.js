import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDispatchNotifierCore} from '../src/triplogixDispatchNotifier.js';
import {verifiedDispatcher} from '../src/TripLogixDispatcherSession.js';
const route={tripSource:'dispatcher',createdBy:'dispatcher',serviceType:'Programado',status:'Aceptada',clientId:'company123456789',passengerSchedule:[{passengerName:'Ana prueba'}]};
test('one normal login validates current Firebase identity with backend; cannot infer role from email or browser session',async()=>{
 const user={uid:'operatorUID',email:'qa@example.test',emailVerified:true,displayName:'Prueba',getIdToken:async()=> 'synthetic-signed-token'};
 const fetcher=async(url,options)=>{assert.match(url,/session=1$/);assert.equal(options.headers.Authorization,'Bearer synthetic-signed-token');return {ok:true,json:async()=>({verified:true,role:'dispatcher',companyCount:1})};};
 const result=await verifiedDispatcher(user,fetcher,async()=>{});
 assert.equal(result.secureDispatcher,true);
 assert.equal(result.role,'Dispatcher');
 await assert.rejects(verifiedDispatcher({...user,emailVerified:false},fetcher,async()=>{}),/Verifica/);
 await assert.rejects(verifiedDispatcher(user,async()=>({ok:false}),async()=>{}),/no tiene acceso/);
 await assert.rejects(verifiedDispatcher(user,async()=>({ok:true,json:async()=>({verified:true,role:'other',companyCount:1})}),async()=>{}),/no tiene permiso/);
});
test('all three persisted paths share one notifier; precheck once, each route individually sealed/sent',async()=>{
 let status=0,identity=0;const calls=[];
 const n=createDispatchNotifierCore({getStatus:async()=>{status++;return {automation:true}},ensureSession:async()=>{identity++;return true},send:async(id)=>{calls.push(id);return {results:{accepted:2}}}});
 await n.notify('manual',route);await n.notify('cuadrillas',route);await n.notify('excel',route);
 assert.deepEqual(calls,['manual','cuadrillas','excel']);assert.equal(status,1);assert.equal(identity,1);assert.match(n.summary(),/6 aceptados/);
});
test('no authorized session means no send; operational routes are unaffected',async()=>{
 let calls=0;
 const n=createDispatchNotifierCore({getStatus:async()=>({automation:true}),ensureSession:async()=>false,send:async()=>{calls++;}});
 await n.notify('r1',route);await n.notify('r2',route);
 assert.equal(calls,0);assert.match(n.summary(),/2 ruta\(s\) no procesadas/);assert.match(n.summary(),/correo autorizado/);
});
test('uncertain result stops remaining sends and is never retried',async()=>{
 let calls=0;
 const n=createDispatchNotifierCore({getStatus:async()=>({automation:true}),ensureSession:async()=>true,send:async()=>{calls++;throw new Error('connection reset')}});
 await n.notify('r1',route);await n.notify('r2',route);
 assert.equal(calls,1);assert.match(n.summary(),/1 inciertos/);
});
test('definitive route rejection does not prevent other authorized routes',async()=>{
 const n=createDispatchNotifierCore({getStatus:async()=>({automation:true}),ensureSession:async()=>true,send:async(id)=>{if(id==='bad'){const e=new Error('La ruta no está autorizada para automatización');e.status=403;throw e;}return {results:{accepted:1}};}});
 await n.notify('bad',route);await n.notify('good',route);
 assert.match(n.summary(),/1 aceptados.*1 sin autorización/);
});
