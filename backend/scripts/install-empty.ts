import { accessSync, constants, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { Writable } from "node:stream";
import { Pool, type PoolClient } from "pg";
import { AuthError, createFirstAdminInTransaction } from "../http/auth";
import { applyMigrations, readMigrations } from "./migration-engine.mjs";

class InstallError extends Error {}
const project = realpathSync(resolve(import.meta.dirname, "../.."));
const required = ["PGHOST", "PGPORT", "PGUSER", "PGDATABASE", "PGPASSWORD_FILE",
  "SALVACEL_ALLOWED_PGPORT", "SALVACEL_PHOTO_STORAGE_DIR"] as const;
type Config = Record<(typeof required)[number], string>;

function privatePath(path: string, directory = false): string {
  if (!isAbsolute(path)) throw new InstallError("Las rutas privadas deben ser absolutas.");
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) {
    throw new InstallError("Una ruta privada tiene un tipo no permitido.");
  }
  if (!directory && process.platform !== "win32" && (stat.mode & 0o077)) {
    throw new InstallError("Los archivos privados deben tener permisos exclusivos del propietario.");
  }
  const actual = realpathSync(path);
  const rel = relative(project, actual);
  if (!rel || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) {
    throw new InstallError("La configuración, los secretos y las fotos deben estar fuera del repositorio.");
  }
  if (!directory && stat.size > 65536) throw new InstallError("Archivo privado demasiado grande.");
  return actual;
}

function secretFile(path: string): string {
  const value = readFileSync(privatePath(path), "utf8").replace(/^\uFEFF/, "").replace(/\r?\n$/, "");
  if (!value || value !== value.trim() || /[\r\n]/.test(value) || value.length > 256) throw new InstallError("Archivo de contraseña inválido.");
  return value;
}

function loadConfig(path: string): Config {
  const raw: unknown = JSON.parse(readFileSync(privatePath(path), "utf8").replace(/^\uFEFF/, ""));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InstallError("Configuración inválida.");
  const cfg = raw as Record<string, unknown>;
  if (Object.keys(cfg).some(key => !required.includes(key as typeof required[number])) ||
      required.some(key => typeof cfg[key] !== "string" || !cfg[key])) {
    throw new InstallError("La configuración debe contener exactamente las siete claves documentadas.");
  }
  const config = cfg as Config;
  const port = Number(config.PGPORT);
  if (config.PGHOST !== "127.0.0.1" || !/^\d+$/.test(config.PGPORT) ||
      !Number.isInteger(port) || port < 1024 || port > 65535 ||
      [4530, 4531, 8787, 18789].includes(port) || String(port) !== config.SALVACEL_ALLOWED_PGPORT ||
      String(port) !== config.PGPORT) {
    throw new InstallError("Se requiere PostgreSQL en 127.0.0.1 y un puerto explícito permitido.");
  }
  const identifier = /^[a-z_][a-z0-9_]{2,62}$/;
  if (!identifier.test(config.PGDATABASE) || !identifier.test(config.PGUSER) ||
      ["postgres", "template0", "template1"].includes(config.PGDATABASE)) {
    throw new InstallError("Nombre de base o rol no permitido.");
  }
  const photos = privatePath(config.SALVACEL_PHOTO_STORAGE_DIR, true);
  accessSync(photos, constants.W_OK);
  return config;
}

async function promptPassword(): Promise<string> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new InstallError("Sin terminal interactiva, proporciona --admin-password-file.");
  }
  const sink = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true });
  const abort = new AbortController();
  rl.on("SIGINT", () => abort.abort());
  try {
    process.stderr.write("Contraseña del administrador (entrada oculta)\n");
    const first = await rl.question("", { signal: abort.signal });
    process.stderr.write("Repite la contraseña (entrada oculta)\n");
    const second = await rl.question("", { signal: abort.signal });
    if (first !== second) throw new InstallError("Las contraseñas no coinciden.");
    return first;
  } finally { rl.close(); sink.end(); }
}

async function assertEmpty(client: PoolClient, config: Config) {
  const identity = await client.query(`
    SELECT current_database() AS db, current_user AS active_role, session_user AS login_role,
      d.datdba = r.oid AS owns_db, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls,
      d.datistemplate, to_regnamespace('public') IS NOT NULL AS has_public,
      has_schema_privilege(current_user, 'public', 'CREATE') AS can_create
    FROM pg_database d JOIN pg_roles r ON r.rolname = session_user
    WHERE d.datname = current_database()
  `);
  const r = identity.rows[0];
  if (!r || r.db !== config.PGDATABASE || r.active_role !== config.PGUSER || r.login_role !== config.PGUSER ||
      !r.owns_db || r.rolsuper || r.rolcreatedb || r.rolcreaterole || r.rolreplication || r.rolbypassrls ||
      r.datistemplate || !r.has_public || !r.can_create) {
    throw new InstallError("La conexión debe usar un rol dedicado sin privilegios elevados y propietario de una base normal.");
  }
  const objects = await client.query(`
    SELECT
      (SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_') +
      (SELECT count(*) FROM pg_depend WHERE refclassid = 'pg_namespace'::regclass AND refobjid = 'public'::regnamespace) +
      (SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql') +
      (SELECT count(*) FROM pg_largeobject_metadata) +
      (SELECT count(*) FROM pg_foreign_server) +
      (SELECT count(*) FROM pg_event_trigger) +
      (SELECT count(*) FROM pg_publication) +
      (SELECT count(*) FROM pg_subscription WHERE subdbid = (SELECT oid FROM pg_database WHERE datname = current_database()))
      AS n
  `);
  if (Number(objects.rows[0].n) !== 0) throw new InstallError("La base contiene objetos. No se modificó nada.");
  const sessions = await client.query(`
    SELECT count(*) AS n FROM pg_stat_activity
    WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()
  `);
  if (Number(sessions.rows[0].n) !== 0) throw new InstallError("Hay otras conexiones a la base. Ciérralas antes de instalar.");
}

