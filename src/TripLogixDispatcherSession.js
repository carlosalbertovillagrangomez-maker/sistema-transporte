import {getAuth, reload, signInWithEmailAndPassword, signOut, sendPasswordResetEmail} from 'firebase/auth';
import {whatsappApiUrl} from './TripLogixWhatsAppEndpoint.js';

// The existing backend checks the signed token, current account status,
// dispatcher role and authorized companies. Never trust localStorage for sends.
export async function verifiedDispatcher(account, fetcher=fetch, reloadAccount=reload) {
    if (!account) throw new Error('Inicia sesión en el Despachador con tu correo autorizado.');
    await reloadAccount(account);
    if (!account.emailVerified) throw new Error('Verifica tu correo antes de iniciar sesión.');
    const response=await fetcher(whatsappApiUrl('/api/whatsapp/sync?session=1'),{
        method:'POST',headers:{Authorization:'Bearer '+await account.getIdToken(true)},signal:AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error('Tu correo no tiene acceso autorizado o el servidor no está disponible. Consulta a administración.');
    const data=await response.json();
    if(data.verified!==true || data.role!=='dispatcher' || !Number.isInteger(data.companyCount) || data.companyCount<1)
        throw new Error('Tu correo no tiene permiso de Despachador.');
    return {id:account.uid,email:account.email,name:account.displayName||account.email,role:'Dispatcher',secureDispatcher:true};
}

export async function loginDispatcher(email,password) {
    const auth=getAuth();
    try {
        const {user}=await signInWithEmailAndPassword(auth,email.trim(),password);
        return await verifiedDispatcher(user);
    } catch (error) {
        await signOut(auth).catch(()=>{});
        if(error?.code?.startsWith('auth/')) throw new Error('No se pudo iniciar sesión. Verifica tu correo y contraseña autorizados.');
        throw error;
    }
}
export async function resetDispatcherPassword(email) {
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))throw new Error('Escribe el correo autorizado.');
    const auth=getAuth();auth.languageCode='es';
    await sendPasswordResetEmail(auth,email.trim());
}
