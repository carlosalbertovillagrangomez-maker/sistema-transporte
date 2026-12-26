const routeFields = ['client','clientId','driverId','ofertaPara','ofertaEstado','ofertaTiempo',
    'status','serviceType','serviceCountry','country','createdDate','createdBy','tripSource',
    'scheduledDate','finalDate','scheduledTime','startTime','tripDirection','carpoolMode','start',
    'actualStartTimestamp','navigationStartedAt'];
const passengerFields = ['passengerName','name','phone','whatsapp','contactPhone','telefono','celular',
    'whatsappOptOut','whatsappRevokedAt','stopAddress','pickupTime','plannedTime'];
// This is the intended route snapshot from the explicit dispatcher confirmation,
// not a second read from the legacy, client-writable collections.
export function routeSealPayload(id, route) {
    return [id,routeFields.map(k=>route[k]??null),
        (route.passengerSchedule||[]).map(p=>passengerFields.map(k=>p[k]??null)),
        route.startCoords?.address??null,route.technicalData?.carpool?.direction??null];
}
export async function routeSeal(id, route) {
    const bytes=new TextEncoder().encode(JSON.stringify(routeSealPayload(id,route)));
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
