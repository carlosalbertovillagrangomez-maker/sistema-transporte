import {config,configured,firebaseConfigured,createStore,authenticate,checkCron} from '../../server/whatsapp/store.js';
import {handleRouteEvent,runScheduled} from '../../server/whatsapp/service.js';
import {EVENTS,buildEvents,messageBody} from '../../server/whatsapp/core.js';
import {sessionHandler} from '../../server/whatsapp/session.js';
export const maxDuration=60;
const demo=()=>{
 const now=Date.parse('2026-12-13T17:00:00Z'),p={passengerName:'Pasajero de prueba',phone:'6140000000',whatsappOptIn:true,stopIndex:0,pickupTime:'12:00',stopAddress:'Punto de prueba',movementType:'pickup'};
 const route={id:'demo-route-0001',client:'Empresa ficticia',status:'Pendiente',serviceType:'Programado',serviceCountry:'MX',scheduledDate:'2026-12-13',scheduledTime:'12:00',startTime:'12:00',tripDirection:'Ida',passengerSchedule:[p]};
 const company={users:[{name:p.passengerName,phone:p.phone,whatsappOptIn:true}]};
 const driver={id:'demo-driver-001',name:'Conductor ficticio',phone:'6140000001',whatsappOptIn:true,vehicleModel:'Modelo ficticio',vehiclePlate:'FICTICIO'};
 const live={...route,status:'En Ruta',actualStartTimestamp:new Date(now-60000).toISOString(),currentStopIndex:0,startCoords:{lat:28.6,lng:-106.1},currentLocation:{lat:28.6,lng:-106.1},liveNavigation:{stopIndex:0,updatedAt:new Date(now).toISOString(),nextStopDistanceMeters:20,nextStopDurationMinutes:1},proximityAlert:{active:true,stopIndex:0,timestamp:new Date(now).toISOString()}};
 const editedAt=new Date(now).toISOString();
 const scenarios={servicio_programado:route,recordatorio_viaje:route,conductor_asignado:{...route,status:'Aceptada',driverId:driver.id,assignedAt:editedAt},ruta_asignada:{...route,ofertaPara:driver.id,ofertaEstado:'Pendiente',ofertaTiempo:now},conductor_en_camino:live,conductor_en_punto:live,servicio_cancelado:{...route,status:'Cancelado',canceledAt:editedAt},cambio_horario:{...route,planEditedAt:editedAt,planRevisions:[{changedAt:editedAt,previousScheduledDate:route.scheduledDate,previousTechnicalData:{carpool:{passengerSchedule:[{...p,pickupTime:'11:45'}]}}}]}};
 return Object.keys(EVENTS).flatMap(event=>buildEvents({event,route:scenarios[event],company,driver,now,confirmArrival:true}).map(m=>({template:m.template,parameters:messageBody(m).template.components[0].parameters.length})));
};
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 const c=config();
 if(req.method==='GET'&&req.query?.check==='1')return res.status(200).json({configured:configured(c),metaConfigured:Boolean(c.token&&c.number&&c.waba),firebaseConfigured:firebaseConfigured(c),webhookConfigured:Boolean(c.appSecret&&c.verifyToken),history:process.env.VERCEL_ENV==='production'&&firebaseConfigured(c),live:c.live,events:Object.keys(EVENTS)});
 if(req.method==='GET'&&req.query?.demo==='1')return res.status(200).json({mode:'synthetic',sent:0,demo:demo()});
 if(req.method==='GET'){
  if(!c.live||process.env.WHATSAPP_AUTOMATION_ENABLED!=='true')return res.status(200).json({status:'disabled',sent:0,reason:'Cron no habilitado.'});
  if(!checkCron(req.headers.authorization))return res.status(401).json({error:'Cron no autorizado.'});
  if(!configured(c))return res.status(503).json({error:'Falta configuración segura del servidor.'});
  try{return res.status(200).json(await runScheduled(await createStore(c),c,process.env));}
  catch{return res.status(503).json({error:'Trabajo programado incompleto. Revisar registro antes de repetir.'});}
 }
 if(req.method!=='POST')return res.status(405).json({error:'Método no permitido.'});
 if(req.query?.session==='1')return sessionHandler()(req,res);
 if(req.query?.history==='1')return sessionHandler({}, {history:true})(req,res);
 if(!c.live)return res.status(409).json({error:'Integración en validación. Sin envíos ni acceso a datos reales.'});
 if(!configured(c))return res.status(503).json({error:'Falta configuración segura del servidor.'});
 try{
  if(!/^Bearer [A-Za-z0-9_.-]+$/.test(req.headers.authorization||''))return res.status(401).json({error:'Inicia sesión segura de WhatsApp.'});
  const store=await createStore(c),claims=await authenticate(req.headers.authorization,store);
  let body;try{body=typeof req.body==='string'?JSON.parse(req.body):req.body;}catch{return res.status(400).json({error:'JSON inválido.'});}
  return res.status(200).json(await handleRouteEvent(store,c,claims,body));
 }catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:500).json({error:[400,401,403,404,409,503].includes(e.status)?e.message:'No fue posible procesar el evento. Revisa el estado antes de repetir.'});}
}

