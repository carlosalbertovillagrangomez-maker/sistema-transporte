import React,{useState,useEffect} from 'react';
import {getAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut,sendPasswordResetEmail,sendEmailVerification,reload} from 'firebase/auth';
export const whatsappAuth=()=>getAuth();
export async function whatsappRequest(body){
 const user=whatsappAuth().currentUser;
 if(!user)throw new Error('Inicia sesión segura de WhatsApp.');
 await reload(user);
 if(!user.emailVerified)throw new Error('Verifica tu correo antes de utilizar WhatsApp.');
 const r=await fetch('/api/whatsapp/sync',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+await user.getIdToken()},body:JSON.stringify(body)});
 const data=await r.json();if(!r.ok)throw new Error(data.error||'No se pudo consultar WhatsApp.');return data;
}
export function WhatsAppSecureLogin(){
 const [user,setUser]=useState(null),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[verified,setVerified]=useState(false);
 useEffect(()=>onAuthStateChanged(whatsappAuth(),account=>{setUser(account);setVerified(account?.emailVerified===true);}),[]);
 async function login(e){e.preventDefault();setBusy(true);setMessage('');try{await signInWithEmailAndPassword(whatsappAuth(),email,password);setPassword('');}catch{setMessage('No se pudo iniciar la sesión segura. Solicita una cuenta autorizada a tu administrador.');}finally{setBusy(false);}}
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
  try{await reload(user);await user.getIdToken(true);setVerified(user.emailVerified===true);setMessage(user.emailVerified?'Correo verificado. Los permisos se comprobarán al solicitar una operación.':'La verificación sigue pendiente. Revisa el enlace recibido.');}
  catch{setMessage('No se pudo actualizar la sesión. Inicia sesión de nuevo.');}finally{setBusy(false);}
 }
 async function checkPermissions(){
  if(!user)return;setBusy(true);setMessage('');
  try{
   const result=await fetch('/api/whatsapp/sync?session=1',{method:'POST',headers:{Authorization:'Bearer '+await user.getIdToken(true)}});
   const data=await result.json();
   if(!result.ok){setMessage(data.error||'No se pudo comprobar el acceso.');return;}
   setMessage(`Acceso confirmado para ${data.companyCount} empresas autorizadas.`);
  }catch{setMessage('No se pudo comprobar el acceso. Verifica tu correo e inicia sesión de nuevo.');}finally{setBusy(false);}
 }
 return <div className="border rounded-xl p-3 space-y-2"><h4 className="font-bold text-sm">Acceso seguro de WhatsApp</h4>{user?<div className="space-y-2 text-xs"><div className="flex justify-between gap-2"><span>{verified?'Correo verificado. Permisos sujetos a autorización.':'Verifica tu correo para continuar.'}</span><button type="button" onClick={()=>signOut(whatsappAuth())} className="underline">Cerrar sesión</button></div>{!verified&&<div className="flex flex-wrap gap-3"><button type="button" disabled={busy} onClick={verifyEmail} className="underline">Enviar correo de verificación</button><button type="button" disabled={busy} onClick={refreshVerification} className="underline">Ya verifiqué mi correo</button></div>}{verified&&<button type="button" disabled={busy} onClick={checkPermissions} className="underline">Comprobar mis permisos</button>}</div>:<form onSubmit={login} className="space-y-2"><input type="email" aria-label="Correo autorizado" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="Correo autorizado" className="w-full border rounded p-2 text-sm"/><input type="password" aria-label="Contraseña" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} placeholder="Contraseña" className="w-full border rounded p-2 text-sm"/><button disabled={busy} className="bg-slate-800 text-white rounded p-2 text-xs font-bold">Iniciar sesión segura</button><button type="button" disabled={busy} onClick={resetPassword} className="block text-xs underline">Establecer o recuperar mi contraseña</button></form>}{message&&<p role="status" className="text-xs text-slate-700">{message}</p>}</div>;
}
