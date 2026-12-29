'use strict';
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>Array.from(r.querySelectorAll(s));
const form=$('#form'), list=$('#devices'), save=$('#save'), retry=$('#retry');
const pendingKey='tecassistant-salvacel-reception-v1';
const notify=(msg,err=false)=>{ $('#notice').textContent=msg; $('#notice').classList.toggle('error',err); };
const read=(node,name)=>node.elements ? node.elements.namedItem(name).value.trim() : $('[name="'+name+'"]',node).value.trim();
const cents=(node,name)=>Math.round(Number(read(node,name))*100);
let pending=null, busy=false;
try { pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null'); } catch {}
function append(id,to){const item=$(id).content.firstElementChild.cloneNode(true);to.append(item);return item;}
function addDevice(){const d=append('#deviceTpl',list);append('#repairTpl',$('.repairs',d));refresh();}
function refresh(){
 const rows=$$('.device',list);
 rows.forEach((d,i)=>{
  $('.deviceTitle',d).textContent='Equipo '+(i+1);
  $('[data-action="removeDevice"]',d).hidden=rows.length===1;
  const repairs=$$('.repair',d);
  repairs.forEach((r,j)=>{$('.repairTitle',r).textContent='Reparación '+(j+1);$('[data-action="removeRepair"]',r).hidden=repairs.length===1;});
  const total=repairs.reduce((v,r)=>v+cents(r,'price'),0), deposit=cents(d,'deposit');
  $('[name=deposit]',d).setCustomValidity(deposit>total?'El anticipo no puede superar el total.':'');
  const method=$('[name=method]',d);method.disabled=!deposit;method.required=!!deposit;
 });
 $('#addDevice').disabled=rows.length>=8;
}
$('#addDevice').onclick=addDevice;
list.onclick=e=>{
 const b=e.target.closest('[data-action]');if(!b)return;
 const d=b.closest('.device');
 if(b.dataset.action==='removeDevice'&&$$('.device',list).length>1)d.remove();
 if(b.dataset.action==='addRepair'&&$$('.repair',d).length<20)append('#repairTpl',$('.repairs',d));
 if(b.dataset.action==='removeRepair'&&$$('.repair',d).length>1)b.closest('.repair').remove();
 refresh();
};
form.addEventListener('input',()=>{for(const el of $$('input[required]',form))if(el.type==='text')el.setCustomValidity('');refresh();});
function payload(){
 const digits=x=>x.replace(/\D/g,'');
 const personal=read(form,'personal'), contact=read(form,'contact'), phone=personal||contact;
 const customer={firstName:read(form,'firstName'),lastName:read(form,'lastName'),phone,phoneAdditional:digits(contact)===digits(phone)?'':contact,notes:''};
 return {action:'createReception',requestKey:'tecassistant-'+crypto.randomUUID(),notes:read(form,'notes'),customer,devices:$$('.device',list).map(d=>({
  deviceType:read(d,'type'),brand:read(d,'brand'),model:read(d,'model'),currency:'MXN',imei:read(d,'serial'),accessoriesLeft:read(d,'accessories'),
  physicalCondition:read(d,'condition'),promisedDate:read(d,'delivery'),deposit:cents(d,'deposit'),method:cents(d,'deposit')?read(d,'method').toLowerCase():'efectivo',
  repairs:$$('.repair',d).map(r=>({repairType:read(r,'job'),problem:read(r,'fault'),notes:read(r,'repairNotes'),customerTotalCents:cents(r,'price'),partRequests:[]}))
 }))};
}
async function request(path,options={}){
 const res=await fetch(path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),...options});
 const body=await res.json();
 if(!res.ok){const e=new Error(body.error||'Salvacel no confirmó la solicitud.');e.code=res.status;throw e;}
 return body;
}
function show(){
 $('#editable').disabled=!!pending||busy;
 save.hidden=!!pending;
 retry.hidden=!pending;
 retry.disabled=busy;
}
async function sync(){
 if(busy||!pending)return;
 busy=true;show();notify('Guardando en Salvacel…');
 try{
  const result=await request('/api/taller',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(pending)});
  if(!Array.isArray(result.orderIds)||result.orderIds.length!==pending.devices.length||result.orderIds.some(id=>!Number.isSafeInteger(id)||id<=0))throw new Error('Salvacel no devolvió todos los números de orden.');
  sessionStorage.removeItem(pendingKey);pending=null;
  form.reset();list.replaceChildren();addDevice();
  notify('Guardado en Salvacel. '+(result.orderIds.length===1?'Número de orden: ':'Números de orden: ')+result.orderIds.join(', ')+'.');
  $('#openOrders').hidden=false;
 }catch(e){
  if([400,422].includes(e.code)){
   pending=null;sessionStorage.removeItem(pendingKey);notify(e.message,true);
  }else{
   notify((e.code===401?'Abre Salvacel e inicia sesión. ':e.code===403?'Tu sesión no tiene permiso para guardar esta orden. ':'No se pudo confirmar el guardado. ')+'Usa Reintentar; se conserva la misma solicitud para evitar duplicados.',true);
  }
 }finally{busy=false;show();}
}
form.onsubmit=e=>{
 e.preventDefault();if(pending||busy)return;
 for(const el of $$('input[required]',form)){
  if(el.type==='text'&&!el.value.trim()){el.setCustomValidity('Completa este dato.');el.reportValidity();return;}
 }
 refresh();if(!form.reportValidity())return;
 try{const draft=payload();sessionStorage.setItem(pendingKey,JSON.stringify(draft));pending=draft;}
 catch{notify('No se pudo conservar el reintento en este navegador. No se envió la orden.',true);return;}
 void sync();
};
retry.onclick=()=>void sync();
addDevice();show();
if(pending)notify('Hay un guardado pendiente. Usa Reintentar para recuperar la misma orden.');
