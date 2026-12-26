import crypto from 'node:crypto';
import {parseConsentText} from './consent-protocol.js';
export const EVENTS=Object.freeze({
 servicio_programado:{template:'triplogix_servicio_programado',role:'passenger',count:4},
 conductor_asignado:{template:'triplogix_conductor_asignado',role:'passenger',count:5},
 conductor_en_camino:{template:'triplogix_conductor_en_camino',role:'passenger',count:2},
 conductor_en_punto:{template:'triplogix_conductor_en_punto',role:'passenger',count:2},
 cambio_horario:{template:'triplogix_cambio_horario',role:'passenger',count:3},
 servicio_cancelado:{template:'triplogix_servicio_cancelado',role:'passenger',count:3},
 ruta_asignada:{template:'triplogix_ruta_asignada',role:'driver',count:3},
 recordatorio_viaje:{template:'triplogix_recordatorio_viaje',role:'passenger',count:4}
});
export const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
export const secureEqual=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length>0&&x.length===y.length&&crypto.timingSafeEqual(x,y);};
export const clean=v=>typeof v==='string'?v.trim().replace(/\s+/g,' '):'';
const norm=v=>clean(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
export const phone=v=>{let s=String(v||'').replace(/\D/g,'');if(s.startsWith('00'))s=s.slice(2);if(/^521\d{10}$/.test(s))s='52'+s.slice(3);if(/^\d{10}$/.test(s))s='52'+s;return /^52\d{10}$/.test(s)?s:'';};
const numberOf=p=>phone(p?.phone||p?.whatsapp||p?.contactPhone||p?.telefono||p?.celular);
const optedOut=p=>p?.whatsappOptOut===true||Boolean(p?.whatsappRevokedAt);
export const optedIn=p=>p?.whatsappOptIn===true&&!optedOut(p);
export const authorized=(claims,companyId)=>claims?.triplogixRole==='dispatcher'&&Array.isArray(claims.triplogixCompanyIds)&&claims.triplogixCompanyIds.includes(companyId);
const isTime=v=>/^([01]\d|2[0-3]):[0-5]\d$/.test(v||'');
const dateText=v=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(v||''))return '';const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v?v.split('-').reverse().join('/'):'';};
const ms=v=>typeof v==='number'?v:Date.parse(v||'');
const fresh=(v,now,max)=>Number.isFinite(ms(v))&&ms(v)<=now+30000&&now-ms(v)<=max;
const local=(n)=>{const f=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chihuahua',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});const p=Object.fromEntries(f.formatToParts(n).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;};
const minutesTo=(date,time,now)=>dateText(date)&&isTime(time)?(Date.parse(date+'T'+time+':00Z')-Date.parse(local(now)+':00Z'))/60000:NaN;
const direction=r=>norm(r.tripDirection||r.carpoolMode||r.technicalData?.carpool?.direction);
const routeDate=r=>r.scheduledDate||r.finalDate||'';
const manifest=r=>Array.isArray(r.passengerSchedule)&&r.passengerSchedule.length?r.passengerSchedule:(Array.isArray(r.technicalData?.carpool?.passengerSchedule)?r.technicalData.carpool.passengerSchedule:[]);
const pickup=(r,p)=>{
 const d=direction(r);
 if(d==='regreso'||d==='salida')return {time:r.startTime||r.scheduledTime,address:r.start||r.startCoords?.address,index:0};
 if(d==='ida'||d==='entrada'||p.movementType==='pickup')return {time:p.pickupTime||p.plannedTime,address:p.stopAddress,index:p.stopIndex};
 return {time:p.pickupTime,address:p.stopAddress,index:p.stopIndex};
};
export function passengers(route,company,requiresProtectedConsent=false){
 const users=Array.isArray(company?.users)?company.users:[];
 const rows=manifest(route);
 const result=[];
 for(const p of rows){
  const name=clean(p.passengerName||p.name),n=numberOf(p);
  if(!name||!n||(requiresProtectedConsent?optedOut(p):!optedIn(p)))continue;
  const matches=users.filter(u=>norm(u.name)===norm(name)&&numberOf(u)===n);
  if(matches.length!==1||(requiresProtectedConsent?optedOut(matches[0]):!optedIn(matches[0])))continue;
  if(users.filter(u=>numberOf(u)===n).length!==1||rows.filter(u=>numberOf(u)===n&&norm(u.passengerName||u.name)!==norm(name)).length)continue;
  if(!result.some(x=>x.phone===n))result.push({...p,name,phone:n,...pickup(route,p)});
 }
 return result;
}
const coord=p=>{const a=p?.lat,b=p?.lng??p?.lon;return a!=null&&b!=null&&a!==''&&b!==''&&Number.isFinite(Number(a))&&Number.isFinite(Number(b))&&Math.abs(Number(a))<=90&&Math.abs(Number(b))<=180?[Number(a),Number(b)]:null;};
const distance=(a,b)=>{a=coord(a);b=coord(b);if(!a||!b)return Infinity;const rad=n=>n*Math.PI/180;const x=Math.sin(rad(b[0]-a[0])/2)**2+Math.cos(rad(a[0]))*Math.cos(rad(b[0]))*Math.sin(rad(b[1]-a[1])/2)**2;return 12742000*Math.asin(Math.sqrt(Math.min(1,x)));};
export function buildEvents({event,route,company,driver,now=Date.now(),confirmArrival=false,requiresProtectedConsent=false}){
 const spec=EVENTS[event];if(!spec)throw new Error('Evento no permitido.');
 const r=route||{},date=routeDate(r),d=dateText(date),start=r.startTime||r.scheduledTime;
 const country=norm(r.serviceCountry||r.country||'mx');
 if(!['mx','mexico'].includes(country))return [];
 const pending=['Pendiente','Aceptada'].includes(r.status)&&!r.actualStartTimestamp&&!r.navigationStartedAt;
 const live=r.status==='En Ruta'&&Boolean(r.actualStartTimestamp||r.navigationStartedAt),cancel=r.status==='Cancelado';
 const offer=r.ofertaEstado==='Pendiente'&&r.ofertaPara;
 const startFuture=minutesTo(date,start,now);
 const eligibleFuture=Number.isFinite(startFuture)&&startFuture>=0&&startFuture<=30*1440;
 const result=[];
 const add=(p,params,version)=>{
   if(!version||params.length!==spec.count||params.some(v=>typeof v!=='string'||!clean(v)||clean(v).length>1000))return;
   const parameters=params.map(clean);
   const id=hash(JSON.stringify(['v2',r.id,event,spec.role,p.phone,version]));
   result.push({id,event,version,template:spec.template,role:spec.role,phone:p.phone,parameters,routeId:r.id});
 };
 if(event==='ruta_asignada'){
   const offerAt=r.ofertaTiempo||r.assignmentRequestedAt;
   if(pending&&offer&&driver?.id===r.ofertaPara&&(requiresProtectedConsent?!optedOut(driver):optedIn(driver))&&numberOf(driver)&&eligibleFuture&&fresh(offerAt,now,86400000))
      add({phone:numberOf(driver)},[clean(driver.name),d,start],JSON.stringify([r.ofertaPara,offerAt]));
   return result;
 }
 for(const p of passengers(r,company,requiresProtectedConsent)){
   const time=p.time,point=clean(p.address),delta=minutesTo(date,time,now);
   const future=Number.isFinite(delta)&&delta>=0&&delta<=30*1440;
   const version=JSON.stringify([date,time,point]);
   if(event==='servicio_programado'&&pending&&future&&r.serviceType==='Programado')add(p,[p.name,d,time,point],version);
   if(event==='recordatorio_viaje'&&pending&&future&&delta<=1440&&r.serviceType==='Programado')add(p,[p.name,d,time,point],version);
   if(event==='conductor_asignado'&&pending&&!offer&&r.status==='Aceptada'&&r.driverId&&driver?.id===r.driverId&&future){
      const assigned=r.assignedAt||r.assignmentRequestedAt||r.createdDate;
      add(p,[p.name,clean(driver.name),clean(driver.vehicleModel),clean(driver.vehiclePlate),time],JSON.stringify([r.driverId,assigned,date,time,driver.vehicleModel,driver.vehiclePlate]));
   }
   if(event==='cambio_horario'&&pending&&future&&r.planEditedAt&&fresh(r.planEditedAt,now,7*86400000)){
      const prev=r.planRevisions?.at(-1);
      if(prev?.changedAt===r.planEditedAt){
        const prevManifest=prev.previousTechnicalData?.carpool?.passengerSchedule;
        const prior=Array.isArray(prevManifest)?prevManifest.find(x=>norm(x.passengerName||x.name)===norm(p.name)):null;
        const priorTime=direction(r)==='regreso'||direction(r)==='salida'?prev.previousTechnicalData?.carpool?.startTime||prev.previousScheduledTime:prior?.pickupTime||prior?.plannedTime;
        if(isTime(priorTime)&&dateText(prev.previousScheduledDate)&&(priorTime!==time||prev.previousScheduledDate!==date))
          add(p,[p.name,d,time],r.planEditedAt);
      }
   }
   if(event==='servicio_cancelado'&&cancel&&fresh(r.canceledAt||r.cancelledAt,now,86400000)&&isTime(time))
     add(p,[p.name,d,time],r.canceledAt||r.cancelledAt);
   if(live&&['conductor_en_camino','conductor_en_punto'].includes(event)){
      const n=r.liveNavigation||{},idx=Number(r.currentStopIndex??r.nextStopIdx??n.stopIndex);
      if(!Number.isInteger(idx)||!Number.isInteger(p.index)||idx!==p.index||Number(n.stopIndex)!==idx||!fresh(n.updatedAt,now,120000))continue;
      const resolved=(r.stopEvents||[]).some(e=>Number(e.stopIndex)===idx&&['boarding','absence','dropoff','destination_arrival'].includes(e.type)&&norm(e.passenger)===norm(p.name));
      if(resolved)continue;
      const a=r.proximityAlert||{};
      if(event==='conductor_en_camino'&&a.active===true&&Number(a.stopIndex)===idx&&fresh(a.timestamp,now,120000)&&Number.isFinite(Number(n.nextStopDurationMinutes))&&n.nextStopDurationMinutes!=null&&Number(n.nextStopDurationMinutes)>=0&&Number(n.nextStopDurationMinutes)<=15){
         const eta=local(now+Math.round(Number(n.nextStopDurationMinutes))*60000).slice(11);
         add(p,[p.name,eta],JSON.stringify([r.actualStartTimestamp||r.navigationStartedAt,idx]));
      }
      if(event==='conductor_en_punto'&&confirmArrival){
         const stops=[r.startCoords,...(r.waypointsData||[]),r.endCoords];
         if(n.nextStopDistanceMeters!=null&&Number(n.nextStopDistanceMeters)>=0&&Number(n.nextStopDistanceMeters)<=100&&distance(r.currentLocation||r.driverLocation,stops[idx])<=100)
            add(p,[p.name,point],JSON.stringify([r.actualStartTimestamp||r.navigationStartedAt,idx]));
      }
   }
 }
 return result;
}
export const messageBody=m=>({messaging_product:'whatsapp',recipient_type:'individual',to:m.phone,type:'template',biz_opaque_callback_data:m.id,template:{name:m.template,language:{code:'es_MX'},components:[{type:'body',parameters:m.parameters.map(text=>({type:'text',text}))}]}});
export const signatureValid=(raw,header,secret)=>Boolean(secret)&&/^sha256=[a-f0-9]{64}$/i.test(header||'')&&secureEqual(header.toLowerCase(),'sha256='+crypto.createHmac('sha256',secret).update(raw).digest('hex'));
const ranks={processing:0,unknown:0,retryable:0,rejected:0,accepted:1,sent:2,failed:3,delivered:4,read:5};
export function mergeStatus(current,event){
 if(current.wamid&&event.wamid&&current.wamid!==event.wamid)throw new Error('Identificador de mensaje no coincide.');
 const next={...current,wamid:current.wamid||event.wamid||''};
 if(!Object.hasOwn(ranks,event.status))return next;
 if(!Object.hasOwn(ranks,current.status)||ranks[event.status]>ranks[current.status])next.status=event.status;
 const field=event.status+'At';
 if(event.at&&(!next[field]||event.at<next[field]))next[field]=event.at;
 if(event.status==='failed'&&event.errorCode!=null)next.deliveryErrorCode=String(event.errorCode);
 return next;
}
export const retryAllowed=(row,now)=>row?.status==='retryable'&&Number(row.attempts)<3&&Number(row.nextRetryAt)<=now;
export function classifyMeta(http,code){if(http>=500)return 'unknown';return http===429||[4,17,32,130429,131056,80007].includes(Number(code))?'retryable':'rejected';}
export function parseWebhook(body,waba,number){
 if(body?.object!=='whatsapp_business_account')return [];
 const events=[];
 for(const entry of body.entry||[]){
  if(String(entry.id)!==String(waba))continue;
  for(const change of entry.changes||[]){
   const v=change.value||{};
   if(change.field!=='messages'||String(v.metadata?.phone_number_id)!==String(number))continue;
   for(const s of v.statuses||[]){
    if(!['sent','delivered','read','failed'].includes(s.status)||!/^wamid\.[A-Za-z0-9_+\/=-]{1,512}$/.test(s.id||'')||!Number.isFinite(Number(s.timestamp)))continue;
    const at=new Date(Number(s.timestamp)*1000);if(!Number.isFinite(+at))continue;
    events.push({kind:'status',id:/^[a-f0-9]{64}$/.test(s.biz_opaque_callback_data||'')?s.biz_opaque_callback_data:'',wamid:s.id,status:s.status,at:at.toISOString(),errorCode:s.errors?.[0]?.code??null});
   }
   for(const m of v.messages||[]){
    const from=phone(m.from);
    if(m.type!=='text'||!from)continue;
    const consent=parseConsentText(m.text?.body);
    if(consent)events.push({kind:'consent',...consent,phone:from,messageId:m.id,at:Number(m.timestamp)*1000});
    else if(['stop','baja','cancelar','no mas','no más','unsubscribe'].includes(clean(m.text?.body).toLowerCase()))events.push({kind:'optout',phone:from});
   }
  }
 }
 return events;
}
