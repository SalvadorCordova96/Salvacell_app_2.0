
const path=require('node:path'), fs=require('node:fs'), {spawn}=require('node:child_process'), Module=require('node:module');
const root=path.resolve(__dirname,'..','..');
const ts=require(path.join(root,'node_modules','typescript'));
const resolve=Module._resolveFilename;
Module._resolveFilename=function(id,...args){
 if(id.startsWith('@/shared/')) id=path.join(root,'lib',id.slice(9));
 return resolve.call(this,id,...args);
};
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const {createSimulatedCustomerMessagingTransport}=require(path.join(root,'modules/customer-messaging/inbox/api-client.ts'));
const F=require(path.join(root,'lib/customer-messaging/fixtures.ts'));
const C=require(path.join(root,'lib/customer-messaging/contracts.ts'));
const arg=new Set(process.argv.slice(2));
const profile=arg.has('--none')?'none':arg.has('--read-only')?'read-only':'admin';
const scenario=arg.has('--empty')?'empty':arg.has('--error')?'error':'normal';
const first=F.SYNTHETIC_ORDER_REF;
const second={...first,orderId:102,folio:'SC-000102',brand:'Motorola',model:'Moto G54',repairSummary:'Centro de carga'};
const topic='Hola, pregunto por mi Moto G54 de la orden SC-000102.';
const conv={...F.SYNTHETIC_CONVERSATION,customerName:'Ana Demo',contactDisplayName:'Ana Demo',lastMessagePreview:topic,candidates:[{...F.SYNTHETIC_CONVERSATION.candidates[0],displayName:'Ana Demo',openOrdersCount:2}]};
const demo=createSimulatedCustomerMessagingTransport({conversations:scenario==='empty'?[]:[conv],messagesByConversation:{1:[{...F.SYNTHETIC_MESSAGE,bodyText:topic}]},ordersByCustomerId:{10:[first,second]},proposalsByConversation:{1:null}});
const prefs={panelOpen:false,panelWidth:400,muted:false,defaultFilter:'all',updatedAt:null};
const channel={...F.SYNTHETIC_CHANNEL_STATUS};
const base='/api/customer-messaging';
const port=profile==='read-only'?4524:profile==='none'?4526:scenario==='empty'?4528:scenario==='error'?4530:4522;
const upstreamOrigin='http://127.0.0.1:'+(port-1);
const browserOrigin='http://127.0.0.1:'+port;
const http=require('node:http');

const now=new Date().toISOString();
const order={id:101,firstName:'Ana',lastName:'Demo',phone:'6865550101',customerId:10,brand:'Samsung',model:'Galaxy A54',deviceType:'movil',problem:'Sin imagen',repairType:'Pantalla',currency:'MXN',serviceCents:185000,partsCents:0,reviewCents:0,totalCents:185000,paidCents:0,depositCents:0,dueCents:185000,revision:1,status:'proceso',createdAt:now,updatedAt:now,promisedDate:null};
const json=data=>({status:200,json:data});
 const finance={scope:'business',accounts:[{id:1,name:'Caja ficticia',scope:'business',kind:'cash',currency:'MXN',active:1,balance_cents:100000}],categories:[],debts:[],obligations:[],occurrences:[],obligationChanges:[],occurrencePage:{view:'all',offset:0,limit:20,total:0},movements:{items:[],total:0,offset:0,limit:20},planning:{today:now.slice(0,10),budgets:[],funds:[],transferAccounts:[],transfers:[],salary:{enabled:false,accrued_cents:0,paid_cents:0,pending_cents:0},availability:{by_currency:[]},integrations:{mappings:[],pending:[],paymentMethods:[]},distribution:null},analysis:{period:'month',startDate:null,endDate:now.slice(0,10),movements:[],repairs:[],repair_details:[],accessories:[],accessory_details:[],inventory_details:[],inventory:[]},settings:{categories:[],categoryHistory:[],financialHistory:[]},dashboard:{period:'month',startDate:now.slice(0,10),endDate:now.slice(0,10),asOfDate:now.slice(0,10),currencies:[]},alerts:[],alertThresholds:[]};
