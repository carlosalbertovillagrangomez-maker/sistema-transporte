import test from 'node:test';
import assert from 'node:assert/strict';
import {amountCents,financeRequest} from '../src/financeQaApi.js';
const fixture=()=>({enabled:true,base:'https://qa-api.triplogix.org',action:'capture',tripId:'trip1',auth:{app:{options:{projectId:'triplogix-auth-staging'}},currentUser:{uid:'admin1',emailVerified:true,getIdTokenResult:async()=>({claims:{admin:true},token:'token-fixture'})}}});
test('financial entry preserves integer cents and refuses negatives, exponents and fractions of cents',()=>{
  assert.equal(amountCents('100.01'),10001);assert.equal(amountCents('0'),0);
  for(const value of ['-1','1.001','1e3','NaN','1,000',''])assert.throws(()=>amountCents(value));
});
test('operational, unverified, unprivileged and foreign-host requests never reach the backend',async()=>{
  for(const mutate of [x=>{x.auth.app.options.projectId='sistema-transporte-dec9d';},x=>{x.auth.currentUser.emailVerified=false;},x=>{x.auth.currentUser.getIdTokenResult=async()=>({claims:{},token:'none'});},x=>{x.base='https://api.triplogix.org';},x=>{x.enabled=false;}]){
    const input=fixture();mutate(input);let calls=0;await assert.rejects(financeRequest({...input,fetcher:async()=>{calls++;}}));assert.equal(calls,0);
  }
});
test('disabled and LIVE provider configs block money mutations',async()=>{
  for(const config of [{sandboxEnabled:false},{sandboxEnabled:true,livemode:true}]){
    let calls=0;await assert.rejects(financeRequest({...fixture(),fetcher:async()=>{calls++;return {ok:true,json:async()=>config};}}));assert.equal(calls,1);
  }
});
test('refund recovery uses the reviewed request and stable operation ID, with bound trip and no redirects',async()=>{
  const calls=[];const body={tripId:'other',requestId:'stable-id',reviewedPlan:true,amountCents:10000,reverseTransferCents:8176};
  const result=await financeRequest({...fixture(),action:'refund',body,fetcher:async(url,options)=>{
    calls.push({url,options});return {ok:true,json:async()=>calls.length===1?{sandboxEnabled:true,livemode:false,realChargesEnabled:false,currency:'mxn',commissionBps:1000}:{refundStatus:'succeeded',recoveryStatus:'pending'}};
  }});
  assert.equal(result.recoveryStatus,'pending');assert.equal(calls.length,2);assert.equal(calls[1].url,'https://qa-api.triplogix.org/api/stripe/refund');
  assert.deepEqual(JSON.parse(calls[1].options.body),{...body,tripId:'trip1'});assert.equal(calls[1].options.headers.Authorization,'Bearer token-fixture');assert.equal(calls[1].options.redirect,'error');
});
