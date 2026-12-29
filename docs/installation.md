# Instalación desde cero

Este procedimiento crea el esquema y el primer administrador en una base PostgreSQL nueva. No restaura datos anteriores. La instalación inicial y las actualizaciones posteriores son operaciones separadas.

## Requisitos

- Node.js 24, npm y pnpm 11.25.0.
- PostgreSQL 17 y una instancia local accesible por `127.0.0.1`.
- Un directorio privado fuera del repositorio para configuración, contraseñas y fotos.
- Una base nueva sin objetos y un rol dedicado, propietario de esa base, sin privilegios de superusuario, creación de bases o roles, replicación ni bypass de RLS.

## Preparar PostgreSQL

Con una cuenta administradora de PostgreSQL, crea un rol y una base nuevos. Guarda el siguiente bloque en un archivo nuevo llamado `provision.sql`. Ejecútalo con `psql` como archivo y con detención ante el primer error. `\password` solicita la contraseña sin incluirla en el historial SQL.

```sql
\set ON_ERROR_STOP on
CREATE ROLE salvacell_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password salvacell_app
CREATE DATABASE salvacel OWNER salvacell_app TEMPLATE template0 ENCODING 'UTF8';
REVOKE CONNECT ON DATABASE salvacel FROM PUBLIC;
```

```powershell
psql -X --set=ON_ERROR_STOP=on --host=127.0.0.1 --port=55436 --username=postgres --dbname=postgres --file="C:\SalvaCellPrivate\provision.sql"
```

Sustituye el puerto, la cuenta administrativa y la ruta por los de esta instalación. La detención ante errores impide cambiar una contraseña o permisos si el rol o la base ya existían. Si falla la creación de la base, el rol recién creado puede permanecer y debe revisarse antes de reintentar. Cierra las demás conexiones a la base nueva antes de instalar.

## Preparar archivos privados

Crea el directorio de fotos fuera del repositorio y limita el acceso al usuario del servicio y al administrador del equipo. Guarda la contraseña del rol en un archivo privado mediante un gestor de secretos o un editor seguro. No la incluyas en comandos, variables de línea de comandos, Git ni capturas. En Windows restringe las ACL de los archivos y directorios privados. En Unix los archivos privados deben tener permisos exclusivos del propietario.

Prepara un JSON privado con estas siete claves. Sustituye las rutas y el puerto de ejemplo por los de tu instancia.

```json
{
  "PGHOST": "127.0.0.1",
  "PGPORT": "55436",
  "PGUSER": "salvacell_app",
  "PGDATABASE": "salvacel",
  "PGPASSWORD_FILE": "C:\\SalvaCellPrivate\\postgres-password",
  "SALVACEL_ALLOWED_PGPORT": "55436",
  "SALVACEL_PHOTO_STORAGE_DIR": "C:\\SalvaCellPrivate\\photos"
}
```

El archivo JSON, el archivo de contraseña y el directorio de fotos deben estar fuera del repositorio. El instalador requiere rutas absolutas. La contraseña del archivo debe coincidir con la asignada al rol.

## Instalar

Desde `backend`, instala las dependencias con el archivo de bloqueo y comprueba el destino. Los ejemplos usan PowerShell.

```powershell
npm ci
npm run test:installer
npm run install:empty -- --config "C:\SalvaCellPrivate\config.json" --confirm-database salvacel --check
```

Si la comprobación termina correctamente, ejecuta la instalación explícita.

```powershell
npm run install:empty -- --config "C:\SalvaCellPrivate\config.json" --confirm-database salvacel --initialize-empty --admin-username administrador --admin-name "Administrador"
```

La contraseña del primer administrador se solicita dos veces con entrada oculta. Para automatización, se puede proporcionar `--admin-password-file` con la ruta absoluta de un archivo privado externo. La contraseña debe tener al menos 12 caracteres. Retira ese archivo de aprovisionamiento según la política del equipo cuando ya no sea necesario.

El comando verifica los hashes de las migraciones, la identidad y los privilegios del rol, la ausencia de objetos y de otras conexiones. Aplica las migraciones, los catálogos y el primer administrador en una transacción. Si falla, revierte la transacción. Una segunda ejecución sobre la base instalada se rechaza. El comando no elimina bases ni implementa un modo de sobrescritura.

## Arranque

En una terminal de `backend`, apunta al JSON privado. El servidor de producción no ejecuta migraciones al arrancar.

```powershell
$env:SALVACEL_CONFIG_FILE = "C:\SalvaCellPrivate\config.json"
$env:SALVACEL_BACKEND_PORT = "4531"
node --import tsx scripts/server-production.ts
```

En `frontend`, instala y compila con la ruta del backend local habilitada.

```powershell
pnpm install --frozen-lockfile
$env:SALVACELL_ISOLATED_BACKEND = "1"
$env:SALVACELL_BACKEND_PORT = "4531"
pnpm build
pnpm start --hostname 127.0.0.1 --port 4530
```

Comprueba `/api/ready` y el acceso con el administrador creado. La configuración de proxy y HTTPS para acceso desde otros equipos debe revisarse por separado antes de exponer el servicio.

## Integraciones

La aplicación básica puede instalarse con una base vacía. Para recuperar OpenClaw, instala una versión compatible y consulta [su preparación](../openclaw/README.md) y [la configuración de ejemplo](../openclaw/salvacel.config.example.json). Configura localmente las credenciales del proveedor de modelos y vuelve a vincular WhatsApp si no conservas su sesión privada.

Antes de habilitar mensajería o agentes, configura las rutas privadas de tokens y los endpoints correspondientes en OpenClaw y el backend. El servidor de producción admite `OPENCLAW_GATEWAY_ADMIN_TOKEN_FILE`, `OPENCLAW_HOOK_TOKEN_FILE`, `SALVACEL_CUSTOMER_CHANNEL_SEND_TOKEN_FILE`, `SALVACEL_CUSTOMER_CHANNEL_INGRESS_TOKEN_FILE` y `SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE`. Ajusta también las URL, el identificador del agente y su espacio de trabajo. Algunas rutas predeterminadas del servidor corresponden a un equipo anterior, por lo que deben sustituirse en la configuración privada de despliegue.

Los modelos locales, impresoras y controladores se configuran según el equipo. No se incluyen sesiones, claves, fotos anteriores ni datos de producción en Git.
