import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeProgram,clubPrintHtml,planFingerprint} from '../src/triplogixLiveProgram.js';
const route={id:'a',client:'Club A',serviceType:'Programado',scheduledDate:'2026-11-16',scheduledTime:'06:00',tripDirection:'Ida',status:'Aceptada',driverId:'x',passengerSchedule:[{passengerName:'Persona A',stopAddress:'Calle A',pickupTime:'05:20'}]};
test('datos guardados: fecha, empresa, entradas y salidas sin mezclar',()=>{
 const s=summarizeProgram([route,{...route,id:'b',tripDirection:'Regreso',scheduledTime:'14:00',passengerSchedule:[{passengerName:'Persona B',stopAddress:'Plaza B',meetingPointId:'p',plannedTime:'14:20'}]},{...route,id:'c',client:'Otro'},{...route,id:'d',status:'Cancelado'},{...route,id:'e',scheduledDate:'2026-11-17'}],'2026-11-16','Club A');
 assert.equal(s.total,2);assert.equal(s.entries,1);assert.equal(s.exits,1);assert.equal(s.excluded,1);assert.equal(s.incomplete,0);
 assert.deepEqual(s.groups[0].rows[0],['06:00','','Persona A','05:20','Calle A','','','']);
 assert.deepEqual(s.groups[1].rows[0],['','14:00','Persona B','14:20','','','PROGRAMAR RUTA A PUNTO DE ENCUENTRO','Plaza B']);
});
test('no se inventan sentidos ni horas, datos incompletos señalados',()=>{
 const s=summarizeProgram([{...route,tripDirection:''},{...route,id:'b',passengerSchedule:[{passengerName:'A',stopAddress:'Calle'}]}],'2026-11-16');
 assert.equal(s.incomplete,2);
});
test('HTML imprime los encabezados, escapa datos y omite teléfonos',()=>{
 const s=summarizeProgram([{...route,passengerSchedule:[{passengerName:'<script>alert(1)</script>',stopAddress:'Calle',pickupTime:'05:00',phone:'5551234567'}]}],'2026-11-16');
 const html=clubPrintHtml(s,'2026-11-16','Club A');
 assert.match(html,/HORA ENTRADA/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.doesNotMatch(html,/5551234567/);
});
test('cambio concurrente de plan o estado detectado, chat no bloquea',()=>{
 assert.notEqual(planFingerprint(route),planFingerprint({...route,status:'En Ruta'}));
 assert.notEqual(planFingerprint(route),planFingerprint({...route,scheduledTime:'07:00'}));
 assert.equal(planFingerprint(route),planFingerprint({...route,chat:['nuevo']}));
});
