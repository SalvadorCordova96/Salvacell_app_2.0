import './load-config.mjs';
import { assertDatabaseTarget } from './isolation.mjs';
import { createServer } from 'node:http';
import { installNetworkGuard } from './network-guard';

import { readdirSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerReplyRuntimePort } from '../shared/customer-messaging/ports';
import { createCustomerReplyRuntimeAdapter } from '../agent/customer-messaging';
assertDatabaseTarget();
// No outbound integration is permitted in the migrated runtime, even if inherited environment enables one.
for (const key of Object.keys(process.env)) if (/^(OPENCLAW_|LOCAL_LLM_|SALVACEL_(AGENT_|CUSTOMER_|OPERATOR_|TRANSCRIPTION_|ASR_))/.test(key)) delete process.env[key];
process.env.SALVACEL_AGENT_PROCESSING_ENABLED = 'false';
process.env.SALVACEL_OPERATOR_CHAT_ENABLED = 'false';
process.env.SALVACEL_TRANSCRIPTION_ENABLED = 'false';
installNetworkGuard(Number(process.env.PGPORT));
registerReplyRuntimePort(createCustomerReplyRuntimeAdapter({ defaultKind: 'simulated' }));
const base = resolve('app/api');
function walk(dir: string): string[] { return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(resolve(dir,e.name)):e.name==='route.ts'?[resolve(dir,e.name)]:[]); }
const routes = walk(base).map(file=>{
  const parts = relative(base,file).split(sep).slice(0,-1);
  const names: string[] = [];
  const pattern = '/api/' + parts.map(p=>p.startsWith('[')?(names.push(p.slice(1,-1)),'([^/]+)'):p).join('/');
  return {file,names,pattern:new RegExp('^'+pattern+'/?$'),dynamic:names.length};
}).sort((a,b)=>a.dynamic-b.dynamic);
const port = Number(process.env.SALVACEL_BACKEND_PORT || 4531);
const server = createServer(async (req,res)=>{
  try {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    let response: Response;
    const isBlockedMessagingRoute =
      url.pathname.startsWith('/api/customer-messaging/') &&
      (url.pathname.includes('/channel/link') ||
        url.pathname.includes('/channel/disconnect') ||
        url.pathname.includes('/channel/events') ||
        url.pathname.includes('/approve-send'));
    if (/^\/api\/(agent|assistant)(\/|$)/.test(url.pathname) || isBlockedMessagingRoute) {
      const {authorize}=await import('../http/auth');
      const headers=new Headers(); for(const [key,value] of Object.entries(req.headers)) if(value) headers.set(key,Array.isArray(value)?value.join(', '):value);
      const permission=url.pathname.includes('/customer-messaging/')?'messaging.configure':'admin.manage';
      const guarded=await authorize(new Request(url,{headers}),permission);
      response = guarded.response || Response.json({error:'Integración desactivada en la migración aislada.',code:'NOT_CONFIGURED'},{status:503});
    } else {
      const route = routes.find(r=>r.pattern.test(url.pathname));
      if (!route) response=Response.json({error:'Ruta no encontrada.'},{status:404});
      else {
        const module = await import(pathToFileURL(route.file).href);
        const handler = module[req.method || 'GET'];
        if (!handler) response=Response.json({error:'Método no permitido.'},{status:405});
        else {
          const chunks: Buffer[]=[]; let size=0;
          for await (const chunk of req) { size+=chunk.length; if(size>14_000_000) throw new Error('Request too large'); chunks.push(chunk); }
          const headers = new Headers();
          for (const [key,value] of Object.entries(req.headers)) if(value) headers.set(key,Array.isArray(value)?value.join(', '):value);
          const request = new Request(url,{method:req.method,headers,...(!['GET','HEAD'].includes(req.method||'GET')?{body:Buffer.concat(chunks)}:{})});
          const match = url.pathname.match(route.pattern)!;
          const params = Object.fromEntries(route.names.map((key,i)=>[key,decodeURIComponent(match[i+1])]));
          response = await handler(request,{params:Promise.resolve(params)});
        }
      }
    }
    res.statusCode=response.status;
    response.headers.forEach((value,key)=>res.setHeader(key,value));
    res.setHeader('X-Salvacell-Isolation','integrations-disabled');
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch(error) { console.error('Request failed:',error instanceof Error?error.message:'Unknown error'); res.statusCode=500;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:'No se pudo procesar la solicitud.'})); }
});
server.listen(port,'127.0.0.1',()=>console.log(`Isolated backend listening on http://127.0.0.1:${port}; integrations disabled; no startup migrations.`));



