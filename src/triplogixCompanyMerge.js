// Three-way merge of an existing company document. No writes from stale whole-array drafts.
const norm=v=>String(v??'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').toLowerCase();
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export const sameValue=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
export const employeeKey=u=>norm(u?.name);
function indexUsers(users){
  const map=new Map();
  for(const user of users||[]){
    const key=employeeKey(user);
    if(!key||map.has(key))throw new Error('Revisa los nombres vacíos o duplicados antes de guardar. No se modificó la empresa.');
    map.set(key,user);
  }
  return map;
}
export function mergeEmployees(base,local,remote){
  const b=indexUsers(base),l=indexUsers(local),r=indexUsers(remote);
  const result=new Map(r);
  for(const key of new Set([...b.keys(),...l.keys()])){
    const before=b.get(key),mine=l.get(key),theirs=r.get(key);
    if(sameValue(before,mine))continue;
    // If the same existing record was removed/renamed elsewhere, do not
    // recreate it under a new name. Different employees can merge safely.
    if(!sameValue(before,theirs)&&(!sameValue(mine,theirs)||(!mine&&before)))
      throw new Error('Otro operador modificó a '+(mine?.name||before?.name||key)+'. Tus cambios no se sobrescribieron: conserva tu borrador, revisa la versión actual y vuelve a aplicar los cambios.');
    if(mine)result.set(key,mine);else result.delete(key);
  }
  return [...result.values()];
}
const fields=['name','type','phone','email','locations','meetingPoints'];
export function mergeCompany(base,local,remote){
  if(!base||!remote)throw new Error('La empresa ya no existe o no está sincronizada.');
  const patch={};
  for(const key of fields){
    if(!(key in local))continue;
    const before=base[key]??(['locations','meetingPoints'].includes(key)?[]:''),mine=local[key],theirs=remote[key]??(['locations','meetingPoints'].includes(key)?[]:'');
    if(sameValue(before,mine))continue;
    if(!sameValue(before,theirs)&&!sameValue(mine,theirs))throw new Error('Otro operador cambió '+key+'. Revisa los cambios antes de guardar; se conservó tu borrador.');
    patch[key]=mine;
  }
  if('users' in local){
    const merged=mergeEmployees(base.users||[],local.users||[],remote.users||[]);
    if(!sameValue(merged,remote.users||[]))patch.users=merged;
  }
  // Prevent a concurrent deletion of a point still referenced by a newly saved active shift.
  const missingPoints=company=>{
    const ids=new Set((company.meetingPoints||[]).map(p=>p.id));
    const missing=new Set();
    for(const user of company.users||[])for(const [day,shift] of Object.entries(user.weeklySchedule||{})){
      if(!shift?.active)continue;
      for(const side of ['entrada','salida']){
        const point=shift[side+'Location'];
        if(shift[side]&&point?.type==='meeting'&&!ids.has(point.meetingPointId))missing.add(JSON.stringify([employeeKey(user),day,side,point.meetingPointId]));
      }
    }
    return missing;
  };
  const existing=missingPoints(remote);
  if([...missingPoints({...remote,...patch})].some(k=>!existing.has(k)))throw new Error('Un punto intermedio cambió durante la edición. Revisa los lugares del trayecto antes de guardar.');
  return patch;
}
export function changedEmployeeNames(base,remote){
  const b=new Map((base||[]).map(u=>[employeeKey(u),u]));
  const r=new Map((remote||[]).map(u=>[employeeKey(u),u]));
  return [...new Set([...b.keys(),...r.keys()])].filter(k=>!sameValue(b.get(k),r.get(k))).map(k=>r.get(k)?.name||b.get(k)?.name).filter(Boolean);
}
export function companyIsDirty(base,local){
  if(!base)return true;
  const sorted=users=>[...(users||[])].sort((a,b)=>employeeKey(a).localeCompare(employeeKey(b)));
  return !sameValue(sorted(base.users),sorted(local.users))||['name','type','phone','email','locations','meetingPoints'].some(k=>
    !sameValue(base[k]??(['locations','meetingPoints'].includes(k)?[]:''),local[k]??(['locations','meetingPoints'].includes(k)?[]:'')));
}
