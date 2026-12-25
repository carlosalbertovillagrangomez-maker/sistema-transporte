const ACTIONS=new Set(['order','approve-quote','approve-final','capture','settle','cancel','refund','reverse-transfer']);
export function amountCents(value) {
  if(!/^\d{1,6}(\.\d{1,2})?$/.test(String(value)))throw new Error('Escribe un importe MXN con hasta dos decimales.');
  const [whole,fraction='']=String(value).split('.');
  return Number(whole)*100+Number(fraction.padEnd(2,'0'));
}
export async function financeRequest({auth,base,enabled,action,tripId,body={},fetcher=fetch}) {
  if(!enabled || !auth || auth.app.options.projectId!=='triplogix-auth-staging')throw new Error('El panel requiere Firebase staging autorizado.');
  const user=auth.currentUser;
  if(!user?.emailVerified)throw new Error('Inicia sesión y verifica tu correo Firebase.');
  const url=new URL(base);
  if(url.origin!=='https://qa-api.triplogix.org' || url.pathname!=='/' || url.search || url.hash || url.username || url.password)
    throw new Error('Este panel solo puede utilizar el backend QA de TRIPLOGIX.');
  if(!ACTIONS.has(action) || !/^[A-Za-z0-9_-]{1,128}$/.test(tripId || ''))throw new Error('Operación o viaje inválido.');
  const identity=await user.getIdTokenResult(true);
  if(identity.claims.admin!==true || auth.currentUser?.uid!==user.uid)throw new Error('Se requiere administrador financiero Firebase verificado.');
  const configResponse=await fetcher(url.origin+'/api/stripe/config',{cache:'no-store',redirect:'error',credentials:'omit'});
  const config=await configResponse.json();
  if(!configResponse.ok || config.sandboxEnabled!==true || config.livemode!==false || config.realChargesEnabled!==false ||
    config.currency!=='mxn' || config.commissionBps!==1000)throw new Error('El backend financiero TEST todavía está desactivado.');
  const response=await fetcher(url.origin+'/api/stripe/'+action+(action==='order'?'?tripId='+encodeURIComponent(tripId):''),{
    method:action==='order'?'GET':'POST',redirect:'error',credentials:'omit',cache:'no-store',
    headers:{Authorization:'Bearer '+identity.token,'Content-Type':'application/json'},
    ...(action==='order'?{}:{body:JSON.stringify({...body,tripId})}),
  });
  const result=await response.json();
  if(!response.ok)throw new Error(result.error || 'El backend rechazó la operación.');
  if(result.livemode===true)throw new Error('Respuesta LIVE rechazada.');
  return result;
}
