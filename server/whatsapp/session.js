import {config,firebaseConfigured,createStore,authenticate} from './store.js';
import {readRouteHistory,routeIdValid} from './service.js';

// Read-only identity and history requests. Never loads routes, consent or Meta.
export function sessionHandler(dependencies={}, {history=false}={}){
 return async function(req,res){
  res.setHeader('Cache-Control','no-store');
  const env=dependencies.env||process.env,c=config(env);
  if(env.VERCEL_ENV!=='production'||!firebaseConfigured(c))return res.status(503).json({error:'Validación de acceso no disponible.'});
  const header=req.headers.authorization;
  if(!/^Bearer [A-Za-z0-9_.-]+$/.test(header||''))return res.status(401).json({error:'Inicia sesión segura de WhatsApp.'});
  try{
   let store;
   const account=async uid=>{
    // Obtain Google credentials only after authenticate has checked the JWT signature.
    store ||= await (dependencies.createStore||createStore)(c);
    return store.account(uid);
   };
   const claims=await (dependencies.authenticate||authenticate)(header,{account});
   const companies=new Set((claims.triplogixCompanyIds||[]).filter(routeIdValid));
   if(!companies.size)return res.status(403).json({error:'Tu cuenta no tiene empresas autorizadas.'});
   if(history){
    let body;
    try{body=typeof req.body==='string'?JSON.parse(req.body):req.body;}
    catch{return res.status(400).json({error:'Solicitud no válida.'});}
    if(body?.action!=='history'||!routeIdValid(body?.routeId))return res.status(400).json({error:'Solicitud no válida.'});
    return res.status(200).json(await readRouteHistory(store,{...claims,triplogixCompanyIds:[...companies]},body.routeId));
   }
   return res.status(200).json({verified:true,role:'dispatcher',companyCount:companies.size});
  }catch(e){
   const status=[401,403,503].includes(e.status)?e.status:503;
   return res.status(status).json({error:status===401?'Sesión inválida o correo sin verificar.':status===403?'No tienes autorización de WhatsApp.':history?'No se pudo consultar el historial.':'No se pudo comprobar el acceso.'});
  }
 };
}
