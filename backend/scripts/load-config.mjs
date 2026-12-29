import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const path = process.env.SALVACEL_CONFIG_FILE;
if (!path) throw new Error('Set SALVACEL_CONFIG_FILE to an explicit isolated configuration file.');
const config = JSON.parse(readFileSync(resolve(path), 'utf8'));
for (const key of ['PGHOST','PGPORT','PGUSER','PGDATABASE','PGPASSWORD_FILE','SALVACEL_ALLOWED_PGPORT','SALVACEL_PHOTO_STORAGE_DIR']) {
  if (typeof config[key] !== 'string' || !config[key]) throw new Error(`Missing ${key}`);
  process.env[key] = config[key];
}
delete process.env.PGPASSWORD;
