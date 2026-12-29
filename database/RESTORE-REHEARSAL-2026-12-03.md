# Salvacel database and restore rehearsal (2026-12-03)

## State and safeguards

The active PostgreSQL container and volume were only read. The standard app backup command was not used because it stops Salvacel and updates a settings row. No original credentials were read or copied. The active native app launcher is `node scripts/run-local.mjs dev`; that script defaults photos to `.wrangler/local-photos`. This is the configured default, not proof of the running process environment. Compose separately declares `salvacel-local_salvacel-photo-data` at `/var/lib/salvacel/photos`, preserved as a second candidate source.

## Private artifacts

Private directory: `C:\Users\Salva\Documents\Salvacell_Private_Backups\20261203-20261203-150525` (ACL restricted to current user, SYSTEM, Administrators).

- `salvacel.dump`: custom-format `pg_dump`; SHA-256 `77f50b929cd2b9822b76e9c870c8d34c4be3e56487ee3ba5909c765031e79ef0`; `pg_restore --list` succeeded.
- `table-counts.csv`: exact count comparison for all 78 public tables; 0 mismatches. No rows are included.
- `photos/docker-photo-volume.tar.gz` and `photos/native-wrangler-local-photos.tar.gz`: independently archived candidate photo sources; hashes and sizes are in private `manifest.json`.
- `photos/windows-export/`: local Windows copy of the isolated photo volume, with `.salvacell-restore-identity.json` marker. This is a copy, not a live mount; later writes by the backend to this directory will not enter the Docker volume.
- `restore.env`: NEW generated test password for container initialization. Keep private; never print its contents. The active original password was not accessed.
- `manifest.json`: timestamps, hashes, UUID marker, source descriptions and identifiers. Do not publish it if local paths or the UUID are considered sensitive.

The two photo sources were copied at separate times while the live app remained running; they are not claimed to share a transaction timestamp with the database dump. The active database reported zero rows in `repair_photos` and `financial_movement_evidence`, so reference-to-file validation is not applicable. No synthetic files were added to the original sources. The marker exists only in the new restored photo volume and its Windows export.

## Restore container

Container: `salvacel-restore-20261203`, PostgreSQL `17.6-bookworm`; database `salvacel_restore`; user `salvacel_restore`; restored volume `salvacel-restore-20261203-pg`; photo volume `salvacel-restore-20261203-photos`; loopback-only port `127.0.0.1:55433`.

The container is attached to a private internal network and a dedicated bridge used only for localhost port publication. `Test-NetConnection 127.0.0.1 -Port 55433` succeeded. Active system identifier: `7699378316317188135`; restored: `7715218017292140582`. Restored DB: 78 public tables, zero photo/evidence references. Volumes are new and separate from Salvacel's active volumes. No app/backend/frontend was connected.

For the principal to prepare the Windows backend config, use `restore.env` privately for test credentials or inspect the isolated container's runtime credential source through a secure local method. Do not put its value in chat. `PGPASSWORD_FILE` may point to a private file containing the new password. Set `SALVACEL_PHOTO_STORAGE_DIR` to the Windows `photos\windows-export` directory.

## Reproduction

`backup-readonly.mjs` creates a custom-format dump directly with `docker exec pg_dump`; it does not pause services. Example:

```powershell
node .\backup-readonly.mjs 'C:\Users\Salva\Documents\Salvacell_Private_Backups\<new-private-folder>'
```

The script validates the archive listing and emits its hash. For future photo snapshots, use read-only copies of both sources independently and record separate timestamps; do not imply a coordinated app/database/photo snapshot unless the app is stopped under an explicitly approved procedure.




## Reproducible restore and validation commands

The dump file LastWriteTime observed after completion is 2026-12-03T23:05:40.8703683Z; its command start time was not captured, so no exact dump interval is claimed. Photo archive file times are 23:08:02 UTC; each archive has one tar entry (`./`) and zero files. Exact per-table counts were queried at 23:09:53 UTC. These are separate observations; the live app stayed running, so the count report is not claimed to be a transactionally identical snapshot to the dump. Source and restore both reported only `plpgsql 1.0` as an extension. Exact table counts were compared after restore; all 78 matched and the private CSV contains table names and numbers only.

The following commands describe the actual isolated restore procedure. They use the private test credential file and never involve the original secret. The two networks and both volumes below are dedicated to this restore. The second network exists solely because Docker Desktop did not publish a port on an `--internal` network; it has only this container attached and the mapping is loopback-only.

```powershell
$private = 'C:\Users\Salva\Documents\Salvacell_Private_Backups\20261203-20261203-150525'
$dump = Join-Path $private 'salvacel.dump'
docker network create --internal salvacel-restore-20261203-net
docker network create salvacel-restore-20261203-loopback
docker volume create salvacel-restore-20261203-pg
docker volume create salvacel-restore-20261203-photos
docker run -d --name salvacel-restore-20261203 --network salvacel-restore-20261203-loopback `
  -p 127.0.0.1:55433:5432 --env-file (Join-Path $private 'restore.env') `
  -e POSTGRES_USER=salvacel_restore -e POSTGRES_DB=salvacel_restore `
  -v salvacel-restore-20261203-pg:/var/lib/postgresql/data `
  -v salvacel-restore-20261203-photos:/var/lib/salvacel/photos postgres:17.6-bookworm
docker network connect salvacel-restore-20261203-net salvacel-restore-20261203
docker cp $dump salvacel-restore-20261203:/tmp/salvacel.dump
docker exec salvacel-restore-20261203 pg_restore -U salvacel_restore -d salvacel_restore --no-owner --no-privileges /tmp/salvacel.dump
Test-NetConnection 127.0.0.1 -Port 55433
docker exec salvacel-restore-20261203 psql -X -A -t -U salvacel_restore -d salvacel_restore -c "SELECT system_identifier FROM pg_control_system();"
```

For the actual photo copy, candidate source archives were made independently: Docker volume `salvacel-local_salvacel-photo-data` mounted read-only into a one-shot `--network none` container; native `.wrangler/local-photos` archived directly from its configured default directory. The local candidate had no files. The new volume was populated from that empty native archive, then a UUID marker was written only into the new volume. A byte-for-byte marker copy was exported to `photos/windows-export/`; its SHA-256 matches the marker read inside the restore container. The private `manifest.json` lists archive hashes and marker hash. The principal may use the Windows export path as `SALVACEL_PHOTO_STORAGE_DIR`; it is a point-in-time copy, not a live mount.

Run the table comparison only while both containers remain available; it is safe/read-only and emits no data rows:

```powershell
$src='salvacel-postgres'; $dst='salvacel-restore-20261203'
$names=docker exec $src psql -X -A -t -U salvacel -d salvacel -c "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
foreach($name in $names){
  $left=(docker exec $src psql -X -A -t -U salvacel -d salvacel -c "SELECT count(*) FROM public.`"$name`"").Trim()
  $right=(docker exec $dst psql -X -A -t -U salvacel_restore -d salvacel_restore -c "SELECT count(*) FROM public.`"$name`"").Trim()
  [pscustomobject]@{table=$name;source_count=$left;restored_count=$right;match=($left -eq $right)}
}
```


Private manifest records the dump byte size and SHA-256, the observed dump LastWriteTime (not an asserted start/end interval), photo archive timestamps, and tar entry/file counts. Both candidate photo directories contained zero files at capture. The Docker photo archive contains only the root directory entry. 


