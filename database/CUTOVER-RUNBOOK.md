# Runbook de corte a PostgreSQL independiente (`salvacell-pg-standalone`)

## Instancia independiente preparada (sin escrituras de prueba)
- **Contenedor**: `salvacell-pg-standalone` (`postgres:17.6-bookworm`, `--restart unless-stopped`)
- **Puerto**: `127.0.0.1:55435->5432/tcp` (solo loopback)
- **Volumen persistente**: `salvacell-pg-standalone-data`
- **Red dedicada**: `salvacell-pg-standalone-net`
- **Base / usuario**: `salvacel` / `salvacell_app` (credenciales privadas en `C:\Users\Salva\Documents\Salvacell_Private_Backups\standalone-pg-20261203-213513\pg-password`)
- **Identidad verificada**:
  - Activo (`salvacel-postgres`, `5432`): `system_identifier = 7699378316317188135`
  - Independiente (`salvacell-pg-standalone`, `55435`): `system_identifier = 7715318276333207590`
  - Esquema y datos: `78/78` tablas coincidentes, extensión `plpgsql 1.0`, `0` fotos en disco/BD al momento del corte de ensayo.

---

## 1. Ventana de corte (solo ejecutar cuando el usuario la autorice)

### Paso 1.1 — Pausar escrituras del taller
Detener únicamente el backend de Windows (`4531`) para evitar nuevas escrituras sobre `salvacel-postgres` (`5432`):
```powershell
Get-NetTCPConnection -LocalPort 4531 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

### Paso 1.2 — Tomar respaldo lógico final y verificarlo
```powershell
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
$finalDir = "C:\Users\Salva\Documents\Salvacell_Private_Backups\final-cutover-$ts"
New-Item -ItemType Directory -Path $finalDir -Force | Out-Null
node 'C:\Users\Salva\Desktop\Salvacell_App\database\backup-readonly.mjs' $finalDir
```
*(Si existen fotos nuevas en `C:\Users\Salva\Desktop\Salvacell_App\data\photos`, respaldar la carpeta aparte con fecha y SHA-256 antes de continuar).*

### Paso 1.3 — Restaurar el respaldo final limpio en `salvacell-pg-standalone`
```powershell
$dump = (Get-ChildItem $finalDir -Filter '*.dump' | Select-Object -First 1).FullName
docker exec salvacell-pg-standalone psql -U salvacell_app -d postgres -c "DROP DATABASE IF EXISTS salvacel WITH (FORCE); CREATE DATABASE salvacel OWNER salvacell_app;"
docker cp $dump salvacell-pg-standalone:/tmp/final.dump
docker exec salvacell-pg-standalone pg_restore -U salvacell_app -d salvacel --no-owner --no-privileges /tmp/final.dump
docker exec salvacell-pg-standalone rm -f /tmp/final.dump
```

### Paso 1.4 — Conectar el backend de Windows a `salvacell-pg-standalone` (`55435`)
Respaldar el `production-config.json` anterior y copiar `standalone-config.json` como nuevo `production-config.json`:
```powershell
Copy-Item 'C:\Users\Salva\Documents\Salvacell_Private_Backups\production-config.json' 'C:\Users\Salva\Documents\Salvacell_Private_Backups\production-config.pre-55435.bak.json' -Force
Copy-Item 'C:\Users\Salva\Documents\Salvacell_Private_Backups\standalone-pg-20261203-213513\standalone-config.json' 'C:\Users\Salva\Documents\Salvacell_Private_Backups\production-config.json' -Force
```
Relanzar el backend de producción en `4531`:
```powershell
cd C:\Users\Salva\Desktop\Salvacell_App\backend
$env:SALVACEL_CONFIG_FILE = 'C:\Users\Salva\Documents\Salvacell_Private_Backups\production-config.json'
node node_modules/tsx/dist/cli.mjs scripts/server-production.ts
```

### Paso 1.5 — Verificar lectura y escritura
1. Comprobar `http://127.0.0.1:8787/api/ready` (`database: available`).
2. Iniciar sesión en `http://127.0.0.1:8787`, verificar órdenes existentes, crear/actualizar un registro de prueba controlado (o primera operación real) y confirmar que aparece en `salvacell-pg-standalone` (`55435`) y NO en `salvacel-postgres` (`5432`).

---

## 2. Plan de vuelta atrás (rollback sin perder escrituras)
Si después del corte se detecta algún problema:
1. Detener el backend de Windows (`4531`) para pausar escrituras.
2. Si ya hubo escrituras nuevas en `salvacell-pg-standalone` (`55435`), tomar un dump inmediato de `salvacell-pg-standalone` antes de volver atrás:
   ```powershell
   docker exec salvacell-pg-standalone pg_dump -U salvacell_app -d salvacel -Fc > "C:\Users\Salva\Documents\Salvacell_Private_Backups\rollback-from-standalone-$(Get-Date -Format 'yyyyMMdd-HHmmss').dump"
   ```
   *(Y restaurarlo en `salvacel-postgres` si se requiere conservar esas escrituras en `5432`).*
3. Restaurar `production-config.pre-55435.bak.json` sobre `production-config.json` y relanzar el backend en `4531`.

---

## 3. Retiro posterior (solo tras aprobar y verificar producción)
1. Apagar (sin borrar volúmenes) el contenedor viejo para que siga siendo recuperable:
   ```powershell
   docker stop salvacel-postgres
   ```
2. Retirar **únicamente** los dos contenedores temporales de migración cuando ya no hagan falta (sin borrar volúmenes ni respaldos, sin `docker system prune`):
   ```powershell
   docker rm salvacel-restore-20261203 salvacell-backend-synthetic
   ```
