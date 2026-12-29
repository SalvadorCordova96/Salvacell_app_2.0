import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile, writeFile, open, unlink } from 'node:fs/promises';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (body: object, status = 200) => Response.json(body, {status,headers:{'Cache-Control':'no-store'}});
const queued = join(homedir(),'Documents','TecAssistant-Local','integracion-salvacell','pendientes');
type Job = { test:boolean; body:{action:string;requestKey:string;devices:unknown[]}; responsivas:boolean[] };
type State = { actor:number; folios:string[]; phase:'enviando'|'simulado'|'enviado'|'revisar'; trabajos?:unknown[] };

export async function POST(req: Request) {
  const mode = process.env.SALVACELL_RECEPTION_PRINT;
  if (mode !== 'simular' && (mode !== '1' || process.env.SALVACELL_TECASSISTANT_VOICE !== '1')) return reply({error:'Comando no habilitado.'},503);
  const origin = mode === 'simular' ? 'http://127.0.0.1:4536' : 'http://127.0.0.1:4530';
  if (req.headers.get('origin') !== origin || req.headers.get('host') !== new URL(origin).host ||
      !req.headers.get('content-type')?.startsWith('application/json')) return reply({error:'Origen no autorizado.'},403);
  const cookie = req.headers.get('cookie');
  if (!cookie) return reply({error:'Inicia sesión en SalvaCell y vuelve a esta pestaña.'},401);
  const local = (pathname:string, json?:unknown, wait=15000) => fetch(origin+pathname,{
    method:json===undefined?'GET':'POST',cache:'no-store',signal:AbortSignal.timeout(wait),
    headers:json===undefined?{cookie}:{cookie,Origin:origin,'Content-Type':'application/json'},
    ...(json===undefined?{}:{body:JSON.stringify(json)}),
  });
  let lock: Awaited<ReturnType<typeof open>> | undefined, lockPath='';
  try {
    const raw=await req.text();
    if (raw.length>200) return reply({error:'Comando inválido.'},400);
    const {id}=JSON.parse(raw);
    if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))return reply({error:'Comando inválido.'},400);
    const auth=await local('/api/auth');
    const {user}=await auth.json();
    if(!auth.ok || !Number.isSafeInteger(user?.id))return reply({error:'Inicia sesión en SalvaCell y vuelve a esta pestaña.'},401);
    // Read the job on this computer only. No customer fields are returned to the browser.
    const scope=join(queued,mode==='simular'?'prueba':'taller');
    const jobPath=join(scope,id+'.json'), statePath=join(scope,id+'.estado.json');
    lockPath=join(scope,id+'.lock');
    let job:Job;
    try {job=JSON.parse(await readFile(jobPath,'utf8'));}
    catch {return reply({error:'No se encontró ese comando en esta instalación.'},404);}
    if (job.test!==(mode==='simular') || job.body?.action!=='createReception' ||
        job.body.requestKey!=='tecassistant-'+id || !Array.isArray(job.body.devices) ||
        !Array.isArray(job.responsivas) || job.body.devices.length<1 || job.body.devices.length>8 ||
        job.body.devices.length!==job.responsivas.length || job.responsivas.some(v=>typeof v!=='boolean'))
      return reply({error:'El comando no coincide con el entorno o los equipos.'},400);
    try {lock=await open(lockPath,'wx');}
    catch {return reply({error:'Este comando sigue en proceso. No vuelvas a capturar la orden.'},409);}
    let prior:State|undefined;
    try { prior=JSON.parse(await readFile(statePath,'utf8')); }
    catch(error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; }
    if(prior) return prior.actor===user.id
      ? reply({ok:prior.phase==='simulado'||prior.phase==='enviado',...prior,actor:undefined,repetido:true})
      : reply({error:'El resultado corresponde a otra sesión.'},403);
    // Use the existing app configuration only for the canonical order prefix.
    const settingsRes=await local('/api/taller');
    const settings=await settingsRes.json();
    const prefix=settings?.settings?.folioPrefixOrder;
    if(!settingsRes.ok || typeof prefix!=='string' || !/^[A-Za-z0-9_-]{1,20}$/.test(prefix))
      return reply({error:'No se pudo confirmar el prefijo oficial. No se mandó a imprimir.'},503);
    const saved=await local('/api/taller',job.body,30000);
    const result=await saved.json();
    if(!saved.ok) return reply({error:result.error||'No se confirmó el guardado en SalvaCell.'},saved.status);
    if(!Array.isArray(result.orderIds) || result.orderIds.length!==job.responsivas.length ||
        result.orderIds.some((n:unknown)=>typeof n!=='number'||!Number.isSafeInteger(n)||n<1))
      return reply({error:'No se confirmó el folio. Reintenta el mismo comando; no vuelvas a capturar la orden.'},502);
    const folios=result.orderIds.map((id:number)=>prefix+'-'+String(id).padStart(6,'0'));
    const state:State={actor:user.id,folios,phase:'enviando'};
    // Persist the official folios before dispatch. An unclear print result is never retried automatically.
    await writeFile(statePath,JSON.stringify(state),{flag:'wx'});
    try {
      const docs=await local('/api/recepcion-impresion',{items:result.orderIds.map((id:number,i:number)=>({
        id,folio:folios[i],tickets:true,responsiva:job.responsivas[i],
      }))},120000);
      const outcome=await docs.json();
      state.phase=docs.ok&&outcome.ok?(mode==='simular'?'simulado':'enviado'):'revisar';
      if(Array.isArray(outcome.trabajos))state.trabajos=outcome.trabajos;
    }catch{state.phase='revisar';}
    await writeFile(statePath,JSON.stringify(state));
    return reply({ok:state.phase!=='revisar',...state,actor:undefined});
  }catch{
    return reply({error:'No se pudo confirmar el comando. Reintenta el mismo identificador o revisa Órdenes antes de volver a capturar.'},502);
  }finally{
    if(lock){await lock.close().catch(()=>undefined);await unlink(lockPath).catch(()=>undefined);}
  }
}
