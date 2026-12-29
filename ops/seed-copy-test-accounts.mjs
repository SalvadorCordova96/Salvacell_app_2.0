import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomBytes, scryptSync } from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(resolve(import.meta.dirname, '../backend/package.json'));
const { Pool } = require('pg');
const config = JSON.parse(readFileSync(process.env.SALVACEL_CONFIG_FILE, 'utf8'));
const proof = JSON.parse(readFileSync(process.env.SALVACELL_RESTORE_PROOF, 'utf8'));
const accountFile = process.env.SALVACELL_TEST_ACCOUNTS;
assert(accountFile && !existsSync(accountFile), 'Choose a new private account file; do not replace existing accounts.');
assert.equal(config.PGHOST, '127.0.0.1');
assert.equal(config.PGPORT, '55433');
const pool = new Pool({host:config.PGHOST,port:+config.PGPORT,user:config.PGUSER,database:config.PGDATABASE,password:readFileSync(config.PGPASSWORD_FILE,'utf8').trim()});
const client = await pool.connect();
try {
  assert.equal((await client.query('SELECT system_identifier::text FROM pg_control_system()')).rows[0].system_identifier, proof.systemIdentifier);
  assert.notEqual(proof.systemIdentifier, proof.originalSystemIdentifier);
  const suffix = Date.now().toString(36);
  const permissions = ['workshop.read','customers.read','orders.read','suppliers.read','messaging.read'];
  await client.query('BEGIN');
  const readRole = (await client.query("INSERT INTO roles (key,name,permissions,created_at,updated_at) VALUES ($1,'Solo lectura de prueba',$2,now()::text,now()::text) RETURNING id", [`migration_read_${suffix}`,JSON.stringify(permissions)])).rows[0].id;
  const adminRole = (await client.query("SELECT id FROM roles WHERE key='administrador' AND active=1")).rows[0]?.id;
  assert(adminRole, 'Restored administrator role missing');
  const accounts = {};
  for (const [type, role] of [['admin',adminRole],['reader',readRole]]) {
    const username = `migration_${type}_${suffix}`;
    const password = randomBytes(24).toString('base64url');
    const salt = randomBytes(24).toString('base64url');
    const hash = scryptSync(password,Buffer.from(salt,'base64url'),64,{N:1<<15,r:8,p:1,maxmem:64*1024*1024}).toString('hex');
    const user = (await client.query('INSERT INTO users (username,display_name,password_hash,password_salt,role_id,active,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,1,now()::text,now()::text) RETURNING id',[username,type==='admin'?'Administrador de prueba':'Lectura de prueba',hash,salt,role])).rows[0];
    accounts[type]={username,password,id:user.id};
  }
  writeFileSync(accountFile,JSON.stringify(accounts,null,2),{flag:'wx',mode:0o600});
  await client.query('COMMIT');
  console.log(JSON.stringify({created:true,accountCount:2,existingAccountsChanged:false}));
} catch(error) { await client.query('ROLLBACK'); throw error; }
finally { client.release(); await pool.end(); }
