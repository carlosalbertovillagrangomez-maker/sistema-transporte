import React,{useState,useEffect} from 'react';
import {whatsappApiUrl} from './TripLogixWhatsAppEndpoint.js';
import {getAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut,sendPasswordResetEmail,sendEmailVerification,reload,createUserWithEmailAndPassword,updateProfile} from 'firebase/auth';
export const whatsappAuth=()=>getAuth();
export async function whatsappRequest(body){
 const user=whatsappAuth().currentUser;
 if(!user)throw new Error('Inicia sesión segura de WhatsApp.');
 await reload(user);
 if(!user.emailVerified)throw new Error('Verifica tu correo antes de utilizar WhatsApp.');
 const endpoint=body.action==='history'?'/api/whatsapp/sync?history=1':'/api/whatsapp/sync';
 const r=await fetch(whatsappApiUrl(endpoint),{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+await user.getIdToken()},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const data=await r.json();if(!r.ok){const error=new Error(data.error||'No se pudo consultar WhatsApp.');error.status=r.status;throw error;}return data;
}
export function WhatsAppSecureLogin({allowEnrollment=false}){
 const [user,setUser]=useState(null),[email,setEmail]=useState(''),[alias,setAlias]=useState(''),[password,setPassword]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[verified,setVerified]=useState(false),[mode,setMode]=useState(allowEnrollment?'enroll':'login');
 const enrolling=allowEnrollment&&mode==='enroll';
 useEffect(()=>onAuthStateChanged(whatsappAuth(),account=>{setUser(account);setVerified(account?.emailVerified===true);}),[]);
 async function login(e){e.preventDefault();setBusy(true);setMessage('');try{await signInWithEmailAndPassword(whatsappAuth(),email,password);setPassword('');}catch{setMessage('No se pudo iniciar la sesión segura. Solicita una cuenta autorizada a tu administrador.');}finally{setBusy(false);}}
 async function enroll(e){
  e.preventDefault();if(!alias.trim()){setMessage('Escribe tu usuario actual del Despachador.');return;}
  setBusy(true);setMessage('');let created=false;
  try{
   const result=await createUserWithEmailAndPassword(whatsappAuth(),email.trim(),password);created=true;setPassword('');
   // Self-declared alias is contact metadata only; it never grants roles or companies.
   await updateProfile(result.user,{displayName:alias.trim()});
   whatsappAuth().languageCode='es';await sendEmailVerification(result.user);
   setMessage('Correo registrado. Revisa el enlace recibido. Después, administración debe autorizar tu acceso.');
  }catch{setMessage(created?'Tu cuenta quedó registrada. Pulsa Enviar correo de verificación para completar el paso.':'No se pudo registrar. Si ya registraste ese correo real, elige Iniciar sesión.');}
  finally{setBusy(false);}
 }
 async function logout(){setPassword('');setMode('login');setMessage('');await signOut(whatsappAuth());}
 async function resetPassword(){
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())){setMessage('Escribe tu correo autorizado para continuar.');return;}
  setBusy(true);setMessage('');
  try{whatsappAuth().languageCode='es';await sendPasswordResetEmail(whatsappAuth(),email.trim());setMessage('Si la cuenta está habilitada, recibirás un correo para establecer tu contraseña.');}
  catch{setMessage('No se pudo solicitar el correo. Inténtalo más tarde.');}finally{setBusy(false);}
 }
 async function verifyEmail(){
  if(!user)return;setBusy(true);setMessage('');
  try{whatsappAuth().languageCode='es';await sendEmailVerification(user);setMessage('Revisa tu correo y abre el enlace de verificación. Después pulsa Ya verifiqué mi correo.');}
  catch{setMessage('No se pudo solicitar la verificación. Inténtalo más tarde.');}finally{setBusy(false);}
 }
 async function refreshVerification(){
  if(!user)return;setBusy(true);setMessage('');
  try{await reload(user);await user.getIdToken(true);setVerified(user.emailVerified===true);setMessage(user.emailVerified?'Correo verificado. Comparte el correo registrado con tu administrador para vincular tus permisos.':'La verificación sigue pendiente. Revisa el enlace recibido.');}
  catch{setMessage('No se pudo actualizar la sesión. Inicia sesión de nuevo.');}finally{setBusy(false);}
 }
 async function checkPermissions(){
  if(!user)return;setBusy(true);setMessage('');
  try{
   const result=await fetch(whatsappApiUrl('/api/whatsapp/sync?session=1'),{method:'POST',headers:{Authorization:'Bearer '+await user.getIdToken(true)}});
   const data=await result.json();
   if(!result.ok){setMessage(result.status===403?'Tu correo necesita autorización administrativa antes de acceder a las empresas.':data.error||'No se pudo comprobar el acceso.');return;}
   setMessage(`Acceso confirmado para ${data.companyCount} empresas autorizadas.`);
  }catch{setMessage('No se pudo comprobar el acceso. Verifica tu correo e inicia sesión de nuevo.');}finally{setBusy(false);}
 }
 return <div className="border rounded-xl p-3 space-y-3">
  <h2 className="font-bold text-sm">Acceso seguro de WhatsApp</h2>
  {user?<div className="space-y-3 text-sm">
   <p>Correo registrado: <strong>{user.email}</strong></p>
   <div className="flex justify-between gap-2"><span>{verified?'Correo verificado. Los permisos requieren autorización administrativa.':'Verifica tu correo para continuar.'}</span><button type="button" onClick={logout} className="underline">Cerrar sesión</button></div>
   {!verified&&<div className="flex flex-wrap gap-3"><button type="button" disabled={busy} onClick={verifyEmail} className="underline">Enviar correo de verificación</button><button type="button" disabled={busy} onClick={refreshVerification} className="underline">Ya verifiqué mi correo</button></div>}
   {verified&&<button type="button" disabled={busy} onClick={checkPermissions} className="underline">Comprobar mis permisos</button>}
  </div>:<>
   {allowEnrollment&&<div className="flex gap-3 text-sm"><button type="button" onClick={()=>{setMode('enroll');setMessage('');setPassword('');}} disabled={busy} className={enrolling?'font-bold underline':''}>Registrar correo real</button><button type="button" onClick={()=>{setMode('login');setMessage('');setPassword('');}} disabled={busy} className={!enrolling?'font-bold underline':''}>Iniciar sesión</button></div>}
   <form onSubmit={enrolling?enroll:login} className="space-y-3">
    {enrolling&&<label className="block text-sm">Usuario actual del Despachador<input type="text" autoComplete="off" required maxLength={100} value={alias} onChange={e=>setAlias(e.target.value)} className="mt-1 w-full border rounded p-2"/></label>}
    <label className="block text-sm">Correo real al que tienes acceso<input type="email" autoComplete={enrolling?'email':'username'} required value={email} onChange={e=>setEmail(e.target.value)} className="mt-1 w-full border rounded p-2"/></label>
    <label className="block text-sm">{enrolling?'Crea una contraseña para este acceso seguro':'Contraseña'}<input type="password" autoComplete={enrolling?'new-password':'current-password'} minLength={enrolling?8:undefined} required value={password} onChange={e=>setPassword(e.target.value)} className="mt-1 w-full border rounded p-2"/></label>
    {enrolling&&<p className="text-xs text-slate-500">Usa al menos 8 caracteres. Registrar un correo no concede acceso a empresas; administración revisará su vinculación.</p>}
    <button disabled={busy} className="bg-slate-800 text-white rounded p-2 text-sm font-bold">{enrolling?'Registrar y enviar verificación':'Iniciar sesión segura'}</button>
    {!enrolling&&<button type="button" disabled={busy} onClick={resetPassword} className="block text-sm underline">Establecer o recuperar mi contraseña</button>}
   </form>
  </>}
  {message&&<p role="status" className="text-sm text-slate-700">{message}</p>}
 </div>;
}

export function WhatsAppDispatcherStatus(){
 const [user,setUser]=useState(null);
 useEffect(()=>onAuthStateChanged(whatsappAuth(),setUser),[]);
 return <div className="rounded-xl border p-3 text-sm" role="status">
  {user?.emailVerified ? <>Sesión del Despachador: <strong>{user.email}</strong>. Los permisos se verifican en el servidor.</> :
   <>Para consultar o enviar avisos, inicia sesión en el Despachador con tu correo autorizado. No se requiere otro acceso en Configuración de WhatsApp.</>}
 </div>;
}
