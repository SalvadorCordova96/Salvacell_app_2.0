# ADR-0002: Agrupar Finanzas dentro de Administración para el acceso conjunto

**Estado:** Accepted  
**Fecha:** 2026-12-03

## Contexto

La navegación separada de Finanzas y Administración no reflejaba el menú operativo acordado. A la vez, algunos perfiles necesitan Finanzas sin permiso administrativo y guardaron el enlace anterior `?v=admin` para abrir esa área.

## Decisión

Las cuentas que pueden ver ambas áreas entran a Finanzas desde una pestaña dentro de Administración. La implementación de `FinanceWorkspace` sigue separada y usa sus permisos financieros actuales. Los perfiles que solo pueden ver Finanzas conservan una entrada propia bajo Cobros y control; el enlace heredado `?v=admin` se normaliza a `?v=finance` después de cargar permisos. Ninguna vista concede permisos a otra.

La configuración de vistas, grupos de escritorio, acceso rápido y orden principal móvil queda en `components/layout/navigation-config.ts`.

## Alternativas consideradas

### Mantener Finanzas como entrada independiente para todos

Se descarta porque duplica la entrada para cuentas con acceso conjunto y contradice el agrupamiento operativo solicitado.

### Incluir Finanzas solo como pestaña administrativa

Se descarta porque dejaría sin entrada a cuentas financieras que no tienen permiso `admin.manage`.

## Consecuencias

### Positivas

- La navegación muestra Finanzas dentro de Administración para quienes ya cuentan con ambos permisos.
- Las cuentas financieras de solo lectura mantienen su acceso y no ganan acceso administrativo ni de escritura.
- POS aparece una sola vez en escritorio y la barra móvil conserva un orden explícito.

### Negativas

- La ubicación visible de Finanzas depende de ambos permisos: pestaña en Administración o enlace independiente bajo Cobros y control.

### Neutrales

- Se preservan `?v=admin`, `?v=finance`, los componentes de Finanzas y los permisos existentes. No cambian API, persistencia ni reglas de negocio.

## Relaciones

- Supersedes: [ADR-0001](0001-areas-finanzas-inventario-administracion.md)
- Superseded by:
- Related: [arc42 §5](../arc42.md#5-bloques-de-construccion)
