import React, { useEffect, useState } from 'react';
import {whatsappApiUrl} from './TripLogixWhatsAppEndpoint.js';
import { WhatsAppDispatcherStatus, whatsappRequest } from './TripLogixWhatsAppAuth.jsx';

export const eventLabels = {
  servicio_programado: 'Servicio programado',
  conductor_asignado: 'Conductor confirmado',
  conductor_en_camino: 'Conductor próximo al punto',
  conductor_en_punto: 'Confirmar llegada al punto',
  cambio_horario: 'Cambio de horario',
  servicio_cancelado: 'Servicio cancelado',
  ruta_asignada: 'Propuesta al conductor',
  recordatorio_viaje: 'Recordatorio de viaje',
};

const labels = {
  processing: 'En proceso', unknown: 'Resultado incierto', accepted: 'Aceptado por Meta',
  sent: 'Enviado', delivered: 'Entregado', read: 'Leído', failed: 'Falló entrega',
  retryable: 'Rechazo temporal', rejected: 'Rechazado', unapproved: 'Autorización pendiente',
};

export default function TripLogixWhatsAppActions({ route }) {
  const [open, setOpen] = useState(false);
  const [event, setEvent] = useState('servicio_programado');
  const [status, setStatus] = useState(null);
  const [history, setHistory] = useState(null);
  const [eligible, setEligible] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmArrival, setConfirmArrival] = useState(false);
  const canSend = status?.live || status?.pilot;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch(whatsappApiUrl('/api/whatsapp/sync?check=1'), { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error('El servidor de WhatsApp no está disponible.');
        return response.json();
      })
      .then(setStatus)
      .catch(error => {
        if (!controller.signal.aborted) setMessage(error.message);
      });
    return () => controller.abort();
  }, [open]);

  if (!route?.id) return null;

  function openDialog(click) {
    click.stopPropagation();
    setStatus(null);
    setHistory(null);
    setEligible(0);
    setEvent('servicio_programado');
    setConfirmArrival(false);
    setMessage('');
    setOpen(true);
  }

  async function request(action) {
    if (action === 'send' && (!eligible || !window.confirm('¿Enviar este aviso a los destinatarios autorizados? Puede generar cargos de Meta.'))) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await whatsappRequest({ action, event, routeId: route.id, confirmArrival });
      if (action === 'history' || (action === 'inspect' && !status?.pilot)) setHistory(result);
      if (action === 'inspect') {
        setEligible(result.eligible);
        setMessage(`${result.eligible} destinatario(s) elegibles antes de revisar duplicados.`);
      }
      if (action === 'send') {
        const counts = Object.entries(result.results || {}).map(([key, count]) => `${labels[key] || key} ${count}`);
        setMessage(counts.join(' · '));
        setEligible(0);
      }
    } catch (error) {
      if (action !== 'send') setHistory(null);
      setEligible(0);
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" onClick={openDialog} className="text-emerald-700 bg-emerald-50 px-2 py-1.5 rounded text-[10px] font-black">WhatsApp</button>
    {open && <div className="fixed inset-0 z-[9999] bg-slate-950/60 flex items-center justify-center p-4" onClick={click => { click.stopPropagation(); if (!busy) setOpen(false); }}>
      <div role="dialog" aria-modal="true" aria-label="Avisos operativos de WhatsApp" className="bg-white w-full max-w-xl rounded-2xl p-5 space-y-3 max-h-[90dvh] overflow-auto" onClick={click => click.stopPropagation()}>
        <div className="flex justify-between">
          <h3 className="font-black text-lg">Avisos operativos · WhatsApp</h3>
          <button type="button" disabled={busy} onClick={() => setOpen(false)}>Cerrar</button>
        </div>
        {status && <p className="text-sm text-slate-600">{status.pilot ? 'Piloto manual para avisos previamente autorizados.' : status.live ? 'Envío sujeto a permisos, consentimiento y estado del viaje.' : 'Envíos operativos desactivados.'}</p>}
        {(status?.history || canSend) && <WhatsAppDispatcherStatus />}
        {canSend && <>
          <label className="text-xs font-bold block">Evento
            <select disabled={busy} value={event} onChange={change => {
              setEvent(change.target.value); setEligible(0); setConfirmArrival(false); setMessage('');
            }} className="block w-full rounded border p-2 text-sm">
              {Object.entries(eventLabels).filter(([key]) => !status?.pilot || key === 'servicio_programado' || key === 'ruta_asignada')
                .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {event === 'conductor_en_punto' && <label className="flex gap-2 text-xs">
            <input type="checkbox" disabled={busy} checked={confirmArrival} onChange={change => { setConfirmArrival(change.target.checked); setEligible(0); setMessage(''); }} />
            Confirmo la llegada al punto de recogida. Se requiere GPS reciente a menos de 100 m.
          </label>}
        </>}
        <div className="flex flex-wrap gap-2">
          {status?.history && <button type="button" disabled={busy} onClick={() => request('history')} className="border rounded px-3 py-2 text-xs font-bold disabled:opacity-40">Consultar historial</button>}
          {canSend && <>
            <button type="button" disabled={busy} onClick={() => request('inspect')} className="border rounded px-3 py-2 text-xs font-bold disabled:opacity-40">Consultar elegibilidad</button>
            <button type="button" disabled={busy || !eligible} onClick={() => request('send')} className="bg-emerald-700 text-white rounded px-3 py-2 text-xs font-bold disabled:opacity-40">Enviar aviso</button>
          </>}
        </div>
        {history && <div className="space-y-1" aria-live="polite">
          {history.limitReached && <p className="text-xs">Se muestran hasta 100 registros.</p>}
          {!history.records.length && <p className="text-xs">Esta ruta todavía no tiene avisos visibles para tu cuenta.</p>}
          {history.records.map((record, index) => <div key={index} className="border rounded p-2 text-xs">
            <b>{eventLabels[record.event]} · ••••{record.recipientSuffix}</b>
            <p>{labels[record.status] || record.status} · intentos {record.attempts}{record.errorCode && ` · código ${record.errorCode}`}</p>
            <p>{record.readAt || record.deliveredAt || record.sentAt || record.acceptedAt || record.createdAt}</p>
          </div>)}
        </div>}
        {message && <p role="status" className="text-sm">{message}</p>}
      </div>
    </div>}
  </>;
}
