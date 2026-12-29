if (process.env.SALVACEL_SYNTHETIC_INIT !== 'yes' || process.env.PGPORT !== '55432' || process.env.PGDATABASE !== 'salvacell_synthetic') {
  throw new Error('Migrations are restricted to the disposable synthetic database.');
}
import { createPostgresPool } from './postgres-connection.mjs';
import { applyMigrations, readMigrations } from './migration-engine.mjs';

const migrations = readMigrations();
const pool = createPostgresPool();
const client = await pool.connect();
try {
  await client.query("SELECT pg_advisory_lock(hashtext('salvacel:postgres-migrations'))");
  await applyMigrations(client, migrations, { onApplied: name => console.log('Migración PostgreSQL aplicada: ' + name) });
} finally {
  try { await client.query("SELECT pg_advisory_unlock(hashtext('salvacel:postgres-migrations'))"); }
  finally { client.release(); await pool.end(); }
}
