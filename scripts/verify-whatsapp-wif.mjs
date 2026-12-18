// Opt-in build check. No writes, Meta calls, user records or credential output.
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {federationConfig,federatedAccessToken,FIREBASE_PROJECT} from '../server/whatsapp/federation.js';

export async function verifyWhatsAppWif(env=process.env,dependencies={}) {
  if(env.WHATSAPP_WIF_BUILD_CHECK!=='true')return {status:'skipped'};
  let stage='configuration';
  try {
    const settings=federationConfig(env);
    if(env.VERCEL_ENV!=='production'||!settings?.valid||settings.pool!=='triplogix-wa-prod'||settings.provider!=='vercel-production'||settings.email!==`triplogix-whatsapp@${FIREBASE_PROJECT}.iam.gserviceaccount.com`)throw Error();
    stage='token_exchange';
    const token=await (dependencies.token||federatedAccessToken)(settings);
    if(typeof token!=='string'||!token)throw Error();
    const request=dependencies.fetch||fetch;
    const post=(url,body)=>request(url,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    stage='firestore';
    const database=await post(`https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT}/databases/(default)/documents:runQuery`,{structuredQuery:{from:[{collectionId:'_triplogix_whatsapp_connectivity'}],limit:1}});
    if(!database.ok||!Array.isArray(await database.json()))throw Error();
    stage='firebase_auth';
    const users=await post(`https://identitytoolkit.googleapis.com/v1/projects/${FIREBASE_PROJECT}/accounts:lookup`,{localId:[`triplogix_connectivity_${randomUUID()}`]});
    if(!users.ok)throw Error();
    const result=await users.json();
    if(!result||typeof result!=='object'||(result.users!==undefined&&(!Array.isArray(result.users)||result.users.length!==0)))throw Error();
    return {status:'passed',tokenExchange:true,firestoreRead:true,firebaseAuthRead:true};
  } catch {
    // Do not log the provider error, response body, assertion or access token.
    return {status:'failed',stage};
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=await verifyWhatsAppWif();
  console.log(JSON.stringify({whatsappWifCheck:result}));
  if(result.status==='failed')process.exitCode=1;
}
