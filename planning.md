# Migración de Salvacel por bloques — Estado y Bitácora

## Bloque UX de operación — implementación incremental en curso

### En discusión
- Antes de reordenar menús, revisar juntos un boceto para **Inicio**, **Detalle de Orden** y **Seguimiento de refacciones**. Este boceto describe jerarquía y navegación; no autoriza cambios amplios ni fija todavía el comportamiento de las acciones.
- **Inicio**: búsqueda visible por folio; una lista de órdenes con estado, siguiente paso y saldo en la parte superior de cada tarjeta; accesos de trabajo frecuentes debajo. Evitar barras fijas que tapen datos.
- **Detalle de Orden**: folio, estado, cliente, saldo y siguiente paso en el encabezado; debajo, secciones de proceso, cobros, refacciones e historial. Acciones deshabilitadas deben explicar qué falta para habilitarlas.
- **Seguimiento de refacciones**: lista de solicitudes vinculada a folio y pieza; estado, cotización y próximo paso visibles. Propuesta por validar: al elegir una cotización, presentar claramente si se crea un pedido visible en **Compras → Pedidos y recepciones** y cómo se confirma la recepción.
- Estados cortos y explícitos después de guardar cobros o comprobantes, con saldo actualizado en pantalla y sin recarga, para evitar que se repita una captura ya persistida.

### Confirmadas
- Los casos reportados como observados por Skydive son evidencia para reproducir; no se consideran causas raíz confirmadas.
- Distinguir y reproducir por separado: (1) aviso de borrador «Este borrador cambió desde otra pestaña» sin otra pestaña abierta y (2) pérdida de proceso/precio al recuperar el borrador. Las órdenes sí quedaron guardadas.
- Comparar las dos rutas de deuda: saldo ficticio de $900 que volvió con $0 y sin abono, frente a saldo escrito manualmente de $600 que persistió y quedó en $400 tras abonar $200. No atribuir la diferencia al autollenado antes de aislarla.
- En comprobantes, ingreso de $1,000 y gasto de $100 se guardaron una vez sin adjunto. El aviso fue ambiguo y el saldo no se actualizó hasta pulsar «Actualizar»; el objetivo es una confirmación inequívoca y saldo inmediato para prevenir duplicados.
- En refacciones: «Esperando refacción» no creó una pieza concreta; la solicitud se halló en Avisos y la cotización quedó detrás del panel. Elegir cotización pasó la pieza a «Solicitada» y la quitó de Pendientes, sin pedido visible en Compras. Marcar «Disponible» no registró recepción ni avanzó la orden. Compras sí cuenta con «Pedidos y recepciones»; falta verificar el resultado esperado y la conexión entre pasos.
- Recorridos aprobados como correctos y que deben protegerse con pruebas al tocar áreas relacionadas: cobro mixto ($150 accesorio + $500 orden; $650 cobrados, $50 de cambio sobre $700), inventario actualizado y saldo liquidado; presupuesto de $750 convertido en orden conservando $250 pagados y $500 de adeudo. No repetir manualmente esos recorridos como parte de la exploración.
- Causa del saldo inicial de deuda que se veía autollenado pero se guardaba en cero: confirmada en el contrato UI/API. La UI mostraba el importe original cuando `initialBalance` seguía vacío, y el backend interpretaba vacío como $0. Se corrigió la sincronización del campo y el fallback del backend; una regresión aislada en `backend/scripts/verify-debt-initial-balance.mjs` cubre saldo predeterminado, saldo manual y cero explícito.
- Comprobantes: el endpoint ya persistía el ingreso/gasto, pero el mensaje era genérico y el refresco fallido no se distinguía. La confirmación ahora informa si se guardó y si se actualizaron los saldos; si el refresco falla, indica que no se repita la captura.
- Refacciones: se aclaró en la interfaz que `Solicitada` / `Disponible` son estados internos de la pieza y no crean por sí solos un pedido ni registran una recepción. Al elegir una cotización ahora se aclara que el pedido todavía no aparece en Compras.
- Inicio/Orden: Inicio ahora ofrece búsqueda por folio que abre Órdenes con el término aplicado; el detalle muestra más arriba el estado y el saldo. No se cambió navegación ni lógica de cobro.
- Borradores: el texto de conflicto ya no atribuye el cambio a otra pestaña. Se corrigió una carrera en que abortar un POST podía dejar una revisión local obsoleta; las escrituras ahora se serializan y se versionan por ID. Al cerrar el formulario se encola el último contenido (el normal sigue esperando 700 ms); al descartar se espera a la cola. Proceso/precio continúan en las estructuras de orden rápida y recepción; su pérdida en el borrador histórico de Skydive no se reprodujo ni se confirmó.

