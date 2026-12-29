# ADR-0001: Copia de migración local con servicios separados

**Estado:** Accepted  
**Fecha:** 2026-12-03

## Contexto
La interfaz ya migrada debe verificarse con una copia restaurada del taller, preservando la instalación original, sus datos, fotografías e integraciones. El propietario autorizó dos agentes con áreas exclusivas y reservó al agente principal la conexión final.

## Decisión
Separar frontend, backend y restauración en el proyecto nuevo. Usar PostgreSQL 17 compatible en un contenedor, volumen y red nuevos, y fotografías copiadas a almacenamiento distinto. Publicar únicamente en loopback. El frontend comunica sus rutas relativas /api mediante configuración de proxy del servidor; nunca recibe credenciales PostgreSQL.

Antes de conectar, verificar por configuración de Docker y por identidad consultada en PostgreSQL que se trata de la copia; verificar igualmente el montaje y contenido de las fotos. El backend debe denegar destinos originales y mantener desactivadas integraciones, envíos, impresión y tareas automáticas. No aplicar migraciones sin revisar sus efectos sobre la copia.

El respaldo lógico se toma sin detener el taller. Las fotografías se respaldan aparte; cualquier desfase temporal se registra expresamente. Los archivos con datos reales y credenciales nuevas de prueba permanecen en almacenamiento local privado fuera del repositorio.

## Alternativas consideradas
- Usar la base original: descartado por el riesgo de mutaciones y la instrucción explícita del propietario.
- Copiar el disco virtual Docker activo: descartado; no proporciona el respaldo lógico solicitado y está expresamente prohibido.
- Rehacer la interfaz: fuera del alcance; se conserva el frontend y su checkpoint.

## Consecuencias
- Permite verificar datos y contratos sin cambiar producción.
- Requiere almacenamiento adicional, comprobaciones de identidad y configuración de prueba propia.
- La copia de fotos sin pausa no garantiza el mismo instante que el snapshot PostgreSQL.
- Pasar a producción o conectar OpenClaw/WhatsApp requiere autorización posterior.

## Relaciones
- Origen: ADR-0010, 0011, 0020, 0034, 0035 y 0048 del proyecto original, consultados como referencia sin modificarlos.
