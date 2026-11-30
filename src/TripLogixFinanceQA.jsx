import {useEffect,useRef,useState} from 'react';
import {onAuthStateChanged,signInWithEmailAndPassword,signOut} from 'firebase/auth';
import {financeAuth} from './financeQa.js';
import {amountCents,financeRequest} from './financeQaApi.js';

const money=value=>Number.isSafeInteger(value)?new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(value/100):'Pendiente';
const actionNames={'approve-quote':'Aprobar tarifa inicial','approve-final':'Aprobar tarifa definitiva',capture:'Capturar importe revisado',
  settle:'Conciliar y transferir a Connect',cancel:'Cancelar autorización',refund:'Reembolsar y recuperar transferencia','reverse-transfer':'Revertir transferencia retenida'};

/** Real backend actions in the existing dispatcher; financial authority is server-side. */
export default function TripLogixFinanceQA() {
  const [user,setUser]=useState(null),[email,setEmail]=useState(''),[password,setPassword]=useState('');
  const [tripId,setTripId]=useState(''),[initial,setInitial]=useState(''),[finalAmount,setFinalAmount]=useState('');
  const [refundAmount,setRefundAmount]=useState(''),[recovery,setRecovery]=useState('');
  const [receiptReviewed,setReceiptReviewed]=useState(false),[planReviewed,setPlanReviewed]=useState(false);
  const [order,setOrder]=useState(null),[result,setResult]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const operationIds=useRef({});
  useEffect(()=>{
    if(!financeAuth)return undefined;
    return onAuthStateChanged(financeAuth,next=>{setUser(next);setOrder(null);setResult(null);setError('');operationIds.current={};});
  },[]);
  const run=async work=>{setBusy(true);setError('');try{await work();}catch(e){setError(e.message || 'No se pudo completar la operación.');}finally{setBusy(false);}};
  const request=(action,body)=>financeRequest({auth:financeAuth,base:import.meta.env.VITE_TRIPLOGIX_API_BASE || '',
    enabled:import.meta.env.VITE_TRIPLOGIX_FINANCE_QA==='true',tripId:tripId.trim(),action,body});
  const login=event=>{event.preventDefault();void run(async()=>{try{await signInWithEmailAndPassword(financeAuth,email.trim(),password);}finally{setPassword('');}});};
  const inspect=()=>run(async()=>{setOrder(await request('order'));setResult(null);});
  const execute=action=>run(async()=>{
    let body={};
    if(action==='approve-quote')body={baseFareCents:amountCents(initial)};
    if(action==='approve-final'){
      if(!receiptReviewed)throw new Error('Revisa el viaje y el comprobante antes de aprobar el importe definitivo.');
      body={finalBaseFareCents:amountCents(finalAmount),reviewedReceipt:true};
    }
    if(['refund','reverse-transfer'].includes(action)){
      if(!planReviewed)throw new Error('Revisa expresamente el plan de recuperación y sus comisiones.');
      const anchor=tripId.trim()+':'+action;
      operationIds.current[anchor] ||= crypto.randomUUID();
      body={requestId:operationIds.current[anchor],reviewedPlan:true,amountCents:amountCents(refundAmount)};
      if(action==='refund')body.reverseTransferCents=amountCents(recovery);
    }
    const outcome=await request(action,body);setResult({action,...outcome});
    // Never retry a completed mutation because a subsequent read failed.
    try{setOrder(await request('order'));}catch{setOrder(null);}
  });
  const inputClass='w-full rounded-xl border border-slate-300 bg-white p-3 text-sm';
  const button=(action)=><button key={action} type="button" disabled={busy || !user?.emailVerified} onClick={()=>execute(action)}
    className="rounded-xl bg-slate-800 px-4 py-3 text-sm font-bold text-white disabled:opacity-40">{actionNames[action]}</button>;
  return <main className="min-h-screen bg-slate-100 p-4 md:p-8 text-slate-900"><div className="mx-auto max-w-4xl space-y-5">
    <header className="rounded-2xl bg-slate-900 p-6 text-white"><p className="text-xs font-bold text-orange-300">TRIPLOGIX · DESPACHO</p>
      <h1 className="text-2xl font-black mt-2">Revisión financiera · Stripe TEST</h1>
      <p className="text-sm text-slate-300 mt-2">Precio total sin recargos. TRIPLOGIX conserva 10% de lo capturado; la comisión real de Stripe se descuenta del resto para el conductor.</p></header>
    {!financeAuth?<p role="alert" className="rounded-xl bg-amber-50 p-4 text-amber-900">Falta la configuración Firebase Staging autorizada. Las operaciones permanecen bloqueadas.</p>:!user?
      <form onSubmit={login} className="rounded-2xl bg-white p-5 space-y-3">
        <h2 className="font-bold">Acceso financiero Firebase</h2><p className="text-sm text-slate-600">Utiliza tu cuenta verificada de pruebas con permiso de administrador financiero.</p>
        <label className="block text-sm">Correo<input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)} className={inputClass}/></label>
        <label className="block text-sm">Contraseña<input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} className={inputClass}/></label>
        <button disabled={busy} className="rounded-xl bg-blue-800 p-3 text-white font-bold disabled:opacity-40">Iniciar sesión financiera</button>
      </form>:<>
      <div className="flex justify-between items-center gap-3 text-sm"><span>{user.email} · {user.emailVerified?'Correo verificado':'Correo pendiente'}</span>
        <button disabled={busy} onClick={()=>run(()=>signOut(financeAuth))} className="font-bold text-blue-800">Cerrar sesión financiera</button></div>
      <section className="rounded-2xl bg-white p-5 space-y-3"><h2 className="font-black">Orden del viaje</h2>
        <label className="block text-sm">ID del viaje de pruebas<input value={tripId} onChange={e=>{setTripId(e.target.value);setOrder(null);setResult(null);setReceiptReviewed(false);setPlanReviewed(false);}} className={inputClass}/></label>
        <button disabled={busy} onClick={inspect} className="font-bold text-blue-800">Consultar orden y conciliación</button>
        {order&&<dl className="grid grid-cols-2 gap-3 text-sm">
          <dt>Estado del viaje</dt><dd>{order.routeStatus}</dd><dt>Estado financiero</dt><dd>{order.state}</dd>
          <dt>Precio aceptado</dt><dd>{money(order.clientAcceptedAt?order.totalCents:null)}</dd><dt>Importe capturado</dt><dd>{money(order.capturedCents)}</dd>
          <dt>Comisión real Stripe</dt><dd>{money(order.actualStripeFeeCents)}</dd><dt>TRIPLOGIX</dt><dd>{money(order.commissionSettledCents)}</dd>
          <dt>Transferencia a Connect</dt><dd>{money(order.driverSettledCents)}</dd><dt>Retenciones</dt><dd>{order.financialHold || order.disputeHold || order.refundPending?'Requiere conciliación':'Sin retención registrada'}</dd>
        </dl>}
      </section>
      <section className="rounded-2xl bg-white p-5 space-y-4"><h2 className="font-black">Tarifa y captura</h2>
        <label className="block text-sm">Precio total inicial (MXN)<input inputMode="decimal" value={initial} onChange={e=>setInitial(e.target.value)} className={inputClass}/></label>{button('approve-quote')}
        <label className="block text-sm">Importe definitivo revisado (MXN)<input inputMode="decimal" value={finalAmount} onChange={e=>setFinalAmount(e.target.value)} className={inputClass}/></label>
        <label className="text-sm flex gap-2"><input type="checkbox" checked={receiptReviewed} onChange={e=>setReceiptReviewed(e.target.checked)}/>Revisé el comprobante y el viaje finalizado.</label>
        <div className="flex flex-wrap gap-2">{['approve-final','capture','settle','cancel'].map(button)}</div>
        <p className="text-xs text-slate-500">La captura requiere autorización vigente y tarifa final aprobada. La transferencia requiere webhook firmado y comisión real. Una transferencia Connect no equivale a depósito bancario.</p>
      </section>
      <section className="rounded-2xl bg-white p-5 space-y-3"><h2 className="font-black">Reembolso y recuperación</h2>
        <label className="block text-sm">Importe a reembolsar o revertir (MXN)<input inputMode="decimal" value={refundAmount} onChange={e=>setRefundAmount(e.target.value)} className={inputClass}/></label>
        <label className="block text-sm">Recuperar de la transferencia al reembolsar (MXN; 0 si no corresponde)<input inputMode="decimal" value={recovery} onChange={e=>setRecovery(e.target.value)} className={inputClass}/></label>
        <label className="text-sm flex gap-2"><input type="checkbox" checked={planReviewed} onChange={e=>setPlanReviewed(e.target.checked)}/>Revisé el plan de recuperación, el saldo transferido y las comisiones pendientes.</label>
        <div className="flex flex-wrap gap-2">{['refund','reverse-transfer'].map(button)}</div>
        <p className="text-xs text-slate-500">Los reintentos conservan el mismo ID de operación. El backend rechaza cambios de importe dentro del mismo caso. Una recuperación fallida no repite el reembolso.</p>
      </section>
      {result&&<section role="status" className="rounded-2xl bg-blue-50 border border-blue-200 p-5 space-y-2 text-sm">
        <h2 className="font-black">Respuesta de Stripe TEST · {actionNames[result.action]}</h2>
        <p>{result.state || result.status || result.refundStatus || 'Solicitud aceptada por el backend'}</p>
        {result.refundStatus&&<p>Reembolso: {result.refundStatus} · Recuperación: {result.recoveryStatus}</p>}
        {Number.isSafeInteger(result.driverCents)&&<p>Transferencia a Connect: {money(result.driverCents)}</p>}
        {(result.id || result.transferId || result.refundId)&&<p className="break-all">Referencia: {result.id || result.transferId || result.refundId}</p>}
      </section>}
    </>}
    {busy&&<p role="status" className="text-sm">Procesando solicitud de prueba…</p>}
    {error&&<p role="alert" className="rounded-xl bg-red-50 border border-red-200 p-4 text-sm text-red-800">{error}</p>}
  </div></main>;
}
