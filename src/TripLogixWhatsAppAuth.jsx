import React,{useState,useEffect} from 'react';
import {getAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut} from 'firebase/auth';
export const whatsappAuth=()=>getAuth();
export async function whatsappRequest(body){
 const user=whatsappAuth().currentUser;
 if(!user)throw new Error('Inicia sesión segura de WhatsApp.');
 const r=await fetch('/api/whatsapp/sync',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+await user.getIdToken()},body:JSON.stringify(body)});
 const data=await r.json();if(!r.ok)throw new Error(data.error||'No se pudo consultar WhatsApp.');return data;
}
export function WhatsAppSecureLogin(){
 const [user,setUser]=useState(null),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>onAuthStateChanged(whatsappAuth(),setUser),[]);
 async function login(e){e.preventDefault();setBusy(true);setMessage('');try{await signInWithEmailAndPassword(whatsappAuth(),email,password);setPassword('');}catch{setMessage('No se pudo iniciar la sesión segura. Solicita una cuenta Firebase autorizada.');}finally{setBusy(false);}}
 return <div className="border rounded-xl p-3 space-y-2"><h4 className="font-bold text-sm">Identidad segura de WhatsApp</h4>{user?<div className="flex justify-between gap-2 text-xs"><span>Sesión Firebase iniciada (permisos comprobados en servidor).</span><button type="button" onClick={()=>signOut(whatsappAuth())} className="underline">Cerrar sesión</button></div>:<form onSubmit={login} className="space-y-2"><input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="Correo autorizado" className="w-full border rounded p-2 text-sm"/><input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} placeholder="Contraseña Firebase Auth" className="w-full border rounded p-2 text-sm"/><button disabled={busy} className="bg-slate-800 text-white rounded p-2 text-xs font-bold">Iniciar sesión segura</button></form>}{message&&<p role="alert" className="text-xs text-red-700">{message}</p>}</div>;
}
