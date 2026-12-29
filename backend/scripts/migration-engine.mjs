import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

export function readMigrations() {
  const directory = resolve(root, 'drizzle-postgres');
  const names = readdirSync(directory).filter(name => name.endsWith('.sql')).sort();
  const manifest = JSON.parse(readFileSync(resolve(root, 'work/migration-manifest.json'), 'utf8'));
  if (!Array.isArray(manifest) || !names.length || manifest.length !== names.length) {
    throw new Error('El manifiesto de migraciones está incompleto.');
  }
  return names.map((name, index) => {
    if (!new RegExp('^' + String(index).padStart(4, '0') + '_.+\\.sql$').test(name) || manifest[index]?.name !== name) {
      throw new Error('El orden del manifiesto de migraciones no es válido.');
    }
    const source = readFileSync(resolve(directory, name), 'utf8');
    const checksum = createHash('sha256').update(source).digest('hex');
    if (checksum !== manifest[index].sha256) throw new Error('Checksum inválido: ' + name);
    return { name, checksum, statements: source.split(/-->\s*statement-breakpoint\s*/g).map(s => s.trim()).filter(Boolean) };
  });
}

// The caller owns the migration lock. An empty installation uses one outer transaction.
export async function applyMigrations(client, migrations, { transactionPerMigration = true, onApplied = () => {} } = {}) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS salvacel_schema_migrations (
      name text PRIMARY KEY, checksum text, applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await client.query('ALTER TABLE salvacel_schema_migrations ADD COLUMN IF NOT EXISTS checksum text');
  for (const { name, checksum, statements } of migrations) {
    const applied = await client.query('SELECT checksum FROM salvacel_schema_migrations WHERE name = $1', [name]);
    if (applied.rowCount) {
      const stored = applied.rows[0].checksum;
      if (stored === null) {
        await client.query('UPDATE salvacel_schema_migrations SET checksum = $1 WHERE name = $2 AND checksum IS NULL', [checksum, name]);
      } else if (stored !== checksum) {
        throw new Error('Migración aplicada con checksum diferente: ' + name);
      }
      continue;
    }
    if (transactionPerMigration) await client.query('BEGIN');
    try {
      for (const statement of statements) await client.query(statement);
      await client.query('INSERT INTO salvacel_schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
      if (transactionPerMigration) await client.query('COMMIT');
      onApplied(name);
    } catch (error) {
      if (transactionPerMigration) await client.query('ROLLBACK');
      throw new Error('Falló la migración ' + name + '.', { cause: error });
    }
  }
  await client.query('INSERT INTO settings (id, revision) VALUES (1, 0) ON CONFLICT (id) DO NOTHING');
}
