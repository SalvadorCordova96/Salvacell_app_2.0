# Arquitectura de la copia de migración

## 3. Contexto y límites
La instalación original es una fuente de lectura para código y respaldo lógico. OpenClaw y WhatsApp reales quedan fuera de la copia. No existe exposición a LAN/Internet.

## 5. Módulos
- frontend: interfaz existente, propiedad del usuario; ajuste limitado al proxy local de API.
- backend: runtime HTTP, sesiones, permisos y reglas de negocio migradas por el agente de backend.
- database: scripts de respaldo, restauración y verificación; contenedor y volúmenes de prueba separados.
- ops: conexión y comprobaciones finales realizadas por el agente principal.

## 6. Comunicación en ejecución
Navegador → frontend loopback → /api por proxy → backend loopback → PostgreSQL restaurado. El backend lee fotografías únicamente de la copia verificada. La conexión final se habilita tras revisar ambas entregas.

## 8. Persistencia y seguridad

La instalación inicial utiliza un comando local independiente que verifica el manifiesto de migraciones y exige una base vacía. El esquema, el diario y el primer administrador se confirman juntos. El servidor no ejecuta el instalador al arrancar. El procedimiento operativo está en [Instalación desde cero](installation.md) y la decisión en [ADR-0003](adr/0003-instalacion-base-vacia.md).
Datos reales respaldados fuera del repositorio en carpeta privada. PostgreSQL nuevo con credenciales de prueba independientes, red propia y puerto loopback. Las cuentas ficticias de prueba y sus mutaciones existen solo en la copia. Integraciones y tareas automáticas permanecen desactivadas. La identidad del servidor y el almacenamiento se comprueban antes de cualquier escritura.

## 11. Riesgos y pendientes
La consistencia entre base y fotos depende del intervalo del respaldo sin pausa; debe constar en el manifiesto. La compatibilidad efectiva y los resultados E2E se documentan tras su ejecución, no se presuponen en este documento.