### Ideas sueltas
- Verificar antes de clasificar como fallos: etiquetas duplicadas de Galaxy A54 con un solo modelo en catálogo; orden entregada visible en «Todas» pero no en «Terminadas»; permisos aparentemente contradictorios para Técnico (rol no probado); firma que sale de la primera hoja en horizontal (impresión térmica no verificada).

### Preguntas abiertas
- ¿Qué debe ocurrir funcionalmente al elegir una cotización de refacción: crear pedido en Compras de inmediato, solicitar confirmación u otro paso? ¿Qué estado y evidencia deben aparecer al recibirla como «Disponible»?
- ¿Qué condición debe habilitar o deshabilitar cada acción relevante en detalle de orden y seguimiento, y qué explicación debe mostrar al usuario?
- ¿Qué payload persistido tuvo el borrador histórico de Skydive cuando perdió proceso/precio? La estructura y restauración actuales conservan esos campos si están en el payload; hace falta evidencia de ese registro histórico para explicar aquella pérdida.
- ¿Qué significa «actualización inmediata» para comprobantes y saldo en la experiencia: confirmación de guardado, actualización de resumen, movimiento de cuenta u otro indicador visible?

### Recordatorios
- La implementación incremental está autorizada. Mantener los menús actuales; no iniciar una reorganización amplia adicional sin revisar el impacto con el usuario.
- No registrar como causa raíz ninguna hipótesis de Skydive hasta reproducirla y compararla.
- Borradores: la carrera de revisión y el cierre antes de acabar el debounce tienen mitigaciones de código; el caso histórico exacto y la reproducción con payload de dos equipos siguen pendientes de evidencia aislada.
- Mantener como regresiones los dos recorridos de cobro ya aprobados; no volver a ejecutarlos manualmente en esta fase de diseño.

