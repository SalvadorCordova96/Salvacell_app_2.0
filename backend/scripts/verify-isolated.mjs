import './load-config.mjs';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import sharp from 'sharp';
import {createPostgresPool} from './postgres-connection.mjs';
import {assertDatabaseTarget} from './isolation.mjs';
if(process.env.PGPORT!=='55432'||process.env.PGDATABASE!=='salvacell_synthetic') throw new Error('Verification only permits synthetic database.');
const base='http://127.0.0.1:4531';let cookie='';let checks=[];
async function call(path,body,expected=200,headers={}) {
 const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json',Origin:'http://127.0.0.1:4530'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 const raw=await response.text();let data;try{data=JSON.parse(raw);}catch{data=raw;}assert.equal(response.status,expected,`${path}: ${JSON.stringify(data)}`);checks.push(`${response.status} ${path}`);return {data,response};
}
await call('/api/health');await call('/api/ready');await call('/api/taller',undefined,401);
await call('/api/customer-messaging/channel/link',{},401);
const login=await call('/api/auth',{action:'login',username:'e2e-admin',password:'e2e-admin-password-only-for-temporary-db'});
cookie=login.response.headers.get('set-cookie').split(';')[0];assert.ok(cookie.startsWith('salvacell_migration_session='));
await call('/api/auth');await call('/api/taller');await call('/api/home-summary');await call('/api/orders');await call('/api/payments');await call('/api/orders/due-summary');await call('/api/finance');await call('/api/drafts');
for(const path of ['/api/customer-messaging/conversations','/api/customer-messaging/events','/api/customer-messaging/configuration','/api/customer-messaging/rules','/api/customer-messaging/channel/status']) await call(path);
await call('/api/customer-messaging/channel/link',{},503);
await call('/api/taller',{action:'createOrder'},403,{Origin:'https://untrusted.invalid'});
const requestKey=crypto.randomUUID();
const payload={action:'createOrder',requestKey,firstName:'Sintetico',lastName:'Migracion',phone:'',brand:'Samsung',model:'Prueba aislada',problem:'Pantalla de prueba',repairType:'Pantalla',currency:'MXN',service:'100',parts:'0',applyReview:false,status:'nueva'};
const created=await call('/api/taller',payload);const id=created.data.id;assert.ok(id);
const retry=await call('/api/taller',payload);assert.equal(retry.data.id,id);
await call(`/api/orders/${id}`);
const payment={action:'payment',id,amount:'25',method:'efectivo',notes:'Pago sintetico',requestKey:crypto.randomUUID()};
await call('/api/taller',payment);await call('/api/taller',payment);
const order=(await call(`/api/orders/${id}`)).data;
const draft=await call('/api/drafts',{kind:'order',payload:{firstName:'Sintetico'}});assert.ok(draft.data);
const session=(await call('/api/photos/staff-session',{orderId:id},201)).data.session;
const png=await sharp({create:{width:16,height:16,channels:3,background:'#336699'}}).png().toBuffer();
const form=new FormData();form.set('photo',new File([png],'synthetic.png',{type:'image/png'}));
const upload=await fetch(base+'/api/photos/upload',{method:'POST',headers:{Authorization:`Bearer ${session}`,Origin:base},body:form});const photo=await upload.json();assert.equal(upload.status,201,JSON.stringify(photo));checks.push('201 photo upload');
const photos=(await call(`/api/photos?orderId=${id}`)).data.photos;assert.equal(photos.length,1);
const download=await fetch(base+`/api/photos/${photos[0].id}`,{headers:{Cookie:cookie}});assert.equal(download.status,200);assert.equal((await download.arrayBuffer()).byteLength,png.byteLength);checks.push('200 photo download bytes match');
const pool=createPostgresPool();
try {
 const paid=await pool.query('SELECT sum(amount_cents)::int AS total,count(*)::int AS count FROM payments WHERE order_id=$1',[id]);assert.equal(paid.rows[0].total,2500);assert.equal(paid.rows[0].count,1);checks.push('payment idempotence: one row, 2500 cents');
 const now=new Date().toISOString();const key=randomBytes(6).toString('hex');const role=await pool.query('INSERT INTO roles(key,name,permissions,active,created_at,updated_at) VALUES($1,$2,$3,1,$4,$4) RETURNING id',['migration-reader-'+key,'Lector sintetico','["workshop.read"]',now]);
 const user=await pool.query('INSERT INTO users(username,display_name,password_hash,password_salt,role_id,active,created_at,updated_at) VALUES($1,$2,$3,$4,$5,1,$6,$6) RETURNING id',['reader-'+key,'Lector sintetico','disabled','disabled',role.rows[0].id,now]);
 const token=randomBytes(32).toString('base64url');await pool.query('INSERT INTO sessions(token_hash,created_at,expires_at,user_id,last_seen_at) VALUES($1,$2,$3,$4,$2)',[createHash('sha256').update(token).digest('hex'),now,new Date(Date.now()+3600000).toISOString(),user.rows[0].id]);
 cookie=`salvacell_migration_session=${token}`;await call('/api/taller',{...payload,requestKey:crypto.randomUUID()},403);await call('/api/customer-messaging/channel/link',{},403);await call('/api/finance',undefined,403);
} finally {await pool.end();}
assert.throws(()=>assertDatabaseTarget({...process.env,PGPORT:'5432',SALVACEL_ALLOWED_PGPORT:'5432'}));checks.push('active PostgreSQL target blocked before connection');
writeFileSync('work/verification.json',JSON.stringify({passed:true,checks},null,2));console.log(`Passed ${checks.length} checks; report work/verification.json.`);

