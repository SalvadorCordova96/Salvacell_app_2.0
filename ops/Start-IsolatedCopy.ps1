param(
  [switch]$Build,
  [switch]$RestartBackend,
  [string]$PrivateDirectory = 'C:\Users\Salva\Documents\Salvacell_Private_Backups\20261203-20261203-150525'
)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$backend = Join-Path $project 'backend'
$frontend = Join-Path $project 'frontend'
$backendEntry = Join-Path $backend 'scripts\server.ts'
$env:SALVACEL_CONFIG_FILE = Join-Path $PrivateDirectory 'migration-config.json'
$env:SALVACELL_RESTORE_PROOF = Join-Path $PrivateDirectory 'isolation-proof.json'
$env:SALVACEL_BACKEND_PORT = '4531'
$env:SALVACELL_BACKEND_PORT = '4531'
$restoreProof = Get-Content -Raw -LiteralPath $env:SALVACELL_RESTORE_PROOF | ConvertFrom-Json
if ($restoreProof.container -ne 'salvacel-restore-20261203') { throw 'Unexpected restore container name.' }
$restoreContainer = (docker inspect $restoreProof.container | ConvertFrom-Json)[0]
if ($LASTEXITCODE -ne 0 -or $restoreContainer.Id -ne $restoreProof.containerId) { throw 'Restore container identity mismatch.' }
if (-not $restoreContainer.State.Running) {
  docker start $restoreProof.container | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start isolated PostgreSQL.' }
  for ($attempt = 0; $attempt -lt 20; $attempt++) {
    docker exec $restoreProof.container pg_isready -U salvacel_restore -d salvacel_restore *> $null
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep -Milliseconds 500
  }
}
& node (Join-Path $PSScriptRoot 'verify-copy.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Isolation or migrations not verified; startup stopped.' }
$existingBackend = Get-NetTCPConnection -State Listen -LocalPort 4531 -ErrorAction SilentlyContinue
if ($existingBackend) {
  $backendProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($existingBackend.OwningProcess)"
  if (-not $backendProcess.CommandLine.Contains($backendEntry)) { throw 'Port 4531 belongs to a process not launched by this script; refusing to stop it.' }
  if ($RestartBackend) { Stop-Process -Id $existingBackend.OwningProcess; Start-Sleep -Milliseconds 500; $existingBackend = $null }
}
if (-not $existingBackend) {
  $tsxEntry = Join-Path $backend 'node_modules\tsx\dist\cli.mjs'
  Start-Process -FilePath (Get-Command node).Source -ArgumentList @('"' + $tsxEntry + '"','"' + $backendEntry + '"') -WorkingDirectory $backend -WindowStyle Hidden -RedirectStandardOutput (Join-Path $PrivateDirectory 'backend.stdout.log') -RedirectStandardError (Join-Path $PrivateDirectory 'backend.stderr.log') | Out-Null
}
$env:SALVACELL_ISOLATED_BACKEND = '1'
$env:SALVACELL_TECASSISTANT_VOICE = '0'
if (Test-Path -LiteralPath (Join-Path $frontend '.next-respaldo-manual-release\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-respaldo-manual-release'
  $env:SALVACELL_RECEPTION_PRINT = '1'
  $env:SALVACELL_TECASSISTANT_VOICE = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-aviso-whatsapp-release\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-aviso-whatsapp-release'
  $env:SALVACELL_RECEPTION_PRINT = '1'
  $env:SALVACELL_TECASSISTANT_VOICE = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-voz-recepcion-release\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-voz-recepcion-release'
  $env:SALVACELL_RECEPTION_PRINT = '1'
  $env:SALVACELL_TECASSISTANT_VOICE = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-ticket-compartido\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-ticket-compartido'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-logo-mono\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-logo-mono'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-ticket-nitidez\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-ticket-nitidez'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-encabezado-salvacell\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-encabezado-salvacell'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-acciones-nueva-orden-release\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-acciones-nueva-orden-release'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-tickets-cliente-local\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-tickets-cliente-local'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-ticket-formato-release\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-ticket-formato-release'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-ticket-grid-release\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-ticket-grid-release'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} elseif (Test-Path -LiteralPath (Join-Path $frontend '.next-recepcion-print-release\BUILD_ID')) {
  $env:SALVACEL_NEXT_DIST_DIR = '.next-recepcion-print-release'
  $env:SALVACELL_RECEPTION_PRINT = '1'
} else {
  $env:SALVACELL_RECEPTION_PRINT = '0'
  $env:SALVACEL_NEXT_DIST_DIR = if (Test-Path -LiteralPath (Join-Path $frontend '.next-responsiva-release\BUILD_ID')) { '.next-responsiva-release' } else { '.next-current' }
}
$env:NEXT_TELEMETRY_DISABLED = '1'
$nextEntry = Join-Path $frontend 'node_modules\next\dist\bin\next'
if ($Build) {
  Push-Location $frontend
  try { & node $nextEntry build; if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' } }
  finally { Pop-Location }
}
$existingFrontend = Get-NetTCPConnection -State Listen -LocalPort 4530 -ErrorAction SilentlyContinue
if ($existingFrontend) {
  $frontendProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($existingFrontend.OwningProcess)"
  if (-not $frontendProcess.CommandLine.Contains($nextEntry)) { throw 'Port 4530 belongs to another process.' }
} else {
  if (-not (Test-Path -LiteralPath (Join-Path $frontend (Join-Path $env:SALVACEL_NEXT_DIST_DIR 'BUILD_ID')))) { throw 'Build missing. Run again with -Build.' }
  Start-Process -FilePath (Get-Command node).Source -ArgumentList @('"' + $nextEntry + '"','start','--hostname','127.0.0.1','--port','4530') -WorkingDirectory $frontend -WindowStyle Hidden -RedirectStandardOutput (Join-Path $PrivateDirectory 'frontend.stdout.log') -RedirectStandardError (Join-Path $PrivateDirectory 'frontend.stderr.log') | Out-Null
}
Write-Output 'Isolated copy: http://127.0.0.1:4530 ; backend: http://127.0.0.1:4531'
