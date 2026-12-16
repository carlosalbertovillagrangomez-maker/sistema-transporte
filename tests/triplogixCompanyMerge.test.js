import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeCompany,mergeEmployees,companyIsDirty,changedEmployeeNames} from '../src/triplogixCompanyMerge.js';
import {employeeWeeklySchedule,validWeeklyShift,dailyCorporateRoster} from '../src/triplogixCorporateSchedule.js';
const user=(name,h='08:00')=>({name,entrada:h,salida:'17:00',address:'Calle de prueba',lat:28.65,lon:-106.05});
const a=user('Persona A'),b=user('Persona B'),base={name:'Empresa',users:[a,b],locations:[]};
test('two operators editing different people preserve both',()=>{
 const remote={...base,users:[{...a,entrada:'06:00'},b]};
 const patch=mergeCompany(base,{...base,users:[a,{...b,entrada:'09:00'}]},remote);
 assert.equal(patch.users[0].entrada,'06:00');assert.equal(patch.users[1].entrada,'09:00');
});
test('same user conflict does not write',()=>{
 assert.throws(()=>mergeEmployees([a],[{...a,entrada:'07:00'}],[{...a,entrada:'09:00'}]),/Otro operador/);
});
test('unchanged stale record never overwrites remote and additions survive',()=>{
 const remote={...base,users:[{...a,entrada:'06:00'},b,user('Persona C')]};
 assert.deepEqual(mergeCompany(base,base,remote),{});
 const patch=mergeCompany(base,{...base,users:[a,b,user('Persona D')]},remote);
 assert.equal(patch.users.length,4);
});
test('conflicting rename is rejected and unknown fields preserved',()=>{
 assert.throws(()=>mergeEmployees([a],[{...a,name:'Nuevo A'}],[{...a,name:'Otro A'}]),/Otro operador/);
 assert.deepEqual(mergeCompany(base,{...base,phone:'123'},{...base,extra:'keep'}),{phone:'123'});
});
test('different location and user changes merge, overlapping locations reject',()=>{
 const loc={alias:'Sede',address:'A'};
 assert.deepEqual(mergeCompany(base,{...base,locations:[loc]},{...base,users:[{...a,entrada:'06:00'},b]}),{locations:[loc]});
 assert.throws(()=>mergeCompany(base,{...base,locations:[loc]},{...base,locations:[{alias:'Otra'}]}),/Otro operador/);
});
test('no phantom attendance: legacy times prefill but do not activate any day',()=>{
 const s=employeeWeeklySchedule({...a,entrada:'06:30',salida:''});
 assert.equal(s.lunes.entrada,'06:30');assert.equal(s.lunes.salida,'');assert.equal(s.lunes.active,false);
 assert.equal(validWeeklyShift({...s.lunes,active:true}),true);
 assert.equal(validWeeklyShift({active:true,entrada:'',salida:''}),false);
 assert.equal(validWeeklyShift({active:true,entrada:'99:00',salida:''}),false);
});
test('entry only and exit only are excluded from the opposite direction, not errors',()=>{
 const one={...a,weeklySchedule:{lunes:{active:true,entrada:'07:00',salida:''}}};
 const two={...b,weeklySchedule:{lunes:{active:true,entrada:'',salida:'18:00'}}};
 const c={users:[one,two],locations:[]};
 assert.deepEqual(dailyCorporateRoster(c,'2026-12-07','Ida').participants.map(x=>x.assignedTo),['Persona A']);
 assert.deepEqual(dailyCorporateRoster(c,'2026-12-07','Regreso').participants.map(x=>x.assignedTo),['Persona B']);
 assert.equal(dailyCorporateRoster(c,'2026-12-07','Regreso').missing.length,0);
});
test('remote change detection and dirty comparison',()=>{
 assert.deepEqual(changedEmployeeNames([a,b],[{...a,entrada:'06:00'},b]),['Persona A']);
 assert.equal(companyIsDirty(base,{...base,updatedAt:'new'}),false);
});

test('row ordering is not an edit and no new orphaned meeting point is allowed',()=>{
 assert.equal(companyIsDirty(base,{...base,users:[b,a]}),false);
 const old={...base,meetingPoints:[{id:'p'}]};
 const local={...old,users:[{...a,weeklySchedule:{lunes:{active:true,entrada:'07:00',salida:'',entradaLocation:{type:'meeting',meetingPointId:'p'}}}},b]};
 assert.throws(()=>mergeCompany(old,local,{...old,meetingPoints:[]}),/punto intermedio/i);
});