## Último paso verificado
- **Bloque 1 (PostgreSQL independiente)**: **COMPLETADO y verificado** (sin cortar producción ni apagar `salvacel-postgres:5432`).
  - Instancia independiente: `salvacell-pg-standalone` (`postgres:17.6-bookworm`, `127.0.0.1:55435->5432/tcp`), volumen `salvacell-pg-standalone-data`, red `salvacell-pg-standalone-net`, credenciales separadas en `C:\Users\Salva\Documents\Salvacell_Private_Backups\standalone-pg-20261203-213513\`.
  - Respaldo lógico verificado: `salvacel-20261204053514.dump` (SHA-256 `48f7432c7add05aec20de0a50dc243f64839a97f9a03087649c69d42585adad4`, `pg_restore --list passed`).
  - Identidades distintas: activo `7699378316317188135` vs independiente `7715318276333207590`; `78/78` tablas coincidentes; `plpgsql:1.0`; `0` fotos en disco/BD.
  - Validación de solo lectura en backend temporal `127.0.0.1:4535`: `health=ok`, `ready=true`, `setupRequired=false` (cero escrituras de prueba en `salvacell-pg-standalone`).
  - Runbook de corte/rollback/retiro: `database/CUTOVER-RUNBOOK.md`.
- **Bloque 2 (Cobros y tickets)**: **COMPLETADO y verificado** en copia de prueba aislada (`127.0.0.1:4530` -> `4536` -> `salvacel-restore-20261203:55433`).
  - Causa raíz cobros: `frontend/modules/pos/payments.tsx` no incluía `data` en las dependencias de los 3 `useEffect` (`dueSummary`, `duePage`, `paymentPage`), por lo que los listados no se volvían a consultar tras guardar un pago hasta recargar la página. Corregido.
  - Causa raíz tickets: `frontend/app/globals.css` en `@media print` no ocultaba `CustomerMessagingDock` ni `OperatorChat` (hermanos de `.print-host` en `.app-shell`), y `html` quedaba fijo en `58mm` con `.print-host` en `position: absolute`. Corregido con `body:has(.print-host #print-ticket) .app-shell > :not(.print-host) { display: none !important }` y ancho/padding `box-sizing: border-box` a `54mm`/`76mm`.
  - Pruebas repetibles:
    - `node C:\Users\Salva\Desktop\Salvacell_App\ops\verify-block2-cobros-tickets.mjs` -> PASS (permisos, orden `$1,300 -> $650 -> $0`, folios, sin duplicar movimientos al reimprimir, liquidación en 1 pago, venta de accesorio).
    - `node C:\Users\Salva\Desktop\Salvacell_App\ops\verify-block2-ui-print.mjs` -> PASS (UI Cobros actualiza `$650` sin recargar; `@media print` 58mm y 80mm con Mensajes abierto y cerrado: `left: 0`, único hijo visible `.print-host`).
- **Bloque 3 (WhatsApp / OpenClaw local)**:
  - Causa raíz 404: `OpenClaw 2026.12.1 (6a27c35)` no expone `/api/v1/admin/rpc` de forma nativa; el plugin `salvacel-customer-channel-bridge` solo registraba `bridge-status`, `customer-send` y `model-admin`, y faltaba `config.sendTokenFile` en `openclaw.json`.
  - Corrección aplicada: ruta `POST /api/v1/admin/rpc` registrada en `openclaw/state/extensions/salvacel-customer-channel-bridge/index.js` con `auth: "gateway"` y lista blanca estricta de los 4 métodos (`channels.status`, `web.login.start`, `web.login.wait`, `channels.logout`); `sendTokenFile`, `ingressTokenFile` y `blockAutoReply: true` configurados en `openclaw/state/openclaw.json`.
  - Prueba simulada de QR: `ops/verify-block3-whatsapp-sim.mjs` -> PASS (`disconnected`, `autoReplyBlocked: true`, QR simulado generado/rotado/expirado sin cuentas reales).
  - Verificación real de `Consultar estado`: `ops/verify-block3-openclaw-status.mjs` -> **PASS** (`bridgeStatus200: true`, `outboundBridgeOnly: true`, `unauthBlocked401: true`, `disallowedMethodBlocked403: true`, `channelState: "disconnected"`, `autoReplyBlocked: true`). Flujo listo para generar el QR real solo cuando el usuario lo autorice.

## Archivos cambiados
- `backend/scripts/server.ts` (soporte `SALVACEL_BACKEND_PORT`)
- `database/CUTOVER-RUNBOOK.md` (runbook de corte, rollback y retiro seguro)
- `frontend/modules/pos/payments.tsx` (re-consulta inmediata al cambiar `data`)
- `frontend/app/globals.css` (`@media print` aislado a `#print-ticket` sin Mensajes ni corte izquierdo en 58/80mm)
- `frontend/next.config.ts` (soporte `SALVACELL_BACKEND_PORT` para pruebas aisladas)
- `openclaw/state/extensions/salvacel-customer-channel-bridge/index.js` (ruta `POST /api/v1/admin/rpc` con auth gateway y lista blanca)
- `openclaw/state/openclaw.json` (`config` del plugin `salvacel-customer-channel-bridge`)
- `ops/verify-block2-cobros-tickets.mjs`, `ops/verify-block2-ui-print.mjs`, `ops/verify-block3-whatsapp-sim.mjs`, `ops/verify-block3-openclaw-status.mjs`

## Siguiente paso exacto
1. Ejecutar `ops/verify-block3-openclaw-status.mjs` cuando `127.0.0.1:18789` termine de arrancar.
2. Esperar confirmación del usuario para: (a) ventana de corte a `salvacell-pg-standalone:55435` y (b) generación/escaneo del QR real de WhatsApp.

## Confirmadas — ejecución local verificada el 2026-12-05
- Copia disponible en http://127.0.0.1:4530; backend 4531 y restauración 55433. Arranque: ops/Start-IsolatedCopy.ps1; build frontend actual .next-current.
- Principal verificó Docker/identidad PostgreSQL y marcador de fotos antes de conectar; 40 migraciones coinciden, ninguna pendiente.
- Login admin y lector, permisos, órdenes existentes, orden ficticia 100 MXN, abono 25 MXN, saldo 75 MXN, PNG con hash exacto y persistencia tras reinicio del backend comprobados.
- Canal desconectado, worker desactivado, sin llamadas externas ni impresiones durante pruebas. No se realizó corte a 55435 ni producción.

## Recordatorios — copia de validación
- photos/windows-export es almacenamiento local de prueba; sus nuevas cargas no se sincronizan automáticamente al volumen Docker de fotos.
- Respaldos/credenciales quedan fuera del repositorio en carpeta privada. La URL 4530 contiene copia del 3/12 más datos ficticios, no datos actuales sincronizados del taller.
