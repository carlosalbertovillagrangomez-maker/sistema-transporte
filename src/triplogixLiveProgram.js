// Reporte de programación: exclusivamente datos guardados, sin inventar horas ni direcciones.
export const CLUB_HEADERS=['HORA ENTRADA','HORA SALIDA','NOMBRE','HORA PASO','PUNTO DE RECOGIDA / DIRECCIÓN','PUNTO DE ENCUENTRO','PUNTO DE DESCARGUE / DIRECCIÓN','PUNTO DE ENCUENTRO'];
const text=v=>String(v??'').trim();
const normalized=v=>text(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
export const localDate=()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');};
export const serviceDate=r=>text(r.scheduledDate||r.pickupDate||r.finalDate).slice(0,10);
export function direction(r){
  const d=normalized(r.tripDirection||r.carpoolMode||r.technicalData?.carpool?.direction||r.technicalData?.carpool?.mode);
  if(['ida','entrada','entradas','pickup'].includes(d))return 'entrada';
  if(['regreso','salida','salidas','dropoff'].includes(d))return 'salida';
  return '';
}
export function scheduledRoutes(routes,date,company=''){
  return routes.filter(r=>r.serviceType==='Programado'&&serviceDate(r)===date&&(!company||r.client===company));
}
const omitted=r=>['cancelado','no realizado'].includes(normalized(r.status));
const clock=v=>{const m=text(v).match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);return m&&Number(m[1])<24&&Number(m[2])<60?m[1].padStart(2,'0')+':'+m[2]:'';};
export function passengerRows(r){
  const kind=direction(r),official=clock(r.officialScheduledTime||r.technicalData?.carpool?.officialScheduledTime||r.scheduledTime);
  if(!kind)return [];
  const stops=[{...r.startCoords,address:r.startCoords?.address||r.start},...(r.waypointsData||[]),{...r.endCoords,address:r.endCoords?.address||r.end}];
  const manifest=Array.isArray(r.passengerSchedule)&&r.passengerSchedule.length?r.passengerSchedule:r.technicalData?.carpool?.passengerSchedule;
  const list=Array.isArray(manifest)&&manifest.length?manifest:stops.flatMap((p,i)=>{
    if(p.stopType==='office'||(kind==='entrada'&&i===stops.length-1)||(kind==='salida'&&i===0))return [];
    if(Array.isArray(p.passengersSchedule)&&p.passengersSchedule.length)return p.passengersSchedule.map(x=>({...x,stopIndex:i}));
    return p.passengerName||p.contact?[{passengerName:p.passengerName||p.contact,stopIndex:i}]:[];
  });
  return list.filter(p=>text(p.passengerName||p.name)).map(p=>{
    const stop=stops[p.stopIndex]||{};
    const address=text(p.stopAddress||stop.address);
    const meeting=Boolean(p.meetingPointId||stop.sharedMeetingPoint||stop.stopType==='shared_meeting'||stop.stopType==='meeting');
    const pass=clock(p.plannedTime||(kind==='entrada'?p.pickupTime:p.dropoffTime)||stop.plannedTime||(kind==='entrada'?stop.pickupTime:stop.dropoffTime));
    const instruction='PROGRAMAR RUTA A PUNTO DE ENCUENTRO';
    return [kind==='entrada'?official:'',kind==='salida'?official:'',text(p.passengerName||p.name),pass,
      kind==='entrada'?(meeting?instruction:address):'',kind==='entrada'&&meeting?address:'',
      kind==='salida'?(meeting?instruction:address):'',kind==='salida'&&meeting?address:''];
  });
}
export function summarizeProgram(routes,date,company=''){
  const selected=scheduledRoutes(routes,date,company);
  const active=selected.filter(r=>!omitted(r));
  const groups=active.map(r=>({id:r.id,client:r.client||'Sin empresa',driver:r.driver||'Sin asignar',status:r.status||'Sin estado',kind:direction(r),time:clock(r.officialScheduledTime||r.scheduledTime),rows:passengerRows(r)}))
    .sort((a,b)=>a.client.localeCompare(b.client,'es')||a.time.localeCompare(b.time)||String(a.id).localeCompare(String(b.id)));
  const incomplete=groups.filter(g=>!g.kind||!g.rows.length||g.rows.some(row=>!row[0]&&!row[1]||!row[3]||!row[4]&&!row[5]&&!row[6]&&!row[7]));
  return {groups,total:active.length,entries:groups.filter(g=>g.kind==='entrada').length,exits:groups.filter(g=>g.kind==='salida').length,unassigned:active.filter(r=>!r.driverId&&!r.driver).length,passengers:groups.reduce((n,g)=>n+g.rows.length,0),excluded:selected.length-active.length,incomplete:incomplete.length};
}
export const escapeHtml=v=>text(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function clubPrintHtml(program,date,company){
  const esc=escapeHtml;
  const heads=CLUB_HEADERS.map((h,i)=>'<th class="h'+i+'">'+esc(h)+'</th>').join('');
  const rows=program.groups.filter(g=>g.rows.length).map(g=>'<tbody>'+g.rows.map((r,i)=>'<tr'+(i===0?' class="group"':'')+'>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody>').join('');
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>PROGRAMACIÓN '+esc(date)+'</title><style>@page{size:A4 landscape;margin:8mm}*{box-sizing:border-box}body{font:10px Arial,sans-serif;color:#111;margin:0}h1{font-size:15px;margin:0 0 4px}p{margin:0 0 8px}table{border-collapse:collapse;width:100%;table-layout:fixed}thead{display:table-header-group}th,td{border:1px solid #333;padding:4px;overflow-wrap:anywhere;vertical-align:top}th{background:#ffef00;text-align:center}.h4,.h5{background:#c8d9f4}.h6,.h7{background:#24e62b}th:nth-child(1),th:nth-child(2),th:nth-child(4){width:7%}th:nth-child(3){width:19%}th:nth-child(5),th:nth-child(7){width:19%}th:nth-child(6),th:nth-child(8){width:11%}td:nth-child(1),td:nth-child(2),td:nth-child(4){text-align:center}td:nth-child(3){font-weight:bold}tr{break-inside:avoid}.group td{border-top:3px double #333}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body><h1>PROGRAMACIÓN '+esc(date)+'</h1><p>'+esc(company)+' · '+program.total+' rutas · '+program.passengers+' registros de pasajeros</p><table><thead><tr>'+heads+'</tr></thead>'+rows+'</table></body></html>';
}
// Comparar el plan que el operador abrió con el actual sin depender del reloj local.
export function planFingerprint(r){
  if(!r)return '';
  return JSON.stringify([r.status,r.driverId,r.driver,r.client,r.requestUser,r.serviceType,r.scheduledDate,r.scheduledTime,r.start,r.end,r.waypoints,r.startCoords,r.endCoords,r.waypointsData,r.technicalData,r.planEditCount,r.planEditedAt,r.ofertaPara,r.ofertaEstado,r.actualStartTimestamp]);
}