const server=http.createServer(async(req,res)=>{
try{
 const u=new URL(req.url,browserOrigin);

 const r={fulfill:({status,json})=>res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}).end(JSON.stringify(json))};

 if(u.pathname==='/api/demo/inbound'&&req.method==='POST'&&arg.has('--inject')&&!req.headers.origin&&scenario==='normal')return r.fulfill(json(demo.injectInboundMessage({conversationId:1,bodyText:'Mensaje entrante ficticio para la orden SC-000102.'})));
 if(u.pathname===base||u.pathname.startsWith(base+'/')){
  const p=u.pathname.slice(base.length); const q=Object.fromEntries(u.searchParams); const method=req.method;
  const deny=()=>r.fulfill({status:403,json:{error:'Solo vista de prueba o sin permiso.'}});
  if(profile==='none')return deny();
  if(p==='/configuration'){
   if(method==='GET')return r.fulfill(json(C.messagingConfigSnapshotSchema.parse({contractVersion:C.CUSTOMER_MESSAGING_CONTRACT_VERSION,activeVersion:F.SYNTHETIC_CONFIG_VERSION,draftVersion:null,history:[],runtimeSync:{runtimeVersionNumber:null,runtimeManifestHash:null,matchesActiveDatabase:false,checkedAt:now,error:null},operatorPrefs:prefs,channelStatus:channel,credentials:[]})));
   if(method==='PATCH'){const {panelPrefs}=await readJson(req);if(!panelPrefs)return deny();Object.assign(prefs,C.operatorMessagingPrefsSchema.parse({...prefs,...panelPrefs}));return r.fulfill(json({ok:true,operatorPrefs:C.operatorMessagingPrefsSchema.parse({...prefs,...panelPrefs})}));}
  }
  if(p==='/rules'&&method==='GET')return r.fulfill(json({rules:[],permissions:{canWrite:profile==='admin'}}));
  if(p==='/models'&&method==='GET')return r.fulfill(json({ok:true,operation:'status',result:{}}));
  if(p==='/channel/status'&&method==='GET')return r.fulfill(json(channel));
  if(p==='/conversations'&&method==='GET'){
    if(scenario==='error')return r.fulfill({status:503,json:{error:'Error simulado de la bandeja'}});
    return r.fulfill(json(await demo.listConversations({...q,limit:Number(q.limit||30)})));
  }
  if(p==='/events'&&method==='GET')return r.fulfill(json(await demo.getEvents({cursor:Number(q.cursor||0),limit:Number(q.limit||50)})));
  if(p==='/conversations/1/messages'&&method==='GET')return r.fulfill(json(await demo.getConversationMessages(1,{})));
  if(p==='/conversations/1/approve-send'&&method==='POST'&&profile==='admin')return r.fulfill(json(await demo.approveAndSend(1,await readJson(req))));
  return deny();
 }
 if(req.method!=='GET'){res.writeHead(405).end();return;}

 const nonempty=true,orders=[order,{...order,id:102,brand:'Motorola',model:'Moto G54',problem:'No carga',repairType:'Centro de carga'}];
 const arrays='quotes payments partRequests suppliers partQuotes priceRequests priceRequestSuppliers supplierResponses supplierInboxMessages purchaseOrders purchaseOrderItems supplierPayments purchaseReceipts purchaseReceiptItems cashOutflows recurringExpenses recurringExpenseOccurrences cashClosings products sales receptions orderRepairs orderResolutions warrantyClaims'.split(' ');
 if(u.pathname==='/api/auth')return r.fulfill(json({setupRequired:false,user:{id:1,username:'demo',displayName:'Demo',roleKey:'operador',roleName:'Operador',permissions:(profile==='read-only'?['workshop.read','orders.read','customers.read','settings.write','messaging.read']:profile==='none'?['workshop.read','orders.read','customers.read','settings.write']:['messaging.read','messaging.send','messaging.configure','messaging.teach','suppliers.read','settings.write','workshop.read','admin.manage','finance.read','finance.write','orders.read','orders.write','repairs.write','parts.write','customers.read','customers.write','pos.write','backup.manage','payments.write','cash.write','quotes.write'])}}));
 if(u.pathname==='/api/taller')return r.fulfill(json({...Object.fromEntries(arrays.map(k=>[k,[]])),orders,products:[{id:11,name:'Cable demo',sku:'FICT-01',category:'Cables',priceCents:19900,costCents:10000,currency:'MXN',stock:4,minimumStock:1,active:1,revision:1,supplierIds:[],glassCompatibility:''}],customers:[{id:10,firstName:'Ana',lastName:'Demo',phone:'6865550101',phoneAdditional:'',notes:'',revision:1,createdAt:now,updatedAt:now}],settings:{workshopName:'Salvacel Prueba',defaultCurrency:'MXN',exchangeRate:18.5,timezone:'America/Tijuana',overdueDays:7,quoteValidDays:15,folioPrefixOrder:'SC',lastBackupAt:nonempty?'2026-01-01T00:00:00Z':now,backupWarningDays:14,pinEnabled:0},brands:[{id:1,name:'Samsung',active:1,sort:1}],deviceModels:[{id:1,brandId:1,brandName:'Samsung',name:'Galaxy A54',active:1,sort:1}],services:[],paymentMethods:[]}));
 if(u.pathname==='/api/orders')return r.fulfill(json({items:orders.map(({deviceType,...o})=>({...o,legacyOrderNumber:null})),total:orders.length,statusCounts:{nueva:0,proceso:orders.length,esperando_refaccion:0,terminada:0,entregada:0,cancelada:0},nextCursor:null}));
 const detail=/^\/api\/orders\/(101|102)$/.exec(u.pathname);
 if(detail){const {deviceType,...o}=orders.find(o=>o.id===Number(detail[1]));console.log('Detalle ficticio '+o.id);return r.fulfill(json({...o,legacyOrderNumber:null,notes:'Detalle ficticio orden '+o.id,customerTotalCents:null,reviewUsdCents:0,applyReview:0,exchangeRate:null,quoteId:null,legacyOrderDate:null,legacyStatus:null,imei:'',accessoriesLeft:'',physicalCondition:'',technician:'',warrantyDays:0,deliveredAt:null,cancelReason:''}));}
 if(u.pathname==='/api/photos')return r.fulfill(json({photos:[]}));

 if(u.pathname==='/api/home-summary'){
  const zero={MXN:{amountCents:0,count:0},USD:{amountCents:0,count:0}};
  return r.fulfill(json({settings:{timezone:'America/Tijuana',overdueDays:7,lowStockThreshold:2},orders:{readyCount:0,readyDueMxn:0,readyDueUsd:0,overdueCount:0,agedDebtCount:0,todayCount:2,urgent:[]},pendingParts:0,lowStock:0,todayPayments:zero,todaySales:zero}));
 }
 if(u.pathname==='/api/customers/10/history'){
  const kind=u.searchParams.get('kind')==='sales'?'sales':'orders';
  return r.fulfill(json({kind,items:kind==='sales'?[]:orders.map(({deviceType,updatedAt,...o})=>({...o,legacyOrderNumber:null,repairTypes:[o.repairType]})),total:kind==='sales'?0:orders.length,nextCursor:null}));
 }
 if(u.pathname==='/api/finance')return r.fulfill(json(finance)); if(u.pathname.startsWith('/api/'))return r.fulfill(json({drafts:[],items:[],enabled:false}));

 if(!(u.pathname==='/'||u.pathname.startsWith('/_next/static/')||['/favicon.svg','/salvacel-logo.png'].includes(u.pathname))){res.writeHead(404).end();return;}
 const upstream=await fetch(upstreamOrigin+u.pathname+u.search,{redirect:'manual'});
 if(upstream.status>=300&&upstream.status<400){res.writeHead(404).end();return;}
 const headers=Object.fromEntries(upstream.headers);
 for(const k of ['content-length','content-encoding','transfer-encoding','connection','set-cookie'])delete headers[k];
 headers['content-security-policy']="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; object-src 'none'; base-uri 'self'";
 res.writeHead(upstream.status,headers).end(Buffer.from(await upstream.arrayBuffer()));
}catch(e){console.error(e.message);res.writeHead(502).end('Vista de prueba no disponible');}
});

