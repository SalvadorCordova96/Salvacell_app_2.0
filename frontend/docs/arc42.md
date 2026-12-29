# Salvacel frontend — arquitectura (extracto arc42)

## 5. Bloques de construcción

- **Finanzas (`modules/finance`)**: componente separado para paneles, saldos, movimientos, abonos, compromisos, análisis y ajustes. Cuentas con permisos de Administración y Finanzas la abren en una pestaña dentro de `AdminWorkspace`; perfiles solo financieros conservan la vista `finance` y su entrada independiente. La ruta `summary` conserva el resumen previo.
- **Inventario (`modules/inventory`)**: entrada `inventory` para catálogo, búsqueda, precios, existencias y ajustes. Reutiliza el catálogo de `modules/pos` en modo `catalogOnly` y requiere `admin.manage`.
- **Punto de venta (`modules/pos`)**: ventas y tickets en la ruta `pos`; conserva el flujo de venta de accesorios.
- **Administración (`modules/admin`)**: gestión de datos del taller en una pestaña y acceso a `FinanceWorkspace` en otra cuando la cuenta ya tiene ambos permisos. No concede permisos financieros ni administrativos adicionales.
- **Navegación (`components/layout`)**: `navigation-config.ts` mantiene títulos, grupos de escritorio, acceso rápido y orden móvil en una sola configuración; la ruta heredada `admin` se normaliza según los permisos cargados.

Las áreas se comunican mediante props y el contrato de mutaciones existente. Esta separación no introduce endpoints, persistencia ni conexión a una API real.

Decisión relacionada: [ADR-0002](adr/0002-finanzas-dentro-de-administracion.md), que reemplaza [ADR-0001](adr/0001-areas-finanzas-inventario-administracion.md).
