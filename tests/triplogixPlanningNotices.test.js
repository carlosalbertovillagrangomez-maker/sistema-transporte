import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolvePlanningCompany,resolvePlanningPassenger,manualNoticePassengers,eligiblePlanningRoute} from '../src/triplogixPlanningNotices.js';
import {routeSealPayload} from '../src/TripLogixWhatsAppRouteSeal.js';
const company={id:'companyABC123456',name:'Empresa Patito',type:'Empresa',users:[
 {name:'Ana Prueba',phone:'5216141234567'},{name:'Luis Prueba',phone:'6147654321'}]};
const start={address:'Origen',contact:'Ana Prueba',phone:'6141234567'};
const end={address:'Empresa',contact:'General'};
const waypoint={address:'Parada',contact:'Luis Prueba',phone:'6147654321'};
test('company identity is exact and unambiguous, not freely supplied by spreadsheet',()=>{
 assert.equal(resolvePlanningCompany([company],' empresa patito '),company);
 assert.equal(resolvePlanningCompany([company,{...company,id:'OTHER'}],'Empresa Patito'),null);
 assert.equal(resolvePlanningCompany([company],'Otra Empresa'),null);
});
test('only unique matching company member; phone mismatch never substitutes a different contact',()=>{
 assert.equal(resolvePlanningPassenger(company,'ana prueba','+52 614 123 4567').phone,'5216141234567');
 assert.equal(resolvePlanningPassenger(company,'ana prueba','6140000000'),null);
 assert.equal(resolvePlanningPassenger(company,'Alguien más','6141234567'),null);
});
test('manual outbound pickup data has individualized scheduled times and correct meeting point',()=>{
 const a=manualNoticePassengers({company,start,waypoints:[waypoint],end,direction:'Ida',time:'06:00',segments:[{duration:12},{duration:5}]});
 assert.deepEqual(a.map(x=>[x.passengerName,x.stopAddress,x.pickupTime]),[['Ana Prueba','Origen','06:00'],['Luis Prueba','Parada','06:12']]);
});
test('manual return uses actual common departure location and time',()=>{
 const a=manualNoticePassengers({company,start:end,waypoints:[waypoint],end:start,direction:'Regreso',time:'17:00',segments:[{duration:15},{duration:5}]});
 assert.deepEqual(a.map(x=>[x.stopAddress,x.pickupTime]),[['Empresa','17:00'],['Empresa','17:00']]);
});
test('unknown or next-day pickup not guessed; duplicate contact only once',()=>{
 const a=manualNoticePassengers({company,start,waypoints:[start,waypoint],end,direction:'Ida',time:'23:55',segments:[{duration:1},{duration:15}]});
 assert.equal(a.length,1);
 assert.equal(manualNoticePassengers({company,start,waypoints:[waypoint],end,direction:'Ida',time:'06:00',segments:[]}).length,1);
});
test('fresh dispatcher programmed routes with mapped company and real schedule only',()=>{
 const r={tripSource:'dispatcher',createdBy:'dispatcher',serviceType:'Programado',status:'Aceptada',clientId:company.id,passengerSchedule:[{passengerName:'Ana Prueba'}]};
 assert.equal(eligiblePlanningRoute(r),true);
 for(const patch of [{clientId:''},{serviceType:'Prioritario'},{passengerSchedule:[]},{status:'Finalizada'},{tripSource:'cliente'}])assert.equal(eligiblePlanningRoute({...r,...patch}),false);
 assert.equal(routeSealPayload('route123456789',r)[2].length,1);
});