function readJson(req){return new Promise((resolve,reject)=>{let n=0, body='';req.setEncoding('utf8');req.on('data',c=>{n+=c.length;if(n>40000){req.destroy();reject(Error('too large'));}else body+=c;});req.on('end',()=>{try{resolve(JSON.parse(body));}catch(e){reject(e);}});req.on('error',reject);});}
if(!fs.existsSync(path.join(root,'.next','BUILD_ID')))throw Error('Falta la compilacion .next del frontend migrado.');
const routes=JSON.parse(fs.readFileSync(path.join(root,'.next','routes-manifest.json'),'utf8'));
const manifest=JSON.parse(fs.readFileSync(path.join(root,'.next/server/app-paths-manifest.json'),'utf8'));
if(Object.keys(manifest).some(x=>x!='/page'&&!x.startsWith('/_'))||JSON.stringify(routes.rewrites).match(/https?:/i))throw Error('Build no reconocido para esta vista de prueba.');
const environment=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|systemroot|windir|temp|tmp|comspec|userprofile|appdata|localappdata|pathext)$/i.test(k)));
environment.NEXT_TELEMETRY_DISABLED='1';
server.on('error',e=>{console.error(e.message);process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>{
 const child=spawn(process.execPath,[path.join(root,'node_modules/next/dist/bin/next'),'start','--hostname','127.0.0.1','--port',String(port-1)],{cwd:root,env:environment,stdio:'pipe',windowsHide:true});
 let ready=false;
 child.stdout.on('data',d=>{if(!ready&&d.toString().includes('Ready')){ready=true;console.log('Vista de prueba lista: '+browserOrigin+'/?v=home ('+profile+', '+scenario+')');}});
 child.stderr.on('data',d=>process.stderr.write(d));
 child.on('error',e=>{console.error(e.message);server.close();});
 child.on('exit',code=>{server.close();server.closeAllConnections();if(!ready)process.exitCode=code||1;});
 function stop(){server.close();server.closeAllConnections();child.kill();}
 process.on('SIGINT',stop);process.on('SIGTERM',stop);process.on('exit',()=>child.kill());
});

