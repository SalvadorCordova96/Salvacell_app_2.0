# ADR-0003 Instalación explícita sobre una base vacía

**Estado:** Accepted

**Fecha:** 2026-12-29

## Contexto

El migrador de pruebas está limitado a una base sintética. La instalación nueva necesita aplicar el mismo esquema y sus catálogos sin incorporar datos anteriores. El primer administrador debe crearse de forma controlada.

## Decisión

Se incorpora un comando local de instalación que exige configuración privada, confirmación del nombre de base y un rol propietario dedicado. Solo acepta bases sin objetos de aplicación y sin otras conexiones. Las migraciones verificadas y el primer administrador se guardan en una única transacción. El arranque ordinario permanece separado del instalador.

## Alternativas consideradas

### Migrar al iniciar el servidor

Un inicio accidental podría escribir sobre una base existente. Se conserva el arranque sin migraciones automáticas.

### Reutilizar el modo sintético

Sus restricciones y credenciales están destinadas a pruebas. Se comparte el motor de migraciones y se mantiene la protección del modo sintético.

## Consecuencias

### Positivas

- Una instalación fallida revierte el esquema, el diario y el administrador.
- El comando rechaza bases existentes y no contiene operaciones de borrado.

### Negativas

- El operador debe preparar una base nueva y cerrar otras conexiones antes de instalar.
- Las actualizaciones de instalaciones existentes requieren un procedimiento independiente.

### Neutrales

- La configuración privada y las integraciones se preparan fuera del repositorio.

## Relaciones

- Related: ADR-0001
