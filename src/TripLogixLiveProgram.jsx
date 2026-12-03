import React,{useState,useMemo} from 'react';
import {summarizeProgram,localDate,clubPrintHtml,CLUB_HEADERS,serviceDate} from './triplogixLiveProgram.js';
export default function TripLogixLiveProgram({routes=[],sync='loading',report=false}){
  const [date,setDate]=useState(localDate);
  const [company,setCompany]=useState('');
  const [expanded,setExpanded]=useState(report);
  const companies=useMemo(()=>[...new Set(routes.filter(r=>r.serviceType==='Programado'&&serviceDate(r)===date).map(r=>r.client).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'es')),[routes,date]);
  const summary=useMemo(()=>summarizeProgram(routes,date,company),[routes,date,company]);
  const canPrint=sync==='live'&&company&&companies.includes(company)&&summary.passengers>0&&summary.incomplete===0;
  function print(){
    if(!canPrint)return;
    const w=window.open('','_blank');
    if(!w)return alert('Permite ventanas emergentes para guardar el PDF.');
    w.opener=null;
    w.document.open();w.document.write(clubPrintHtml(summary,date,company));w.document.close();
    w.focus();w.print();
  }
  return <section className="bg-white border border-slate-200 rounded-xl p-3 mb-3 shrink-0 space-y-2" aria-label="Programación compartida">
    <div className="flex flex-wrap justify-between items-center gap-2">
      <div><h3 className="font-black text-slate-800">{report?'Reporte de programación para el club':'Avance de programación en vivo'}</h3>
      <p role="status" className={'text-xs font-bold '+(sync==='live'?'text-green-700':'text-amber-700')}>{sync==='live'?'Conectado · datos confirmados por el servidor':sync==='error'?'Sin sincronización · revisa conexión o permisos':sync==='pending'?'Cambios pendientes de confirmar':sync==='cache'?'Datos en caché · esperando al servidor':'Conectando…'}</p></div>
      <button type="button" onClick={()=>setExpanded(v=>!v)} className="border rounded-lg px-3 py-2 text-xs font-bold">{expanded?'Ocultar detalle':'Ver programación guardada'}</button>
    </div>
    <div className="flex flex-wrap gap-2 items-end">
      <label className="text-xs font-bold">Fecha <input type="date" value={date} onChange={e=>{setDate(e.target.value);setCompany('');}} className="block border rounded p-2"/></label>
      <label className="text-xs font-bold">Empresa / área <select value={company} onChange={e=>setCompany(e.target.value)} className="block border rounded p-2 max-w-[260px]"><option value="">Todas</option>{companies.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
      {report&&<button type="button" disabled={!canPrint} onClick={print} className="bg-slate-800 disabled:opacity-40 text-white rounded-lg px-4 py-2 text-xs font-black">Exportar PDF para el club</button>}
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
      {[['Rutas guardadas',summary.total],['Entradas',summary.entries],['Salidas',summary.exits],['Registros pasajeros',summary.passengers],['Sin conductor',summary.unassigned],['Por revisar',summary.incomplete]].map(([name,count])=><div key={name} className="bg-slate-50 border rounded p-2"><b className="text-lg">{count}</b><p className="text-[10px] text-slate-600">{name}</p></div>)}
    </div>
    <p className="text-[11px] text-slate-500">Se muestran rutas ya guardadas por todos los despachadores; los borradores sin guardar siguen siendo locales. Canceladas y no realizadas excluidas: {summary.excluded}.</p>
    {!!summary.incomplete&&<p role="alert" className="text-xs text-amber-800">Hay rutas sin sentido explícito, pasajeros, hora o dirección. Revísalas antes de exportar; no se inventan datos.</p>}
    {report&&!company&&<p className="text-xs text-slate-600">Selecciona una empresa para no compartir datos de otras empresas. El navegador permite Guardar como PDF.</p>}
    {expanded&&<div className="max-h-72 overflow-auto border rounded"><table className="w-full text-xs min-w-[900px]"><thead className="sticky top-0 bg-slate-100"><tr><th className="p-2 text-left">Empresa / conductor</th>{CLUB_HEADERS.map((v,i)=><th key={i} className={'p-2 '+(i<4?'bg-yellow-200':i<6?'bg-blue-100':'bg-green-200')}>{v}</th>)}</tr></thead><tbody>{summary.groups.map(g=>(g.rows.length?g.rows:[['','','Sin detalle de pasajero','','','','','']]).map((row,i)=><tr key={g.id+'-'+i} className={'border-t '+(!i?'border-slate-400':'')}><td className="p-2 font-bold">{g.client} · {g.driver} · {g.status}</td>{row.map((v,j)=><td key={j} className="p-2 border-l">{v||'—'}</td>)}</tr>))}</tbody></table>{!summary.groups.length&&<p className="p-4 text-sm text-slate-500">No hay programación guardada para esta fecha y empresa.</p>}</div>}
  </section>;
}
