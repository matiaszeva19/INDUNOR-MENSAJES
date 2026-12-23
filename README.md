# INDUNOR Mensajes — Automatización de Comentarios a DM en Instagram

Aplicación web 24/7 para conectar cuentas profesionales de Instagram (Empresa o Creador) a través de la API oficial de Meta, detectar palabras clave en comentarios de publicaciones y Reels, responder públicamente al comentario (opcional) y enviar un mensaje privado (DM) automático con personalización (`{username}`) y botón con enlace opcional.

## Funciones principales

- **Webhook oficial de Meta 24/7** (`/api/webhook`) con verificación `GET` y validación HMAC-SHA256 (`X-Hub-Signature-256`).
- **Reglas por palabra clave**: coincidencia parcial (`CONTAINS`) o exacta (`EXACT`), insensible a mayúsculas y tildes, para todas las publicaciones o para una publicación/Reel específico.
- **Mensaje privado (DM)** con `{username}` y botón `web_url` opcional (con fallback automático a texto + enlace si Meta rechaza la plantilla).
- **Respuesta pública opcional** con soporte de variaciones separadas por `|` para alternar respuestas automáticamente.
- **Deduplicación atómica** por `commentId` para evitar envíos duplicados si Meta reintenta un webhook.
- **Simulador integrado** para probar reglas antes de salir a producción.
- **Historial en tiempo real** de comentarios procesados y estado de entrega.
- **Panel protegido** con inicio de sesión con Google y credenciales de Instagram almacenadas únicamente en el servidor.

## Desarrollo local

```bash
bun install
bun run build
npm start
```

El servidor escucha en `http://localhost:8080` (o el puerto definido en `PORT`).
