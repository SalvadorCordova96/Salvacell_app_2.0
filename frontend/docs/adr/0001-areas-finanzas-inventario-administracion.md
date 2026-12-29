# ADR-0001: Separar Finanzas, Inventario y Administración

**Estado:** Superseded by ADR-0002  
**Fecha:** 2026-12-03

## Contexto

El espacio financiero completo se abría desde Administración, mientras el resumen financiero ocupaba la ruta `summary`. El catálogo de accesorios compartía la pantalla de punto de venta. Esto mezclaba áreas con permisos y tareas diferentes y dificultaba encontrarlas.

## Decisión

Dar a Finanzas y al Inventario de accesorios entradas y componentes propios. La vista `finance` abre `FinanceWorkspace`; `inventory` abre el catálogo existente en modo `catalogOnly`. Administración conserva el acceso a sus datos y permisos. Mantener `summary`, `pos` y `admin` con sus rutas y comportamiento actuales.

## Alternativas consideradas

### Mantener Finanzas como pestaña de Administración

Se descartó porque mantiene mezclados el control financiero y las tareas administrativas.

### Reemplazar `summary` con Finanzas

Se descartó porque cambiaría el contenido y los permisos asociados a una ruta existente.

### Duplicar el catálogo en un componente nuevo

Se descartó porque duplicaría formularios y reglas de stock que ya usa Punto de venta. La entrada nueva reutiliza el catálogo existente.

## Consecuencias

### Positivas

- Cada área tiene una entrada reconocible y permisos propios.
- Se preservan las rutas existentes y se mantiene una sola implementación del catálogo.

### Negativas

- Inventario comparte la implementación del catálogo con POS hasta una posible extracción interna posterior.

### Neutrales

- No cambian API, persistencia ni reglas de negocio.

## Relaciones

- Supersedes:
- Superseded by: [ADR-0002](0002-finanzas-dentro-de-administracion.md)
- Related: [arc42 §5](../arc42.md#5-bloques-de-construccion)
