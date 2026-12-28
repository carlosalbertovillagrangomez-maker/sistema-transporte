import {eligiblePlanningRoute} from './triplogixPlanningNotices.js';

// One notifier per explicitly confirmed planning operation. Invoke only after
// each successful persisted route; this also keeps long spreadsheets fresh.
export function createDispatchNotifierCore({getStatus,ensureSession,send}) {
    const counts={accepted:0,duplicate:0,unapproved:0,limited:0,rejected:0,unknown:0};
    let checked=false, enabled=false, stopped=false, skipped=0, pending=0, reason='';
    async function notify(routeId,route) {
        if(!eligiblePlanningRoute(route)){skipped++;return;}
        if(stopped){pending++;return;}
        if(!checked){
            checked=true;
            try{
                enabled=(await getStatus())?.automation===true;
                if(!enabled){reason='Los avisos automáticos están desactivados.';stopped=true;pending++;return;}
                if(!await ensureSession()){reason='Para avisos automáticos usa tu correo autorizado al iniciar sesión en el Despachador.';stopped=true;pending++;return;}
            }catch{reason='No se pudo comprobar WhatsApp; consulta el historial.';stopped=true;pending++;return;}
        }
        try{
            const r=await send(routeId,route);
            for(const k in counts)counts[k]+=Number(r.results?.[k]||0);
        }catch(error){
            // A definitive route-denied response has no send; other failures
            // may be ambiguous. Do not retry or continue on uncertain outcome.
            if(error?.status===403&&error.message==='La ruta no está autorizada para automatización'){counts.unapproved++;return;}
            reason='Ejecución detenida; consulta el historial antes de repetir.';stopped=true;counts.unknown++;
        }
    }
    return {notify,summary(){
        return ' WhatsApp: '+counts.accepted+' aceptados por Meta, '+counts.duplicate+' duplicados evitados, '+
            counts.unapproved+' sin autorización, '+counts.limited+' por límite, '+counts.rejected+' rechazados, '+
            counts.unknown+' inciertos.'+(skipped?' '+skipped+' ruta(s) sin datos elegibles.':'')+
            (pending?' '+pending+' ruta(s) no procesadas.':'')+' '+(reason||'Consulta el historial para confirmar la entrega.');
    }};
}