async function main() {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({ strict: true, allowPositionals: false, tokens: true, options: {
      help: { type: "boolean" }, check: { type: "boolean" }, "initialize-empty": { type: "boolean" },
      config: { type: "string" }, "confirm-database": { type: "string" },
      "admin-username": { type: "string" }, "admin-name": { type: "string" }, "admin-password-file": { type: "string" },
    } });
  } catch { throw new InstallError("Argumentos inválidos. Consulta --help."); }
  const values = parsed.values as Record<string, string | boolean | undefined>;
  const seen = new Set<string>();
  for (const token of parsed.tokens || []) {
    if (token.kind === "option") {
      if (seen.has(token.name)) throw new InstallError("No repitas opciones.");
      seen.add(token.name);
    }
  }
  if (values.help) {
    console.log("Uso: npm run install:empty -- --config RUTA --confirm-database BASE (--check | --initialize-empty --admin-username USUARIO --admin-name NOMBRE [--admin-password-file RUTA])");
    return;
  }
  if (Boolean(values.check) === Boolean(values["initialize-empty"]) || typeof values.config !== "string" ||
      typeof values["confirm-database"] !== "string") throw new InstallError("Indica configuración, base y un único modo. Consulta --help.");
  const config = loadConfig(values.config);
  if (values["confirm-database"] !== config.PGDATABASE) throw new InstallError("La confirmación no coincide con la base configurada.");
  const migrations = readMigrations();
  let admin: { username: string; name: string; password: string } | undefined;
  if (values["initialize-empty"]) {
    const username = values["admin-username"], name = values["admin-name"], file = values["admin-password-file"];
    if (typeof username !== "string" || !/^[a-z0-9._-]{3,40}$/.test(username) ||
        typeof name !== "string" || !name.trim() || name.length > 80 ||
        (file !== undefined && typeof file !== "string")) throw new InstallError("Datos del administrador inválidos.");
    const password = typeof file === "string" ? secretFile(file) : await promptPassword();
    if (password !== password.trim() || password.length < 12 || password.length > 256 || /[\r\n]/.test(password)) {
      throw new InstallError("La contraseña debe tener entre 12 y 256 caracteres sin saltos ni espacios extremos.");
    }
    admin = { username, name: name.trim(), password };
  } else if (values["admin-username"] || values["admin-name"] || values["admin-password-file"]) {
    throw new InstallError("El modo --check no acepta credenciales de administrador.");
  }
  const pool = new Pool({
    host: config.PGHOST, port: Number(config.PGPORT), user: config.PGUSER, database: config.PGDATABASE,
    password: secretFile(config.PGPASSWORD_FILE), ssl: false, max: 1, connectionTimeoutMillis: 5000,
    application_name: "salvacel-empty-installer", options: "-c search_path=pg_catalog,public",
  });
  let client: PoolClient | undefined;
  let inTransaction = false;
  try {
    client = await pool.connect();
    await client.query(values.check ? "BEGIN READ ONLY" : "BEGIN");
    inTransaction = true;
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL search_path = public, pg_catalog");
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('salvacel:postgres-migrations')) AS acquired");
    if (!lock.rows[0].acquired) throw new InstallError("Hay otra migración en curso.");
    await assertEmpty(client, config);
    if (admin) {
      await applyMigrations(client, migrations, { transactionPerMigration: false });
      await createFirstAdminInTransaction(client, admin.username, admin.name, admin.password);
    }
    await client.query("COMMIT");
    inTransaction = false;
    console.log(admin ? "Instalación inicial completada." : "Comprobación de base vacía completada.");
  } catch (error) {
    if (client && inTransaction) await client.query("ROLLBACK");
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof InstallError || error instanceof AuthError) console.error(error.message);
  else {
    const e = error as { message?: string; code?: string; cause?: { code?: string } };
    const migration = e.message?.match(/^Falló la migración (\d{4}_[a-z0-9_-]+\.sql)\.$/);
    const code = e.cause?.code || e.code;
    console.error((migration ? "Falló la migración " + migration[1] + "." : "La instalación no pudo completarse.") +
      (typeof code === "string" && /^[A-Z0-9]{5}$/.test(code) ? " Código PostgreSQL " + code + "." : ""));
  }
  process.exitCode = 1;
});
