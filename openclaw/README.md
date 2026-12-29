# Código de integración con OpenClaw

Las extensiones propias se encuentran en `state/extensions/salvacel-customer-channel-bridge` y `state/extensions/salvacel-customer-replies`. Sus manifiestos, código JavaScript y plantillas forman parte del respaldo. El resto de `state` contiene datos privados o archivos de ejecución y se genera localmente.

## Preparación

1. Instalar OpenClaw y sus dependencias en el equipo de destino. La instalación auditada utilizaba OpenClaw 2026.12.1. Las dependencias de las extensiones se declaran en sus respectivos `package.json`.
2. Configurar el directorio de estado de OpenClaw para que incluya las dos extensiones. Mantener las carpetas y sus manifiestos juntos.
3. Crear un archivo de configuración privado y combinar en él los ajustes de `salvacel.config.example.json`. Sustituir los marcadores por rutas locales. El ejemplo incluye la selección de modelos y los datos públicos del proveedor DeepSeek. Configurar las claves y la autenticación de proveedores únicamente en el entorno privado.
4. Preparar un espacio de trabajo privado para el agente de respuestas. Las plantillas de instrucciones y la habilidad se encuentran en `state/extensions/salvacel-customer-replies/templates`.
5. Crear los archivos privados de tokens de envío e ingreso y configurar sus rutas en la extensión del puente. Para la extensión de respuestas están disponibles `SALVACEL_CUSTOMER_AI_CALLBACK_URL` y `SALVACEL_CUSTOMER_AI_CALLBACK_TOKEN_FILE`. El puente también admite `SALVACEL_CUSTOMER_CHANNEL_INGRESS_URL`.

No incorporar tokens, perfiles de autenticación, sesiones ni bases de datos de OpenClaw al repositorio.
