import {whatsappApiUrl} from './TripLogixWhatsAppEndpoint.js';
import {whatsappAuth,whatsappRequest} from './TripLogixWhatsAppAuth.jsx';
import {routeSeal} from './TripLogixWhatsAppRouteSeal.js';

/** Call only after the operator explicitly confirms the new routes and they have been saved.
 * A WhatsApp failure must never undo or duplicate an operational route.
 * There is deliberately no retry after an uncertain response.
 */
export async function notifyNewRoutes(newRoutes) {
    let status;
    try {
        const r=await fetch(whatsappApiUrl('/api/whatsapp/sync?check=1'),{cache:'no-store',signal:AbortSignal.timeout(10000)});
        if(!r.ok)throw Error('status');
        status=await r.json();
    } catch {
        return ' No se pudo comprobar WhatsApp; revisa el historial antes de reintentar.';
    }
    if(status?.automation!==true)return ' Los avisos automáticos están desactivados.';
    try { if(!whatsappAuth().currentUser?.emailVerified)return ' Los avisos requieren iniciar sesión segura de WhatsApp.'; } catch { return ' No se pudo verificar la sesión segura; revisa el historial.'; }
    const counts={accepted:0,duplicate:0,unapproved:0,limited:0,rejected:0,unknown:0};
    let review=0;
    for(const {routeId,route} of newRoutes) {
        try {
            const r=await whatsappRequest({action:'autoDispatch',routeId,routeSeal:await routeSeal(routeId,route)});
            for(const k in counts)counts[k]+=Number(r.results?.[k]||0);
        } catch {review++;break;} // Stop the batch on uncertain transport or authorization.
    }
    return ' WhatsApp: '+counts.accepted+' aceptados por Meta, '+counts.duplicate+' duplicados evitados, '+
        counts.unapproved+' sin autorización, '+counts.limited+' por límite, '+counts.rejected+' rechazados, '+
        counts.unknown+' inciertos. '+(review?'Ejecución detenida; consulta el historial antes de repetir.':'Consulta el historial para confirmar la entrega.');
}
