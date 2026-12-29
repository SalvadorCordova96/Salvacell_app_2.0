'use strict';

const status=document.querySelector('#estado'), button=document.querySelector('#revisar');
async function run(){
 const id=location.hash.slice(1);
 if(!/^[a-f0-9]{32}$/.test(id)){status.textContent='Falta el identificador del comando.';return;}
 button.hidden=true;
 try {
  const r=await fetch('/api/tecassistant-comando',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})});
  const d=await r.json();
  if(!r.ok)throw new Error(d.error || 'No se pudo confirmar la orden.');
  const detail=Array.isArray(d.trabajos)?d.trabajos.map(j=>j.folio+': '+j.estado).join('\n'):'';
  const text={enviado:'Windows aceptó la impresión.',simulado:'Prueba sin imprimir papel.',enviando:'El envío ya se intentó. Revisa las colas antes de reimprimir.',revisar:'No se confirmó toda la impresión. Revisa las colas antes de reimprimir.'};
  status.textContent='Guardado en SalvaCell: '+d.folios.join(', ')+'.\n'+text[d.phase]+(detail?'\n'+detail:'');
 }catch(e){status.textContent=e.message;button.hidden=false;}
}
button.onclick=run;window.addEventListener('hashchange',run);void run();
