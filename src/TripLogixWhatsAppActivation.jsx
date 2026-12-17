import React from 'react';
import './firebase';
import {WhatsAppSecureLogin} from './TripLogixWhatsAppAuth.jsx';

export default function TripLogixWhatsAppActivation(){
 return <main className="min-h-screen bg-slate-950 px-4 py-12 text-slate-900 flex items-center justify-center">
  <section className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl space-y-5">
   <p className="text-orange-600 font-black tracking-widest">TRIPLOGIX</p>
   <h1 className="text-2xl font-bold">Activa tu acceso de WhatsApp</h1>
   <p className="text-sm text-slate-600">Para operadores con una cuenta autorizada por TRIPLOGIX.</p>
   <ol className="list-decimal pl-5 text-sm space-y-2">
    <li>Escribe tu correo y pulsa <strong>Establecer o recuperar mi contraseña</strong>.</li>
    <li>Abre el correo recibido, establece tu contraseña y vuelve para iniciar sesión.</li>
    <li>Solicita el correo de verificación. Abre su enlace y pulsa <strong>Ya verifiqué mi correo</strong>.</li>
    <li>Pulsa <strong>Comprobar mis permisos</strong> para confirmar tus empresas autorizadas.</li>
   </ol>
   <WhatsAppSecureLogin />
   <p className="text-xs text-slate-500">La activación de tu cuenta no habilita el envío de mensajes. Cada operación conserva sus controles de autorización.</p>
   <a href="/" className="inline-block text-sm font-semibold text-orange-700 underline">Volver al Despachador</a>
  </section>
 </main>;
}
