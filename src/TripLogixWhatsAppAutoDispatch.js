import {whatsappApiUrl} from './TripLogixWhatsAppEndpoint.js';
import {whatsappAuth,whatsappRequest} from './TripLogixWhatsAppAuth.jsx';
import {routeSeal} from './TripLogixWhatsAppRouteSeal.js';
import {createDispatchNotifierCore} from './triplogixDispatchNotifier.js';

export function createDispatchNotifier(expectedUid){
 return createDispatchNotifierCore({
    async getStatus(){
        const response=await fetch(whatsappApiUrl('/api/whatsapp/sync?check=1'),{cache:'no-store',signal:AbortSignal.timeout(10000)});
        if(!response.ok)throw new Error('Estado no disponible');
        return response.json();
    },
    async ensureSession(){
        const auth=whatsappAuth();
        await auth.authStateReady();
        return Boolean(expectedUid)&&auth.currentUser?.uid===expectedUid&&auth.currentUser?.emailVerified===true;
    },
    async send(routeId,route){
        return whatsappRequest({action:'autoDispatch',routeId,routeSeal:await routeSeal(routeId,route)});
    }
 });
}
export async function notifyNewRoutes(newRoutes,expectedUid) {
    const notifier=createDispatchNotifier(expectedUid);
    for(const {routeId,route} of newRoutes) await notifier.notify(routeId,route);
    return notifier.summary();
}
