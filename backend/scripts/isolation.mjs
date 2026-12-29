import { readFileSync } from 'node:fs';
export function assertDatabaseTarget(env = process.env) {
  const port = Number(env.PGPORT);
  if (env.PGHOST !== '127.0.0.1' || !Number.isInteger(port) || port < 1024 || port > 65535 || [5432,8787,18789].includes(port)) throw new Error('Isolation: explicit loopback PostgreSQL target required; operational ports forbidden.');
  if (!env.PGDATABASE || !env.PGUSER || !env.SALVACEL_ALLOWED_PGPORT || String(port) !== env.SALVACEL_ALLOWED_PGPORT) throw new Error('Isolation: explicit database, user and allowed port required.');
  if (!env.PGPASSWORD_FILE || env.PGPASSWORD) throw new Error('Isolation: use only a private PGPASSWORD_FILE.');
  if (!readFileSync(env.PGPASSWORD_FILE, 'utf8').trim()) throw new Error('Empty PostgreSQL password file.');
}
