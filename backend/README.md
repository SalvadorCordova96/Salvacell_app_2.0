# Backend Salvacell aislado

Para una instalación nueva de producción, consulta [Instalación desde cero](../docs/installation.md). El instalador inicial se ejecuta explícitamente y el servidor no migra al arrancar.

Implementación migrada del checkout original: reglas `http/`, autorización y auditoría, contratos `shared/`, fachadas `app/api/`, adaptador PostgreSQL `db/` y 40 migraciones SQL. Runtime Node/tsx independiente; no depende del frontend ni de node_modules originales.

## Arranque

Desde este directorio, instalar con `npm ci`. Establecer `SALVACEL_CONFIG_FILE` a un JSON privado explícito y ejecutar `npm start`. Escucha exclusivamente `127.0.0.1:4531`. El arranque no inicializa, migra, restaura ni siembra ninguna base.

Claves obligatorias del JSON: `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, `PGPASSWORD_FILE`, `SALVACEL_ALLOWED_PGPORT`, `SALVACEL_PHOTO_STORAGE_DIR`. Todos los valores son cadenas. `PGHOST` debe ser loopback IPv4; puerto y puerto permitido deben coincidir; 5432 y puertos operativos quedan prohibidos. La contraseña solo se lee de archivo. No se carga `.env` ni secretos del original.

Configuración sintética preparada: `work/synthetic/config.json`. Para conectar la restauración, el coordinador debe crear otro archivo con su puerto y ruta de fotos copiados y reiniciar únicamente este proceso. No ejecutar inicializadores sobre la restauración.

## Aislamiento

- Cookie `salvacell_migration_session`, distinta del taller original; CSRF conserva rechazo cross-site y acepta el origen explícito de frontend `http://127.0.0.1:4530`.
- Cada creación del pool valida el destino. `fetch` saliente y sockets TCP salvo el PostgreSQL configurado quedan bloqueados dentro del proceso.
- No se importa instrumentation original ni se inician workers, sincronizaciones, impresoras o agentes. Se eliminan variables heredadas de OpenClaw, LLM, ASR y agentes.
- Las rutas de assistant/agent y mutaciones customer-messaging requieren autenticación/permisos y después responden 503 NOT_CONFIGURED. No envían ni vinculan nada.
- Las lecturas de bandeja, eventos, reglas y configuración mantienen su contrato y autorización. Canal muestra `disconnected`, `unconfigured`, autoReplyBlocked=true sin consultar OpenClaw.
- La impresión del navegador y enlaces externos del frontend no están controlados por este backend; no fueron ejecutados.

## Contratos disponibles

| Función | Rutas |
|---|---|
| Vida y DB | `/api/health`, `/api/ready` |
| Sesión, usuarios y roles | `/api/auth`, `/api/auth/users` |
| Taller y mutaciones transaccionales | `/api/taller` |
| Inicio, órdenes y cobros | `/api/home-summary`, `/api/orders`, `/api/orders/:id`, `/api/orders/due-summary`, `/api/payments` |
| Clientes e historial | `/api/customers/search`, `/api/customers/:id/history` |
| Ventas y finanzas | `/api/sales/:id`, `/api/finance`, `/api/finance/movements/:movementId/evidence` |
| Administración y borradores | `/api/admin/database`, `/api/drafts` |
| Fotos privadas | `/api/photos`, `/api/photos/staff-session`, `/api/photos/upload`, `/api/photos/:id` |
| Mensajería consultable | GET de conversations, messages, events, configuration, rules, channel/status |

Todas las fachadas originales están copiadas; las rutas dinámicas esperan params asíncronos, preservados por el adaptador HTTP. La interfaz necesita proxy `/api` hacia 4531. No se modificó ningún archivo frontend.

## Verificación y base desechable

`npm run db:synthetic` crea solo un contenedor nuevo `salvacell-backend-synthetic`, red exclusiva `salvacell-backend-synthetic-net`, almacenamiento tmpfs y publicación `127.0.0.1:55432`. Rechaza recrear una configuración existente. Las migraciones requieren bandera explícita y solo admiten la base sintética exacta. Su contenido se pierde al detener el contenedor; jamás usarlo para trabajo real.

`npm run verify` exige la configuración sintética y cubre 36 comprobaciones: vida/readiness; login y cookie separada; lecturas; rechazo anónimo y rol lector; CSRF; creación y reintento de orden; cobro idempotente verificado directamente; borrador; subida y descarga exacta de PNG sintético; mensajería consultable y acciones bloqueadas; rechazo previo de destino 5432. Resultado privado `work/verification.json`. `npm run typecheck` valida todos los módulos migrados.

`work/migration-manifest.json` contiene hashes SHA256 de las 40 migraciones sin modificarlas, para comparar con el journal de la copia antes de conectarla.

Para una cuenta de validación nueva en una copia aislada: configurar su JSON y `SALVACEL_CREATE_MIGRATION_ACCOUNT=yes`, ejecutar `node scripts/create-migration-account.mjs`. Crea usuario aleatorio separado y guarda credenciales solo en `work/migration-account.json`; no modifica usuarios existentes. El coordinador decide su uso y eliminación. La cuenta fija E2E solo pertenece a la base sintética.

Limitaciones: no se ejecutó E2E del frontend en esta subtarea. Mutaciones de mensajería, voz y agentes están desactivadas deliberadamente; no se habilitarán automáticamente con configuración heredada. Las verificaciones sintéticas no prueban la integridad de los datos restaurados.

Guardas verificadas además con `node node_modules/tsx/dist/cli.mjs scripts/verify-egress.ts`: fetch y cinco destinos TCP prohibidos rechazados síncronamente antes de I/O; no se conectó al taller activo ni a la restauración.
