# Integración de mensajería de clientes

## En discusión
- Ninguna decisión de interfaz pendiente. Se conserva la navegación existente y no se rediseñan otros módulos.

## Confirmadas
- `app/page.tsx` carga `components/layout/workshop-page.tsx`, que monta una sola `CustomerMessagingDock` cuando la sesión tiene `messaging.read`. El dock conserva contador, expansión/contracción y acciones para abrir cliente, orden y configuración. Su clave es estable y distinta de la de Asistente.
- `SettingsWorkspace` expone “Atención por WhatsApp” mediante permisos existentes. Los módulos de bandeja y configuración/modelos, incluidos sus dos `api-client.ts`, permanecen separados. Sus 13 archivos coincidían byte por byte con los de referencia; no fue necesario copiarlos ni sustituir contratos.
- Se corrigieron los dos imports residuales `@/frontend/modules/customer-messaging/...` en `modules/settings/settings-workspace.tsx` a `@/modules/customer-messaging/...`.
- El contrato de bandeja conserva conversaciones, mensajes y sincronización incremental por `/api/customer-messaging/events?cursor=...`; acciones de conversación requieren `messaging.send`. Configuración separa preferencias personales de cambios de agente/modelos/publicación con permisos de lectura, enseñanza y configuración. No se modificaron rutas ni el mecanismo de actualización.
- Ajustes visuales: la capa móvil de la bandeja supera los avisos; en escritorio los flotantes se mueven al espacio anterior al dock. En móvil se separaron el botón de mensajes y Asistente, dejando también espacio sobre Nueva orden y navegación.
- Navegador con API interceptada y datos ficticios: mensaje entrante visible, contador `2`, filtros y búsqueda, perfil del cliente y orden autorizada, respuesta simulada aceptada y borrador persistido al cerrar/reabrir. La prueba de respuesta usa `operator_manual`, conforme al contrato.
- Configuración validada con estado y QR ficticios `DEMO / NO SCAN`; el mock marca que ninguna cuenta se vinculó. Se revisaron instrucciones/versiones, reglas y panel de modelos; el sondeo de modelo fue interceptado. No hubo solicitudes HTTPS externas.
- Permisos en UI: admin ve bandeja y configuración con acciones disponibles; lectura ve ambas áreas, pero no puede enviar ni editar/publicar; sin `messaging.read` no se monta la bandeja ni aparece la pestaña. El contrato original permite guardar preferencias personales con permiso de lectura; esa excepción no se ejercitó.
- Medidas finales: en escritorio el dock ocupa x=1025–1425 y los flotantes terminan en x=1013; en móvil los botones no se cruzan entre sí ni con la navegación inferior. Consola: cero errores/advertencias y sin aviso por clave React duplicada.
- `pnpm typecheck` y `pnpm build` terminaron correctamente.
- Capturas en `_checkpoints/customer-messaging-evidence-20261203/`: bandeja y configuración con QR de desarrollo en escritorio y móvil. Punto de regreso final de esta tanda: `_checkpoints/customer-messaging-closeout-verified-20261203.zip`. Se conserva `_checkpoints/customer-messaging-integration-before-20261203.zip` (189 archivos; SHA-256 `0189FD5F3BCF11449BA6160135AB03779398C7786C309C994B22043C0A5182B1`).

## Ideas sueltas
- El árbol de navegación recibido sirve como referencia de aceptación; no implica cambios del menú.

## Preguntas abiertas
- La copia no tiene servicio real de mensajería conectado. Eventos del backend, identidad/permisos aplicados en servidor, estado y vinculación real de WhatsApp, persistencia de configuración, publicación/sincronización del runtime OpenClaw y entrega real de mensajes requieren validación con los servicios correspondientes.
- La prueba visual confirma la interfaz con mocks, no la respuesta real del gateway ni del taller.

## Recordatorios
- Detenerse tras el reporte para revisión de Úran.
- Detenerse después del reporte para revisión de Úran.
- Ejecutar `play-completion-sound` al terminar esta tarea.
