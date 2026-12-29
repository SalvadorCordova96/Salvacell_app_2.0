if (process.env.SALVACEL_SYNTHETIC_INIT !== "yes" || process.env.PGPORT !== "55432" || process.env.PGDATABASE !== "salvacell_synthetic") throw new Error("Migrations are restricted to the disposable synthetic database.");
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createPostgresPool } from "./postgres-connection.mjs";

const root = resolve(import.meta.dirname, "..");
const migrationsDir = resolve(root, "drizzle-postgres");
const pool = createPostgresPool();

const client = await pool.connect();
try {
  // A session lock serializes startup migrations across app replicas/processes.
  await client.query("SELECT pg_advisory_lock(hashtext('salvacel:postgres-migrations'))");
  await client.query(`
    CREATE TABLE IF NOT EXISTS salvacel_schema_migrations (
      name text PRIMARY KEY,
      checksum text,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await client.query("ALTER TABLE salvacel_schema_migrations ADD COLUMN IF NOT EXISTS checksum text");

  const migrations = readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();

  for (const name of migrations) {
    const source = readFileSync(resolve(migrationsDir, name), "utf8");
    const checksum = createHash("sha256").update(source).digest("hex");
    const applied = await client.query(
      "SELECT checksum FROM salvacel_schema_migrations WHERE name = $1",
      [name],
    );
    if (applied.rowCount) {
      const storedChecksum = applied.rows[0].checksum;
      // Existing installs predate checksums; pin their current migration bytes
      // once, then reject any later edits to an applied migration.
      if (storedChecksum === null) {
        await client.query(
          "UPDATE salvacel_schema_migrations SET checksum = $1 WHERE name = $2 AND checksum IS NULL",
          [checksum, name],
        );
      } else if (storedChecksum !== checksum) {
        throw new Error(`La migración ya aplicada ${name} fue modificada; crea una migración nueva.`);
      }
      continue;
    }

    const statements = source
      .split(/-->\s*statement-breakpoint\s*/g)
      .map((statement) => statement.trim())
      .filter(Boolean);

    try {
      await client.query("BEGIN");
      for (const statement of statements) await client.query(statement);
      await client.query(
        "INSERT INTO salvacel_schema_migrations (name, checksum) VALUES ($1, $2)",
        [name, checksum],
      );
      await client.query("COMMIT");
      console.log(`Migración PostgreSQL aplicada: ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Falló la migración PostgreSQL ${name}.`, { cause: error });
    }
  }

  await client.query(
    "INSERT INTO settings (id, revision) VALUES (1, 0) ON CONFLICT (id) DO NOTHING",
  );
} finally {
  try { await client.query("SELECT pg_advisory_unlock(hashtext('salvacel:postgres-migrations'))"); }
  finally { client.release(); }
  await pool.end();
}

