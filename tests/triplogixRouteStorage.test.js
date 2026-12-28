import {test} from 'node:test';
import assert from 'node:assert/strict';
import {estimateRouteDocumentBytes, prepareRouteForFirestore, encodeGeometryPolyline6} from '../src/triplogixRouteStorage.js';

const points = Array.from({length: 22000}, (_,i) => ({
  lat: 19.5 + 0.0004*i + 0.008*Math.sin(i/100),
  lng: -96.9 - 0.00065*i + 0.003*Math.cos(i/60)
}));
const makeRoute = geometry => ({
  startCoords: geometry[0], endCoords: geometry.at(-1), waypointsData: [geometry[Math.floor(geometry.length/2)]],
  driver: 'Conductor', scheduledDate: '2026-12-30', passengerSchedule: [{name:'Ana', pickupTime:'07:00'}],
  technicalData: {geometry, totalDistance:1718.9, totalDuration:1195, segments:[{distance:1718.9}], routedStopLocations:[geometry[Math.floor(geometry.length/2)]]},
  originalPlan: {geometry:[...geometry], totalDistance:1718.9, totalDuration:1195}
});
function decode(encoded) {
  let i=0, lat=0, lng=0;
  const read=()=>{let val=0, shift=0, b; do {b=encoded.charCodeAt(i++)-63;val+=(b&31)*2**shift;shift+=5;} while(b>=32); return val%2?-(val+1)/2:val/2;};
  const result=[];
  while(i<encoded.length) {lat+=read();lng+=read();result.push({lat:lat/1e6,lng:lng/1e6});}
  return result;
}

test('routes within the write budget preserve every field and point', () => {
  const route=makeRoute(points.slice(0,30));
  assert.strictEqual(prepareRouteForFirestore(route),route);
});
test('long route above Firestore limit compacts below budget, preserves stops and full encoded geometry', () => {
  const route=makeRoute(points);
  assert.ok(estimateRouteDocumentBytes(route)>1048576);
  const result=prepareRouteForFirestore(route);
  assert.ok(estimateRouteDocumentBytes(result)<=512*1024);
  for(const snapshot of [result.technicalData,result.originalPlan]){
    assert.ok(snapshot.geometry.length<points.length);
    assert.deepEqual(snapshot.geometry[0],points[0]);
    assert.deepEqual(snapshot.geometry.at(-1),points.at(-1));
    assert.ok(snapshot.geometry.includes(points[11000]));
    assert.equal(snapshot.totalDistance,1718.9);
    assert.equal(snapshot.totalDuration,1195);
    const decoded=decode(snapshot.geometryPolyline6);
    assert.equal(decoded.length,points.length);
    assert.ok(decoded.every((p,i)=>Math.abs(p.lat-points[i].lat)<=0.00000051&&Math.abs(p.lng-points[i].lng)<=0.00000051));
  }
  assert.deepEqual(result.passengerSchedule,route.passengerSchedule);
  assert.deepEqual(result.waypointsData,route.waypointsData);
  assert.deepEqual(result.technicalData.segments,route.technicalData.segments);
  assert.equal(route.technicalData.geometry.length,points.length);
});
test('editing preserves immutable plan and old revisions', () => {
  const old=makeRoute(points.slice(0,500));
  const earlier={previousTechnicalData:old.technicalData};
  const route={...makeRoute(points),originalPlan:old.originalPlan,planRevisions:[earlier,{previousTechnicalData:makeRoute(points).technicalData}]};
  const result=prepareRouteForFirestore(route,{editing:true});
  assert.equal(result.originalPlan,old.originalPlan);
  assert.equal(result.planRevisions[0],earlier);
  assert.ok(estimateRouteDocumentBytes(result)<=896*1024);
});
test('unrelated oversized metadata is never deleted; friendly failure',()=>{
  assert.throws(()=>prepareRouteForFirestore({...makeRoute(points.slice(0,10)),note:'é'.repeat(600000)}),/demasiados datos/);
});
test('Firestore estimate counts UTF-8, not UTF-16 characters',()=>{
  assert.equal(estimateRouteDocumentBytes({x:'é'})-estimateRouteDocumentBytes({x:'a'}),1);
});
test('polyline correctly encodes both positive and negative deltas',()=>{
  const samples=[{lat:19.123456,lng:-96.123456},{lat:19.1234,lng:-96.1235},{lat:19.2,lng:-96}];
  assert.deepEqual(decode(encodeGeometryPolyline6(samples)),samples);
});
