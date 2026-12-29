import './load-config.mjs';
import { randomBytes, scryptSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPostgresPool } from './postgres-connection.mjs';
if(process.env.SALVACEL_CREATE_MIGRATION_ACCOUNT!=='yes') throw new Error('Explicit account creation flag required.');
const pool=createPostgresPool();
const username='migration-'+randomBytes(5).toString('hex');
const password=randomBytes(32).toString('base64url');
const salt=randomBytes(16).toString('base64url');
const hash=scryptSync(password,Buffer.from(salt,'base64url'),64,{N:1<<15,r:8,p:1,maxmem:64*1024*1024}).toString('hex');
try {
 const role=await pool.query("SELECT id FROM roles WHERE key='administrador' AND active=1");
 if(!role.rows[0]) throw new Error('Administrator role missing.');
 const now=new Date().toISOString();
 const result=await pool.query('INSERT INTO users (username,display_name,password_hash,password_salt,role_id,active,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,1,$6,$6) RETURNING id',[username,'Validación migración',hash,salt,role.rows[0].id,now]);
 writeFileSync(resolve('work/migration-account.json'),JSON.stringify({username,password,userId:result.rows[0].id}),{mode:0o600,flag:'wx'});
 console.log('Separate validation account created; private file work/migration-account.json. Existing accounts unchanged.');
} finally {await pool.end();}
