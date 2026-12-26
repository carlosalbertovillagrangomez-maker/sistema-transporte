import test from 'node:test';
import assert from 'node:assert/strict';
import {whatsappApiUrl} from '../src/TripLogixWhatsAppEndpoint.js';
import {routeSeal} from '../src/TripLogixWhatsAppRouteSeal.js';
test('NEUBOX, Vercel and APK use the same backend',()=>{
  const path='/api/whatsapp/sync?check=1';
  assert.equal(whatsappApiUrl(path,'https://qa-despachador.triplogix.org'),path);
  for(const origin of ['https://sistema-transporte-seven.vercel.app','https://localhost','capacitor://localhost']){
    assert.equal(whatsappApiUrl(path,origin),'https://qa-despachador.triplogix.org'+path);
  }
  assert.throws(()=>whatsappApiUrl('/other','https://localhost'));
});
test('route seal changes when operational details change',async()=>{
  const r={client:'Empresa ficticia',driverId:'driver-test-123',passengerSchedule:[{passengerName:'Prueba',phone:'526140000009',pickupTime:'07:00'}]};
  const original=await routeSeal('route-test123',r);
  assert.equal(original.length,64);
  assert.notEqual(original,await routeSeal('route-test123',{...r,driverId:'driver-test-456'}));
  assert.notEqual(original,await routeSeal('route-test123',{...r,passengerSchedule:[{...r.passengerSchedule[0],pickupTime:'07:30'}]}));
});
