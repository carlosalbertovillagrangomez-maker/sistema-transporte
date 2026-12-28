// Build a notice snapshot only from known company members. Neither a phone in a
// spreadsheet nor a browser opt-in checkbox grants WhatsApp consent.
export const normalizeCompanyName=value=>String(value??'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const clean=v=>String(v??'').trim();
const digits=v=>clean(v).replace(/\D/g,'');
const phoneKey=v=>{const x=digits(v);return x.length===13&&x.startsWith('521')?x.slice(3):x.length===12&&x.startsWith('52')?x.slice(2):x;};
const getPhone=o=>o?.phone||o?.whatsapp||o?.contactPhone||o?.telefono||o?.celular||'';

export function resolvePlanningCompany(companies,name) {
    const matches=(companies||[]).filter(c=>c.type==='Empresa'&&normalizeCompanyName(c.name)===normalizeCompanyName(name));
    return matches.length===1?matches[0]:null;
}
export function resolvePlanningPassenger(company, name, phone) {
    const n=clean(name), p=phoneKey(phone);
    if(!n||!company||!Array.isArray(company.users))return null;
    const matches=company.users.filter(u=>clean(u.name).toLowerCase()===n.toLowerCase()
        && phoneKey(getPhone(u)).length===10 && (!p||p===phoneKey(getPhone(u))));
    if(matches.length!==1)return null;
    return {passengerName:clean(matches[0].name),phone:digits(getPhone(matches[0]))};
}
function parseTime(value) {
    if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))return null;
    const [h,m]=value.split(':').map(Number);return h*60+m;
}
const clock=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
export function manualNoticePassengers({company,start,waypoints,end,direction,time,segments}) {
    const departure=parseTime(time);
    if(departure===null||!company)return [];
    const points=[start,...(waypoints||[]),end];
    const result=[];let offset=0;let known=true;
    for(let i=0;i<points.length;i++){
        if(i>0){const duration=segments?.[i-1]?.duration;if(typeof duration!=='number'||!Number.isFinite(duration)||duration<0)known=false;else offset+=Math.round(duration);}
        const point=points[i];
        if(!point || (direction==='Ida'&&i===points.length-1))continue;
        const member=resolvePlanningPassenger(company,point.passengerName||point.contact, getPhone(point));
        if(!member||!clean(point.address))continue;
        // The existing template uses the service date; do not announce a
        // next-day pickup as if it happened on the same day.
        const planned=direction==='Regreso'?departure:known?departure+offset:null;
        if(planned===null||planned>=1440)continue;
        const key=phoneKey(member.phone);
        // Ambiguous repetitions in a route must not create duplicate notices.
        if(result.some(r=>phoneKey(r.phone)===key))continue;
        result.push({...member,contactPhone:member.phone,stopIndex:i,stopAddress:direction==='Regreso'?clean(start.address):clean(point.address),pickupTime:clock(planned),plannedTime:clock(planned),status:'Pendiente'});
    }
    return result;
}
export function eligiblePlanningRoute(route) {
    return route?.tripSource==='dispatcher'&&route?.createdBy==='dispatcher'
        && route.serviceType==='Programado'&&['Pendiente','Aceptada'].includes(route.status)
        && typeof route.clientId==='string'&&/^[A-Za-z0-9_-]{10,128}$/.test(route.clientId)
        && Array.isArray(route.passengerSchedule)&&route.passengerSchedule.length>=1&&route.passengerSchedule.length<=10;
}
