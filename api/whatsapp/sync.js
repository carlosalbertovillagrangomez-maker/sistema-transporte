import {config,configured,createStore,authenticate} from '../../server/whatsapp/store.js';
import {handleRouteEvent} from '../../server/whatsapp/service.js';
import {EVENTS,buildEvents,messageBody} from '../../server/whatsapp/core.js';
export const maxDuration=60;
const demo=()=>{
 const now=Date.parse('2026-12-13T17:00:00Z'),p={passengerName:'Pasajero de prueba',phone:'6140000000',whatsappOptIn:true,stopIndex:0,pickupTime:'12:00',stopAddress:'Punto de prueba',movementType:'pickup'};
 const route={id:'demo-route-0001',client:'Empresa ficticia',status:'Pendiente',serviceType:'Programado',serviceCountry:'MX',scheduledDate:'2026-12-13',scheduledTime:'12:00',tripDirection:'Ida',passengerSchedule:[p]};
 const company={users:[{name:p.passengerName,phone:p.phone,whatsappOptIn:true}]};
 return buildEvents({event:'servicio_programado',route,company,now}).map(m=>({template:m.template,parameters:messageBody(m).template.components[0].parameters.length}));
};
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 const c=config();
 if(req.method==='GET'&&req.query?.check==='1')return res.status(200).json({configured:configured(c),metaConfigured:Boolean(c.token&&c.number&&c.waba),firebaseConfigured:Boolean(c.credentials),webhookConfigured:Boolean(c.appSecret&&c.verifyToken),live:c.live,events:Object.keys(EVENTS)});
 if(req.method==='GET'&&req.query?.demo==='1')return res.status(200).json({mode:'synthetic',sent:0,demo:demo()});
 if(req.method==='GET')return res.status(200).json({status:'disabled',sent:0,reason:'Cron desactivado por diseño.'});
 if(req.method!=='POST')return res.status(405).json({error:'Método no permitido.'});
 if(!c.live)return res.status(409).json({error:'Integración en validación. Sin envíos ni acceso a datos reales.'});
 if(!configured(c))return res.status(503).json({error:'Falta configuración segura del servidor.'});
 try{
  if(!/^Bearer [A-Za-z0-9_.-]+$/.test(req.headers.authorization||''))return res.status(401).json({error:'Inicia sesión segura de WhatsApp.'});
  const store=await createStore(c),claims=await authenticate(req.headers.authorization,store);
  const body=typeof req.body==='string'?JSON.parse(req.body):req.body;
  return res.status(200).json(await handleRouteEvent(store,c,claims,body));
 }catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:500).json({error:[400,401,403,404,409,503].includes(e.status)?e.message:'No fue posible procesar el evento. Revisa el estado antes de repetir.'});}
}
