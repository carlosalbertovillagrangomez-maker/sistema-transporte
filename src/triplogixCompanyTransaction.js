import {doc,runTransaction,serverTimestamp,getDocFromServer} from 'firebase/firestore';
import {db} from './firebase';
import {mergeCompany} from './triplogixCompanyMerge.js';
export async function saveCompanyChanges(id,baseline,draft){
  const ref=doc(db,'clientes',id);
  return runTransaction(db,async transaction=>{
    const snap=await transaction.get(ref);
    if(!snap.exists())throw new Error('La empresa fue eliminada. No se guardaron cambios.');
    const remote=snap.data();
    const patch=mergeCompany(baseline,draft,remote);
    if(Object.keys(patch).length)transaction.update(ref,{...patch,updatedAt:new Date().toISOString(),companyRevision:serverTimestamp()});
    return {...remote,...patch,id};
  });
}

export async function readCompanyFromServer(id){
  const snap=await getDocFromServer(doc(db,'clientes',id));
  if(!snap.exists())throw new Error('La empresa ya no existe.');
  return {...snap.data(),id:snap.id};
}
