import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const run = (args) => execFileSync('docker',args,{stdio:'pipe',windowsHide:true});
const dir=resolve('work/synthetic');
if(existsSync(resolve(dir,'config.json'))) throw new Error('Synthetic configuration exists; refusing to recreate or reset.');
mkdirSync(dir,{recursive:true});
const secret=randomBytes(32).toString('base64url');
writeFileSync(resolve(dir,'pg-password'),secret,{mode:0o600});
writeFileSync(resolve(dir,'docker.env'),`POSTGRES_USER=salvacell_synthetic\nPOSTGRES_DB=salvacell_synthetic\nPOSTGRES_PASSWORD=${secret}\n`,{mode:0o600});
run(['network','create','salvacell-backend-synthetic-net']);
run(['run','-d','--name','salvacell-backend-synthetic','--network','salvacell-backend-synthetic-net','-p','127.0.0.1:55432:5432','--tmpfs','/var/lib/postgresql/data:rw','--env-file',resolve(dir,'docker.env'),'postgres:17.6-bookworm']);
const config={PGHOST:'127.0.0.1',PGPORT:'55432',PGUSER:'salvacell_synthetic',PGDATABASE:'salvacell_synthetic',PGPASSWORD_FILE:resolve(dir,'pg-password'),SALVACEL_ALLOWED_PGPORT:'55432',SALVACEL_PHOTO_STORAGE_DIR:resolve(dir,'photos')};
writeFileSync(resolve(dir,'config.json'),JSON.stringify(config,null,2));
for(const [key,value] of Object.entries(config)) process.env[key]=value;
for(let attempt=0;attempt<30;attempt++) { try {run(['exec','salvacell-backend-synthetic','pg_isready','-h','127.0.0.1','-U','salvacell_synthetic']);break;}catch{await new Promise(r=>setTimeout(r,500));} }
process.env.SALVACEL_SYNTHETIC_INIT='yes';
await import('./migrate-local-db.mjs');
const {seedTestAdmin}=await import('./seed-test-admin.mjs');
await seedTestAdmin(process.env);
console.log('Synthetic database created and initialized. Configuration: work/synthetic/config.json');

