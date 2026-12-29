# Memoria temporal del backend

## En discusión
- Ninguna ampliación funcional; migración conservadora del contrato HTTP existente.

## Confirmadas
- Código copiado del checkout original sin secretos ni datos privados.
- Runtime Node independiente, sin migraciones automáticas y con cookie salvacell_migration_session.
- API 127.0.0.1:4531; base sintética separada, puerto 55432; integraciones bloqueadas.

## Ideas sueltas
- Separar gradualmente las fachadas app/api del formato histórico de rutas.

## Preguntas abiertas
- Principal verificará la conexión final con la copia restaurada y la proxy del frontend.

## Recordatorios
- No acceder al PostgreSQL operativo 5432 ni iniciar workers.
